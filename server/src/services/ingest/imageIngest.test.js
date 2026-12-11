import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { env } from '../../config/env.js';
import { normalizeImage, validateImageHeader, MAX_SIDE } from './imagePrep.js';
import { planTiles, mapRectFromTile, mergeTileResults } from './imageTiles.js';
import { assignFlowOrder, snapRegionsToText, normalizeRegions, clipContainersFromBodyText } from '../vision/regions.js';
import { analyzeImage as mockAnalyze } from '../vision/mockProvider.js';
import { analyzeWholeImage } from './imagePipeline.js';
import { detectFileType } from '../../utils/fileType.js';

const fx = (n) => fs.readFileSync(path.resolve(import.meta.dirname, '../../../test/fixtures', n));

/** A flowchart-like picture: 3 coloured boxes joined by arrows on a white background. */
function flowchartPng(w = 800, h = 400) {
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  const box = (x, y, color) => { g.fillStyle = color; g.fillRect(x, y, 160, 80); g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeRect(x, y, 160, 80); };
  box(60, 160, '#add8e6'); box(320, 160, '#90ee90'); box(580, 160, '#f0e68c');
  g.beginPath(); g.moveTo(220, 200); g.lineTo(320, 200); g.moveTo(480, 200); g.lineTo(580, 200); g.stroke();
  return c.toBuffer('image/png');
}

describe('image normalisation', () => {
  it('applies EXIF rotation (landscape stored, portrait shown)', async () => {
    const out = await normalizeImage(fx('exif6.jpg'));
    expect(out.width).toBe(200);
    expect(out.height).toBe(400);
    expect(out.mimeType).toBe('image/jpeg');
    expect(detectFileType(out.buffer)).toBe('jpeg');
  });

  it('flattens transparency onto white and keeps screenshots as PNG', async () => {
    const c = createCanvas(100, 60); // fully transparent
    const out = await normalizeImage(c.toBuffer('image/png'));
    expect(out.mimeType).toBe('image/png');
    const { loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(out.buffer);
    const cc = createCanvas(img.width, img.height); const g = cc.getContext('2d'); g.drawImage(img, 0, 0);
    const px = g.getImageData(5, 5, 1, 1).data;
    expect([px[0], px[1], px[2], px[3]]).toEqual([255, 255, 255, 255]);
  });

  it('downscales big images to the maximum side', async () => {
    const big = createCanvas(4200, 1000).toBuffer('image/png');
    const out = await normalizeImage(big);
    expect(out.width).toBe(MAX_SIDE);
    expect(out.height).toBe(Math.round((1000 * MAX_SIDE) / 4200));
  });

  it('rejects tiny images and absurd pixel counts before decoding', () => {
    const header = (w, h) => {
      const b = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(20)]);
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(h, 20);
      return b;
    };
    expect(() => validateImageHeader(header(10, 10))).toThrow(/too small/i);
    expect(() => validateImageHeader(header(20000, 20000))).toThrow(/too many pixels/i);
    expect(validateImageHeader(header(800, 600))).toMatchObject({ type: 'png', width: 800, height: 600 });
  });
});

