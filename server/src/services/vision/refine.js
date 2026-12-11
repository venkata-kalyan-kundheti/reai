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
function sampleRingBackground(data, w, h, rx0 = 0, ry0 = 0, rx1 = w - 1, ry1 = h - 1, preferredBg = null) {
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

  // If vertical/horizontal neighbor bars dominate the thin border slightly over the diagram canvas bg,
  // prefer the substantial ring bin matching the diagram's global background so foreground pillars aren't treated as bg.
  if (preferredBg) {
    let bestGlobalMatch = null;
    for (const [k, c] of counts) {
      if (c < best.c * 0.45) continue;
      const s = sum.get(k);
      const mean = [s[0] / c, s[1] / c, s[2] / c];
      const d = Math.max(Math.abs(mean[0] - preferredBg[0]), Math.abs(mean[1] - preferredBg[1]), Math.abs(mean[2] - preferredBg[2]));
      if (d <= DIFF_THRESHOLD && (!bestGlobalMatch || c > bestGlobalMatch.c)) {
        bestGlobalMatch = { k, c };
      }
    }
    if (bestGlobalMatch) best = bestGlobalMatch;
  }

  const s = sum.get(best.k);
  return [s[0] / best.c, s[1] / best.c, s[2] / best.c];
}

/** Most common (quantised) colour on the outer ring of the window = the local background. */
function estimateBackground(data, w, h, preferredBg = null) {
  return sampleRingBackground(data, w, h, 0, 0, w - 1, h - 1, preferredBg);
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

function buildPrefixSum(mask, w, h) {
  const W = w + 1;
  const ps = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      ps[(y + 1) * W + (x + 1)] = ps[y * W + (x + 1)] + row;
    }
  }
  return ps;
}

/** Square-structuring-element dilation with Chebyshev radius r, in O(n) via prefix sums. */
function dilate(mask, w, h, r) {
  if (r <= 0) return mask.slice();
  const W = w + 1;
  const ps = buildPrefixSum(mask, w, h);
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
  const ps = buildPrefixSum(mask, w, h);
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

function hasConcaveRectSpike(pts, maxDent = 0.004) {
  const n = pts.length;
  if (n < 4) return false;
  let signedArea = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    signedArea += a.x * b.y - b.x * a.y;
  }
  const sign = signedArea >= 0 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (cross * sign < 0) {
      const base = Math.hypot(c.x - a.x, c.y - a.y) || 1;
      if (Math.abs(cross) / base > maxDent) return true;
    }
  }
  return false;
}

function segmentsCross(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  const eps = 1e-7;
  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

function polygonConvexHullArea(pts) {
  if (pts.length < 3) return 0;
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return polygonArea([...lower, ...upper]);
}

function hasSelfIntersection(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(a, b, pts[j], pts[(j + 1) % n])) return true;
    }
  }
  return false;
}

/**
 * Extract a simplified contour polygon from a connected component on the mask.
 * Returns normalized [{x, y}] points (0-1 relative to the full image), or [].
 */
