import { regionId } from '../../utils/ids.js';

const clamp01 = (n) => Math.max(0, Math.min(1, n));
const MAX_REGIONS_PER_PAGE = 60;
const MIN_AREA = 0.0003; // 0.03% of the page
const MAX_AREA = 0.85;

/** Gemini boxes are [ymin, xmin, ymax, xmax] on a 0-1000 grid. -> normalized {x,y,w,h}. */
export function boxToRect(box) {
  if (!Array.isArray(box) || box.length !== 4 || box.some((n) => !Number.isFinite(Number(n)))) return null;
  let [ymin, xmin, ymax, xmax] = box.map(Number);
  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];
  const x = clamp01(xmin / 1000);
  const y = clamp01(ymin / 1000);
  const w = clamp01(xmax / 1000) - x;
  const h = clamp01(ymax / 1000) - y;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

export function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Turn raw model output for one page into clean region records.
 * Drops invalid / tiny / giant / near-duplicate boxes and caps the count.
 * `raw` items: { label, role, description, box_2d | rect, seq, figure }
 */
export function normalizeRegions(raw = [], page) {
  const out = [];
  for (const item of raw) {
    const rect = item.rect || boxToRect(item.box_2d);
    if (!rect) continue;
    const area = rect.w * rect.h;
    if (area < MIN_AREA || area > MAX_AREA) continue;
    if (out.some((o) => iou(o.rect, rect) > 0.85)) continue;

    const label = String(item.label || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!label) continue;
    out.push({
      rect,
      confidence: item.confidence === 'low' ? 'low' : 'high',
      next: Array.isArray(item.next) ? item.next.map((n) => String(n)).filter(Boolean).slice(0, 8) : [],
      label,
      role: String(item.role || 'region').slice(0, 24),
      description: String(item.description || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      seq: Number.isFinite(Number(item.seq)) ? Math.max(0, Math.round(Number(item.seq))) : 0,
      figure: String(item.figure || '').slice(0, 80),
      shapeType: String(item.shape_type || item.shapeType || 'rect').slice(0, 20),
      polygon: item.polygon || [],
      pathType: item.pathType || 'rect',
    });
    if (out.length >= MAX_REGIONS_PER_PAGE) break;
  }

  assignFlowOrder(out);

  // Reading order inside a figure: explicit flow number first, then top-to-bottom, left-to-right.
  out.sort((a, b) => (a.seq || 1e6) - (b.seq || 1e6) || a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  return out.map((r, i) => ({ ...r, chunkId: regionId(page, i) }));
}

const key = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * When the model reports arrows as "this part flows into these parts" but gave no step numbers,
 * derive the step order by walking the graph from its start nodes (breadth first, cycle safe).
 * Mutates `regions`. Parts that are not in the graph keep seq 0.
 */
export function assignFlowOrder(regions) {
  if (regions.some((r) => r.seq > 0) || !regions.some((r) => r.next?.length)) return regions;

  const byLabel = new Map();
  regions.forEach((r, i) => byLabel.set(key(r.label), i));
  const out = regions.map((r) => (r.next || []).map((l) => byLabel.get(key(l))).filter((i) => i !== undefined));
  const incoming = new Array(regions.length).fill(0);
  out.forEach((targets) => targets.forEach((t) => incoming[t]++));

  const inGraph = (i) => out[i].length > 0 || incoming[i] > 0;
  const spatial = (a, b) => regions[a].rect.y - regions[b].rect.y || regions[a].rect.x - regions[b].rect.x;
  let roots = regions.map((_, i) => i).filter((i) => out[i].length > 0 && incoming[i] === 0).sort(spatial);
  if (!roots.length) roots = regions.map((_, i) => i).filter(inGraph).sort(spatial).slice(0, 1); // pure cycle

  const seen = new Set();
  const queue = [...roots];
  let n = 0;
  while (queue.length) {
    const i = queue.shift();
    if (seen.has(i)) continue;
    seen.add(i);
    regions[i].seq = ++n;
    queue.push(...out[i].filter((t) => !seen.has(t)).sort(spatial));
  }
  return regions;
}

/**
 * Fix boxes that are in the wrong place: if a part's label matches a text chunk exactly (the PDF's own
 * text layer) but that text is outside the model's box, move the box (same size) so it is centred on the text.
 * Boxes that already contain their label are left alone.
 */
export function snapRegionsToText(regions, textChunks) {
  const byText = new Map();
  for (const c of textChunks) if (c.type !== 'image_region') byText.set(key(c.text), c);

  return regions.map((r) => {
    const chunk = byText.get(key(r.label));
    if (!chunk?.bbox) return r;
    const c = centre(chunk.bbox);
    const inside = c.x >= r.rect.x && c.x <= r.rect.x + r.rect.w && c.y >= r.rect.y && c.y <= r.rect.y + r.rect.h;
    if (inside) return r;
    const x = Math.min(1 - r.rect.w, Math.max(0, c.x - r.rect.w / 2));
    const y = Math.min(1 - r.rect.h, Math.max(0, c.y - r.rect.h / 2));
    return { ...r, rect: { ...r.rect, x, y }, snapped: true };
  });
}

/** Region -> Chunk document (same shape as text chunks so highlighting/linking just works). */
export function regionToChunk(region, { documentId, page, order }) {
  const text = region.description ? `${region.label}: ${region.description}` : region.label;
  return {
    documentId,
    chunkId: region.chunkId,
    page,
    order,
    type: 'image_region',
    text,
    rects: [region.rect],
    bbox: region.rect,
    fontSize: 10,
    column: 0,
    regionRole: region.role,
    regionSeq: region.seq,
    regionConfidence: region.confidence || 'high',
    figure: region.figure,
    label: region.label,
    regionNext: region.next || [],
    regionPolygon: region.polygon || [],
    regionPathType: region.pathType || 'rect',
    regionShapeType: region.shapeType || 'rect',
  };
}
