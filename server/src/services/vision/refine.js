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
const MIN_IOU = 0.3; // the corrected box must still clearly be "the same object"
const AREA_RATIO = [0.35, 3.2]; // ...and of a similar size

/* ------------------------------------------------------------------ pixels */

/** Most common (quantised) colour on the outer ring of the window = the local background. */
function estimateBackground(data, w, h) {
  const counts = new Map();
  const sum = new Map();
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    const key = (data[i] >> 5) * 64 + (data[i + 1] >> 5) * 8 + (data[i + 2] >> 5);
    counts.set(key, (counts.get(key) || 0) + 1);
    const s = sum.get(key) || [0, 0, 0];
    s[0] += data[i]; s[1] += data[i + 1]; s[2] += data[i + 2];
    sum.set(key, s);
  };
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); if (h > 2) { add(x, 1); add(x, h - 2); } }
  for (let y = 0; y < h; y++) { add(0, y); add(w - 1, y); if (w > 2) { add(1, y); add(w - 2, y); } }
  let best = null;
  for (const [k, c] of counts) if (!best || c > best.c) best = { k, c };
  const s = sum.get(best.k);
  return [s[0] / best.c, s[1] / best.c, s[2] / best.c];
}

function inkMask(data, w, h, bg) {
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const d = Math.max(Math.abs(data[i * 4] - bg[0]), Math.abs(data[i * 4 + 1] - bg[1]), Math.abs(data[i * 4 + 2] - bg[2]));
    m[i] = d > DIFF_THRESHOLD && data[i * 4 + 3] > 40 ? 1 : 0;
  }
  return m;
}

/** Pixels reachable from the window edge through background are "outside"; everything else is solid. */
function solidFromMask(mask, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (x, y) => {
    const i = y * w + x;
    if (!mask[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; }
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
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

/** Connected components -> bounding boxes. */
export function components(mask, w, h, eight = false) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const out = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || seen[s]) continue;
    let sp = 0;
    stack[sp++] = s;
    seen[s] = 1;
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
          if (mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    out.push({ minX, minY, maxX, maxY, count });
  }
  return out;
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
  const maxSteps = (maxX - minX + maxY - minY + 4) * 4;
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

/**
 * Extract a simplified contour polygon from a connected component on the mask.
 * Returns normalized [{x, y}] points (0-1 relative to the full image), or [].
 */
export function extractContour(mask, w, h, component, wx0, wy0, imgW, imgH, { maxPoints = 24, minPoints = 4 } = {}) {
  const boundary = traceBoundary(mask, w, h, component);
  if (boundary.length < minPoints) return [];

  let epsilon = Math.max(1, Math.min(component.maxX - component.minX, component.maxY - component.minY) * 0.02);
  let simplified = simplifyPolygon(boundary, epsilon);
  let attempts = 0;
  while (simplified.length > maxPoints && attempts < 10) {
    epsilon *= 1.5;
    simplified = simplifyPolygon(boundary, epsilon);
    attempts++;
  }
  if (simplified.length < minPoints) return [];

  return simplified.map(p => ({
    x: Math.max(0, Math.min(1, (wx0 + p.x) / imgW)),
    y: Math.max(0, Math.min(1, (wy0 + p.y) / imgH)),
  }));
}

/**
 * Extract a simplified polyline spine from ink pixels in a window (for arrows/wires/buses).
 * Returns normalized [{x, y}] points, or [].
 */
function extractEdgePolyline(mask, w, h, wx0, wy0, imgW, imgH) {
  const pts = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) pts.push({ x, y });
    }
  }
  if (pts.length < 4) return [];

  let maxDist = 0, a = 0, b = 0;
  const step = Math.max(1, Math.floor(pts.length / 200));
  for (let i = 0; i < pts.length; i += step) {
    for (let j = i + step; j < pts.length; j += step) {
      const d = (pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2;
      if (d > maxDist) { maxDist = d; a = i; b = j; }
    }
  }

  const ax = pts[a].x, ay = pts[a].y, bx = pts[b].x, by = pts[b].y;
  const len = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2);
  if (len < 4) return [];

  const numSamples = Math.min(12, Math.max(4, Math.round(len / 15)));
  const polyline = [];
  for (let s = 0; s <= numSamples; s++) {
    const t = s / numSamples;
    const cx = ax + t * (bx - ax);
    const cy = ay + t * (by - ay);
    let bestDist = Infinity, bestPt = null;
    const searchR = len / numSamples;
    for (const p of pts) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d < searchR && d < bestDist) { bestDist = d; bestPt = p; }
    }
    if (bestPt) {
      polyline.push({
        x: Math.max(0, Math.min(1, (wx0 + bestPt.x) / imgW)),
        y: Math.max(0, Math.min(1, (wy0 + bestPt.y) / imgH)),
      });
    }
  }

  const deduped = [polyline[0]];
  for (let i = 1; i < polyline.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(polyline[i].x - prev.x, polyline[i].y - prev.y) > 0.003) {
      deduped.push(polyline[i]);
    }
  }
  return deduped.length >= 2 ? deduped : [];
}