export function extractContour(mask, w, h, component, wx0, wy0, imgW, imgH, { maxPoints = 24, minPoints = 3, shapeType = '' } = {}) {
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

  if (simplified.length < minPoints || simplified.length > maxPoints) return [];

  const norm = simplified.map((p) => ({
    x: Math.max(0, Math.min(1, (wx0 + p.x) / imgW)),
    y: Math.max(0, Math.min(1, (wy0 + p.y) / imgH)),
  }));

  if (hasSelfIntersection(norm)) return [];

  const compRect = {
    x: (wx0 + component.minX) / imgW,
    y: (wy0 + component.minY) / imgH,
    w: (component.maxX - component.minX + 1) / imgW,
    h: (component.maxY - component.minY + 1) / imgH,
  };
  const polyRect = polygonBounds(norm);
  if (iou(polyRect, compRect) < 0.65) return [];
  const rectArea = compRect.w * compRect.h;
  const polyArea = polygonArea(norm);
  if (rectArea > 0 && polyArea < rectArea * 0.28) return [];
  const st = String(shapeType || '').toLowerCase().trim();
  if ((st === 'rect' || st === 'rectangle') && rectArea > 0) {
    if (norm.length > 12 || hasConcaveRectSpike(norm)) return [];
    if (polyArea < rectArea * 0.86) return [];
    const hullArea = polygonConvexHullArea(norm);
    if (hullArea > 0 && polyArea < hullArea * 0.95) return [];
  }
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
    rawPath.push({ x: cur % w, y: (cur - (cur % w)) / w });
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

/** Check whether `inner` is a solid bordered unit box wrapped inside a hollow outer bypass-wire loop `outer`. */
function isInnerBoxInWireLoop(mask, w, h, model, inner, outer) {
  if (!inner || !outer) return false;
  const ir = inner.rect;
  const or = outer.rect;
  const innerArea = areaOf(ir);
  const outerArea = areaOf(or);
  const areaFrac = outerArea > 0 ? innerArea / outerArea : 1;
  if (areaFrac < 0.1 || areaFrac > 0.68) return false;

  const insets = [
    ir.x - or.x,
    or.x + or.w - (ir.x + ir.w),
    ir.y - or.y,
    or.y + or.h - (ir.y + ir.h),
  ];
  if (Math.min(...insets) < 2) return false;
  if (insets.filter((d) => d >= 6).length < 3) return false;

  const distCenter = Math.hypot(
    ir.x + ir.w / 2 - (model.x + model.w / 2),
    ir.y + ir.h / 2 - (model.y + model.h / 2)
  );
  if (distCenter > 0.18 * Math.hypot(model.w, model.h)) return false;

  let innerInk = 0;
  for (let y = ir.y + 2; y < ir.y + ir.h - 2; y++) {
    for (let x = ir.x + 2; x < ir.x + ir.w - 2; x++) {
      if (mask[y * w + x]) innerInk++;
    }
  }
  if (innerInk < 5) return false;

  let ringTotal = 0;
  let ringBg = 0;
  for (let y = or.y + 2; y < or.y + or.h - 2; y++) {
    for (let x = or.x + 2; x < or.x + or.w - 2; x++) {
      if (x >= ir.x - 1 && x <= ir.x + ir.w && y >= ir.y - 1 && y <= ir.y + ir.h) continue;
      ringTotal++;
      if (!mask[y * w + x]) ringBg++;
    }
  }
  return ringTotal > 0 && ringBg / ringTotal >= 0.65;
}

/** Find an enclosed non-ink interior component (e.g. a white box inside an outer wire loop). */
function findEnclosedInteriorShape(mask, w, h, model, outer = null) {
  if (model.w < 20 || model.h < 20) return null;
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
  const { list, labels } = labelComponents(inv, w, h);

  let best = null;
  for (const c of list) {
    if (c.minX <= 0 || c.minY <= 0 || c.maxX >= w - 1 || c.maxY >= h - 1) continue;
    const rw = c.maxX - c.minX + 1;
    const rh = c.maxY - c.minY + 1;
    if (rw < 16 || rh < 16) continue;
    if (c.count / (rw * rh) < 0.72) continue;

    // Expand by 1px to include the component's drawn outline border
    const rect = { x: Math.max(0, c.minX - 1), y: Math.max(0, c.minY - 1), w: Math.min(w - Math.max(0, c.minX - 1), rw + 2), h: Math.min(h - Math.max(0, c.minY - 1), rh + 2) };
    const ratio = areaOf(rect) / areaOf(model);
    const score = iou(rect, model);
    const fitsNested = outer && ratio >= 0.25 && ratio <= 3.2 && score >= 0.25;
    if (!plausible(rect, model) && !fitsNested) continue;
    if (!best || score > best.score) {
      const compMask = new Uint8Array(w * h);
      for (let y = c.minY; y <= c.maxY; y++) {
        for (let x = c.minX; x <= c.maxX; x++) {
          if (labels[y * w + x] === c.id) compMask[y * w + x] = 1;
        }
      }
      const bordered = dilate(compMask, w, h, 1);
      // Fill any interior text pixels inside the box so contour tracing sees a solid box
      for (let y = rect.y + 1; y < rect.y + rect.h - 1; y++) {
        for (let x = rect.x + 1; x < rect.x + rect.w - 1; x++) {
          bordered[y * w + x] = 1;
        }
      }
      best = {
        rect,
        score,
        kind: 'shape',
        component: { minX: rect.x, minY: rect.y, maxX: rect.x + rect.w - 1, maxY: rect.y + rect.h - 1, count: rect.w * rect.h },
        shapeMask: bordered,
      };
    }
  }
  return best;
}

function findShapeInMask(mask, w, h, model, extraSeeds = null, options = {}) {
  const solid = solidFromMask(mask, w, h, extraSeeds);
  const outer = findShapeInSolid(solid, w, h, model);
  if (options.allowInteriorSnap === false) return outer;
  const inner = findEnclosedInteriorShape(mask, w, h, model, outer);
  if (!inner) return outer;
  if (!outer) return plausible(inner.rect, model) ? { ...inner, interiorUnwrapped: true } : null;
  if (inner.score > outer.score + 0.08 && plausible(inner.rect, model)) return { ...inner, interiorUnwrapped: true };
  if (isInnerBoxInWireLoop(mask, w, h, model, inner, outer)) return { ...inner, interiorUnwrapped: true };
  return outer;
}

function shapeCandidate(mask, w, h, model, options = {}) {
  const direct = findShapeInMask(mask, w, h, model, null, options);
  if (direct) return direct;

  // Fallback 1: seal 1-2px anti-aliasing gaps before filling solid.
  const closed1 = erode(dilate(mask, w, h, 1), w, h, 1);
  const soft1 = findShapeInMask(closed1, w, h, model, null, options);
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
/** Recover multi-part components (icon+label, colored-header+white-body card) when snapping shrinks away half the object. */
function recoverSplitComponent(data, w, h, mask, localBg, model, res, options = {}) {
  if (!res || res.interiorUnwrapped || options.preserveMultiPart === false) return res;
  if (areaOf(res.rect) >= areaOf(model) * 0.72) return res;

  // 1. Try low-contrast soft card border first (captures light-gray lower bodies below dark headers).
  const softMask = inkMask(data, w, h, localBg, SOFT_DIFF_THRESHOLD);
  const softShape = shapeCandidate(softMask, w, h, model, options);
  if (softShape && softShape.score > res.score + 0.12 && iou(softShape.rect, model) >= 0.7) {
    return softShape;
  }

  // 2. Check for real foreground sub-parts inside `model` outside `res.rect` (e.g. icon + detached label).
  let minX = res.rect.x;
  let minY = res.rect.y;
  let maxX = res.rect.x + res.rect.w - 1;
  let maxY = res.rect.y + res.rect.h - 1;
  let extraInk = 0;

  const mx0 = model.x - 3;
  const my0 = model.y - 3;
  const mx1 = model.x + model.w + 3;
  const my1 = model.y + model.h + 3;

  for (const c of components(mask, w, h, true)) {
    if (c.count < 8) continue;
    const rw = c.maxX - c.minX + 1;
    const rh = c.maxY - c.minY + 1;
    if (c.minX < mx0 || c.maxX > mx1 || c.minY < my0 || c.maxY > my1) continue;
    const cx = (c.minX + c.maxX) / 2;
    const cy = (c.minY + c.maxY) / 2;
    if (cx < model.x || cx > model.x + model.w || cy < model.y || cy > model.y + model.h) continue;
    // Skip thin 1-2px wires intersecting the box perimeter without interior bulk
    if ((rw <= 2 || rh <= 2) && Math.max(rw, rh) >= Math.min(model.w, model.h) * 0.5) continue;
    const alreadyInside =
      c.minX >= res.rect.x - 1 &&
      c.maxX <= res.rect.x + res.rect.w &&
      c.minY >= res.rect.y - 1 &&
      c.maxY <= res.rect.y + res.rect.h;
    if (alreadyInside) continue;
    extraInk += c.count;
    minX = Math.min(minX, c.minX);
    minY = Math.min(minY, c.minY);
    maxX = Math.max(maxX, c.maxX);
    maxY = Math.max(maxY, c.maxY);
  }

  if (extraInk < 20) return res;
  const unionRect = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  const unionScore = iou(unionRect, model);
  if (unionScore > res.score + 0.12 && plausible(unionRect, model)) {
    return { rect: unionRect, score: unionScore, kind: 'text' };
  }
  return res;
}

export function refineInWindow(win, model, mode = 'auto', options = {}) {
  const { data, width: w, height: h } = win;
  const bg = estimateBackground(data, w, h, options.preferredBg || null);
  const mask = inkMask(data, w, h, bg);
  const localBg = sampleRingBackground(data, w, h, model.x - 4, model.y - 4, model.x + model.w + 3, model.y + model.h + 3);

  if (mode === 'text') return textCandidate(mask, w, h, model);

  let shape = shapeCandidate(mask, w, h, model, options);
  if (!shape) {
    // Retry with local ring background & soft contrast for pastel cards nested inside shaded containers/swimlanes.
    const softMask = inkMask(data, w, h, localBg, SOFT_DIFF_THRESHOLD);
    shape = shapeCandidate(softMask, w, h, model, options);
  }

  if (mode === 'shape') {
    if (shape) return recoverSplitComponent(data, w, h, mask, localBg, model, shape, options);
    // Only fall back to text snapping if the text covers most of the model box (never shrink a node box down to a short inner label).
    const text = textCandidate(mask, w, h, model);
    if (text && areaOf(text.rect) / areaOf(model) >= 0.55 && iou(text.rect, model) >= 0.55) {
      return recoverSplitComponent(data, w, h, mask, localBg, model, text, options);
    }
    return null;
  }

  const text = textCandidate(mask, w, h, model);
  const picked = shape && shape.score >= 0.5 ? shape : shape && text ? (shape.score >= text.score ? shape : text) : shape || text;
  return picked ? recoverSplitComponent(data, w, h, mask, localBg, model, picked, options) : null;
}

/* ------------------------------------------------------------------ image-level API */

const MODE_BY_ROLE = {
  node: 'shape', unit: 'shape', stage: 'shape', container: 'shape', diagram: 'shape', table: 'shape', region: 'shape', cell: 'shape', series: 'auto',
  label: 'text', axis: 'text', legend: 'auto', control_signal: 'edge',
};

/**
 * Refine a list of items `{ rect (normalized), role?, mode?, shapeType? }` against an image.
 * Returns new items with `rect` corrected, `polygon` added, and `refined: 'shape'|'text'|'edge'`.
 * Edges (arrows) get geodesic polyline extraction; shaped nodes get contours or geometric fallback shapes.
 */
/** Bridge short dash gaps strictly between existing ink pixels along one axis without extending tips. */
function bridgeAxialDashGaps(mask, w, h, vertical, maxGap = 8) {
  const out = new Uint8Array(mask);
  if (vertical) {
    for (let x = 0; x < w; x++) {
      let lastY = -1;
      for (let y = 0; y < h; y++) {
        if (mask[y * w + x]) {
          if (lastY >= 0 && y - lastY > 1 && y - lastY <= maxGap) {
            for (let yy = lastY + 1; yy < y; yy++) out[yy * w + x] = 1;
          }
          lastY = y;
        }
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      let lastX = -1;
      for (let x = 0; x < w; x++) {
        if (mask[y * w + x]) {
          if (lastX >= 0 && x - lastX > 1 && x - lastX <= maxGap) {
            for (let xx = lastX + 1; xx < x; xx++) out[y * w + xx] = 1;
          }
          lastX = x;
        }
      }
    }
  }
  return out;
}

const COMPOSITE_CONTAINER_ROLES = new Set(['diagram', 'table', 'container', 'stage']);

function hasForegroundInkInRect(data, W, H, rect, bg) {
  const x0 = Math.max(0, Math.floor(rect.x * W));
  const y0 = Math.max(0, Math.floor(rect.y * H));
  const x1 = Math.min(W - 1, Math.ceil((rect.x + rect.w) * W));
  const y1 = Math.min(H - 1, Math.ceil((rect.y + rect.h) * H));
  if (x1 <= x0 || y1 <= y0) return false;
  let softInk = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      if (data[i + 3] <= 40) continue;
      const d = Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
      if (d > SOFT_DIFF_THRESHOLD) {
        softInk++;
        if (softInk >= 8) return true;
      }
    }
  }
  return false;
}

function clearNodeInteriorsInWindow(mask, ww, wh, wx0, wy0, W, H, maskNodes, pad = 1) {
  if (!maskNodes?.length) return;
  for (const n of maskNodes) {
    if (!n?.rect || COMPOSITE_CONTAINER_ROLES.has(n.role) || n.rect.w * n.rect.h >= 0.22) continue;
    const nx0 = Math.max(0, Math.floor(n.rect.x * W - wx0) - pad);
    const ny0 = Math.max(0, Math.floor(n.rect.y * H - wy0) - pad);
    const nx1 = Math.min(ww - 1, Math.ceil((n.rect.x + n.rect.w) * W - wx0) + pad);
    const ny1 = Math.min(wh - 1, Math.ceil((n.rect.y + n.rect.h) * H - wy0) + pad);
    if (nx1 <= nx0 || ny1 <= ny0) continue;
    for (let y = ny0; y <= ny1; y++) {
      for (let x = nx0; x <= nx1; x++) mask[y * ww + x] = 0;
    }
  }
}

export async function refineItems(imageBuffer, items, { shapePadPx = 1.5, textPadPx = 0.5, maskNodes = null } = {}) {
  if (!items.length) return items;
  const img = await loadImage(imageBuffer);
  const W = img.width;
  const H = img.height;
  const full = createCanvas(W, H);
  const g = full.getContext('2d');
  g.drawImage(img, 0, 0);
  const fullData = g.getImageData(0, 0, W, H).data;
  const globalBg = estimateBackground(fullData, W, H);

  return items.map((item) => {
    const role = item.role || 'region';
    const shapeType = item.shapeType || item.shape_type || 'rect';
    const mode = shapeType === 'label' ? 'text' : (item.mode || MODE_BY_ROLE[role] || 'auto');
    if (!item.rect) return item;

    const isEdge = (role === 'edge' || role === 'bus' || role === 'control_signal' || shapeType === 'arrow') && shapeType !== 'label';

    const px = { x: item.rect.x * W, y: item.rect.y * H, w: item.rect.w * W, h: item.rect.h * H };
    if (isEdge ? Math.max(px.w, px.h) < 6 : (px.w < 4 || px.h < 4)) return item;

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
      const bg = sampleRingBackground(win.data, win.width, win.height, 0, 0, win.width - 1, win.height - 1, globalBg);
      const edgeMask = inkMask(win.data, win.width, win.height, bg);
      clearNodeInteriorsInWindow(edgeMask, win.width, win.height, wx0, wy0, W, H, maskNodes, 1);
      const local = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };
      let polyline = extractEdgePolyline(edgeMask, win.width, win.height, wx0, wy0, W, H, local);
      let softMask = null;
      if (polyline.length < 2) {
        softMask = inkMask(win.data, win.width, win.height, bg, SOFT_DIFF_THRESHOLD);
        clearNodeInteriorsInWindow(softMask, win.width, win.height, wx0, wy0, W, H, maskNodes, 1);
        polyline = extractEdgePolyline(softMask, win.width, win.height, wx0, wy0, W, H, local);
      }
      const polySpanPx = (poly) => {
        if (poly.length < 2) return 0;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of poly) {
          minX = Math.min(minX, p.x * W); maxX = Math.max(maxX, p.x * W);
          minY = Math.min(minY, p.y * H); maxY = Math.max(maxY, p.y * H);
        }
        return Math.hypot(maxX - minX, maxY - minY);
      };
      const modelSpan = Math.hypot(px.w, px.h);
      if (modelSpan >= 24 && polySpanPx(polyline) < modelSpan * 0.5 && Math.min(px.w, px.h) <= 18 && (px.h > px.w * 2 || px.w > px.h * 2)) {
        if (!softMask) {
          softMask = inkMask(win.data, win.width, win.height, bg, SOFT_DIFF_THRESHOLD);
          clearNodeInteriorsInWindow(softMask, win.width, win.height, wx0, wy0, W, H, maskNodes, 1);
        }
        const bridged = bridgeAxialDashGaps(softMask, win.width, win.height, px.h > px.w * 2);
        const bridgedPoly = extractEdgePolyline(bridged, win.width, win.height, wx0, wy0, W, H, local);
        if (polySpanPx(bridgedPoly) > polySpanPx(polyline) * 1.25) polyline = bridgedPoly;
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
    let activeWx0 = wx0;
    let activeWy0 = wy0;
    let activeWin = win;
    const st = String(shapeType || '').toLowerCase().trim();
    const isRectShape = !st || st === 'rect' || st === 'rectangle';
    const isCompositeContainer = ['diagram', 'table', 'container'].includes(role);
    const allowInteriorSnap = !isCompositeContainer && role !== 'stage' && isRectShape;
    let res = refineInWindow(win, local, mode, { allowInteriorSnap, preferredBg: globalBg });
    const passesSolidity = (cand) => {
      if (!cand || cand.kind !== 'shape' || !isRectShape) return true;
      const candArea = cand.rect.w * cand.rect.h;
      const solidity = cand.component && candArea > 0 ? cand.component.count / candArea : 1;
      const minSolidity = isCompositeContainer || role === 'stage' ? 0.85 : 0.7;
      return solidity >= minSolidity;
    };

    // If the wide ±30% window missed or jumped onto a much larger surrounding wire loop,
    // probe a tight ±10% window around the model's box so close neighbor buses are excluded.
    const needsTightProbe =
      mode !== 'text' &&
      (!res || (res.kind === 'shape' && (areaOf(res.rect) > areaOf(local) * 1.35 || res.score < 0.72)));
    if (needsTightProbe) {
      const tmx = Math.max(4, Math.min(12, px.w * 0.1));
      const tmy = Math.max(4, Math.min(12, px.h * 0.1));
      const twx0 = Math.max(0, Math.floor(px.x - tmx));
      const twy0 = Math.max(0, Math.floor(px.y - tmy));
      const twx1 = Math.min(W, Math.ceil(px.x + px.w + tmx));
      const twy1 = Math.min(H, Math.ceil(px.y + px.h + tmy));
      if (twx1 - twx0 >= 8 && twy1 - twy0 >= 8 && (twx0 > wx0 || twy0 > wy0 || twx1 < wx1 || twy1 < wy1)) {
        const tightWin = g.getImageData(twx0, twy0, twx1 - twx0, twy1 - twy0);
        const tightLocal = { x: px.x - twx0, y: px.y - twy0, w: px.w, h: px.h };
        const tightRes = refineInWindow(tightWin, tightLocal, mode, { allowInteriorSnap, preferredBg: globalBg });
        if (tightRes && tightRes.kind === 'shape' && passesSolidity(tightRes) && (!res || tightRes.score >= res.score + 0.05)) {
          res = tightRes;
          activeWx0 = twx0;
          activeWy0 = twy0;
          activeWin = tightWin;
        }
      }
    }

    if (res && isCompositeContainer && res.kind === 'text') {
      return item;
    }
    if (!passesSolidity(res)) {
      return item;
    }

    if (!res) {
      const emptyNoRes =
        !isCompositeContainer &&
        role !== 'stage' &&
        item.rect.w * item.rect.h < 0.015 &&
        !hasForegroundInkInRect(fullData, W, H, item.rect, globalBg);
      const geom = mode === 'shape' ? shapeTypeToPolygon(item.rect, shapeType) : [];
      const base = geom.length >= 3 ? { ...item, polygon: geom, pathType: 'polygon' } : item;
      return emptyNoRes ? { ...base, emptyRegion: true } : base;
    }

    const padPx = res.kind === 'text' ? textPadPx : shapePadPx;
    const x = Math.max(0, activeWx0 + res.rect.x - padPx);
    const y = Math.max(0, activeWy0 + res.rect.y - padPx);
    const x2 = Math.min(W, activeWx0 + res.rect.x + res.rect.w + padPx);
    const y2 = Math.min(H, activeWy0 + res.rect.y + res.rect.h + padPx);
    const newRect = { x: x / W, y: y / H, w: (x2 - x) / W, h: (y2 - y) / H };

    // Extract contour polygon for shape-type refinements (or geometric polygon fallback for non-rects).
    // Composite containers (diagram/table/container) with rect shapeType stay crisp rectangles, never jagged comb contours.
    let polygon = [];
    let pathType = 'rect';
    const isCompositeRect = ['diagram', 'table', 'container'].includes(role) && isRectShape;
    if (!isCompositeRect && res.kind === 'shape' && res.component && res.shapeMask) {
      polygon = extractContour(res.shapeMask, activeWin.width, activeWin.height, res.component, activeWx0, activeWy0, W, H, { shapeType });
      if (polygon.length >= 3) pathType = 'polygon';
    }
    if (!polygon.length && mode === 'shape') {
      const geom = shapeTypeToPolygon(newRect, shapeType);
      if (geom.length >= 3) {
        polygon = geom;
        pathType = 'polygon';
      }
    }

    const emptyRegion =
      !isCompositeContainer &&
      role !== 'stage' &&
      newRect.w * newRect.h < 0.015 &&
      !hasForegroundInkInRect(fullData, W, H, newRect, globalBg);

    return { ...item, rect: newRect, polygon, pathType, refined: res.kind, ...(emptyRegion ? { emptyRegion: true } : {}) };
  });
}

