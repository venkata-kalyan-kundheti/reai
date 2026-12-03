import { iou } from '../vision/regions.js';

const MAX_TILES = 5;
const OVERLAP = 0.12;
const TALL_RATIO = 2.2;
const CONTAINER_ROLES = new Set(['container', 'stage', 'diagram', 'table']);
const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);

function roleGroup(item) {
  const role = String(item?.role || '');
  const st = String(item?.shape_type || item?.shapeType || '');
  if (EDGE_ROLES.has(role) || st === 'arrow') return 'edge';
  if (CONTAINER_ROLES.has(role)) return 'container';
  return 'node';
}

function containment(inner, outer) {
  const ix = Math.max(0, Math.min(inner.x + inner.w, outer.x + outer.w) - Math.max(inner.x, outer.x));
  const iy = Math.max(0, Math.min(inner.y + inner.h, outer.y + outer.h) - Math.max(inner.y, outer.y));
  const a = inner.w * inner.h;
  return a > 0 ? (ix * iy) / a : 0;
}

export function padNormalizedRect(rect, padFrac = 0.06, minPad = 0.02) {
  const px = Math.max(minPad, rect.w * padFrac);
  const py = Math.max(minPad, rect.h * padFrac);
  const x = Math.max(0, rect.x - px);
  const y = Math.max(0, rect.y - py);
  const x2 = Math.min(1, rect.x + rect.w + px);
  const y2 = Math.min(1, rect.y + rect.h + py);
  return { x, y, w: Math.max(0.01, x2 - x), h: Math.max(0.01, y2 - y) };
}

/**
 * Very tall / very wide images (long screenshots, banners) are read in overlapping slices so the
 * model sees each part at useful resolution. Tiles are in normalized full-image coordinates.
 */
export function planTiles(width, height) {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long / short <= TALL_RATIO) return [{ x: 0, y: 0, w: 1, h: 1 }];

  const vertical = height >= width;
  const sliceLen = short * 1.6; // each slice is about 1 : 1.6
  const step = sliceLen * (1 - OVERLAP);
  const tiles = [];
  for (let start = 0; start < long - 1 && tiles.length < MAX_TILES; start += step) {
    const end = Math.min(long, start + sliceLen);
    const a = start / long;
    const l = (end - start) / long;
    tiles.push(vertical ? { x: 0, y: a, w: 1, h: l } : { x: a, y: 0, w: l, h: 1 });
    if (end >= long) break;
  }
  // make sure the last tile reaches the end if we hit the cap
  const last = tiles[tiles.length - 1];
  if (vertical && last.y + last.h < 1) last.h = 1 - last.y;
  if (!vertical && last.x + last.w < 1) last.w = 1 - last.x;
  return tiles;
}

/**
 * A cols x rows grid of overlapping tiles covering the whole image (used to re-read dense images at
 * higher effective resolution). `overlap` is the fraction of a tile shared with its neighbour.
 */
export function planGrid(cols = 2, rows = 2, overlap = 0.15) {
  const size = (n) => (n === 1 ? 1 : 1 / (n - (n - 1) * overlap));
  const sw = size(cols);
  const sh = size(rows);
  const tiles = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({ x: cols === 1 ? 0 : (c * (1 - sw)) / (cols - 1), y: rows === 1 ? 0 : (r * (1 - sh)) / (rows - 1), w: sw, h: sh });
    }
  }
  return tiles;
}

/**
 * Plan targeted high-res crops for Stage 2 when Stage 1 sees complex containers/diagrams/subregions,
 * or fall back to an overlapping grid when the dense workflow fills the whole canvas without separate subregions.
 */
