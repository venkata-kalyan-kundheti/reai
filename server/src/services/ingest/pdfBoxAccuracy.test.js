import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { extractText } from './extractText.js';
import { openForRender, renderPageJpeg } from './figures.js';

const FX = (n) => path.resolve(import.meta.dirname, '../../../test/fixtures', n);

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

/** Ground truth = the dark pixels actually drawn on the rendered page. */
async function measure(file) {
  const pages = await extractText(file);
  const pdf = await openForRender(file);
  const scores = [];
  for (const p of pages.slice(0, 2)) {
    const img = await renderPageJpeg(pdf, p.number, { scale: 2, maxSide: 2400 });
    const im = await loadImage(img.buffer);
    const g = createCanvas(im.width, im.height).getContext('2d');
    g.drawImage(im, 0, 0);
    const W = im.width;
    const H = im.height;
    for (const it of p.items) {
      const r = it.rect;
      const x0 = Math.max(0, Math.floor((r.x - 0.002) * W));
      const x1 = Math.min(W, Math.ceil((r.x + r.w + 0.002) * W));
      const y0 = Math.max(0, Math.floor((r.y - r.h * 0.8) * H));
      const y1 = Math.min(H, Math.ceil((r.y + r.h + r.h * 0.8) * H));
      const d = g.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
      for (let y = 0; y < y1 - y0; y++) for (let x = 0; x < x1 - x0; x++) {
        if (d[(y * (x1 - x0) + x) * 4] < 140) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      }
      if (maxX < 0) continue;
      scores.push(iou(r, { x: (x0 + minX) / W, y: (y0 + minY) / H, w: (maxX - minX + 1) / W, h: (maxY - minY + 1) / H }));
    }
  }
  await pdf.destroy();
  return scores.sort((a, b) => a - b);
}

describe('PDF text boxes match the pixels that are really drawn', () => {
  it('multi-font page: median overlap >= 0.85 (it was 0.54 with the old baseline-to-em box)', async () => {
    const s = await measure(FX('text_mix.pdf'));
    expect(s.length).toBeGreaterThan(25);
    expect(s[Math.floor(s.length / 2)]).toBeGreaterThan(0.85);
    expect(s[Math.floor(s.length * 0.1)]).toBeGreaterThan(0.6);
  });
});