/**
 * Refine a whole analysis result ({ textBlocks, regions }) against the image it came from.
 * Refines non-edge shapes first so Stage 1/2 edge traces mask out nearby component boxes and drops empty noise regions.
 */
export async function refineAnalysis(imageBuffer, { textBlocks, regions }) {
  const nb = textBlocks.length;
  const edgeFlags = regions.map((r) => {
    const role = r.role || 'region';
    const st = r.shape_type || r.shapeType || 'rect';
    return (['edge', 'bus', 'control_signal'].includes(role) || st === 'arrow') && st !== 'label';
  });

  const nonEdgeItems = [
    ...textBlocks.map((b) => ({ rect: b.rect, mode: 'text', role: 'label' })),
    ...regions
      .filter((_, i) => !edgeFlags[i])
      .map((r) => ({ rect: r.rect, role: r.role, shapeType: r.shape_type || r.shapeType })),
  ];
  const refinedNonEdges = await refineItems(imageBuffer, nonEdgeItems);

  const maskNodes = refinedNonEdges.slice(nb).map((r) => ({ rect: r.rect, role: r.role }));
  const edgeRaw = regions
    .filter((_, i) => edgeFlags[i])
    .map((r) => ({ rect: r.rect, role: r.role, shapeType: r.shape_type || r.shapeType }));
  const refinedEdges = edgeRaw.length ? await refineItems(imageBuffer, edgeRaw, { maskNodes }) : [];

  let nePtr = nb;
  let ePtr = 0;
  const mergedRegions = regions.map((r, i) => {
    const ref = edgeFlags[i] ? refinedEdges[ePtr++] : refinedNonEdges[nePtr++];
    return {
      ...r,
      rect: ref.rect,
      refined: ref.refined,
      polygon: ref.polygon || [],
      pathType: ref.pathType || 'rect',
      emptyRegion: Boolean(ref.emptyRegion),
    };
  });

  const filteredRegions = mergedRegions.filter((r) => !r.emptyRegion);
  const refinedAll = [...refinedNonEdges, ...refinedEdges];

  return {
    textBlocks: textBlocks.map((b, i) => ({ ...b, rect: refinedNonEdges[i].rect, refined: refinedNonEdges[i].refined })),
    regions: filteredRegions,
    changed: refinedAll.filter((x) => x.refined).length,
    total: nb + regions.length,
  };
}