export function planComplexCrops(analysis, width, height, { maxCrops = 10 } = {}) {
  const regions = analysis?.regions || [];
  const candidates = [];

  for (const r of regions) {
    if (!r.rect) continue;
    const area = r.rect.w * r.rect.h;
    const isContainer = CONTAINER_ROLES.has(r.role) || Boolean(r.is_complex || r.isComplex);
    if (!isContainer) continue;
    if (area < 0.025 || area > 0.72) continue;
    if (r.rect.w * width < 120 || r.rect.h * height < 120) continue;

    // Prioritize containers marked complex, with >= 2 child regions, or with low-confidence children.
    const children = regions.filter((c) => c !== r && c.rect && containment(c.rect, r.rect) >= 0.65);
    const hasLowChild = children.some((c) => c.confidence === 'low');
    if (r.is_complex || r.isComplex || r.confidence === 'low' || children.length >= 2 || r.role === 'diagram') {
      candidates.push({ r, area, childCount: children.length });
    } else if (hasLowChild) {
      candidates.push({ r, area, childCount: children.length });
    }
  }

  // Deduplicate near-identical semantic crops (prefer smaller tighter subregions over sprawling outer boxes if redundant).
  candidates.sort((a, b) => a.area - b.area);
  const picked = [];
  for (const cand of candidates) {
    const dup = picked.some((p) => iou(p.r.rect, cand.r.rect) > 0.72);
    if (dup) continue;
    // Skip a bigger container only if existing smaller crops already cover >= 80% of its area.
    const coveredBySmall = picked.reduce((acc, p) => {
      if (containment(p.r.rect, cand.r.rect) >= 0.75) return acc + p.area;
      return acc;
    }, 0);
    if (coveredBySmall >= cand.area * 0.8) continue;
    picked.push(cand);
    if (picked.length >= maxCrops) break;
  }

  if (picked.length > 0) {
    const crops = picked.map((p) => ({
      ...padNormalizedRect(p.r.rect, 0.06, 0.02),
      cropContext: { label: p.r.label, figure: p.r.figure },
    }));

    // Check if many uncovered nodes remain outside these semantic crops; if so, add a grid fallback instead.
    const uncovered = regions.filter(
      (r) => r.rect && !crops.some((c) => containment(r.rect, c) >= 0.5)
    );
    const uncoveredComplex = uncovered.filter((r) => r.confidence === 'low').length;
    if (uncovered.length < 10 && uncoveredComplex < 3) {
      return { mode: 'crops', tiles: crops };
    }
    // If large complex areas remain outside semantic subregions, include cluster/tile crops for them up to cap.
    const extraGrid = planGrid(2, 2, 0.15).filter((tile) =>
      uncovered.filter((r) => containment(r.rect, tile) >= 0.5).length >= 3
    );
    const mergedTiles = [...crops, ...extraGrid].slice(0, maxCrops);
    return { mode: 'crops', tiles: mergedTiles };
  }

  // No separate sub-containers found (single monolithic workflow or distributed nodes): use overlapping grid.
  const useFineGrid = regions.length >= 28 || (width * height >= 2400 * 1800 && regions.length >= 18);
  if (useFineGrid) {
    const tiles = height > width * 1.15 ? planGrid(2, 3, 0.18) : planGrid(3, 2, 0.18);
    return { mode: 'grid', tiles };
  }
  return { mode: 'grid', tiles: planGrid(2, 2, 0.15) };
}

/** Tile-relative rect -> full-image rect. */
export function mapRectFromTile(rect, tile) {
  return { x: tile.x + rect.x * tile.w, y: tile.y + rect.y * tile.h, w: rect.w * tile.w, h: rect.h * tile.h };
}

const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function similarText(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if ((a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b))) return true;
  const wa = new Set(a.split(' ').filter((w) => w.length >= 2));
  const wb = new Set(b.split(' ').filter((w) => w.length >= 2));
  if (!wa.size || !wb.size) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.min(wa.size, wb.size) >= 0.5;
}

function isDuplicate(a, b, textKey) {
  if (textKey === 'label' && roleGroup(a) !== roleGroup(b)) return false;
  const na = norm(a[textKey]);
  const nb = norm(b[textKey]);
  const overlap = iou(a.rect, b.rect);
  if (na === nb) {
    if (overlap > 0.35) return true;
    const ca = centre(a.rect);
    const cb = centre(b.rect);
    // Only merge identical labels when practically co-located; never merge adjacent identical nodes ("MUX", "Check").
    return Math.hypot(ca.x - cb.x, ca.y - cb.y) < 0.015 && (overlap > 0.1 || Math.abs(a.rect.w - b.rect.w) < 0.02);
  }
  return overlap > 0.78 && similarText(na, nb);
}

function isBetterItem(candidate, existing, textKey) {
  if (existing.clippedFromEdge && !candidate.clippedFromEdge) return true;
  if (candidate.clippedFromEdge && !existing.clippedFromEdge) return false;
  if (existing.confidence === 'low' && candidate.confidence !== 'low') return true;
  if (candidate.confidence === 'low' && existing.confidence !== 'low') return false;
  if (candidate.fromZoomedCrop && !existing.fromZoomedCrop) return true;
  if (existing.fromZoomedCrop && !candidate.fromZoomedCrop) return false;
  const candScore = (candidate.next?.length || 0) * 15 + (candidate.description ? norm(candidate.description).length : norm(candidate[textKey]).length);
  const existScore = (existing.next?.length || 0) * 15 + (existing.description ? norm(existing.description).length : norm(existing[textKey]).length);
  return candScore > existScore;
}

/** Merge per-tile model output into one result, removing what the overlap saw twice. */
export function mergeTileResults(results) {
  const textBlocks = [];
  const regions = [];
  for (const r of results) {
    for (const t of r.textBlocks || []) {
      const idx = textBlocks.findIndex((x) => isDuplicate(x, t, 'text'));
      if (idx < 0) textBlocks.push(t);
      else if (isBetterItem(t, textBlocks[idx], 'text')) textBlocks[idx] = t;
    }
    for (const g of r.regions || []) {
      const idx = regions.findIndex((x) => isDuplicate(x, g, 'label'));
      if (idx < 0) regions.push(g);
      else if (isBetterItem(g, regions[idx], 'label')) regions[idx] = g;
    }
  }
  return { textBlocks, regions };
}

/** Merge Stage 1 whole-image analysis with Stage 2 zoomed crop outputs (preferring zoomed crop detail inside cropped regions). */
export function mergeStageWithCrops(first, cropResults) {
  const taggedFirst = {
    textBlocks: first.textBlocks || [],
    regions: first.regions || [],
  };
  const taggedCrops = cropResults.map((res) => ({
    textBlocks: res.textBlocks || [],
    regions: (res.regions || []).map((r) => ({ ...r, fromZoomedCrop: true })),
  }));
  return mergeTileResults([taggedFirst, ...taggedCrops]);
}
