import { describe, it, expect } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { refineItems, erode, components, shapeTypeToPolygon } from './refine.js';
import { iou } from './regions.js';

/* ---------- deterministic synthetic diagrams with exact ground truth ---------- */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FILLS = ['#add8e6', '#90ee90', '#f0e68c', '#ffb6c1', '#e6e6fa', '#ffd8a8'];

function makeDiagram(seed, { dark = false, outlineOnly = false } = {}) {
  const r = rng(seed);
  const W = 1000, H = 700;
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = dark ? '#1e293b' : '#ffffff';
  g.fillRect(0, 0, W, H);
  const fg = dark ? '#e2e8f0' : '#111111';

  const nodes = [];
  const cols = 4, rows = 3;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (r() < 0.2) continue;
      const w = 130 + Math.floor(r() * 60);
      const h = 55 + Math.floor(r() * 35);
      const x = 40 + col * 240 + Math.floor(r() * 30);
      const y = 40 + row * 210 + Math.floor(r() * 30);
      nodes.push({ x, y, w, h, col, row });
    }
  }
  g.lineWidth = 3;
  // arrows between horizontal neighbours
  for (const a of nodes) {
    const b = nodes.find((n) => n.row === a.row && n.col === a.col + 1);
    if (!b) continue;
    g.strokeStyle = fg;
    g.beginPath();
    g.moveTo(a.x + a.w, a.y + a.h / 2);
    g.lineTo(b.x, b.y + b.h / 2);
    g.stroke();
  }
  const truthNodes = [];
  nodes.forEach((n, i) => {
    g.fillStyle = outlineOnly ? (dark ? '#1e293b' : '#ffffff') : dark ? '#334155' : FILLS[i % FILLS.length];
    g.fillRect(n.x, n.y, n.w, n.h);
    g.strokeStyle = fg;
    g.strokeRect(n.x, n.y, n.w, n.h);
    g.fillStyle = fg;
    g.font = '18px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(`Step ${i + 1}`, n.x + n.w / 2, n.y + n.h / 2);
    truthNodes.push({ x: n.x - 1.5, y: n.y - 1.5, w: n.w + 3, h: n.h + 3 });
  });

  // free text (not inside a shape)
  const truthText = [];
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.font = '20px sans-serif';
  for (let i = 0; i < 4; i++) {
    const text = ['Order flow', 'Payment queue', 'Warehouse', 'Customer'][i];
    const tx = 60 + i * 230;
    const ty = 150 + (i % 2) * 210 + 14;
    const m = g.measureText(text);
    g.fillStyle = fg;
    g.fillText(text, tx, ty);
    const t = { x: tx - m.actualBoundingBoxLeft, y: ty - m.actualBoundingBoxAscent, w: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent };
    // keep only free text that does not collide with a node box
    if (!truthNodes.some((n) => iou(n, t) > 0 || (t.x < n.x + n.w && t.x + t.w > n.x && t.y < n.y + n.h && t.y + t.h > n.y))) truthText.push(t);
  }
  return { buffer: c.toBuffer('image/png'), W, H, truthNodes, truthText };
}

const norm = (t, W, H) => ({ x: t.x / W, y: t.y / H, w: t.w / W, h: t.h / H });
const unnorm = (t, W, H) => ({ x: t.x * W, y: t.y * H, w: t.w * W, h: t.h * H });

