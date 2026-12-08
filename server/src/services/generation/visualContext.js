import fs from 'node:fs/promises';
import { env } from '../../config/env.js';
import { resolveStoragePath } from '../storage/index.js';
import { loadCanvas, openForRender, renderPageJpeg, renderPageClipJpeg } from '../ingest/figures.js';
import { logger } from '../../utils/logger.js';

const EMPTY = { parts: [], extraTokens: 0, mediaResolution: undefined };

function padRect(rect, pad = 0.04) {
  const x = Math.max(0, rect.x - pad);
  const y = Math.max(0, rect.y - pad);
  const x2 = Math.min(1, rect.x + rect.w + pad);
  const y2 = Math.min(1, rect.y + rect.h + pad);
  return { x, y, w: Math.max(0.01, x2 - x), h: Math.max(0.01, y2 - y) };
}

function unionRects(rects) {
  const valid = rects.filter((r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0);
  if (!valid.length) return null;
  const x = Math.min(...valid.map((r) => r.x));
  const y = Math.min(...valid.map((r) => r.y));
  const x2 = Math.max(...valid.map((r) => r.x + r.w));
  const y2 = Math.max(...valid.map((r) => r.y + r.h));
  return { x, y, w: x2 - x, h: y2 - y };
}

async function cropNormalizedJpeg(buffer, rect) {
  const canvasMod = await loadCanvas();
  if (!canvasMod) return null;
  const img = await canvasMod.loadImage(buffer);
  const r = padRect(rect, 0.03);
  const sx = Math.max(0, Math.min(img.width - 1, Math.floor(r.x * img.width)));
  const sy = Math.max(0, Math.min(img.height - 1, Math.floor(r.y * img.height)));
  const sw = Math.max(1, Math.min(img.width - sx, Math.ceil(r.w * img.width)));
  const sh = Math.max(1, Math.min(img.height - sy, Math.ceil(r.h * img.height)));

  // Upscale small crops slightly so fine labels and equations remain sharp.
  const targetMax = 1200;
  const scale = Math.min(2.5, Math.max(1, targetMax / Math.max(sw, sh)));
  const cw = Math.max(16, Math.round(sw * scale));
  const ch = Math.max(16, Math.round(sh * scale));

  const canvas = canvasMod.createCanvas(cw, ch);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
  return canvas.toBuffer('image/jpeg', 90);
}

/**
 * Attach visual context for explanation generation:
 * - For uploaded images: the normalized image.
 * - For PDFs: up to 2 high-res diagram crops covering the `image_region` figures in `sectionChunks`.
 */
export async function loadDocumentVisualParts(doc, sectionChunks = null) {
  if (env.LLM_PROVIDER !== 'gemini' || !doc?.storageKey) return EMPTY;
  try {
    if (doc.kind === 'image') {
      const buf = await fs.readFile(resolveStoragePath(doc.storageKey));
      return {
        parts: [{ inlineData: { mimeType: doc.mimeType || 'image/png', data: buf.toString('base64') } }],
        extraTokens: 1500,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      };
    }

    if (!Array.isArray(sectionChunks) || !(await loadCanvas())) return EMPTY;
    const regionChunks = sectionChunks.filter((c) => c.type === 'image_region' && c.bbox && c.page);
    if (!regionChunks.length) return EMPTY;

    // Group regions into figure crops by (page, figure) and attach up to 4 crops per section in page order.
    const groups = new Map();
    for (const r of regionChunks) {
      const figName = String(r.figure || 'Figure').replace(/\s+/g, ' ').trim();
      const gKey = `${r.page}:${figName.toLowerCase()}`;
      if (!groups.has(gKey)) groups.set(gKey, { page: r.page, figure: figName || 'Figure', rects: [], count: 0 });
      const g = groups.get(gKey);
      g.rects.push(r.bbox);
      g.count++;
    }
    const topGroups = [...groups.values()]
      .sort((a, b) => a.page - b.page || b.count - a.count)
      .slice(0, 4);

    const pdf = await openForRender(resolveStoragePath(doc.storageKey));
    try {
      const parts = [];
      for (const g of topGroups) {
        const union = unionRects(g.rects);
        if (!union) continue;
        const clip = await renderPageClipJpeg(pdf, g.page, padRect(union, 0.04), { maxSide: 1400, maxScale: 3.0, quality: 86 });
        parts.push({ text: `Cropped diagram reference from page ${g.page} (${g.figure}):` });
        parts.push({ inlineData: { mimeType: clip.mimeType, data: clip.buffer.toString('base64') } });
      }
      if (!parts.length) return EMPTY;
      return {
        parts,
        extraTokens: topGroups.length * 1200,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      };
    } finally {
      await pdf.destroy().catch(() => {});
    }
  } catch {
    return EMPTY;
  }
}

function formatBoxSummary(rect, page = 1) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  return `page ${page} (horizontal ${pct(rect.x)}–${pct(rect.x + rect.w)}, vertical ${pct(rect.y)}–${pct(rect.y + rect.h)})`;
}

