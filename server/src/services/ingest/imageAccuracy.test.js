import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { env } from '../../config/env.js';
import { planGrid } from './imageTiles.js';
import { iou } from '../vision/regions.js';

/* ---- in-memory models + a fake vision model that returns SLOPPY boxes ---- */
const store = { doc: null, chunks: [] };
const fake = { analyzeCalls: 0, handler: null };

vi.mock('../../models/Document.js', () => ({
  Document: { findById: async () => store.doc, updateOne: async (_f, u) => { Object.assign(store.doc, u); } },
}));
vi.mock('../../models/Chunk.js', async (importOriginal) => ({
  ...(await importOriginal()),
  Chunk: { deleteMany: async () => { store.chunks = []; }, insertMany: async (a) => { store.chunks.push(...a); } },
}));
vi.mock('../vision/index.js', () => ({
  getVisionProvider: () => ({ analyzeImage: async (args) => { fake.analyzeCalls++; return fake.handler(args); } }),
}));

const { runImagePipeline, analyzeWholeImage, looksDense } = await import('./imagePipeline.js');

// truth, in pixels of an 800x400 picture
const BOXES = [
  { label: 'Validate Input', x: 60, y: 160, w: 160, h: 80, fill: '#add8e6' },
  { label: 'Check Stock', x: 320, y: 160, w: 160, h: 80, fill: '#90ee90' },
  { label: 'Charge Payment', x: 580, y: 160, w: 160, h: 80, fill: '#f0e68c' },
];

function flowchart() {
  const c = createCanvas(800, 400);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 400);
  g.lineWidth = 3; g.strokeStyle = '#000';
  g.beginPath(); g.moveTo(220, 200); g.lineTo(320, 200); g.moveTo(480, 200); g.lineTo(580, 200); g.stroke();
  g.font = '16px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const b of BOXES) {
    g.fillStyle = b.fill; g.fillRect(b.x, b.y, b.w, b.h); g.strokeRect(b.x, b.y, b.w, b.h);
    g.fillStyle = '#000'; g.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2);
  }
  return c.toBuffer('image/png');
}

describe('uploaded diagram: sloppy model boxes end up on the real shapes', () => {
  it('stores boxes that match the drawn shapes even when the model was ~15% off', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reai-acc-'));
    env.STORAGE_DIR = tmp;
    env.VISION_REFINE = true;
    env.VISION_DENSE_RETRY = false;
    const dir = path.join(tmp, 'd1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original.png'), flowchart());
    store.doc = { _id: 'd1', storageKey: 'd1/original.png' };

    // the "model": right objects, boxes shifted and mis-sized by up to ~15% (0-1000 grid)
    const off = [[+14, -10, +18, +12], [-12, +16, +10, -14], [+10, +12, -16, +18]];
    fake.handler = async () => ({
      textBlocks: [],
      regions: BOXES.map((b, i) => {
        const [a, c, d, e] = off[i];
        const ymin = (b.y / 400) * 1000 + a, xmin = (b.x / 800) * 1000 + c, ymax = ((b.y + b.h) / 400) * 1000 + d, xmax = ((b.x + b.w) / 800) * 1000 + e;
        return { label: b.label, role: 'node', seq: i + 1, rect: { x: xmin / 1000, y: ymin / 1000, w: (xmax - xmin) / 1000, h: (ymax - ymin) / 1000 } };
      }),
    });

    await runImagePipeline('d1');
    expect(store.doc.status).toBe('ready');
    const got = store.chunks.filter((c) => c.type === 'image_region').sort((a, b) => a.bbox.x - b.bbox.x);
    expect(got).toHaveLength(3);

    BOXES.forEach((b, i) => {
      const truth = { x: (b.x - 1.5) / 800, y: (b.y - 1.5) / 400, w: (b.w + 3) / 800, h: (b.h + 3) / 400 };
      const rawModel = fake.handler; // not used; compare against what the model said:
      expect(iou(got[i].bbox, truth)).toBeGreaterThan(0.9);
    });

    // and without refinement the sloppy boxes would have been stored as they were
    env.VISION_REFINE = false;
    fs.writeFileSync(path.join(dir, 'original.png'), flowchart());
    store.doc = { _id: 'd1', storageKey: 'd1/original.png' };
    await runImagePipeline('d1');
    const raw = store.chunks.filter((c) => c.type === 'image_region').sort((a, b) => a.bbox.x - b.bbox.x);
    const meanIou = (arr) => arr.reduce((s, c, i) => s + iou(c.bbox, { x: (BOXES[i].x - 1.5) / 800, y: (BOXES[i].y - 1.5) / 400, w: (BOXES[i].w + 3) / 800, h: (BOXES[i].h + 3) / 400 }), 0) / arr.length;
    expect(meanIou(raw)).toBeLessThan(0.85);
    env.VISION_REFINE = true;
  });
});

