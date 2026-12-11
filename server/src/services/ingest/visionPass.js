import { Document } from '../../models/Document.js';
import { Chunk } from '../../models/Chunk.js';
import { resolveStoragePath } from '../storage/index.js';
import { getVisionProvider } from '../vision/index.js';
import { normalizeRegions, regionToChunk, snapRegionsToText, clipContainersFromBodyText } from '../vision/regions.js';
import { classifyError } from '../llm/errors.js';
import { loadCanvas, openForRender, findFigurePages, renderPageJpeg, renderPageClipJpeg } from './figures.js';
import { planComplexCrops, mapRectFromTile, mergeStageWithCrops, mergeTileResults } from './imageTiles.js';
import { refineItems } from '../vision/refine.js';
import { enrichWithArrowPass } from '../vision/arrows.js';
import { logger } from '../../utils/logger.js';
import { env, getVisionApiKeys } from '../../config/env.js';
import { mapLimit } from '../../utils/asyncLimit.js';

const running = new Set();

function mapRegionFromTile(region, tile) {
  return {
    ...region,
    rect: mapRectFromTile(region.rect, tile),
    polygon: Array.isArray(region.polygon)
      ? region.polygon.map((p) => ({ x: tile.x + p.x * tile.w, y: tile.y + p.y * tile.h }))
      : [],
  };
}

function isDensePdfPage(rawRegions) {
  const low = rawRegions.filter((r) => r.confidence === 'low').length;
  const hasComplex = rawRegions.some((r) => r.is_complex || r.isComplex);
  return hasComplex || rawRegions.length >= 10 || (rawRegions.length >= 4 && low / rawRegions.length >= 0.3);
}

function shouldTryCropPass(rawRegions, regions) {
  if (isDensePdfPage(rawRegions)) return true;
  return regions.some(
    (r) =>
      ['diagram', 'container', 'stage', 'table'].includes(r.role) &&
      r.rect &&
      r.rect.w * r.rect.h >= 0.04 &&
      r.rect.w * r.rect.h <= 0.78
  );
}

/**
 * Background pass: find figure pages, ask the vision model for their parts (zooming dense diagram
 * subregions with high-DPI PDF vector crops), and store them as `image_region` chunks.
 */
