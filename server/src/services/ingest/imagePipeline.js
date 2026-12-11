import { Document } from '../../models/Document.js';
import { Chunk } from '../../models/Chunk.js';
import fs from 'node:fs/promises';
import { HttpError } from '../../utils/httpError.js';
import { logger } from '../../utils/logger.js';
import { resolveStoragePath, saveBuffer } from '../storage/index.js';
import { getVisionProvider } from '../vision/index.js';
import { normalizeRegions, regionToChunk } from '../vision/regions.js';
import { classifyError, USER_MESSAGES } from '../llm/errors.js';
import { normalizeImage, prepareHighResForVision, MAX_SIDE } from './imagePrep.js';
import { planTiles, planGrid, planComplexCrops, mapRectFromTile, mergeTileResults, mergeStageWithCrops, namespaceRegionIds } from './imageTiles.js';
import { refineAnalysis } from '../vision/refine.js';
import { enrichWithArrowPass } from '../vision/arrows.js';
import { env, getVisionApiKeys } from '../../config/env.js';
import { loadCanvas } from './figures.js';
import { chunkId } from '../../utils/ids.js';
import { mapLimit } from '../../utils/asyncLimit.js';
import { iou } from '../vision/regions.js';
import { indexDocumentEmbeddings } from '../llm/embeddings.js';

/** Crop a normalized tile out of the image at crisp resolution (PNG for diagrams, JPEG for huge/photo crops). */
async function cropTile(buffer, tile, preferPng = true) {
  const { loadImage, createCanvas } = await loadCanvas();
  const img = await loadImage(buffer);
  const sx = Math.round(tile.x * img.width);
  const sy = Math.round(tile.y * img.height);
  const sw = Math.max(1, Math.round(tile.w * img.width));
  const sh = Math.max(1, Math.round(tile.h * img.height));
  // Gently upscale small crops so tiny component labels remain sharp for the vision model.
  const minTarget = 1100;
  const maxTarget = 2200;
  const long = Math.max(sw, sh);
  const scale = long < minTarget ? Math.min(2, minTarget / long) : long > maxTarget ? maxTarget / long : 1;
  const cw = Math.max(1, Math.round(sw * scale));
  const ch = Math.max(1, Math.round(sh * scale));

  const canvas = createCanvas(cw, ch);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
  if (preferPng && cw * ch <= 2_500_000) {
    return { buffer: canvas.toBuffer('image/png'), mimeType: 'image/png', width: cw, height: ch };
  }
  return { buffer: canvas.toBuffer('image/jpeg', 92), mimeType: 'image/jpeg', width: cw, height: ch };
}

function isClippedAtCutBorder(rect, tile) {
  const eps = 0.008;
  if (tile.x > 0.001 && rect.x < eps) return true;
  if (tile.y > 0.001 && rect.y < eps) return true;
  if (tile.x + tile.w < 0.999 && rect.x + rect.w > 1 - eps) return true;
  if (tile.y + tile.h < 0.999 && rect.y + rect.h > 1 - eps) return true;
  return false;
}

/** Many parts, complex subregions, or many unsure parts: one pass at whole-page resolution was not enough. */
export function looksDense(result) {
  const { regions, textBlocks } = result;
  const low = regions.filter((r) => r.confidence === 'low').length;
  const hasComplexContainer = regions.some((r) => r.is_complex || r.isComplex);
  return hasComplexContainer || regions.length >= 10 || textBlocks.length >= 18 || (regions.length >= 4 && low / regions.length >= 0.3);
}

function looksUltraDenseTile(result) {
  const regions = result?.regions || [];
  const low = regions.filter((r) => r.confidence === 'low').length;
  return regions.length >= 16 || (regions.length >= 6 && low / regions.length >= 0.35);
}

