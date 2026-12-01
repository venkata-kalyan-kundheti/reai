import { iou } from '../vision/regions.js';

const MAX_TILES = 5;
const OVERLAP = 0.12;
const TALL_RATIO = 2.2;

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

/** Tile-relative rect -> full-image rect. */
export function mapRectFromTile(rect, tile) {
  return { x: tile.x + rect.x * tile.w, y: tile.y + rect.y * tile.h, w: rect.w * tile.w, h: rect.h * tile.h };
}

const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function isDuplicate(a, b, textKey) {
  if (norm(a[textKey]) !== norm(b[textKey])) return false;
  if (iou(a.rect, b.rect) > 0.5) return true;
  const ca = centre(a.rect);
  const cb = centre(b.rect);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y) < 0.04; // same text found in the overlap of two tiles
}

/** Merge per-tile model output into one result, removing what the overlap saw twice. */
export function mergeTileResults(results) {
  const textBlocks = [];
  const regions = [];
  for (const r of results) {
    for (const t of r.textBlocks) if (!textBlocks.some((x) => isDuplicate(x, t, 'text'))) textBlocks.push(t);
    for (const g of r.regions) if (!regions.some((x) => isDuplicate(x, g, 'label'))) regions.push(g);
  }
  return { textBlocks, regions };
}
