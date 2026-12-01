import './src/services/ingest/pdfjsPolyfills.js';
import { extractText } from './src/services/ingest/extractText.js';
import { openForRender, renderPageJpeg } from './src/services/ingest/figures.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
const files = process.argv.slice(2);
const ious = [];
for (const f of files) {
  const pages = await extractText(f);
  const pdf = await openForRender(f);
  for (const p of pages.slice(0, 2)) {
    const img = await renderPageJpeg(pdf, p.number, { scale: 2, maxSide: 2400 });
    const im = await loadImage(img.buffer); const c = createCanvas(im.width, im.height); const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const W = im.width, H = im.height;
    for (const it of p.items) {
      const r = it.rect; const lh = r.h;
      const x0 = Math.max(0, Math.floor((r.x - 0.002) * W)), x1 = Math.min(W, Math.ceil((r.x + r.w + 0.002) * W));
      const y0 = Math.max(0, Math.floor((r.y - lh * 0.8) * H)), y1 = Math.min(H, Math.ceil((r.y + r.h + lh * 0.8) * H));
      const d = g.getImageData(x0, y0, x1 - x0, y1 - y0).data; let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
      for (let y = 0; y < y1 - y0; y++) for (let x = 0; x < x1 - x0; x++) { const i = (y * (x1 - x0) + x) * 4; if (d[i] < 140) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); } }
      if (maxX < 0) continue;
      const ink = { x: (x0 + minX) / W, y: (y0 + minY) / H, w: (maxX - minX + 1) / W, h: (maxY - minY + 1) / H };
      const ix = Math.max(0, Math.min(r.x + r.w, ink.x + ink.w) - Math.max(r.x, ink.x)), iy = Math.max(0, Math.min(r.y + r.h, ink.y + ink.h) - Math.max(r.y, ink.y));
      const inter = ix * iy; ious.push(inter / (r.w * r.h + ink.w * ink.h - inter));
    }
  }
  await pdf.destroy();
}
ious.sort((a, b) => a - b);
const q = (p) => ious[Math.floor(p * (ious.length - 1))].toFixed(3);
console.log('items', ious.length, 'IoU median', q(0.5), 'p10', q(0.1), 'mean', (ious.reduce((a, b) => a + b, 0) / ious.length).toFixed(3));