describe('tiling', () => {
  it('uses one tile for normal images and overlapping tiles for very tall ones', () => {
    expect(planTiles(1200, 800)).toHaveLength(1);
    const tiles = planTiles(500, 2000);
    expect(tiles.length).toBeGreaterThan(1);
    expect(tiles.length).toBeLessThanOrEqual(5);
    expect(tiles[0].y).toBe(0);
    const last = tiles.at(-1);
    expect(last.y + last.h).toBeCloseTo(1, 5);
    for (let i = 1; i < tiles.length; i++) expect(tiles[i].y).toBeLessThan(tiles[i - 1].y + tiles[i - 1].h); // overlap
  });

  it('maps tile rects back and removes what the overlap saw twice', () => {
    const tile = { x: 0, y: 0.5, w: 1, h: 0.5 };
    expect(mapRectFromTile({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, tile)).toEqual({ x: 0.1, y: 0.6, w: 0.5, h: 0.2 });
    const merged = mergeTileResults([
      { textBlocks: [{ text: 'Same line', rect: { x: 0.1, y: 0.50, w: 0.5, h: 0.03 } }], regions: [] },
      { textBlocks: [{ text: 'same  line', rect: { x: 0.1, y: 0.505, w: 0.5, h: 0.03 } }, { text: 'Other', rect: { x: 0.1, y: 0.8, w: 0.5, h: 0.03 } }], regions: [] },
    ]);
    expect(merged.textBlocks.map((b) => b.text)).toEqual(['Same line', 'Other']);

    const fuzzy = mergeTileResults([
      { textBlocks: [], regions: [{ label: 'MUX', confidence: 'low', rect: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 } }] },
      { textBlocks: [], regions: [{ label: 'Multiplexer (MUX)', confidence: 'high', description: 'Selects branch or PC+4', rect: { x: 0.205, y: 0.202, w: 0.1, h: 0.1 } }] },
    ]);
    expect(fuzzy.regions).toHaveLength(1);
    expect(fuzzy.regions[0].label).toBe('Multiplexer (MUX)');
  });

  it('reads a tall image slice by slice and merges the result', async () => {
    const calls = [];
    const provider = {
      analyzeImage: async ({ tile }) => {
        calls.push(tile);
        return { textBlocks: [{ text: `slice ${tile.index}`, type: 'paragraph', rect: { x: 0.1, y: 0.4, w: 0.5, h: 0.1 } }], regions: [] };
      },
    };
    const tall = createCanvas(500, 2000); tall.getContext('2d').fillStyle = '#eee'; tall.getContext('2d').fillRect(0, 0, 500, 2000);
    const res = await analyzeWholeImage({ provider, buffer: tall.toBuffer('image/png'), mimeType: 'image/png', width: 500, height: 2000 });
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((t) => t.count === calls.length)).toBe(true);
    expect(res.textBlocks).toHaveLength(calls.length);
    const ys = res.textBlocks.map((b) => b.rect.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b)); // mapped into full-image coordinates, in order
  });
});