/**
 * Attach visual pixels for Ask: either the drawn selection crop (PDF or image) or the relevant page/image.
 */
export async function loadSelectionVisualParts(doc, { selectionRect = null, anchorChunks = [] } = {}) {
  if (env.LLM_PROVIDER !== 'gemini' || !doc?.storageKey) return EMPTY;

  try {
    if (doc.kind === 'image') {
      const buf = await fs.readFile(resolveStoragePath(doc.storageKey));
      const fullPart = { inlineData: { mimeType: doc.mimeType || 'image/png', data: buf.toString('base64') } };
      const area = selectionRect?.rect ? selectionRect.rect.w * selectionRect.rect.h : 1;

      if (selectionRect?.rect && area < 0.85) {
        const crop = await cropNormalizedJpeg(buf, selectionRect.rect);
        if (crop) {
          return {
            parts: [
              { text: 'Full image (for surrounding diagram/document context):' },
              fullPart,
              {
                text: `ZOOMED CROP OF THE USER'S SELECTED BOX at ${formatBoxSummary(selectionRect.rect, selectionRect.page || 1)} — answer specifically about what is shown inside THIS boxed region:`,
              },
              { inlineData: { mimeType: 'image/jpeg', data: crop.toString('base64') } },
            ],
            extraTokens: 2400,
            mediaResolution: 'MEDIA_RESOLUTION_HIGH',
          };
        }
      }

      const label = selectionRect?.rect
        ? `Uploaded image with user's selected box covering ${formatBoxSummary(selectionRect.rect, selectionRect.page || 1)}:`
        : 'Full uploaded image:';
      return {
        parts: [{ text: label }, fullPart],
        extraTokens: 1500,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      };
    }

    // PDF: render the selected region (or the page containing an anchored diagram region).
    const regionChunk = anchorChunks.find((c) => c.type === 'image_region' && c.bbox);
    const targetPage = selectionRect?.page || regionChunk?.page;
    const targetRect = selectionRect?.rect || regionChunk?.bbox;
    if (!targetPage || !(await loadCanvas())) return EMPTY;

    const pdf = await openForRender(resolveStoragePath(doc.storageKey));
    try {
      const pageImg = await renderPageJpeg(pdf, targetPage, {
        scale: Math.max(1.8, env.VISION_RENDER_SCALE),
        maxSide: 2000,
        quality: 88,
      });

      if (targetRect && targetRect.w * targetRect.h < 0.85) {
        // Render directly at high vector scale so boxed text/diagrams on PDFs stay razor sharp.
        const clip = await renderPageClipJpeg(pdf, targetPage, padRect(targetRect, 0.03), {
          maxSide: 1400,
          maxScale: 4.0,
          quality: 90,
        });
        return {
          parts: [
            { text: `Full page ${targetPage} (for surrounding context):` },
            { inlineData: { mimeType: pageImg.mimeType, data: pageImg.buffer.toString('base64') } },
            {
              text: selectionRect?.rect
                ? `ZOOMED CROP OF THE USER'S SELECTED BOX at ${formatBoxSummary(targetRect, targetPage)} — answer specifically about what is shown inside THIS boxed region:`
                : `Zoomed figure region on page ${targetPage}:`,
            },
            { inlineData: { mimeType: clip.mimeType, data: clip.buffer.toString('base64') } },
          ],
          extraTokens: 2400,
          mediaResolution: 'MEDIA_RESOLUTION_HIGH',
        };
      }

      return {
        parts: [
          {
            text: selectionRect?.rect
              ? `Page ${targetPage} with user's selected box at ${formatBoxSummary(selectionRect.rect, targetPage)}:`
              : `Page ${targetPage}:`,
          },
          { inlineData: { mimeType: pageImg.mimeType, data: pageImg.buffer.toString('base64') } },
        ],
        extraTokens: 1500,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
      };
    } finally {
      await pdf.destroy().catch(() => {});
    }
  } catch (err) {
    logger.warn({ err: err?.message, docId: doc?._id, kind: doc?.kind }, 'Failed to load selection visual parts');
    return EMPTY;
  }
}
