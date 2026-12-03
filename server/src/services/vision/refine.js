/**
 * Box refinement ("ink snapping").
 *
 * A vision model finds WHAT is in an image and roughly WHERE. Its boxes are typically a few percent off
 * (too loose, too tight, shifted). This module looks at the real pixels around each box and moves the box
 * onto the shape or text that is actually there. It is deterministic, free (no API call) and conservative:
 * a correction is only accepted when it clearly belongs to the same object, otherwise the model's box is kept.
 *
 *  shape mode - boxes, cards, containers: solid = ink + enclosed holes, thin lines (arrows) are eroded away
 *               so touching boxes separate, then the blob that best matches the model's box wins.
 *  text mode  - words, labels, paragraphs: union of the ink components whose centre is inside the box.
 */

import { loadImage, createCanvas } from '@napi-rs/canvas';
import { iou } from './regions.js';

const DIFF_THRESHOLD = 36; // how different from the background a pixel must be to count as ink
const SOFT_DIFF_THRESHOLD = 14; // secondary pass for pastel/low-contrast workflow cards
const MIN_IOU = 0.3; // the corrected box must still clearly be "the same object"
const AREA_RATIO = [0.35, 3.2]; // ...and of a similar size

/* ------------------------------------------------------------------ pixels */

/** Sample most common (quantised) colour on the outer ring of a rectangle inside the window. */
function sampleRingBackground(data, w, h, rx0 = 0, ry0 = 0, rx1 = w - 1, ry1 = h - 1) {
  const counts = new Map();
  const sum = new Map();
  const add = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    if (data[i + 3] <= 40) return;
    const key = (data[i] >> 5) * 64 + (data[i + 1] >> 5) * 8 + (data[i + 2] >> 5);
    counts.set(key, (counts.get(key) || 0) + 1);
    const s = sum.get(key) || [0, 0, 0];
    s[0] += data[i]; s[1] += data[i + 1]; s[2] += data[i + 2];
    sum.set(key, s);
  };
  const x0 = Math.max(0, Math.floor(rx0));
  const y0 = Math.max(0, Math.floor(ry0));
  const x1 = Math.min(w - 1, Math.ceil(rx1));
  const y1 = Math.min(h - 1, Math.ceil(ry1));
  for (let x = x0; x <= x1; x++) {
    add(x, y0); add(x, y1);
    if (y1 - y0 > 2) { add(x, y0 + 1); add(x, y1 - 1); }
  }
  for (let y = y0; y <= y1; y++) {
    add(x0, y); add(x1, y);
    if (x1 - x0 > 2) { add(x0 + 1, y); add(x1 - 1, y); }
  }
  let best = null;
  for (const [k, c] of counts) if (!best || c > best.c) best = { k, c };
  if (!best) return [255, 255, 255];
  const s = sum.get(best.k);
  return [s[0] / best.c, s[1] / best.c, s[2] / best.c];
}

/** Most common (quantised) colour on the outer ring of the window = the local background. */
function estimateBackground(data, w, h) {
  return sampleRingBackground(data, w, h, 0, 0, w - 1, h - 1);
}

function inkMask(data, w, h, bg, threshold = DIFF_THRESHOLD) {
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d = Math.max(Math.abs(data[i * 4] - bg[0]), Math.abs(data[i * 4 + 1] - bg[1]), Math.abs(data[i * 4 + 2] - bg[2]));
    m[i] = d > threshold && data[i * 4 + 3] > 40 ? 1 : 0;
  }
  return m;
}