describe('demo vision reader', () => {
  it('finds the three flowchart boxes by pixel colour and numbers them left to right', async () => {
    const { textBlocks, regions } = await mockAnalyze({ imageBuffer: flowchartPng() });
    expect(regions).toHaveLength(3);
    expect(textBlocks).toEqual([]);
    expect(regions.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(regions[0].rect.x).toBeLessThan(regions[1].rect.x);
    expect(regions[0].rect.x).toBeCloseTo(60 / 800, 1);
  });

  it('falls back to a visible note when nothing is found', async () => {
    const blank = createCanvas(300, 200); blank.getContext('2d').fillStyle = '#fff'; blank.getContext('2d').fillRect(0, 0, 300, 200);
    const { textBlocks, regions } = await mockAnalyze({ imageBuffer: blank.toBuffer('image/png') });
    expect(regions).toEqual([]);
    expect(textBlocks).toHaveLength(1);
  });
});

describe('region quality helpers', () => {
  const r = (label, x, y, next = [], seq = 0) => ({ label, rect: { x, y, w: 0.1, h: 0.1 }, next, seq });

  it('derives step order from arrows when the model gave no numbers', () => {
    const regions = [r('Ship', 0.5, 0.5), r('Validate', 0.1, 0.1, ['Check']), r('Check', 0.3, 0.1, ['Pay']), r('Pay', 0.5, 0.1, ['Ship'])];
    assignFlowOrder(regions);
    expect(Object.fromEntries(regions.map((x) => [x.label, x.seq]))).toEqual({ Validate: 1, Check: 2, Pay: 3, Ship: 4 });
  });

  it('copes with cycles and unknown targets, and never overrides explicit numbers', () => {
    const cyc = [r('A', 0.1, 0.1, ['B']), r('B', 0.3, 0.1, ['A', 'Ghost'])];
    expect(() => assignFlowOrder(cyc)).not.toThrow();
    expect(cyc.map((x) => x.seq).sort()).toEqual([1, 2]);
    const explicit = [r('A', 0.1, 0.1, ['B'], 2), r('B', 0.3, 0.1, [], 1)];
    assignFlowOrder(explicit);
    expect(explicit.map((x) => x.seq)).toEqual([2, 1]);
  });

  it('flows through normalizeRegions (arrows -> chunk order)', () => {
    const out = normalizeRegions(
      [
        { label: 'End', box_2d: [500, 500, 600, 600], next: [] },
        { label: 'Start', box_2d: [100, 100, 200, 200], next: ['End'] },
      ],
      1
    );
    expect(out.map((x) => x.label)).toEqual(['Start', 'End']);
    expect(out.map((x) => x.chunkId)).toEqual(['r_1_0', 'r_1_1']);
  });

  it('moves a misplaced box onto its text, but leaves correct boxes alone', () => {
    const chunks = [{ type: 'paragraph', text: 'Check Stock', bbox: { x: 0.5, y: 0.5, w: 0.1, h: 0.02 } }, { type: 'paragraph', text: 'Pay', bbox: { x: 0.15, y: 0.15, w: 0.05, h: 0.02 } }];
    const out = snapRegionsToText([r('Check Stock', 0.1, 0.1), r('Pay', 0.1, 0.1)], chunks);
    expect(out[0].snapped).toBe(true);
    expect(out[0].rect.x + out[0].rect.w / 2).toBeCloseTo(0.55, 5);
    expect(out[0].rect.w).toBe(0.1); // same size
    expect(out[1].snapped).toBeUndefined(); // label already inside its box

    const partialSnap = snapRegionsToText([r('Register File', 0.05, 0.05)], [
      { type: 'paragraph', text: 'Figure 2: Register File Unit', bbox: { x: 0.6, y: 0.6, w: 0.15, h: 0.03 } },
    ]);
    expect(partialSnap[0].snapped).toBe(true);
    expect(partialSnap[0].rect.x + partialSnap[0].rect.w / 2).toBeCloseTo(0.675, 5);
  });

  it('never teleports diagram nodes onto body prose paragraphs or shifts diagram containers onto headings', () => {
    const pageChunks = [
      {
        type: 'paragraph',
        text: 'A trade generally involves a buyer, a seller, an instrument, a price, and an order. Orders are submitted through a broker or trading platform and executed on an exchange.',
        bbox: { x: 0.095, y: 0.219, w: 0.81, h: 0.058 },
      },
      {
        type: 'heading',
        text: 'Trading Process at a Glance',
        bbox: { x: 0.092, y: 0.681, w: 0.25, h: 0.013 },
      },
    ];
    const diagramNode = { label: 'Broker or trading platform', role: 'node', rect: { x: 0.51, y: 0.706, w: 0.12, h: 0.104 } };
    const diagramContainer = { label: 'Trading Process at a Glance', role: 'diagram', rect: { x: 0.085, y: 0.706, w: 0.83, h: 0.16 } };
    const out = snapRegionsToText([diagramNode, diagramContainer], pageChunks);
    expect(out[0].snapped).toBeUndefined();
    expect(out[0].rect.y).toBeCloseTo(0.706, 5);
    expect(out[1].snapped).toBeUndefined();
    expect(out[1].rect.y).toBeCloseTo(0.706, 5);
  });

  it('deduplicates nested same-label diagrams, expands them to cover connected feedback loops, and clips prose overlap', () => {
    const raw = [
      { id: 'd1', label: 'Trading Process at a Glance', role: 'diagram', figure: 'Trading Process at a Glance', box_2d: [590, 84, 812, 914] },
      { id: 'd2', label: 'Trading Process at a Glance', role: 'diagram', figure: 'Trading Process at a Glance', box_2d: [706, 84, 806, 914] },
      { id: 'n1', label: 'Identify opportunity', role: 'stage', figure: 'Trading Process at a Glance', seq: 1, box_2d: [706, 84, 810, 197], next: ['n6'] },
      { id: 'n6', label: 'Trade executed', role: 'stage', figure: 'Trading Process at a Glance', seq: 6, box_2d: [706, 808, 810, 912], next: ['n7'] },
      { id: 'n7', label: 'Monitor position', role: 'node', figure: 'Trading Process at a Glance', seq: 7, box_2d: [834, 287, 864, 716], next: ['n1'] },
    ];
    const norm = normalizeRegions(raw, 1);
    const diagrams = norm.filter((x) => x.role === 'diagram');
    expect(diagrams).toHaveLength(1);
    // Expanded to cover bottom feedback pill n7 (y up to 0.864)
    expect(diagrams[0].rect.y + diagrams[0].rect.h).toBeGreaterThanOrEqual(0.864);

    // Clip off upper prose overlap above the diagram nodes
    const textChunks = [
      {
        type: 'paragraph',
        text: 'Important: Trading involves the possibility of losing money. Leverage can magnify both gains and losses across markets.',
        bbox: { x: 0.095, y: 0.63, w: 0.81, h: 0.037 },
      },
      {
        type: 'heading',
        text: 'Trading Process at a Glance',
        bbox: { x: 0.092, y: 0.681, w: 0.25, h: 0.013 },
      },
    ];
    const clipped = clipContainersFromBodyText(norm, textChunks);
    const diag = clipped.find((x) => x.role === 'diagram');
    expect(diag.rect.y).toBeGreaterThanOrEqual(0.694);
    expect(diag.rect.y).toBeLessThanOrEqual(0.706);
  });
});

/* ---- whole pipeline with in-memory models ---- */
const store = { doc: null, chunks: [] };
vi.mock('../../models/Document.js', () => ({
  Document: {
    findById: async () => store.doc,
    updateOne: async (_f, update) => { Object.assign(store.doc, update); },
  },
}));
vi.mock('../../models/Chunk.js', async (importOriginal) => ({
  ...(await importOriginal()), // keep rectSchema etc. that other models import
  Chunk: { deleteMany: async () => { store.chunks = []; }, insertMany: async (arr) => { store.chunks.push(...arr); } },
}));

describe('runImagePipeline', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reai-img-'));
  beforeEach(() => { env.STORAGE_DIR = tmp; });

  it('turns an uploaded image into a ready one-page document with region chunks', async () => {
    const { runImagePipeline } = await import('./imagePipeline.js');
    const dir = path.join(tmp, 'doc1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original.png'), flowchartPng());
    store.doc = { _id: 'doc1', storageKey: 'doc1/original.png', status: 'uploaded' };
    store.chunks = [];

    await runImagePipeline('doc1');

    expect(store.doc.status).toBe('ready');
    expect(store.doc.pageCount).toBe(1);
    expect(store.doc.pages[0]).toMatchObject({ number: 1, width: 800, height: 400 });
    expect(store.doc.storageKey).toBe('doc1/image.png');
    expect(fs.existsSync(path.join(dir, 'image.png'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'original.png'))).toBe(false); // only the normalised copy is kept
    expect(store.doc.regionCount).toBe(3);
    expect(store.chunks.every((c) => c.type === 'image_region' && c.page === 1 && /^r_1_\d$/.test(c.chunkId))).toBe(true);
    expect(store.chunks.every((c) => c.bbox.x >= 0 && c.bbox.x + c.bbox.w <= 1.0001)).toBe(true);
  });

  it('fails clearly when the image is damaged', async () => {
    const { runImagePipeline } = await import('./imagePipeline.js');
    const dir = path.join(tmp, 'doc2');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original.png'), Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200, 7)]));
    store.doc = { _id: 'doc2', storageKey: 'doc2/original.png', status: 'uploaded' };
    await runImagePipeline('doc2');
    expect(store.doc.status).toBe('failed');
    expect(store.doc.errorCode).toBe('BAD_IMAGE');
  });
});