async function readTiles({ provider, buffer, mimeType = 'image/jpeg', tiles, maxDepth = 1, sourceWidth = 0, sourceHeight = 0, prefixSeed = 't' }) {
  const poolSize = getVisionApiKeys({ includeSpillover: true }).length;
  const concurrency = Math.min(tiles.length, Math.max(2, poolSize || 2));
  const preferPng = mimeType === 'image/png';
  const results = await mapLimit(tiles, concurrency, async (tile, i) => {
    const cropped = await cropTile(buffer, tile, preferPng);
    const part = await provider.analyzeImage({
      imageBuffer: cropped.buffer,
      mimeType: cropped.mimeType,
      tile: { index: i, count: tiles.length },
      cropContext: tile.cropContext || null,
    });

    const tilePrefix = `${prefixSeed}${i}_`;
    // Recursive zoom: if a crop is still very dense and covers enough native pixels, split into 2x2 sub-crops.
    const nativeW = sourceWidth ? tile.w * sourceWidth : cropped.width;
    const nativeH = sourceHeight ? tile.h * sourceHeight : cropped.height;
    if (maxDepth > 0 && nativeW >= 500 && nativeH >= 500 && looksUltraDenseTile(part)) {
      try {
        const subTiles = planGrid(2, 2, 0.18).map((sub) => ({
          ...mapRectFromTile(sub, tile),
          cropContext: tile.cropContext,
        }));
        const subMerged = await readTiles({
          provider,
          buffer,
          mimeType,
          tiles: subTiles,
          maxDepth: maxDepth - 1,
          sourceWidth,
          sourceHeight,
          prefixSeed: `${tilePrefix}s`,
        });
        const mappedFirst = {
          textBlocks: (part.textBlocks || []).map((b) => ({
            ...b,
            clippedFromEdge: isClippedAtCutBorder(b.rect, tile),
            rect: mapRectFromTile(b.rect, tile),
          })),
          regions: namespaceRegionIds(
            (part.regions || []).map((r) => ({
              ...r,
              clippedFromEdge: isClippedAtCutBorder(r.rect, tile),
              rect: mapRectFromTile(r.rect, tile),
            })),
            `${tilePrefix}root_`
          ),
        };
        if ((subMerged.regions.length + subMerged.textBlocks.length) >= (part.regions.length + part.textBlocks.length) * 0.75) {
          return mergeGlobalContainers(mappedFirst, subMerged);
        }
      } catch {
        // fallback cleanly to this tile's result
      }
    }

    return {
      textBlocks: (part.textBlocks || []).map((b) => ({
        ...b,
        clippedFromEdge: isClippedAtCutBorder(b.rect, tile),
        rect: mapRectFromTile(b.rect, tile),
      })),
      regions: namespaceRegionIds(
        (part.regions || []).map((r) => ({
          ...r,
          clippedFromEdge: isClippedAtCutBorder(r.rect, tile),
          rect: mapRectFromTile(r.rect, tile),
        })),
        tilePrefix
      ),
    };
  });
  return mergeTileResults(results);
}

function mergeGlobalContainers(first, tiled) {
  const s1Regions = namespaceRegionIds(first.regions || [], 's1_');
  const outer = s1Regions.filter((r) => {
    const isContainer = r.role === 'container' || r.role === 'stage' || r.role === 'diagram' || r.role === 'table' || (r.rect && r.rect.w * r.rect.h >= 0.08);
    if (!isContainer || !r.rect) return false;
    return !tiled.regions.some((t) => !t.clippedFromEdge && iou(t.rect, r.rect) >= 0.5);
  });
  return outer.length ? mergeTileResults([{ textBlocks: [], regions: outer }, tiled]) : tiled;
}

/**
 * Read the whole image. Stage 1 captures page-level structure & complex subregions; if dense or containing
 * complex diagrams/containers, Stage 2 crops those regions from the high-res buffer (or falls back to an
 * overlapping grid) so small components and arrows are read at full detail.
 */
export async function analyzeWholeImage({
  provider,
  buffer,
  cropBuffer = buffer,
  mimeType,
  width,
  height,
  cropWidth = width,
  cropHeight = height,
  denseRetry = env.VISION_DENSE_RETRY,
}) {
  const tiles = planTiles(width, height);
  if (tiles.length > 1) {
    return readTiles({ provider, buffer: cropBuffer, mimeType, tiles, maxDepth: 1, sourceWidth: cropWidth, sourceHeight: cropHeight });
  }

  const first = await provider.analyzeImage({ imageBuffer: buffer, mimeType, tile: { index: 0, count: 1 } });
  if (!denseRetry || width * height < 600 * 600 || !looksDense(first)) return first;

  try {
    const plan = planComplexCrops(first, cropWidth, cropHeight);
    if (!plan.tiles.length) return first;

    const pass2 = await readTiles({
      provider,
      buffer: cropBuffer,
      mimeType,
      tiles: plan.tiles,
      maxDepth: 1,
      sourceWidth: cropWidth,
      sourceHeight: cropHeight,
    });
    const found = (r) => r.regions.length + r.textBlocks.length;

    if (plan.mode === 'crops') {
      const merged = mergeStageWithCrops(first, [pass2]);
      return found(merged) >= found(first) ? merged : first;
    }

    return found(pass2) >= found(first) * 0.7 ? mergeGlobalContainers(first, pass2) : first;
  } catch {
    return first; // rate limit etc. while retrying: the first pass is still good
  }
}

/**
 * Pipeline for an uploaded image: normalise -> Stage 1 layout/vision -> Stage 2 high-res crops -> refine -> store chunks.
 * An image is a ONE-page document, so everything downstream (highlighting, linking, generation,
 * Ask, walkthrough) works unchanged on the same normalized 0-1 coordinates.
 */