function normDistToRect(pt, rect) {
  if (!pt || !rect) return Infinity;
  const dx = Math.max(rect.x - pt.x, 0, pt.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - pt.y, 0, pt.y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

function ptInsideRect(pt, rect) {
  return Boolean(rect && pt.x >= rect.x && pt.x <= rect.x + rect.w && pt.y >= rect.y && pt.y <= rect.y + rect.h);
}

function measurePolyInkCoverage(data, W, H, poly, bg, fromRect, toRect, rad = 6, obstacleRects = [], containerRims = []) {
  if (!Array.isArray(poly) || poly.length < 2) return 0;
  const obsPx = obstacleRects.map((r) => ({
    x0: r.x * W - 2,
    y0: r.y * H - 2,
    x1: (r.x + r.w) * W + 2,
    y1: (r.y + r.h) * H + 2,
  }));
  const rimPx = containerRims.map((r) => ({
    ox0: r.x * W - 3, oy0: r.y * H - 3,
    ox1: (r.x + r.w) * W + 3, oy1: (r.y + r.h) * H + 3,
    ix0: r.x * W + 4, iy0: r.y * H + 4,
    ix1: (r.x + r.w) * W - 4, iy1: (r.y + r.h) * H - 4,
  }));
  const isIgnoredRimOrObs = (px, py) =>
    (obsPx.length && obsPx.some((o) => px >= o.x0 && px <= o.x1 && py >= o.y0 && py <= o.y1)) ||
    (rimPx.length && rimPx.some((b) => px >= b.ox0 && px <= b.ox1 && py >= b.oy0 && py <= b.oy1 && !(px > b.ix0 && px < b.ix1 && py > b.iy0 && py < b.iy1)));
  const hasInk = (nx, ny) => {
    const cx = Math.round(nx * W);
    const cy = Math.round(ny * H);
    for (let y = Math.max(0, cy - rad); y <= Math.min(H - 1, cy + rad); y++) {
      for (let x = Math.max(0, cx - rad); x <= Math.min(W - 1, cx + rad); x++) {
        if (isIgnoredRimOrObs(x, y)) continue;
        const i = (y * W + x) * 4;
        if (data[i + 3] <= 40) continue;
        const d = Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
        if (d > 28) return true;
      }
    }
    return false;
  };
  let total = 0;
  let hits = 0;
  let totalExtLenPx = 0;
  const extHits = [];
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const lenPx = Math.hypot((b.x - a.x) * W, (b.y - a.y) * H);
    const steps = Math.max(4, Math.ceil(lenPx / 5));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (ptInsideRect(p, fromRect) || ptInsideRect(p, toRect)) continue;
      total++;
      const ok = hasInk(p.x, p.y);
      if (ok) hits++;
      extHits.push(ok);
      totalExtLenPx += lenPx / steps;
    }
  }
  if (!total) return 1;
  // Reject routes > 60px that cross empty space near their launch or landing endpoint to hijack distant wires
  if (totalExtLenPx >= 60 && extHits.length >= 10 && fromRect && toRect) {
    const tailCount = Math.min(5, Math.floor(extHits.length / 3));
    const startHit = extHits.slice(0, tailCount).some(Boolean);
    const endHit = extHits.slice(-tailCount).some(Boolean);
    if (!startHit || !endHit) return 0;
  }
  return hits / total;
}