/** Pixels reachable from the window edge through background are "outside"; everything else is solid. */
function solidFromMask(mask, w, h, extraSeeds = null) {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (!mask[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; }
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  if (extraSeeds) {
    for (const [sx, sy] of extraSeeds) push(sx, sy);
  }
  while (sp) {
    const i = stack[--sp];
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = outside[i] ? 0 : 1;
  return solid;
}

/** Square-structuring-element dilation with Chebyshev radius r, in O(n) via prefix sums. */
function dilate(mask, w, h, r) {
  if (r <= 0) return mask.slice();
  const W = w + 1;
  const ps = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      ps[(y + 1) * W + (x + 1)] = ps[y * W + (x + 1)] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = ps[y1 * W + x1] - ps[y0 * W + x1] - ps[y1 * W + x0] + ps[y0 * W + x0];
      if (s > 0) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Square-structuring-element erosion with Chebyshev radius r, in O(n) via prefix sums. */
export function erode(mask, w, h, r) {
  if (r <= 0) return mask.slice();
  const W = w + 1;
  const ps = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      ps[(y + 1) * W + (x + 1)] = ps[y * W + (x + 1)] + row;
    }
  }
  const out = new Uint8Array(w * h);
  const size = (2 * r + 1) * (2 * r + 1);
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      const x0 = x - r, y0 = y - r, x1 = x + r + 1, y1 = y + r + 1;
      const s = ps[y1 * W + x1] - ps[y0 * W + x1] - ps[y1 * W + x0] + ps[y0 * W + x0];
      if (s === size) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Connected components with pixel label map -> { list, labels }. */
export function labelComponents(mask, w, h, eight = false) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const list = [];
  let nextId = 1;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || labels[s]) continue;
    const id = nextId++;
    let sp = 0;
    stack[sp++] = s;
    labels[s] = id;
    let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
    while (sp) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i - x) / w;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!eight && dx !== 0 && dy !== 0)) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (mask[q] && !labels[q]) { labels[q] = id; stack[sp++] = q; }
        }
      }
    }
    list.push({ id, minX, minY, maxX, maxY, count });
  }
  return { list, labels };
}

/** Connected components -> bounding boxes. */
export function components(mask, w, h, eight = false) {
  return labelComponents(mask, w, h, eight).list;
}

/* ------------------------------------------------------------------ candidates (all in window pixels) */

const toRect = (c) => ({ x: c.minX, y: c.minY, w: c.maxX - c.minX + 1, h: c.maxY - c.minY + 1 });
const areaOf = (r) => r.w * r.h;
const plausible = (cand, model) => {
  const ratio = areaOf(cand) / areaOf(model);
  return ratio >= AREA_RATIO[0] && ratio <= AREA_RATIO[1] && iou(cand, model) >= MIN_IOU;
};

/* ------------------------------------------------------------------ contour tracing */

/**
 * Moore boundary tracing: walk the outer edge of a connected component and return
 * boundary pixels as [{x, y}, ...].
 */
function traceBoundary(mask, w, h, component) {
  const { minX, minY, maxX, maxY } = component;
  const fg = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];

  let sx = -1, sy = -1;
  outer: for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (fg(x, y)) { sx = x; sy = y; break outer; }
    }
  }
  if (sx < 0) return [];

  const dx = [-1, -1, 0, 1, 1, 1, 0, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];

  const boundary = [{ x: sx, y: sy }];
  let cx = sx, cy = sy;
  let dir = 0;
  const maxSteps = (maxX - minX + maxY - minY + 4) * 6;
  let steps = 0;

  do {
    let found = false;
    for (let i = 0; i < 8; i++) {
      const d = (dir + i) % 8;
      const nx = cx + dx[d];
      const ny = cy + dy[d];
      if (fg(nx, ny)) {
        cx = nx;
        cy = ny;
        boundary.push({ x: cx, y: cy });
        dir = (d + 5) % 8;
        found = true;
        break;
      }
    }
    if (!found) break;
    steps++;
  } while ((cx !== sx || cy !== sy) && steps < maxSteps);

  return boundary;
}