/** Edges moved by up to ±p of the box size, resampled until it still overlaps the truth a bit. */
function perturb(t, p, r) {
  for (let k = 0; k < 50; k++) {
    const j = () => (r() * 2 - 1) * p;
    const x0 = t.x + j() * t.w, x1 = t.x + t.w + j() * t.w, y0 = t.y + j() * t.h, y1 = t.y + t.h + j() * t.h;
    const m = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    if (m.w > 4 && m.h > 4 && iou(m, t) > 0.4) return m;
  }
  return t;
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function evaluate(seeds, opts, p) {
  const before = [], after = [];
  for (const seed of seeds) {
    const d = makeDiagram(seed, opts);
    const r = rng(seed * 7 + 1);
    const items = [
      ...d.truthNodes.map((t) => ({ truth: t, role: 'node' })),
      ...d.truthText.map((t) => ({ truth: t, role: 'label' })),
    ].map((it) => ({ ...it, model: perturb(it.truth, p, r) }));
    const refined = await refineItems(d.buffer, items.map((it) => ({ role: it.role, rect: norm(it.model, d.W, d.H) })));
    items.forEach((it, i) => {
      before.push(iou(it.model, it.truth));
      after.push(iou(unnorm(refined[i].rect, d.W, d.H), it.truth));
    });
  }
  return { before, after };
}

describe('box refinement against ground truth', () => {
  const seeds = [1, 2, 3, 4, 5, 6];

  it('filled boxes on white: loose/shifted model boxes snap onto the real shapes', async () => {
    const { before, after } = await evaluate(seeds, {}, 0.15);
    expect(median(after)).toBeGreaterThan(0.9);
    expect(median(after)).toBeGreaterThan(median(before) + 0.1);
    expect(after.filter((v) => v >= 0.85).length / after.length).toBeGreaterThan(0.85);
  });

  it('outline-only boxes (white interior) work too', async () => {
    const { before, after } = await evaluate(seeds, { outlineOnly: true }, 0.15);
    expect(median(after)).toBeGreaterThan(0.9);
    expect(median(after)).toBeGreaterThan(median(before));
  });

  it('dark theme diagrams work too', async () => {
    const { after } = await evaluate(seeds, { dark: true }, 0.15);
    expect(median(after)).toBeGreaterThan(0.88);
  });

  it('bigger model errors (up to 25%) are still improved', async () => {
    const { before, after } = await evaluate(seeds, {}, 0.25);
    expect(median(after)).toBeGreaterThan(median(before) + 0.1);
  });

  it('does no harm: an already-correct box stays correct', async () => {
    const { after } = await evaluate(seeds, {}, 0);
    expect(after.filter((v) => v >= 0.9).length / after.length).toBeGreaterThan(0.95);
    expect(Math.min(...after)).toBeGreaterThan(0.75);
  });

  it('keeps the model box when there is nothing there to snap to', async () => {
    const c = createCanvas(400, 300);
    c.getContext('2d').fillStyle = '#fff';
    c.getContext('2d').fillRect(0, 0, 400, 300);
    const rect = { x: 0.3, y: 0.3, w: 0.3, h: 0.2 };
    const [out] = await refineItems(c.toBuffer('image/png'), [{ role: 'node', rect }]);
    expect(out.rect).toEqual(rect);
    expect(out.refined).toBeUndefined();
  });

  it('never refines arrows (edges)', async () => {
    const d = makeDiagram(1);
    const rect = { x: 0.2, y: 0.1, w: 0.1, h: 0.02 };
    const [out] = await refineItems(d.buffer, [{ role: 'edge', rect }]);
    expect(out.rect).toEqual(rect);
  });

  it('refines unit and stage roles as shapes and orients control_signal arrows toward arrowhead', async () => {
    const c = createCanvas(400, 200);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 400, 200);
    // stage box
    g.fillStyle = '#e0f2fe';
    g.fillRect(40, 40, 120, 80);
    g.strokeStyle = '#000';
    g.lineWidth = 2;
    g.strokeRect(40, 40, 120, 80);
    // left-pointing arrow (arrowhead at x=200, tail at x=340)
    g.beginPath();
    g.moveTo(200, 100);
    g.lineTo(340, 100);
    g.stroke();
    g.fillStyle = '#000';
    g.beginPath();
    g.moveTo(200, 100);
    g.lineTo(222, 88);
    g.lineTo(222, 112);
    g.closePath();
    g.fill();

    const [stageOut, arrowOut] = await refineItems(c.toBuffer('image/png'), [
      { role: 'stage', rect: { x: 0.08, y: 0.15, w: 0.36, h: 0.5 } },
      { role: 'control_signal', rect: { x: 0.48, y: 0.4, w: 0.4, h: 0.18 } },
    ]);
    expect(stageOut.refined).toBe('shape');
    expect(arrowOut.refined).toBe('edge');
    expect(arrowOut.polygon.length).toBeGreaterThanOrEqual(2);
    // Head end (x ~ 200/400 = 0.5) should be the last point in polyline
    expect(arrowOut.polygon.at(-1).x).toBeLessThan(arrowOut.polygon[0].x);
  });

  it('traces full polygon contours for diamonds, pastel cards inside swimlanes, and dashed containers', async () => {
    const c = createCanvas(800, 500);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 800, 500);

    // Gray swimlane containing a pastel-blue card (#eff6ff) without dark border
    g.fillStyle = '#f1f5f9';
    g.fillRect(30, 30, 340, 220);
    g.fillStyle = '#eff6ff';
    g.fillRect(60, 70, 180, 90);
    g.fillStyle = '#0f172a';
    g.font = '16px sans-serif';
    g.fillText('Auth Step', 110, 120);

    // Decision diamond (centered at 560, 150)
    g.fillStyle = '#fef3c7';
    g.strokeStyle = '#1e293b';
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(560, 70);
    g.lineTo(660, 150);
    g.lineTo(560, 230);
    g.lineTo(460, 150);
    g.closePath();
    g.fill();
    g.stroke();

    // Dashed stage container
    g.save();
    g.setLineDash([8, 6]);
    g.strokeStyle = '#334155';
    g.lineWidth = 2;
    g.strokeRect(420, 280, 320, 170);
    g.restore();

    const [pastel, diamond, dashed] = await refineItems(c.toBuffer('image/png'), [
      { role: 'node', shapeType: 'rect', rect: { x: 0.06, y: 0.12, w: 0.25, h: 0.21 } },
      { role: 'node', shapeType: 'diamond', rect: { x: 0.56, y: 0.12, w: 0.27, h: 0.35 } },
      { role: 'stage', shapeType: 'rect', rect: { x: 0.51, y: 0.54, w: 0.43, h: 0.38 } },
    ]);

    // Pastel card should snap onto card bounds, NOT collapse onto the small "Auth Step" text
    expect(pastel.rect.w).toBeGreaterThan(150 / 800);
    expect(pastel.rect.h).toBeGreaterThan(70 / 500);

    // Diamond must produce a real 4+ point polygon spanning full diamond bounds (not a corner micro-triangle!)
    expect(diamond.refined).toBe('shape');
    expect(diamond.pathType).toBe('polygon');
    expect(diamond.polygon.length).toBeGreaterThanOrEqual(4);
    const dMinX = Math.min(...diamond.polygon.map((p) => p.x));
    const dMaxX = Math.max(...diamond.polygon.map((p) => p.x));
    const dMinY = Math.min(...diamond.polygon.map((p) => p.y));
    const dMaxY = Math.max(...diamond.polygon.map((p) => p.y));
    expect(dMaxX - dMinX).toBeGreaterThan(170 / 800);
    expect(dMaxY - dMinY).toBeGreaterThan(135 / 500);

    // Dashed frame must seal and trace a valid polygon
    expect(dashed.refined).toBe('shape');
    expect(dashed.pathType).toBe('polygon');
    expect(dashed.polygon.length).toBeGreaterThanOrEqual(4);
  });

  it('extracts multi-point geodesic polyline along an L-shaped orthogonal workflow arrow', async () => {
    const c = createCanvas(500, 400);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 500, 400);
    g.strokeStyle = '#111111';
    g.lineWidth = 3;
    // L-shaped elbow: (80, 80) -> (380, 80) -> (380, 320) with arrowhead at (380, 320)
    g.beginPath();
    g.moveTo(80, 80);
    g.lineTo(380, 80);
    g.lineTo(380, 320);
    g.stroke();
    g.fillStyle = '#111111';
    g.beginPath();
    g.moveTo(380, 320);
    g.lineTo(368, 296);
    g.lineTo(392, 296);
    g.closePath();
    g.fill();

    const [arrow] = await refineItems(c.toBuffer('image/png'), [
      { role: 'edge', shapeType: 'arrow', rect: { x: 70 / 500, y: 70 / 400, w: 330 / 500, h: 260 / 400 } },
    ]);
    expect(arrow.refined).toBe('edge');
    expect(arrow.pathType).toBe('polyline');
    expect(arrow.polygon.length).toBeGreaterThanOrEqual(3);
    // Must pass near the top-right elbow corner (380/500 = 0.76, 80/400 = 0.2)
    expect(arrow.polygon.some((p) => Math.hypot(p.x - 0.76, p.y - 0.2) < 0.06)).toBe(true);
    // Arrowhead at bottom (y ~ 0.8) must be the final point
    expect(arrow.polygon.at(-1).y).toBeGreaterThan(0.7);
  });

  it('falls back to geometric polygons for non-rect shapeType when pixels provide no contour', async () => {
    const c = createCanvas(400, 300);
    c.getContext('2d').fillStyle = '#fff';
    c.getContext('2d').fillRect(0, 0, 400, 300);
    const [out] = await refineItems(c.toBuffer('image/png'), [
      { role: 'node', shapeType: 'diamond', rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } },
    ]);
    expect(out.pathType).toBe('polygon');
    expect(out.polygon).toHaveLength(4);
    expect(shapeTypeToPolygon({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, 'oval')).toHaveLength(16);
  });
});

describe('morphology helpers', () => {
  it('erosion removes thin lines but keeps solid blocks', () => {
    const w = 40, h = 20;
    const m = new Uint8Array(w * h);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) m[y * w + x] = 1; // 10x10 block
    for (let x = 15; x < 35; x++) m[10 * w + x] = 1; // 1px line attached to it
    const comps = components(erode(m, w, h, 2), w, h);
    expect(comps).toHaveLength(1);
    expect(comps[0].maxX).toBeLessThan(15);
  });
});