function spanInkCoverage(data, W, H, bg, fixedCoord, startCoord, endCoord, horizontal, rad = 3) {
  const a = Math.min(startCoord, endCoord);
  const b = Math.max(startCoord, endCoord);
  const len = b - a;
  if (len < 4) return 0;
  const steps = Math.max(6, Math.ceil(len / 5));
  let hits = 0;
  for (let s = 0; s <= steps; s++) {
    const v = Math.round(a + (len * s) / steps);
    let found = false;
    for (let d = -rad; d <= rad && !found; d++) {
      const x = horizontal ? v : fixedCoord + d;
      const y = horizontal ? fixedCoord + d : v;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      if (data[i + 3] <= 40) continue;
      const diff = Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
      if (diff > 28) found = true;
    }
    if (found) hits++;
  }
  return hits / (steps + 1);
}

function snapOrthogonalPolyToInk(data, W, H, poly, bg, fromRect, toRect, maxShiftPx = 50) {
  const pts = poly.map((p) => ({ ...p }));
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const isHoriz = Math.abs(a.y - b.y) < 0.008 && Math.abs(b.x - a.x) >= 0.04;
    const isVert = Math.abs(a.x - b.x) < 0.008 && Math.abs(b.y - a.y) >= 0.04;
    if (!isHoriz && !isVert) continue;

    if (isHoriz) {
      const curY = Math.round(((a.y + b.y) / 2) * H);
      const x0 = a.x * W;
      const x1 = b.x * W;
      const curCov = spanInkCoverage(data, W, H, bg, curY, x0, x1, true);
      if (curCov >= 0.65) continue;
      let bestY = curY;
      let bestScore = -1;
      let bestCov = curCov;
      for (let dy = -maxShiftPx; dy <= maxShiftPx; dy += 2) {
        const y = curY + dy;
        if (y < 2 || y >= H - 2) continue;
        const cov = spanInkCoverage(data, W, H, bg, y, x0, x1, true);
        const score = cov - Math.abs(dy) * 0.003;
        if (cov >= 0.65 && score > bestScore) {
          bestScore = score;
          bestY = y;
          bestCov = cov;
        }
      }
      if (bestCov >= curCov + 0.3) {
        const ny = bestY / H;
        const candA = { x: a.x, y: ny };
        const candB = { x: b.x, y: ny };
        const okA = i > 0 || !fromRect || normDistToRect(candA, fromRect) <= 0.065;
        const okB = i + 1 < n - 1 || !toRect || normDistToRect(candB, toRect) <= 0.065;
        if (okA && okB) {
          pts[i].y = ny;
          pts[i + 1].y = ny;
        }
      }
    } else {
      const curX = Math.round(((a.x + b.x) / 2) * W);
      const y0 = a.y * H;
      const y1 = b.y * H;
      const curCov = spanInkCoverage(data, W, H, bg, curX, y0, y1, false);
      if (curCov >= 0.65) continue;
      let bestX = curX;
      let bestScore = -1;
      let bestCov = curCov;
      for (let dx = -maxShiftPx; dx <= maxShiftPx; dx += 2) {
        const x = curX + dx;
        if (x < 2 || x >= W - 2) continue;
        const cov = spanInkCoverage(data, W, H, bg, x, y0, y1, false);
        const score = cov - Math.abs(dx) * 0.003;
        if (cov >= 0.65 && score > bestScore) {
          bestScore = score;
          bestX = x;
          bestCov = cov;
        }
      }
      if (bestCov >= curCov + 0.3) {
        const nx = bestX / W;
        const candA = { x: nx, y: a.y };
        const candB = { x: nx, y: b.y };
        const okA = i > 0 || !fromRect || normDistToRect(candA, fromRect) <= 0.065;
        const okB = i + 1 < n - 1 || !toRect || normDistToRect(candB, toRect) <= 0.065;
        if (okA && okB) {
          pts[i].x = nx;
          pts[i + 1].x = nx;
        }
      }
    }
  }
  return pts;
}

function rectsOverlapOrContain(a, b) {
  if (!a || !b) return false;
  if (iou(a, b) > 0.35) return true;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const minA = Math.min(a.w * a.h, b.w * b.h);
  return minA > 0 && inter / minA >= 0.5;
}

function getObstacleRects(nodes, fromRect, toRect) {
  const out = [];
  for (const n of nodes || []) {
    if (!n?.rect || COMPOSITE_CONTAINER_ROLES.has(n.role) || n.rect.w * n.rect.h >= 0.22) continue;
    if (rectsOverlapOrContain(n.rect, fromRect) || rectsOverlapOrContain(n.rect, toRect)) continue;
    out.push(n.rect);
  }
  return out;
}

function getContainerRimRects(nodes, fromRect, toRect) {
  const out = [];
  for (const n of nodes || []) {
    if (!n?.rect || !COMPOSITE_CONTAINER_ROLES.has(n.role) || n.rect.w * n.rect.h >= 0.78) continue;
    if ((fromRect && iou(n.rect, fromRect) > 0.6) || (toRect && iou(n.rect, toRect) > 0.6)) continue;
    out.push(n.rect);
  }
  return out;
}

