export const clamp01 = (n) => Math.min(1, Math.max(0, n));

export function normToPx(rect, pageW, pageH) {
  if (!rect) return null;
  return {
    left: rect.x * pageW,
    top: rect.y * pageH,
    width: rect.w * pageW,
    height: rect.h * pageH,
  };
}

export function pxToNorm(rect, pageW, pageH) {
  if (!rect || !pageW || !pageH) return null;
  return {
    x: clamp01(rect.left / pageW),
    y: clamp01(rect.top / pageH),
    w: clamp01(rect.width / pageW),
    h: clamp01(rect.height / pageH),
  };
}

export function rectIntersects(r1, r2) {
  if (!r1 || !r2) return false;
  return !(
    r2.x > r1.x + r1.w ||
    r2.x + r2.w < r1.x ||
    r2.y > r1.y + r1.h ||
    r2.y + r2.h < r1.y
  );
}

export function pointInRect(x, y, rect) {
  if (!rect) return false;
  return (
    x >= rect.x &&
    x <= rect.x + rect.w &&
    y >= rect.y &&
    y <= rect.y + rect.h
  );
}

/** Hit-test normalized coordinates against a page's text chunks (checking exact line rects first, then paragraph bbox). */
export function findChunkAtPoint(pageChunks = [], x, y, pad = 0.004) {
  let best = null;
  let bestArea = Infinity;
  for (const chunk of pageChunks) {
    if (!chunk?.bbox) continue;
    const boxes = chunk.rects?.length ? chunk.rects : [chunk.bbox];
    const hit = boxes.some(
      (r) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad
    );
    if (!hit) continue;
    const area = (chunk.bbox.w || 1) * (chunk.bbox.h || 1);
    if (area < bestArea) {
      best = chunk;
      bestArea = area;
    }
  }
  if (best) return best;

  // Fallback to paragraph bbox so moving over line-spacing gaps doesn't drop paragraph hover
  for (const chunk of pageChunks) {
    const r = chunk?.bbox;
    if (!r) continue;
    if (x < r.x - pad || x > r.x + r.w + pad || y < r.y - pad || y > r.y + r.h + pad) continue;
    const area = (r.w || 1) * (r.h || 1);
    if (area < bestArea) {
      best = chunk;
      bestArea = area;
    }
  }
  return best;
}

/** Return chunks on `pageNumber` whose rects/bbox intersect a normalized selection rectangle. */
export function findChunksInRect(chunks = [], pageNumber, rect) {
  if (!rect) return [];
  return chunks.filter((c) => {
    if (c.page !== pageNumber || !c.bbox) return false;
    const boxes = c.rects?.length ? c.rects : [c.bbox];
    return boxes.some((r) => rectIntersects(r, rect));
  });
}

/** Convert normalized polygon [{x, y}] to SVG points string "x1,y1 x2,y2 ..." */
export function polyToSvgPoints(polygon, pageW, pageH) {
  if (!polygon?.length) return '';
  return polygon.map(p => `${p.x * pageW},${p.y * pageH}`).join(' ');
}

/** Convert normalized polyline [{x, y}] to an SVG path keeping sharp elbows crisp with slight corner rounding. */
export function polylineToSvgPath(polyline, pageW, pageH) {
  if (!polyline?.length) return '';
  const pts = polyline.map((p) => ({ x: p.x * pageW, y: p.y * pageH }));
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M${pts[0].x} ${pts[0].y}L${pts[1].x} ${pts[1].y}`;

  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    if (d1 < 2 || d2 < 2) {
      d += `L${curr.x} ${curr.y}`;
      continue;
    }
    const r = Math.min(10, d1 * 0.25, d2 * 0.25);
    const sx = curr.x - ((curr.x - prev.x) / d1) * r;
    const sy = curr.y - ((curr.y - prev.y) / d1) * r;
    const ex = curr.x + ((next.x - curr.x) / d2) * r;
    const ey = curr.y + ((next.y - curr.y) / d2) * r;
    d += `L${sx} ${sy}Q${curr.x} ${curr.y} ${ex} ${ey}`;
  }
  const last = pts[pts.length - 1];
  d += `L${last.x} ${last.y}`;
  return d;
}

/** Intersection-over-Union for two normalized {x, y, w, h} bounding boxes. */
export function boxIou(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function distPtToSegment(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return { dist: Math.hypot(pt.x - a.x, pt.y - a.y), t: 0, proj: { x: a.x, y: a.y } };
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: Math.hypot(pt.x - proj.x, pt.y - proj.y), t, proj };
}

/** Find the nearest projection of `pt` onto a normalized polyline. */
export function closestOnPolyline(pt, poly) {
  let best = { dist: Infinity, segIdx: 0, t: 0, proj: pt };
  for (let i = 0; i < poly.length - 1; i++) {
    const m = distPtToSegment(pt, poly[i], poly[i + 1]);
    if (m.dist < best.dist) best = { ...m, segIdx: i };
  }
  return best;
}

/** Slice the sub-polyline connecting two closestOnPolyline projections. */
export function slicePolyline(poly, m0, m1) {
  const posA = m0.segIdx + m0.t;
  const posB = m1.segIdx + m1.t;
  const pts = [m0.proj];
  if (posA <= posB) {
    for (let i = m0.segIdx + 1; i <= m1.segIdx; i++) pts.push(poly[i]);
  } else {
    for (let i = m0.segIdx; i >= m1.segIdx + 1; i--) pts.push(poly[i]);
  }
  pts.push(m1.proj);
  const dedup = [];
  for (const p of pts) {
    const prev = dedup.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.002) dedup.push(p);
  }
  return dedup;
}

/** True when a polyline is only a coarse 2-point diagonal shortcut. */
export function isDiagonalTwoPoint(poly) {
  return (
    Array.isArray(poly) &&
    poly.length === 2 &&
    Math.abs(poly[1].x - poly[0].x) > 0.025 &&
    Math.abs(poly[1].y - poly[0].y) > 0.025
  );
}

