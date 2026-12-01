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

/** Convert normalized polygon [{x, y}] to SVG points string "x1,y1 x2,y2 ..." */
export function polyToSvgPoints(polygon, pageW, pageH) {
  if (!polygon?.length) return '';
  return polygon.map(p => `${p.x * pageW},${p.y * pageH}`).join(' ');
}

/** Convert normalized polyline [{x, y}] to a smooth SVG path */
export function polylineToSvgPath(polyline, pageW, pageH) {
  if (!polyline?.length) return '';
  const pts = polyline.map(p => ({ x: p.x * pageW, y: p.y * pageH }));
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M${pts[0].x} ${pts[0].y}L${pts[1].x} ${pts[1].y}`;
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const p1 = pts[i];
    if (i < pts.length - 1) {
      const mx = (p1.x + pts[i + 1].x) / 2;
      const my = (p1.y + pts[i + 1].y) / 2;
      d += `Q${p1.x} ${p1.y} ${mx} ${my}`;
    } else {
      d += `L${p1.x} ${p1.y}`;
    }
  }
  return d;
}

/** Convert normalized polygon [{x, y}] to a closed SVG path string */
export function polyToSvgPath(polygon, pageW, pageH) {
  if (!polygon?.length || polygon.length < 3) return '';
  const pts = polygon.map(p => ({ x: p.x * pageW, y: p.y * pageH }));
  return `M${pts.map(p => `${p.x} ${p.y}`).join('L')}Z`;
}