describe('mergeTileResults clipped text fragment deduplication', () => {
  it('merges same-row clipped tile text fragments into the full unclipped line regardless of tile order', () => {
    const fullLine = {
      text: 'BEQ is resolved in EX (predict-not-taken, 2-cycle penalty). Control signals are generated once in ID and flow along.',
      rect: { x: 0.291, y: 0.044, w: 0.421, h: 0.014 },
      confidence: 'high',
    };
    const clippedFrag = {
      text: 'erated once in ID and flow along.',
      rect: { x: 0.51, y: 0.044, w: 0.192, h: 0.014 },
      confidence: 'high',
    };

    const forward = mergeTileResults([
      { textBlocks: [fullLine], regions: [] },
      { textBlocks: [clippedFrag], regions: [] },
    ]);
    expect(forward.textBlocks).toHaveLength(1);
    expect(forward.textBlocks[0].text).toBe(fullLine.text);

    const reverse = mergeTileResults([
      { textBlocks: [clippedFrag], regions: [] },
      { textBlocks: [fullLine], regions: [] },
    ]);
    expect(reverse.textBlocks).toHaveLength(1);
    expect(reverse.textBlocks[0].text).toBe(fullLine.text);
  });

  it('prevents partial zoomed-crop regions from shrinking full Stage 1 nodes and merges overlapping sibling detections', () => {
    const fullNode = {
      label: 'Auth Service',
      role: 'node',
      description: 'Validates JWT and user session permissions',
      rect: { x: 0.1, y: 0.2, w: 0.2, h: 0.18 },
      confidence: 'high',
    };
    const partialCrop = {
      label: 'Auth',
      role: 'node',
      description: 'Icon header',
      rect: { x: 0.11, y: 0.21, w: 0.18, h: 0.08 },
      fromZoomedCrop: true,
      confidence: 'high',
    };

    const merged = mergeTileResults([
      { textBlocks: [], regions: [fullNode] },
      { textBlocks: [], regions: [partialCrop] },
    ]);
    expect(merged.regions).toHaveLength(1);
    expect(merged.regions[0].rect.h).toBeCloseTo(0.18, 4);

    // Cross-label overlapping sibling detections (IoU ~0.78) deduplicate cleanly in normalizeRegions
    const deduped = normalizeRegions(
      [
        { label: 'Auth Service', role: 'node', box_2d: [200, 100, 380, 300], confidence: 'high' },
        { label: 'Authentication Token Gateway Service', role: 'node', box_2d: [205, 108, 375, 295], confidence: 'high' },
      ],
      1
    );
    expect(deduped).toHaveLength(1);
  });

  it('deduplicates clipped container halves and header labels when container titles differ slightly across crops', async () => {
    const { mergeStageWithCrops } = await import('./imageTiles.js');
    const stage1 = {
      textBlocks: [],
      regions: [
        { id: 'c1', label: 'RAG Pipeline', role: 'container', rect: { x: 0.221, y: 0.466, w: 0.558, h: 0.209 }, confidence: 'high' },
      ],
    };
    const crops = [
      {
        textBlocks: [],
        regions: [
          { id: 'c1', label: 'RAG Pipeline Container', role: 'container', rect: { x: 0.222, y: 0.468, w: 0.318, h: 0.071 }, clippedFromEdge: true },
          { id: 'c2', label: 'RAG Pipeline Container', role: 'container', rect: { x: 0.223, y: 0.489, w: 0.318, h: 0.184 }, clippedFromEdge: true },
          { id: 'l1', label: 'RAG Pipeline', role: 'label', rect: { x: 0.435, y: 0.467, w: 0.130, h: 0.046 } },
        ],
      },
    ];

    const merged = mergeStageWithCrops(stage1, crops);
    // Namespacing ensures c1 from stage1 and c1 from crop never collide!
    const norm = normalizeRegions(merged.regions, 1);
    expect(norm.filter((r) => r.role === 'container')).toHaveLength(1);
    expect(norm.find((r) => r.role === 'container').rect.w).toBeCloseTo(0.558, 3);
    expect(norm.filter((r) => r.role === 'label')).toHaveLength(0);
  });
});