export async function runImagePipeline(documentId) {
  try {
    const doc = await Document.findById(documentId);
    if (!doc) return;
    await Document.updateOne({ _id: doc._id }, { status: 'parsing', visionStatus: 'running' });

    const originalPath = resolveStoragePath(doc.storageKey);
    const original = await fs.readFile(originalPath);
    const image = await normalizeImage(original);
    const highRes = Math.max(image.originalWidth, image.originalHeight) > MAX_SIDE
      ? await prepareHighResForVision(original)
      : image;

    // The normalised copy is the display copy we keep; Stage 2 crops & pixel refinement use highRes when larger.
    const storageKey = await saveBuffer(image.buffer, doc._id, `image.${image.ext}`);
    if (resolveStoragePath(storageKey) !== originalPath) await fs.unlink(originalPath).catch(() => {});

    const provider = getVisionProvider();
    const analysis = await analyzeWholeImage({
      provider,
      buffer: image.buffer,
      cropBuffer: highRes.buffer,
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
      cropWidth: highRes.width,
      cropHeight: highRes.height,
    });

    // Snap the model's boxes onto the real shapes / text pixels using the sharpest buffer available.
    const { textBlocks, regions: refinedRegions } = env.VISION_REFINE ? await refineAnalysis(highRes.buffer, analysis) : analysis;

    // Dedicated Stage 3 arrow & highlight-shape verification pass (uses ARROW_API_KEY when set).
    const rawRegions = await enrichWithArrowPass({
      provider,
      imageBuffer: highRes.buffer,
      regions: refinedRegions,
      logger,
    });

    const regions = normalizeRegions(rawRegions, 1);

    // Drop duplicate text_blocks that sit completely inside non-container component boxes (or duplicate heading boxes)
    const leafRegions = regions.filter((r) => !['diagram', 'container', 'stage', 'table', 'edge', 'bus', 'control_signal'].includes(r.role));
    const blocks = [...textBlocks]
      .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - a.rect.x)
      .filter((b) => {
        if (!b?.rect) return false;
        const ba = b.rect.w * b.rect.h;
        if (ba <= 0) return false;
        return !leafRegions.some((r) => {
          if (b.type === 'heading' && r.role !== 'heading' && r.role !== 'caption') return false;
          const ix = Math.max(0, Math.min(b.rect.x + b.rect.w, r.rect.x + r.rect.w) - Math.max(b.rect.x, r.rect.x));
          const iy = Math.max(0, Math.min(b.rect.y + b.rect.h, r.rect.y + r.rect.h) - Math.max(b.rect.y, r.rect.y));
          return (ix * iy) / ba >= 0.85;
        });
      });

    const textChunks = blocks.map((b, i) => ({
      documentId: doc._id,
      chunkId: chunkId(1, i),
      page: 1,
      order: i,
      type: b.type || 'paragraph',
      text: b.text,
      rects: [b.rect],
      bbox: b.rect,
      fontSize: 10,
      column: 0,
    }));
    const regionChunks = regions.map((r, i) => regionToChunk(r, { documentId: doc._id, page: 1, order: textChunks.length - 1 + (i + 1) / 1000 }));

    const all = [...textChunks, ...regionChunks];
    if (!all.length) {
      throw new HttpError(422, 'NO_CONTENT', 'We could not find readable text or a diagram in this image.');
    }

    await Chunk.deleteMany({ documentId: doc._id });
    await Chunk.insertMany(all);

    const totalChars = all.reduce((s, c) => s + c.text.length, 0);
    await Document.updateOne(
      { _id: doc._id },
      {
        status: 'ready',
        storageKey,
        mimeType: image.mimeType,
        pageCount: 1,
        pages: [{ number: 1, width: image.width, height: image.height, rotation: 0, charCount: totalChars }],
        totalChars,
        visionStatus: 'done',
        visionProgress: { done: 1, total: 1 },
        regionCount: regionChunks.length,
      }
    );
    setImmediate(() => {
      indexDocumentEmbeddings(doc._id).catch(() => {});
    });
  } catch (err) {
    const known = err instanceof HttpError;
    const e = known ? null : classifyError(err);
    logger.error({ err, documentId: String(documentId) }, 'image ingestion failed');
    await Document.updateOne(
      { _id: documentId },
      {
        status: 'failed',
        visionStatus: 'failed',
        errorCode: known ? err.code : e.code,
        errorMessage: known ? err.message : USER_MESSAGES[e.code] || 'Could not process this image',
      }
    ).catch(() => {});
  }
}

export { MAX_SIDE };