export async function runVisionPass(documentId) {
  const id = String(documentId);
  if (running.has(id)) return;
  running.add(id);

  let pdf;
  try {
    const doc = await Document.findById(documentId);
    if (!doc || !['parsing', 'ready'].includes(doc.status)) return;

    if (!(await loadCanvas())) {
      await Document.updateOne({ _id: doc._id }, { visionStatus: 'skipped', visionNote: 'Diagram analysis needs @napi-rs/canvas (npm install in /server).' });
      return;
    }

    pdf = await openForRender(resolveStoragePath(doc.storageKey));
    const figurePages = await findFigurePages(pdf, env.MAX_VISION_PAGES);

    if (!figurePages.length) {
      await Document.updateOne({ _id: doc._id }, { visionStatus: 'done', regionCount: 0, 'visionProgress.total': 0, 'visionProgress.done': 0 });
      return;
    }

    await Document.updateOne({ _id: doc._id }, { visionStatus: 'running', 'visionProgress.total': figurePages.length, 'visionProgress.done': 0 });

    const textChunks = await Chunk.find({ documentId: doc._id, type: { $ne: 'image_region' } })
      .select('chunkId page order type text bbox')
      .lean();
    const provider = getVisionProvider();

    const poolSize = getVisionApiKeys({ includeSpillover: true }).length;
    const concurrency = Math.min(figurePages.length, Math.max(2, poolSize || 2));

    let renderChain = Promise.resolve();
    const renderExclusive = (fn) => {
      const next = renderChain.then(fn);
      renderChain = next.catch(() => {});
      return next;
    };

    let pagesDone = 0;
    let failures = 0;
    let lastError = null;
    let fatalAbort = false;

    const perPageChunks = await mapLimit(figurePages, concurrency, async (fp) => {
      if (fatalAbort) return [];
      const pageItems = [];
      try {
        const pageChunks = textChunks.filter((c) => c.page === fp.page);
        const image = await renderExclusive(() => renderPageJpeg(pdf, fp.page, { scale: env.VISION_RENDER_SCALE }));

        const raw = await provider.extractRegions({
          imageBuffer: image.buffer,
          mimeType: image.mimeType,
          page: fp.page,
          textHints: pageChunks.map((c) => c.text.slice(0, 160)),
          textChunks: pageChunks,
        });

        let regions = snapRegionsToText(normalizeRegions(raw, fp.page), pageChunks);

        // Stage 2: render high-DPI vector crops for complex diagrams/subregions on figure PDF pages.
        if (env.VISION_DENSE_RETRY && regions.length > 0 && shouldTryCropPass(raw, regions)) {
          try {
            const plan = planComplexCrops({ regions, textBlocks: [] }, image.width, image.height, { maxCrops: 6 });
            const shouldCrop = plan.mode === 'crops' ? plan.tiles.length > 0 : isDensePdfPage(raw) && regions.length >= 12;
            if (shouldCrop && plan.tiles.length > 0) {
              const cropResults = await mapLimit(plan.tiles, Math.min(plan.tiles.length, Math.max(2, poolSize || 2)), async (tile) => {
                const clip = await renderExclusive(() => renderPageClipJpeg(pdf, fp.page, tile));
                const tileChunks = pageChunks.filter(
                  (c) => c.bbox && c.bbox.x < tile.x + tile.w && c.bbox.x + c.bbox.w > tile.x && c.bbox.y < tile.y + tile.h && c.bbox.y + c.bbox.h > tile.y
                );
                const mappedHints = tileChunks.map((c) => ({
                  ...c,
                  bbox: {
                    x: Math.max(0, (c.bbox.x - tile.x) / tile.w),
                    y: Math.max(0, (c.bbox.y - tile.y) / tile.h),
                    w: Math.min(1, c.bbox.w / tile.w),
                    h: Math.min(1, c.bbox.h / tile.h),
                  },
                }));
                const cropRaw = await provider.extractRegions({
                  imageBuffer: clip.buffer,
                  mimeType: clip.mimeType,
                  page: fp.page,
                  textHints: mappedHints.map((c) => c.text.slice(0, 160)),
                  textChunks: mappedHints,
                  cropContext: tile.cropContext || null,
                });
                let cropNorm = snapRegionsToText(normalizeRegions(cropRaw, fp.page), mappedHints);
                if (env.VISION_REFINE && cropNorm.length) {
                  const refined = await refineItems(
                    clip.buffer,
                    cropNorm.map((r) => ({ rect: r.rect, role: r.role, shapeType: r.shapeType }))
                  );
                  cropNorm = cropNorm.map((r, idx) => ({
                    ...r,
                    rect: refined[idx].rect,
                    polygon: refined[idx].polygon || [],
                    pathType: refined[idx].pathType || 'rect',
                    refined: refined[idx].refined || 'crop',
                  }));
                }
                return { textBlocks: [], regions: cropNorm.map((r) => mapRegionFromTile(r, tile)) };
              });

              const merged = plan.mode === 'crops'
                ? mergeStageWithCrops({ textBlocks: [], regions }, cropResults)
                : mergeTileResults([{ textBlocks: [], regions: regions.filter((r) => ['container', 'stage', 'diagram', 'table'].includes(r.role)) }, ...cropResults]);

              if (merged.regions.length >= regions.length * 0.85) {
                regions = normalizeRegions(merged.regions, fp.page);
              }
            }
          } catch (cropErr) {
            logger.warn({ page: fp.page, err: cropErr?.message }, 'Stage 2 PDF crop pass skipped; keeping Stage 1 regions');
          }
        }

        if (env.VISION_REFINE && regions.length) {
          // Refine any Stage 1 regions not already refined on a high-DPI Stage 2 crop.
          const unrefinedIdxs = regions.map((r, i) => (!r.refined ? i : -1)).filter((i) => i >= 0);
          if (unrefinedIdxs.length) {
            const toRefine = unrefinedIdxs.map((i) => ({ rect: regions[i].rect, role: regions[i].role, shapeType: regions[i].shapeType }));
            const refined = await refineItems(image.buffer, toRefine);
            const next = [...regions];
            unrefinedIdxs.forEach((origIdx, k) => {
              next[origIdx] = {
                ...next[origIdx],
                rect: refined[k].rect,
                polygon: refined[k].polygon || [],
                pathType: refined[k].pathType || 'rect',
                refined: refined[k].refined,
              };
            });
            regions = normalizeRegions(next, fp.page);
          }
        }

        // Dedicated Stage 3 arrow & highlight-shape pass for PDF figure pages.
        const arrowEnriched = await enrichWithArrowPass({
          provider,
          imageBuffer: image.buffer,
          regions,
          logger,
        });
        if (arrowEnriched !== regions) {
          regions = normalizeRegions(arrowEnriched, fp.page);
        }
        regions = clipContainersFromBodyText(regions, pageChunks);
        const lastOrder = textChunks.filter((c) => c.page <= fp.page).reduce((m, c) => Math.max(m, c.order), -1);
        regions.forEach((r, i) => {
          // placed right after the page's text chunks, in flow order (fractions keep text order intact)
          pageItems.push(regionToChunk(r, { documentId: doc._id, page: fp.page, order: lastOrder + (i + 1) / 1000 }));
        });
      } catch (err) {
        const e = classifyError(err);
        failures++;
        lastError = e;
        logger.warn({ page: fp.page, code: e.code }, 'Vision analysis failed for a page');
        if (['QUOTA_EXHAUSTED', 'AUTH_ERROR', 'MODEL_NOT_FOUND'].includes(e.code)) fatalAbort = true;
      }
      pagesDone++;
      await Document.updateOne({ _id: doc._id }, { 'visionProgress.done': pagesDone });
      return pageItems;
    });

    const toInsert = perPageChunks.flat();

    if (toInsert.length) {
      await Chunk.deleteMany({ documentId: doc._id, type: 'image_region' });
      await Chunk.insertMany(toInsert);
    }

    const allFailed = failures === pagesDone && failures > 0;
    await Document.updateOne(
      { _id: doc._id },
      {
        visionStatus: allFailed ? 'failed' : 'done',
        regionCount: toInsert.length,
        visionNote: failures ? `${failures} of ${figurePages.length} pages could not be analysed (${lastError?.code}).` : undefined,
      }
    );
  } catch (err) {
    logger.error({ err, documentId: id }, 'Vision pass crashed');
    await Document.updateOne({ _id: documentId }, { visionStatus: 'failed', visionNote: 'Diagram analysis failed.' }).catch(() => {});
  } finally {
    running.delete(id);
    await pdf?.destroy().catch(() => {});
  }
}