describe('dense images are re-read as a 2x2 grid', () => {
  it('planGrid covers the whole image with overlap', () => {
    const t = planGrid(2, 2, 0.15);
    expect(t).toHaveLength(4);
    expect(t[0]).toMatchObject({ x: 0, y: 0 });
    expect(t[3].x + t[3].w).toBeCloseTo(1, 6);
    expect(t[3].y + t[3].h).toBeCloseTo(1, 6);
    expect(t[1].x).toBeLessThan(t[0].x + t[0].w); // overlap
    expect(planGrid(1, 1)).toEqual([{ x: 0, y: 0, w: 1, h: 1 }]);
  });

  const many = (n) => Array.from({ length: n }, (_, i) => ({ label: `P${i}`, role: 'node', rect: { x: (i % 6) / 6, y: Math.floor(i / 6) / 6, w: 0.1, h: 0.1 } }));
  const buf = () => { const c = createCanvas(1200, 900); c.getContext('2d').fillStyle = '#fff'; c.getContext('2d').fillRect(0, 0, 1200, 900); return c.toBuffer('image/png'); };

  it('detects "dense" results', () => {
    expect(looksDense({ regions: many(14), textBlocks: [] })).toBe(true);
    expect(looksDense({ regions: many(3), textBlocks: [] })).toBe(false);
    expect(looksDense({ regions: many(8).map((r, i) => ({ ...r, confidence: i < 4 ? 'low' : 'high' })), textBlocks: [] })).toBe(true);
  });

  it('uses the tiled result for a dense image (1 + 4 calls)', async () => {
    fake.analyzeCalls = 0;
    fake.handler = async ({ tile }) => ({ textBlocks: [], regions: tile.count === 1 ? many(16) : many(5).map((r) => ({ ...r, label: `${r.label}-t${tile.index}` })) });
    const res = await analyzeWholeImage({ provider: { analyzeImage: async (a) => { fake.analyzeCalls++; return fake.handler(a); } }, buffer: buf(), mimeType: 'image/png', width: 1200, height: 900, denseRetry: true });
    expect(fake.analyzeCalls).toBe(5);
    expect(res.regions.length).toBe(20);
  });

  it('keeps the first pass when the retry fails (e.g. rate limited) or finds much less', async () => {
    const mk = (retry) => ({ analyzeImage: async ({ tile }) => (tile.count === 1 ? { textBlocks: [], regions: many(16) } : retry()) });
    const a = await analyzeWholeImage({ provider: mk(() => { throw new Error('429'); }), buffer: buf(), mimeType: 'image/png', width: 1200, height: 900, denseRetry: true });
    expect(a.regions).toHaveLength(16);
    const b = await analyzeWholeImage({ provider: mk(() => ({ textBlocks: [], regions: many(1) })), buffer: buf(), mimeType: 'image/png', width: 1200, height: 900, denseRetry: true });
    expect(b.regions).toHaveLength(16);
  });

  it('does not retry normal or small images', async () => {
    let calls = 0;
    const p = { analyzeImage: async () => { calls++; return { textBlocks: [], regions: many(3) }; } };
    await analyzeWholeImage({ provider: p, buffer: buf(), mimeType: 'image/png', width: 1200, height: 900, denseRetry: true });
    expect(calls).toBe(1);
  });
});