function shapeCandidate(mask, w, h, model) {
  const solid = solidFromMask(mask, w, h);
  const r = Math.max(2, Math.min(6, Math.round(Math.min(model.w, model.h) * 0.04)));
  const eroded = erode(solid, w, h, r);
  let best = null;
  for (const c of components(eroded, w, h)) {
    const rect = toRect({ minX: Math.max(0, c.minX - r), minY: Math.max(0, c.minY - r), maxX: Math.min(w - 1, c.maxX + r), maxY: Math.min(h - 1, c.maxY + r) });
    if (!plausible(rect, model)) continue;
    const score = iou(rect, model);
    if (!best || score > best.score) best = { rect, score, kind: 'shape', component: c, solidMask: solid };
  }
  return best;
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
  const shape = shapeCandidate(mask, w, h, model);
  if (mode === 'shape') return shape || textCandidate(mask, w, h, model);

  const text = textCandidate(mask, w, h, model);
  if (shape && shape.score >= 0.5) return shape;
  if (shape && text) return shape.score >= text.score ? shape : text;
  return shape || text;
}

/* ------------------------------------------------------------------ image-level API */

const MODE_BY_ROLE = {
  node: 'shape', region: 'shape', cell: 'shape', series: 'auto',
  label: 'text', axis: 'text', legend: 'auto',
};

/**
 * Refine a list of items `{ rect (normalized), role?, mode?, shapeType? }` against an image.
 * Returns new items with `rect` corrected, `polygon` added, and `refined: 'shape'|'text'|'edge'`.
 * Edges (arrows) now get polyline extraction instead of being skipped.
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
    if (!item.rect) return item;

    const isEdge = role === 'edge' || role === 'bus';

    const px = { x: item.rect.x * W, y: item.rect.y * H, w: item.rect.w * W, h: item.rect.h * H };
    if (px.w < 6 || px.h < 6) return item;

    // local window: the model's box plus a generous margin
    const mx = Math.max(10, px.w * 0.3);
    const my = Math.max(10, px.h * 0.3);
    const wx0 = Math.max(0, Math.floor(px.x - mx));
    const wy0 = Math.max(0, Math.floor(px.y - my));
    const wx1 = Math.min(W, Math.ceil(px.x + px.w + mx));
    const wy1 = Math.min(H, Math.ceil(px.y + px.h + my));
    if (wx1 - wx0 < 8 || wy1 - wy0 < 8) return item;

    const win = g.getImageData(wx0, wy0, wx1 - wx0, wy1 - wy0);

    if (isEdge) {
      // For edges/arrows: extract a polyline spine through the ink pixels
      const bg = estimateBackground(win.data, win.width, win.height);
      const edgeMask = inkMask(win.data, win.width, win.height, bg);
      const polyline = extractEdgePolyline(edgeMask, win.width, win.height, wx0, wy0, W, H);
      if (polyline.length >= 2) {
        return { ...item, polygon: polyline, pathType: 'polyline', refined: 'edge' };
      }
      return item;
    }

    const local = { x: px.x - wx0, y: px.y - wy0, w: px.w, h: px.h };
    const res = refineInWindow(win, local, mode);
    if (!res) return item;

    const padPx = res.kind === 'text' ? textPadPx : shapePadPx;
    const x = Math.max(0, wx0 + res.rect.x - padPx);
    const y = Math.max(0, wy0 + res.rect.y - padPx);
    const x2 = Math.min(W, wx0 + res.rect.x + res.rect.w + padPx);
    const y2 = Math.min(H, wy0 + res.rect.y + res.rect.h + padPx);
    const newRect = { x: x / W, y: y / H, w: (x2 - x) / W, h: (y2 - y) / H };

    // Extract contour polygon for shape-type refinements
    let polygon = [];
    let pathType = 'rect';
    if (res.kind === 'shape' && res.component && res.solidMask) {
      polygon = extractContour(res.solidMask, win.width, win.height, res.component, wx0, wy0, W, H);
      if (polygon.length >= 4) pathType = 'polygon';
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