/** Douglas-Peucker polyline simplification. */
function simplifyPolygon(points, epsilon) {
  if (points.length <= 3) return points;

  let maxDist = 0;
  let maxIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  const ddx = last.x - first.x;
  const ddy = last.y - first.y;
  const lenSq = ddx * ddx + ddy * ddy;

  for (let i = 1; i < points.length - 1; i++) {
    let dist;
    if (lenSq === 0) {
      dist = Math.hypot(points[i].x - first.x, points[i].y - first.y);
    } else {
      const t = Math.max(0, Math.min(1, ((points[i].x - first.x) * ddx + (points[i].y - first.y) * ddy) / lenSq));
      dist = Math.hypot(points[i].x - (first.x + t * ddx), points[i].y - (first.y + t * ddy));
    }
    if (dist > maxDist) { maxDist = dist; maxIdx = i; }
  }

  if (maxDist > epsilon) {
    const left = simplifyPolygon(points.slice(0, maxIdx + 1), epsilon);
    const right = simplifyPolygon(points.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function polygonArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function polygonBounds(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/**
 * Extract a simplified contour polygon from a connected component on the mask.
 * Returns normalized [{x, y}] points (0-1 relative to the full image), or [].
 */
export function extractContour(mask, w, h, component, wx0, wy0, imgW, imgH, { maxPoints = 24, minPoints = 3 } = {}) {
  const boundary = traceBoundary(mask, w, h, component);
  if (boundary.length < minPoints) return [];

  // For closed loops where first === last, drop duplicate tail before simplifying around perimeter.
  const open = boundary.length > 3 && boundary[0].x === boundary.at(-1).x && boundary[0].y === boundary.at(-1).y
    ? boundary.slice(0, -1)
    : boundary;
  if (open.length < minPoints) return [];

  // Rotate so the furthest point from index 0 sits in the middle, preserving the true corner span.
  let farIdx = 0, farDist = -1;
  for (let i = 1; i < open.length; i++) {
    const d = (open[i].x - open[0].x) ** 2 + (open[i].y - open[0].y) ** 2;
    if (d > farDist) { farDist = d; farIdx = i; }
  }
  const closedRing = [...open, open[0]];

  let epsilon = Math.max(1, Math.min(component.maxX - component.minX, component.maxY - component.minY) * 0.02);
  let simplified;
  let attempts = 0;
  do {
    const firstHalf = simplifyPolygon(closedRing.slice(0, farIdx + 1), epsilon);
    const secondHalf = simplifyPolygon(closedRing.slice(farIdx), epsilon);
    simplified = [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
    epsilon *= 1.5;
    attempts++;
  } while (simplified.length > maxPoints && attempts < 10);

  if (simplified.length < minPoints) return [];

  const norm = simplified.map((p) => ({
    x: Math.max(0, Math.min(1, (wx0 + p.x) / imgW)),
    y: Math.max(0, Math.min(1, (wy0 + p.y) / imgH)),
  }));

  const compRect = {
    x: (wx0 + component.minX) / imgW,
    y: (wy0 + component.minY) / imgH,
    w: (component.maxX - component.minX + 1) / imgW,
    h: (component.maxY - component.minY + 1) / imgH,
  };
  const polyRect = polygonBounds(norm);
  if (iou(polyRect, compRect) < 0.65) return [];
  const rectArea = compRect.w * compRect.h;
  if (rectArea > 0 && polygonArea(norm) < rectArea * 0.28) return [];
  return norm;
}

/** Synthesize a clean geometric polygon fallback when shapeType implies a non-rectangular shape. */
export function shapeTypeToPolygon(rect, shapeType) {
  const st = String(shapeType || '').toLowerCase().trim();
  if (!rect || !st || st === 'rect' || st === 'rectangle' || st === 'arrow' || st === 'irregular') return [];
  const { x, y, w, h } = rect;
  const cx = x + w / 2;
  const cy = y + h / 2;

  if (st === 'diamond') {
    return [
      { x: cx, y },
      { x: x + w, y: cy },
      { x: cx, y: y + h },
      { x, y: cy },
    ];
  }
  if (st === 'circle' || st === 'oval' || st === 'ellipse' || st === 'pill') {
    const pts = [];
    const n = 16;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      pts.push({ x: cx + (w / 2) * Math.cos(a), y: cy + (h / 2) * Math.sin(a) });
    }
    return pts;
  }
  if (st === 'hexagon') {
    const dx = Math.min(w * 0.2, h * 0.45);
    return [
      { x: x + dx, y },
      { x: x + w - dx, y },
      { x: x + w, y: cy },
      { x: x + w - dx, y: y + h },
      { x: x + dx, y: y + h },
      { x, y: cy },
    ];
  }
  if (st === 'parallelogram') {
    const dx = Math.min(w * 0.16, h * 0.4);
    return [
      { x: x + dx, y },
      { x: x + w, y },
      { x: x + w - dx, y: y + h },
      { x, y: y + h },
    ];
  }
  if (st === 'trapezoid') {
    const dx = w * 0.15;
    return [
      { x: x + dx, y },
      { x: x + w - dx, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
  }
  if (st === 'triangle') {
    return w >= h * 1.15
      ? [{ x, y }, { x: x + w, y: cy }, { x, y: y + h }]
      : [{ x: cx, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }
  return [];
}

/**
 * Extract a simplified polyline spine along connected ink pixels in a window (for curved/orthogonal arrows).
 * Uses two-pass geodesic BFS over the dominant ink component so L/U/S-shaped arrows follow bends cleanly.
 */
function extractEdgePolyline(mask, w, h, wx0, wy0, imgW, imgH, localBox = null) {
  // Bridge 1px anti-aliasing gaps for path connectivity while scoring against original mask pixels.
  const closed = dilate(mask, w, h, 1);
  const { list, labels } = labelComponents(closed, w, h, true);
  if (!list.length) return [];

  // Pick the ink component that best matches the model edge box (not stray border fragments).
  let bestComp = null;
  let bestScore = -1;
  for (const c of list) {
    if (c.count < 4) continue;
    const r = toRect(c);
    const overlap = localBox ? iou(r, localBox) : 0;
    const span = Math.hypot(r.w, r.h);
    const score = overlap * 10 + Math.min(1, span / Math.max(w, h));
    if (score > bestScore) { bestScore = score; bestComp = c; }
  }
  if (!bestComp) return [];

  const total = w * h;
  const dist = new Int32Array(total);
  const parent = new Int32Array(total);
  const queue = new Int32Array(total);
  const targetId = bestComp.id;

  let seed = -1;
  for (let y = bestComp.minY; y <= bestComp.maxY && seed < 0; y++) {
    for (let x = bestComp.minX; x <= bestComp.maxX; x++) {
      const idx = y * w + x;
      if (labels[idx] === targetId && mask[idx]) { seed = idx; break; }
    }
  }
  if (seed < 0) return [];

  const bfs = (startIdx, keepParent) => {
    dist.fill(-1);
    if (keepParent) parent.fill(-1);
    let head = 0, tail = 0;
    dist[startIdx] = 0;
    queue[tail++] = startIdx;
    let farIdx = startIdx;
    while (head < tail) {
      const cur = queue[head++];
      if (mask[cur] && dist[cur] >= dist[farIdx]) farIdx = cur;
      const cx = cur % w;
      const cy = (cur - cx) / w;
      const nextD = dist[cur] + 1;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const nq = ny * w + nx;
          if (labels[nq] === targetId && dist[nq] === -1) {
            dist[nq] = nextD;
            if (keepParent) parent[nq] = cur;
            queue[tail++] = nq;
          }
        }
      }
    }
    return farIdx;
  };

  const endA = bfs(seed, false);
  const endB = bfs(endA, true);
  if (endA === endB) return [];

  const rawPath = [];
  for (let cur = endB; cur !== -1; cur = parent[cur]) {
    if (mask[cur] || cur === endA || cur === endB) {
      rawPath.push({ x: cur % w, y: (cur - (cur % w)) / w });
    }
  }
  rawPath.reverse();
  if (rawPath.length < 2) return [];

  const spanPx = Math.hypot(rawPath.at(-1).x - rawPath[0].x, rawPath.at(-1).y - rawPath[0].y);
  const epsilon = Math.max(2, Math.min(6, Math.max(w, h) * 0.025));
  let simplified = simplifyPolygon(rawPath, epsilon);
  if (simplified.length > 16) simplified = simplifyPolygon(rawPath, epsilon * 2);
  if (simplified.length < 2) simplified = [rawPath[0], rawPath.at(-1)];

  // Orient polyline toward whichever tip has more arrowhead ink mass (3%-18% along the path).
  const p0 = simplified[0];
  const p1 = simplified.at(-1);
  const rProbe = Math.max(6, Math.min(20, Math.round(Math.max(spanPx, rawPath.length) * 0.16)));
  const countTipMass = (tip) => {
    let c = 0;
    const x0 = Math.max(0, tip.x - rProbe), x1 = Math.min(w - 1, tip.x + rProbe);
    const y0 = Math.max(0, tip.y - rProbe), y1 = Math.min(h - 1, tip.y + rProbe);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (mask[y * w + x] && Math.hypot(x - tip.x, y - tip.y) <= rProbe) c++;
      }
    }
    return c;
  };
  if (countTipMass(p0) > countTipMass(p1) * 1.25) simplified.reverse();

  return simplified.map((p) => ({
    x: Math.max(0, Math.min(1, (wx0 + p.x) / imgW)),
    y: Math.max(0, Math.min(1, (wy0 + p.y) / imgH)),
  }));
}

/** Rebuild the single shape's exterior mask in `solid` from its separated `eroded` seed component. */
function buildShapeMask(erodedLabels, comp, solid, w, h, r) {
  const seed = new Uint8Array(w * h);
  for (let y = comp.minY; y <= comp.maxY; y++) {
    for (let x = comp.minX; x <= comp.maxX; x++) {
      const idx = y * w + x;
      if (erodedLabels[idx] === comp.id) seed[idx] = 1;
    }
  }
  const expanded = dilate(seed, w, h, r);
  const out = new Uint8Array(w * h);
  let minX = w, minY = h, maxX = -1, maxY = -1, count = 0;
  for (let i = 0; i < w * h; i++) {
    if (expanded[i] && solid[i]) {
      out[i] = 1;
      count++;
      const x = i % w, y = (i - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (count < 4) return null;
  return { mask: out, component: { minX, minY, maxX, maxY, count } };
}

function findShapeInSolid(solid, w, h, model) {
  const r = Math.max(2, Math.min(6, Math.round(Math.min(model.w, model.h) * 0.04)));
  const eroded = erode(solid, w, h, r);
  const { list: erodedComps, labels: erodedLabels } = labelComponents(eroded, w, h);
  const { list: solidComps, labels: solidLabels } = labelComponents(solid, w, h);

  let best = null;
  for (const c of erodedComps) {
    const rect = toRect({ minX: Math.max(0, c.minX - r), minY: Math.max(0, c.minY - r), maxX: Math.min(w - 1, c.maxX + r), maxY: Math.min(h - 1, c.maxY + r) });
    if (!plausible(rect, model)) continue;
    const score = iou(rect, model);
    if (!best || score > best.score) {
      // If `solid` contains an isolated matching component, trace it directly to preserve sharp diamond/triangle tips.
      const seedIdx = (() => {
        for (let y = c.minY; y <= c.maxY; y++) {
          for (let x = c.minX; x <= c.maxX; x++) {
            const idx = y * w + x;
            if (erodedLabels[idx] === c.id) return idx;
          }
        }
        return -1;
      })();
      const solidId = seedIdx >= 0 ? solidLabels[seedIdx] : 0;
      const solidComp = solidId ? solidComps.find((sc) => sc.id === solidId) : null;
      if (solidComp && iou(toRect(solidComp), rect) >= 0.85 && plausible(toRect(solidComp), model)) {
        const isolated = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) if (solidLabels[i] === solidId) isolated[i] = 1;
        best = { rect: toRect(solidComp), score: iou(toRect(solidComp), model), kind: 'shape', component: solidComp, shapeMask: isolated };
      } else {
        const rebuilt = buildShapeMask(erodedLabels, c, solid, w, h, r);
        best = {
          rect: rebuilt ? toRect(rebuilt.component) : rect,
          score,
          kind: 'shape',
          component: rebuilt?.component || null,
          shapeMask: rebuilt?.mask || null,
        };
      }
    }
  }
  if (best) return best;

  // Fallback for thin-bordered frames that erosion wiped out.
  for (const c of solidComps) {
    const rect = toRect(c);
    const ratio = areaOf(rect) / areaOf(model);
    const score = iou(rect, model);
    if (score >= 0.65 && ratio >= 0.6 && ratio <= 1.5 && (!best || score > best.score)) {
      const isolated = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) if (solidLabels[i] === c.id) isolated[i] = 1;
      best = { rect, score, kind: 'shape', component: c, shapeMask: isolated };
    }
  }
  return best;
}

function findShapeInMask(mask, w, h, model, extraSeeds = null) {
  const solid = solidFromMask(mask, w, h, extraSeeds);
  return findShapeInSolid(solid, w, h, model);
}

function shapeCandidate(mask, w, h, model) {
  const direct = findShapeInMask(mask, w, h, model);
  if (direct) return direct;

  // Fallback 1: seal 1-2px anti-aliasing gaps before filling solid.
  const closed1 = erode(dilate(mask, w, h, 1), w, h, 1);
  const soft1 = findShapeInMask(closed1, w, h, model);
  if (soft1) return soft1;

  // Fallback 2: seal dashed borders (gaps up to ~8px) by dilating -> filling solid -> eroding outer margin back.
  const gapR = Math.max(3, Math.min(5, Math.round(Math.min(model.w, model.h) * 0.03)));
  const sealedSolid = erode(solidFromMask(dilate(mask, w, h, gapR), w, h), w, h, gapR);
  return findShapeInSolid(sealedSolid, w, h, model);
}

function textCandidate(mask, w, h, model) {
  const tolX = model.w * 0.12 + 3;
  const tolY = model.h * 0.12 + 3;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (const c of components(mask, w, h, true)) {
    const cx = (c.minX + c.maxX) / 2;
    const cy = (c.minY + c.maxY) / 2;
    if (cx < model.x - tolX || cx > model.x + model.w + tolX || cy < model.y - tolY || cy > model.y + model.h + tolY) continue;
    if (c.maxX - c.minX + 1 > model.w * 1.5 || c.maxY - c.minY + 1 > model.h * 1.5) continue; // a frame around it, not its text
    minX = Math.min(minX, c.minX); minY = Math.min(minY, c.minY); maxX = Math.max(maxX, c.maxX); maxY = Math.max(maxY, c.maxY);
  }
  if (maxX < 0) return null;
  const rect = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  if (!plausible(rect, model)) return null;
  return { rect, score: iou(rect, model), kind: 'text' };
}

/**
 * Refine one box on a decoded window. Pure: easy to test with synthetic images.
 * @param {{data:Uint8ClampedArray,width:number,height:number}} win   RGBA pixels of the window
 * @param {{x,y,w,h}} model   the model's box in window pixels
 * @param {'shape'|'text'|'auto'} mode
 * @returns {{rect, kind, score}|null} refined box in window pixels, or null to keep the model's
 */
export function refineInWindow(win, model, mode = 'auto') {
  const { data, width: w, height: h } = win;
  const bg = estimateBackground(data, w, h);
  const mask = inkMask(data, w, h, bg);

  if (mode === 'text') return textCandidate(mask, w, h, model);

  let shape = shapeCandidate(mask, w, h, model);
  if (!shape) {
    // Retry with local ring background & soft contrast for pastel cards nested inside shaded containers/swimlanes.
    const localBg = sampleRingBackground(data, w, h, model.x - 4, model.y - 4, model.x + model.w + 3, model.y + model.h + 3);
    const softMask = inkMask(data, w, h, localBg, SOFT_DIFF_THRESHOLD);
    shape = shapeCandidate(softMask, w, h, model);
  }

  if (mode === 'shape') {
    if (shape) return shape;
    // Only fall back to text snapping if the text covers most of the model box (never shrink a node box down to a short inner label).
    const text = textCandidate(mask, w, h, model);
    if (text && areaOf(text.rect) / areaOf(model) >= 0.55 && iou(text.rect, model) >= 0.55) return text;
    return null;
  }

  const text = textCandidate(mask, w, h, model);
  if (shape && shape.score >= 0.5) return shape;
  if (shape && text) return shape.score >= text.score ? shape : text;
  return shape || text;
}

/* ------------------------------------------------------------------ image-level API */

const MODE_BY_ROLE = {
  node: 'shape', unit: 'shape', stage: 'shape', container: 'shape', region: 'shape', cell: 'shape', series: 'auto',
  label: 'text', axis: 'text', legend: 'auto', control_signal: 'edge',
};

/**
 * Refine a list of items `{ rect (normalized), role?, mode?, shapeType? }` against an image.
 * Returns new items with `rect` corrected, `polygon` added, and `refined: 'shape'|'text'|'edge'`.
 * Edges (arrows) get geodesic polyline extraction; shaped nodes get contours or geometric fallback shapes.
 */
export async function refineItems(imageBuffer, items, { shapePadPx = 1.5, textPadPx = 0.5 } = {}) {
  if (!items.length) return items;
  const img = await loadImage(imageBuffer);
  const W = img.width;
  const H = img.height;
  const full = createCanvas(W, H);
  full.getContext('2d').drawImage(img, 0, 0);
  const g = full.getContext('2d');

  return items.map((item) => {
    const role = item.role || 'region';
    const mode = item.mode || MODE_BY_ROLE[role] || 'auto';
    const shapeType = item.shapeType || item.shape_type || 'rect';
    if (!item.rect) return item;

    const isEdge = role === 'edge' || role === 'bus' || role === 'control_signal' || shapeType === 'arrow';

    const px = { x: item.rect.x * W, y: item.rect.y * H, w: item.rect.w * W, h: item.rect.h * H };
    if (px.w < 4 || px.h < 4) return item;

    if (isEdge) {
      // Keep a tighter window for edges so neighboring node frames aren't pulled into the arrow mask.
      const mx = Math.max(4, Math.min(12, px.w * 0.1));
      const my = Math.max(4, Math.min(12, px.h * 0.1));
      const wx0 = Math.max(0, Math.floor(px.x - mx));
      const wy0 = Math.max(0, Math.floor(px.y - my));
      const wx1 = Math.min(W, Math.ceil(px.x + px.w + mx));
      const wy1 = Math.min(H, Math.ceil(px.y + px.h + my));
      if (wx1 - wx0 < 6 || wy1 - wy0 < 6) return item;

      const win = g.getImageData(wx0, wy0, wx1 - wx0, wy1 - wy0);
      const bg = sampleRingBackground(win.data, win.width, win.height);
      const edgeMask = inkMask(win.data, win.width, win.height, bg);
      const local = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };
      let polyline = extractEdgePolyline(edgeMask, win.width, win.height, wx0, wy0, W, H, local);
      if (polyline.length < 2) {
        const softMask = inkMask(win.data, win.width, win.height, bg, SOFT_DIFF_THRESHOLD);
        polyline = extractEdgePolyline(softMask, win.width, win.height, wx0, wy0, W, H, local);
      }
      if (polyline.length >= 2) {
        return { ...item, polygon: polyline, pathType: 'polyline', refined: 'edge' };
      }
      return item;
    }

    // local window: the model's box plus a generous margin
    const mx = Math.max(10, px.w * 0.3);
    const my = Math.max(10, px.h * 0.3);
    const wx0 = Math.max(0, Math.floor(px.x - mx));
    const wy0 = Math.max(0, Math.floor(px.y - my));
    const wx1 = Math.min(W, Math.ceil(px.x + px.w + mx));
    const wy1 = Math.min(H, Math.ceil(px.y + px.h + my));
    if (wx1 - wx0 < 8 || wy1 - wy0 < 8) return item;

    const win = g.getImageData(wx0, wy0, wx1 - wx0, wy1 - wy0);
    const local = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };
    const res = refineInWindow(win, local, mode);

    if (!res) {
      const geom = mode === 'shape' ? shapeTypeToPolygon(item.rect, shapeType) : [];
      return geom.length >= 3 ? { ...item, polygon: geom, pathType: 'polygon' } : item;
    }

    const padPx = res.kind === 'text' ? textPadPx : shapePadPx;
    const x = Math.max(0, wx0 + res.rect.x - padPx);
    const y = Math.max(0, wy0 + res.rect.y - padPx);
    const x2 = Math.min(W, wx0 + res.rect.x + res.rect.w + padPx);
    const y2 = Math.min(H, wy0 + res.rect.y + res.rect.h + padPx);
    const newRect = { x: x / W, y: y / H, w: (x2 - x) / W, h: (y2 - y) / H };

    // Extract contour polygon for shape-type refinements (or geometric polygon fallback for non-rects).
    let polygon = [];
    let pathType = 'rect';
    if (res.kind === 'shape' && res.component && res.shapeMask) {
      polygon = extractContour(res.shapeMask, win.width, win.height, res.component, wx0, wy0, W, H);
      if (polygon.length >= 3) pathType = 'polygon';
    }
    if (!polygon.length && mode === 'shape') {
      const geom = shapeTypeToPolygon(newRect, shapeType);
      if (geom.length >= 3) {
        polygon = geom;
        pathType = 'polygon';
      }
    }

    return { ...item, rect: newRect, polygon, pathType, refined: res.kind };
  });
}

/**
 * Refine a whole analysis result ({ textBlocks, regions }) against the image it came from.
 * Text blocks are always snapped as text; regions by their role. Returns the same shape plus counts.
 */
export async function refineAnalysis(imageBuffer, { textBlocks, regions }) {
  const items = [
    ...textBlocks.map((b) => ({ rect: b.rect, mode: 'text', role: 'label' })),
    ...regions.map((r) => ({ rect: r.rect, role: r.role, shapeType: r.shape_type || r.shapeType })),
  ];
  const refined = await refineItems(imageBuffer, items);
  const nb = textBlocks.length;
  return {
    textBlocks: textBlocks.map((b, i) => ({ ...b, rect: refined[i].rect, refined: refined[i].refined })),
    regions: regions.map((r, i) => ({
      ...r,
      rect: refined[nb + i].rect,
      refined: refined[nb + i].refined,
      polygon: refined[nb + i].polygon || [],
      pathType: refined[nb + i].pathType || 'rect',
    })),
    changed: refined.filter((x) => x.refined).length,
    total: items.length,
  };
}