/** Return true if segment a->b passes through the trimmed interior of `rect` with non-trivial chord length. */
function segmentIntersectsRectInterior(a, b, rect, inset = 0.005) {
  const padX = Math.min(inset, rect.w * 0.25);
  const padY = Math.min(inset, rect.h * 0.25);
  const rx0 = rect.x + padX;
  const ry0 = rect.y + padY;
  const rx1 = rect.x + rect.w - padX;
  const ry1 = rect.y + rect.h - padY;
  if (rx1 <= rx0 || ry1 <= ry0) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, a.x - rx0) || !clip(dx, rx1 - a.x) || !clip(-dy, a.y - ry0) || !clip(dy, ry1 - a.y)) {
    return false;
  }
  const segLen = Math.hypot(dx, dy);
  return (t1 - t0) * segLen > 0.006;
}

function polyCutsObstacle(poly, obstacleRects) {
  if (!Array.isArray(poly) || poly.length < 2 || !obstacleRects.length) return false;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    for (const r of obstacleRects) {
      if (segmentIntersectsRectInterior(a, b, r)) return true;
    }
  }
  return false;
}

function rectBorderClosestPt(pt, rect) {
  if (!rect) return pt;
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.w;
  const y1 = rect.y + rect.h;
  if (pt.x < x0 || pt.x > x1 || pt.y < y0 || pt.y > y1) {
    return { x: Math.max(x0, Math.min(x1, pt.x)), y: Math.max(y0, Math.min(y1, pt.y)) };
  }
  const m = Math.min(pt.x - x0, x1 - pt.x, pt.y - y0, y1 - pt.y);
  if (m === pt.x - x0) return { x: x0, y: pt.y };
  if (m === x1 - pt.x) return { x: x1, y: pt.y };
  if (m === pt.y - y0) return { x: pt.x, y: y0 };
  return { x: pt.x, y: y1 };
}

/**
 * Route along real arrow/wire ink pixels around non-endpoint component obstacles via directional A*.
 * Rejects empty routes or cuts through unrelated component interiors.
 */
