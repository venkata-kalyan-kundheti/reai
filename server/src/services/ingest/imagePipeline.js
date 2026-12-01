import { Document } from '../../models/Document.js';
import { Chunk } from '../../models/Chunk.js';
import fs from 'node:fs/promises';
import { HttpError } from '../../utils/httpError.js';
import { logger } from '../../utils/logger.js';
import { resolveStoragePath, saveBuffer } from '../storage/index.js';
import { getVisionProvider } from '../vision/index.js';
import { normalizeRegions, regionToChunk } from '../vision/regions.js';
import { classifyError, USER_MESSAGES } from '../llm/errors.js';
import { normalizeImage, MAX_SIDE } from './imagePrep.js';
import { planTiles, planGrid, mapRectFromTile, mergeTileResults } from './imageTiles.js';
import { refineAnalysis } from '../vision/refine.js';
import { env } from '../../config/env.js';
import { loadCanvas } from './figures.js';
import { chunkId } from '../../utils/ids.js';

/** Crop a normalized tile out of the image and return it as JPEG. */
async function cropTile(buffer, tile) {
  const { loadImage, createCanvas } = await loadCanvas();
  const img = await loadImage(buffer);
  const sx = Math.round(tile.x * img.width);
  const sy = Math.round(tile.y * img.height);
  const sw = Math.max(1, Math.round(tile.w * img.width));
  const sh = Math.max(1, Math.round(tile.h * img.height));
  const canvas = createCanvas(sw, sh);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toBuffer('image/jpeg', 88);
}

/** Many parts, or many unsure parts: one pass at this resolution was probably not enough. */
export function looksDense(result) {
  const { regions, textBlocks } = result;
  const low = regions.filter((r) => r.confidence === 'low').length;
  return regions.length >= 10 || textBlocks.length >= 18 || (regions.length >= 4 && low / regions.length >= 0.3);
}

async function readTiles({ provider, buffer, tiles }) {
  const results = [];
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const part = await provider.analyzeImage({
      imageBuffer: await cropTile(buffer, tile),
      mimeType: 'image/jpeg',
      tile: { index: i, count: tiles.length },
    });
    results.push({
      textBlocks: part.textBlocks.map((b) => ({ ...b, rect: mapRectFromTile(b.rect, tile) })),
      regions: part.regions.map((r) => ({ ...r, rect: mapRectFromTile(r.rect, tile) })),
    });
  }
  return mergeTileResults(results);
}

/**
 * Read the whole image. Very tall/wide images go in overlapping slices; a dense image that the first pass
 * struggled with is read again as a 2x2 grid (each tile is seen at about twice the resolution), and the tiled
 * result is used when it found at least as much as the first pass.
 */
export async function analyzeWholeImage({ provider, buffer, mimeType, width, height, denseRetry = env.VISION_DENSE_RETRY }) {
  const tiles = planTiles(width, height);
  if (tiles.length > 1) return readTiles({ provider, buffer, tiles });

  const first = await provider.analyzeImage({ imageBuffer: buffer, mimeType, tile: { index: 0, count: 1 } });
  if (!denseRetry || width * height < 600 * 600 || !looksDense(first)) return first;

  try {
    const tiled = await readTiles({ provider, buffer, tiles: planGrid(2, 2, 0.15) });
    const found = (r) => r.regions.length + r.textBlocks.length;
    return found(tiled) >= found(first) * 0.7 ? tiled : first;
  } catch {
    return first; // rate limit etc. while retrying: the first pass is still good
  }
}

/**
 * Pipeline for an uploaded image: normalise -> read with the vision model -> store as chunks.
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

    // The normalised copy is the only copy we keep: it is what the user sees AND what the model sees.
    const storageKey = await saveBuffer(image.buffer, doc._id, `image.${image.ext}`);
    if (resolveStoragePath(storageKey) !== originalPath) await fs.unlink(originalPath).catch(() => {});

    const provider = getVisionProvider();
    const analysis = await analyzeWholeImage({
      provider,
      buffer: image.buffer,
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
    });

    // Snap the model's boxes onto the real shapes / text pixels of THIS image.
    const { textBlocks, regions: rawRegions } = env.VISION_REFINE ? await refineAnalysis(image.buffer, analysis) : analysis;

    // text blocks in reading order (top to bottom, then left to right)
    const blocks = [...textBlocks].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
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

    const regions = normalizeRegions(rawRegions, 1);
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