function routeInkPath({ fullData, W, H, globalBg, startPt, endPt, fromRect, toRect, edgeRect, obstacleRects, containerRims = [] }) {
  if (!startPt || !endPt) return null;
  const anchorA = fromRect ? rectBorderClosestPt(startPt, fromRect) : startPt;
  const anchorB = toRect ? rectBorderClosestPt(endPt, toRect) : endPt;

  let bx0 = Math.min(anchorA.x, anchorB.x, edgeRect ? edgeRect.x : 1);
  let by0 = Math.min(anchorA.y, anchorB.y, edgeRect ? edgeRect.y : 1);
  let bx1 = Math.max(anchorA.x, anchorB.x, edgeRect ? edgeRect.x + edgeRect.w : 0);
  let by1 = Math.max(anchorA.y, anchorB.y, edgeRect ? edgeRect.y + edgeRect.h : 0);
  const padX = Math.max(0.14, Math.min(0.42, (bx1 - bx0) * 0.4 + 0.08));
  const padY = Math.max(0.26, Math.min(0.42, (by1 - by0) * 0.4 + 0.08));
  bx0 = Math.max(0, bx0 - padX);
  by0 = Math.max(0, by0 - padY);
  bx1 = Math.min(1, bx1 + padX);
  by1 = Math.min(1, by1 + padY);

  const wx0 = Math.max(0, Math.floor(bx0 * W));
  const wy0 = Math.max(0, Math.floor(by0 * H));
  const wx1 = Math.min(W, Math.ceil(bx1 * W));
  const wy1 = Math.min(H, Math.ceil(by1 * H));
  const cw = wx1 - wx0;
  const ch = wy1 - wy0;
  if (cw < 8 || ch < 8) return null;

  const step = Math.max(2, Math.ceil(Math.max(cw, ch) / 140));
  const gw = Math.ceil(cw / step);
  const gh = Math.ceil(ch / step);
  const N = gw * gh;
  if (N < 4) return null;

  const rimPx = containerRims.map((r) => ({
    ox0: r.x * W - 3, oy0: r.y * H - 3,
    ox1: (r.x + r.w) * W + 3, oy1: (r.y + r.h) * H + 3,
    ix0: r.x * W + 4, iy0: r.y * H + 4,
    ix1: (r.x + r.w) * W - 4, iy1: (r.y + r.h) * H - 4,
  }));
  const onContainerRim = (x, y) =>
    rimPx.length && rimPx.some((b) => x >= b.ox0 && x <= b.ox1 && y >= b.oy0 && y <= b.oy1 && !(x > b.ix0 && x < b.ix1 && y > b.iy0 && y < b.iy1));

  // 0 = empty bg (or container rim), 1 = ink pixel, 2 = blocked node interior
  const grid = new Uint8Array(N);
  for (let gy = 0; gy < gh; gy++) {
    const py0 = wy0 + gy * step;
    const py1 = Math.min(wy1 - 1, py0 + step - 1);
    for (let gx = 0; gx < gw; gx++) {
      const px0 = wx0 + gx * step;
      const px1 = Math.min(wx1 - 1, px0 + step - 1);
      let hasInk = false;
      for (let y = py0; y <= py1 && !hasInk; y++) {
        for (let x = px0; x <= px1; x++) {
          if (onContainerRim(x, y)) continue;
          const i = (y * W + x) * 4;
          if (fullData[i + 3] <= 40) continue;
          const d = Math.max(Math.abs(fullData[i] - globalBg[0]), Math.abs(fullData[i + 1] - globalBg[1]), Math.abs(fullData[i + 2] - globalBg[2]));
          if (d > 24) {
            hasInk = true;
            break;
          }
        }
      }
      if (hasInk) grid[gy * gw + gx] = 1;
    }
  }

  const stampInterior = (rect, insetPx) => {
    if (!rect) return;
    const x0 = Math.ceil((rect.x * W + insetPx - wx0) / step);
    const y0 = Math.ceil((rect.y * H + insetPx - wy0) / step);
    const x1 = Math.floor(((rect.x + rect.w) * W - insetPx - wx0) / step);
    const y1 = Math.floor(((rect.y + rect.h) * H - insetPx - wy0) / step);
    if (x1 < x0 || y1 < y0) return;
    for (let y = Math.max(0, y0); y <= Math.min(gh - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(gw - 1, x1); x++) {
        grid[y * gw + x] = 2;
      }
    }
  };

  for (const r of obstacleRects) stampInterior(r, -2);
  if (fromRect && fromRect.w * W > step * 3 && fromRect.h * H > step * 3) stampInterior(fromRect, Math.max(4, step + 1));
  if (toRect && toRect.w * W > step * 3 && toRect.h * H > step * 3) stampInterior(toRect, Math.max(4, step + 1));

  const toGrid = (pt) => ({
    x: Math.max(0, Math.min(gw - 1, Math.floor((pt.x * W - wx0) / step))),
    y: Math.max(0, Math.min(gh - 1, Math.floor((pt.y * H - wy0) / step))),
  });
  const unblockedCellNear = (pt) => {
    const g0 = toGrid(pt);
    if (grid[g0.y * gw + g0.x] !== 2) return g0;
    for (let rad = 1; rad <= 4; rad++) {
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const nx = g0.x + dx;
          const ny = g0.y + dy;
          if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && grid[ny * gw + nx] !== 2) {
            return { x: nx, y: ny };
          }
        }
      }
    }
    grid[g0.y * gw + g0.x] = 1;
    return g0;
  };

  const sCell = unblockedCellNear(anchorA);
  const eCell = unblockedCellNear(anchorB);
  const dirs = [
    [1, 0, 1], [0, 1, 1], [-1, 0, 1], [0, -1, 1],
    [1, 1, 1.42], [-1, 1, 1.42], [-1, -1, 1.42], [1, -1, 1.42],
  ];

  // Collect inked border perimeter cells when Stage 3 endpoints started inside node centers
  const isGoal = new Uint8Array(N);
  const markGoalCell = (gx, gy) => {
    if (gx >= 0 && gy >= 0 && gx < gw && gy < gh && grid[gy * gw + gx] !== 2) {
      isGoal[gy * gw + gx] = 1;
    }
  };
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) markGoalCell(eCell.x + dx, eCell.y + dy);
  if (toRect && normDistToRect(endPt, toRect) <= 0.002) {
    const ex0 = Math.max(0, Math.floor((toRect.x * W - step - wx0) / step));
    const ey0 = Math.max(0, Math.floor((toRect.y * H - step - wy0) / step));
    const ex1 = Math.min(gw - 1, Math.ceil(((toRect.x + toRect.w) * W + step - wx0) / step));
    const ey1 = Math.min(gh - 1, Math.ceil(((toRect.y + toRect.h) * H + step - wy0) / step));
    for (let x = ex0; x <= ex1; x++) {
      if (grid[ey0 * gw + x] === 1) markGoalCell(x, ey0);
      if (grid[ey1 * gw + x] === 1) markGoalCell(x, ey1);
    }
    for (let y = ey0; y <= ey1; y++) {
      if (grid[y * gw + ex0] === 1) markGoalCell(ex0, y);
      if (grid[y * gw + ex1] === 1) markGoalCell(ex1, y);
    }
  }

  const S = N * 8;
  const dist = new Float32Array(S).fill(Infinity);
  const parent = new Int32Array(S).fill(-1);
  const heapState = [];
  const heapCost = [];
  const pushHeap = (st, f) => {
    let idx = heapState.length;
    heapState.push(st);
    heapCost.push(f);
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      if (heapCost[p] <= heapCost[idx]) break;
      [heapState[p], heapState[idx]] = [heapState[idx], heapState[p]];
      [heapCost[p], heapCost[idx]] = [heapCost[idx], heapCost[p]];
      idx = p;
    }
  };
  const popHeap = () => {
    const top = heapState[0];
    const lastSt = heapState.pop();
    const lastF = heapCost.pop();
    if (heapState.length) {
      heapState[0] = lastSt;
      heapCost[0] = lastF;
      let idx = 0;
      const len = heapState.length;
      while (true) {
        let small = idx;
        const l = idx * 2 + 1;
        const r = l + 1;
        if (l < len && heapCost[l] < heapCost[small]) small = l;
        if (r < len && heapCost[r] < heapCost[small]) small = r;
        if (small === idx) break;
        [heapState[idx], heapState[small]] = [heapState[small], heapState[idx]];
        [heapCost[idx], heapCost[small]] = [heapCost[small], heapCost[idx]];
        idx = small;
      }
    }
    return top;
  };

  const heur = (gx, gy) => Math.hypot(gx - eCell.x, gy - eCell.y);
  const seedCell = (gx, gy, baseCost = 0) => {
    if (gx < 0 || gy < 0 || gx >= gw || gy >= gh || grid[gy * gw + gx] === 2) return;
    const cell = gy * gw + gx;
    const hVal = heur(gx, gy);
    for (let d = 0; d < 8; d++) {
      const st = cell * 8 + d;
      if (baseCost < dist[st]) {
        dist[st] = baseCost;
        pushHeap(st, baseCost + hVal);
      }
    }
  };

  seedCell(sCell.x, sCell.y, 0);
  if (fromRect && normDistToRect(startPt, fromRect) <= 0.002) {
    const fx0 = Math.max(0, Math.floor((fromRect.x * W - step - wx0) / step));
    const fy0 = Math.max(0, Math.floor((fromRect.y * H - step - wy0) / step));
    const fx1 = Math.min(gw - 1, Math.ceil(((fromRect.x + fromRect.w) * W + step - wx0) / step));
    const fy1 = Math.min(gh - 1, Math.ceil(((fromRect.y + fromRect.h) * H + step - wy0) / step));
    for (let x = fx0; x <= fx1; x++) {
      if (grid[fy0 * gw + x] === 1) seedCell(x, fy0, 1);
      if (grid[fy1 * gw + x] === 1) seedCell(x, fy1, 1);
    }
    for (let y = fy0; y <= fy1; y++) {
      if (grid[y * gw + fx0] === 1) seedCell(fx0, y, 1);
      if (grid[y * gw + fx1] === 1) seedCell(fx1, y, 1);
    }
  }

  let goalState = -1;
  let iters = 0;
  const MAX_ITERS = 45000;
  while (heapState.length && iters++ < MAX_ITERS) {
    const st = popHeap();
    const dir = st & 7;
    const cell = st >> 3;
    if (isGoal[cell]) {
      goalState = st;
      break;
    }
    const cx = cell % gw;
    const cy = (cell - cx) / gw;
    const gCost = dist[st];

    for (let nd = 0; nd < 8; nd++) {
      const [dx, dy, lenMult] = dirs[nd];
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const nCell = ny * gw + nx;
      const cType = grid[nCell];
      if (cType === 2) continue;
      const terrain = cType === 1 ? 1 : 18;
      const turnPenalty = nd === dir ? 0 : nd < 4 ? 4 : 6;
      const candG = gCost + terrain * lenMult + turnPenalty;
      const nSt = nCell * 8 + nd;
      if (candG < dist[nSt]) {
        dist[nSt] = candG;
        parent[nSt] = st;
        pushHeap(nSt, candG + heur(nx, ny));
      }
    }
  }
  if (goalState < 0) return null;

  const rawPts = [];
  for (let cur = goalState; cur !== -1; cur = parent[cur]) {
    const cell = cur >> 3;
    const gx = cell % gw;
    const gy = (cell - gx) / gw;
    rawPts.push({
      x: Math.max(0, Math.min(1, (wx0 + gx * step + step * 0.5) / W)),
      y: Math.max(0, Math.min(1, (wy0 + gy * step + step * 0.5) / H)),
    });
  }
  rawPts.reverse();
  if (rawPts.length < 2) return null;

  const rawPx = rawPts.map((p) => ({ x: p.x * W, y: p.y * H }));
  const eps = Math.max(4, step * 1.8);
  const simPx = simplifyPolygon(rawPx, eps);
  const routed = (simPx.length >= 2 ? simPx : [rawPx[0], rawPx.at(-1)]).map((p) => ({
    x: Math.max(0, Math.min(1, p.x / W)),
    y: Math.max(0, Math.min(1, p.y / H)),
  }));
  if (polyCutsObstacle(routed, obstacleRects)) return null;
  const cov = measurePolyInkCoverage(fullData, W, H, routed, globalBg, fromRect, toRect, 6, obstacleRects, containerRims);
  return cov >= 0.4 ? routed : null;
}

/**
 * Pixel-refine Stage 3 arrow edges that only have 2 coarse endpoints so L/U/curved bends
 * trace real arrow pixels while routing around unrelated box interiors, and reject low-ink or
 * node-cutting hallucinated edges cleanly.
 */
export async function refineArrowEdges(imageBuffer, edges = [], nodes = []) {
  if (!imageBuffer || !edges.length) return edges;

  const img = await loadImage(imageBuffer);
  const W = img.width;
  const H = img.height;
  const full = createCanvas(W, H);
  const g = full.getContext('2d');
  g.drawImage(img, 0, 0);
  const fullData = g.getImageData(0, 0, W, H).data;
  const globalBg = estimateBackground(fullData, W, H);

  const nodeRectById = new Map();
  for (const n of nodes) {
    if (!n?.rect) continue;
    if (n.id) nodeRectById.set(n.id, n.rect);
    if (n.tempId) nodeRectById.set(n.tempId, n.rect);
  }

  return edges.map((edge) => {
    if (!edge?.rect) return edge;

    const fromRect = edge.fromTempId ? nodeRectById.get(edge.fromTempId) : null;
    const toRect = edge.toTempId ? nodeRectById.get(edge.toTempId) : null;
    const obstacleRects = getObstacleRects(nodes, fromRect, toRect);
    const containerRims = getContainerRimRects(nodes, fromRect, toRect);

    if (Array.isArray(edge.polygon) && edge.polygon.length >= 3) {
      const fromDist = fromRect ? normDistToRect(edge.polygon[0], fromRect) : 0;
      const toDist = toRect ? normDistToRect(edge.polygon.at(-1), toRect) : 0;
      const endpointsValid = fromDist <= 0.08 && toDist <= 0.08;
      if (endpointsValid) {
        const cuts = polyCutsObstacle(edge.polygon, obstacleRects);
        const cov = measurePolyInkCoverage(fullData, W, H, edge.polygon, globalBg, fromRect, toRect, 6, obstacleRects, containerRims);
        if (!cuts && cov >= 0.42) return edge;

        const snapped = snapOrthogonalPolyToInk(fullData, W, H, edge.polygon, globalBg, fromRect, toRect);
        const snappedCov = measurePolyInkCoverage(fullData, W, H, snapped, globalBg, fromRect, toRect, 6, obstacleRects, containerRims);
        const sFromOk = !fromRect || normDistToRect(snapped[0], fromRect) <= 0.08;
        const sToOk = !toRect || normDistToRect(snapped.at(-1), toRect) <= 0.08;
        const sCuts = polyCutsObstacle(snapped, obstacleRects);
        if (sFromOk && sToOk && !sCuts && snappedCov >= Math.max(0.42, cov + 0.15)) {
          return { ...edge, polygon: snapped, pathType: 'polyline', refined: 'edge' };
        }

        const routed = routeInkPath({
          fullData, W, H, globalBg,
          startPt: edge.polygon[0], endPt: edge.polygon.at(-1),
          fromRect, toRect, edgeRect: edge.rect, obstacleRects, containerRims,
        });
        if (routed) {
          return { ...edge, polygon: routed, pathType: 'polyline', refined: 'edge' };
        }
        if (cuts || cov < 0.3) {
          return { ...edge, invalidEdge: true };
        }
        return edge;
      }
      if (Math.max(fromDist, toDist) > 0.15) {
        return { ...edge, invalidEdge: true };
      }
    }

    const expStart = edge.polygon?.[0] || (fromRect ? { x: fromRect.x + fromRect.w / 2, y: fromRect.y + fromRect.h / 2 } : null);
    const expEnd = edge.polygon?.at(-1) || (toRect ? { x: toRect.x + toRect.w / 2, y: toRect.y + toRect.h / 2 } : null);
    const hadDisconnectedPoly =
      Array.isArray(edge.polygon) &&
      edge.polygon.length >= 3 &&
      ((fromRect && normDistToRect(edge.polygon[0], fromRect) > 0.08) ||
        (toRect && normDistToRect(edge.polygon.at(-1), toRect) > 0.08));

    const tryValidateFallback = () => {
      if (hadDisconnectedPoly) return { ...edge, invalidEdge: true };
      if (!Array.isArray(edge.polygon) || edge.polygon.length < 2) return { ...edge, invalidEdge: true };
      const cuts = polyCutsObstacle(edge.polygon, obstacleRects);
      const cov = measurePolyInkCoverage(fullData, W, H, edge.polygon, globalBg, fromRect, toRect, 6, obstacleRects, containerRims);
      if (cuts || cov < 0.3) return { ...edge, invalidEdge: true };
      return edge;
    };

    const px = { x: edge.rect.x * W, y: edge.rect.y * H, w: edge.rect.w * W, h: edge.rect.h * H };
    const endDist = (pt, expPt, rect) => {
      if (rect) return normDistToRect(pt, rect);
      if (expPt) return Math.hypot(pt.x - expPt.x, pt.y - expPt.y);
      return Infinity;
    };

    if (Math.max(px.w, px.h) >= 6) {
      const mx = Math.max(8, Math.min(28, px.w * 0.16));
      const my = Math.max(8, Math.min(28, px.h * 0.16));
      const wx0 = Math.max(0, Math.floor(px.x - mx));
      const wy0 = Math.max(0, Math.floor(px.y - my));
      const wx1 = Math.min(W, Math.ceil(px.x + px.w + mx));
      const wy1 = Math.min(H, Math.ceil(px.y + px.h + my));
      const ww = wx1 - wx0;
      const wh = wy1 - wy0;

      if (ww >= 8 && wh >= 8) {
        const win = g.getImageData(wx0, wy0, ww, wh);
        const bg = sampleRingBackground(win.data, ww, wh, 0, 0, ww - 1, wh - 1, globalBg);
        const local = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };

        const traceWithMask = (mask) => {
          clearNodeInteriorsInWindow(mask, ww, wh, wx0, wy0, W, H, nodes, 2);
          return extractEdgePolyline(mask, ww, wh, wx0, wy0, W, H, local);
        };

        let traced = traceWithMask(inkMask(win.data, ww, wh, bg));
        if (traced.length < 3) {
          traced = traceWithMask(inkMask(win.data, ww, wh, bg, SOFT_DIFF_THRESHOLD));
        }

        if (traced.length >= 2) {
          const fwdMax = Math.max(endDist(traced[0], expStart, fromRect), endDist(traced.at(-1), expEnd, toRect));
          const revMax = Math.max(endDist(traced.at(-1), expStart, fromRect), endDist(traced[0], expEnd, toRect));
          const ordered = revMax < fwdMax ? [...traced].reverse() : traced;
          if (Math.min(fwdMax, revMax) <= 0.065 && !polyCutsObstacle(ordered, obstacleRects)) {
            const tracedCov = measurePolyInkCoverage(fullData, W, H, ordered, globalBg, fromRect, toRect, 6, obstacleRects, containerRims);
            if (tracedCov >= 0.35) {
              return { ...edge, polygon: ordered, pathType: 'polyline', refined: 'edge' };
            }
          }
        }
      }
    }

    const routed = routeInkPath({
      fullData, W, H, globalBg,
      startPt: expStart, endPt: expEnd,
      fromRect, toRect, edgeRect: edge.rect, obstacleRects, containerRims,
    });
    if (routed) {
      return { ...edge, polygon: routed, pathType: 'polyline', refined: 'edge' };
    }

    return tryValidateFallback();
  });
}
