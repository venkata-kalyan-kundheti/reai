import { regionId } from '../../utils/ids.js';

const clamp01 = (n) => Math.max(0, Math.min(1, n));
const MAX_REGIONS_PER_PAGE = 250;
const MIN_AREA = 0.00004; // allows small icons/ports on dense workflows while still dropping 2px noise dots
const MAX_AREA = 0.92;
const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
const CONTAINER_ROLES = new Set(['container', 'stage', 'diagram', 'table']);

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

function roleCategory(role, shapeType) {
  if (EDGE_ROLES.has(role) || shapeType === 'arrow') return 'edge';
  if (CONTAINER_ROLES.has(role)) return 'container';
  return 'node';
}

function validRegionSize(rect, role, shapeType) {
  const area = rect.w * rect.h;
  if (area > MAX_AREA) return false;
  if (roleCategory(role, shapeType) === 'edge') {
    return Math.max(rect.w, rect.h) >= 0.012 && Math.min(rect.w, rect.h) >= 0.0005;
  }
  return area >= MIN_AREA;
}

const key = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Fraction of `inner` rect area covered by `outer` rect. */
function containmentRatio(inner, outer) {
  const ix = Math.max(0, Math.min(inner.x + inner.w, outer.x + outer.w) - Math.max(inner.x, outer.x));
  const iy = Math.max(0, Math.min(inner.y + inner.h, outer.y + outer.h) - Math.max(inner.y, outer.y));
  const innerArea = inner.w * inner.h;
  return innerArea > 0 ? (ix * iy) / innerArea : 0;
}

/**
 * Turn raw model output for one page into clean region records.
 * Drops invalid / tiny / giant / near-duplicate boxes, resolves parent containers + ID edges, and caps count.
 * `raw` items: { id, parent_id, label, role, description, box_2d | rect, seq, next, figure, shape_type }
 */
export function normalizeRegions(raw = [], page) {
  const out = [];
  for (const item of raw) {
    const rect = item.rect || boxToRect(item.box_2d);
    if (!rect) continue;
    const role = String(item.role || 'region').slice(0, 24);
    const shapeType = String(item.shape_type || item.shapeType || 'rect').slice(0, 20);
    if (!validRegionSize(rect, role, shapeType)) continue;
    const cat = roleCategory(role, shapeType);
    if (
      out.some((o) => {
        if (roleCategory(o.role, o.shapeType) !== cat) return false;
        if (iou(o.rect, rect) <= 0.85) return false;
        // Crossing arrows can share a bounding box while connecting different node pairs.
        const samePair =
          cat !== 'edge' ||
          (!o.fromTempId && !item.fromTempId) ||
          (o.fromTempId === item.fromTempId && o.toTempId === item.toTempId);
        return samePair;
      })
    ) {
      continue;
    }

    const label = String(item.label || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!label) continue;
    out.push({
      rect,
      confidence: item.confidence === 'low' ? 'low' : 'high',
      tempId: item.id || item.tempId ? String(item.id || item.tempId).trim().slice(0, 48) : '',
      parentTempId: item.parent_id || item.parentId ? String(item.parent_id || item.parentId).trim().slice(0, 48) : '',
      fromTempId: item.fromTempId ? String(item.fromTempId).trim().slice(0, 48) : '',
      toTempId: item.toTempId ? String(item.toTempId).trim().slice(0, 48) : '',
      next: Array.isArray(item.next) ? item.next.map((n) => String(n).trim()).filter(Boolean).slice(0, 12) : [],
      label,
      role,
      description: String(item.description || '').replace(/\s+/g, ' ').trim().slice(0, 1000),
      seq: Number.isFinite(Number(item.seq)) ? Math.max(0, Math.round(Number(item.seq))) : 0,
      figure: String(item.figure || '').slice(0, 80),
      shapeType,
      polygon: item.polygon || [],
      pathType: item.pathType || 'rect',
    });
    if (out.length >= MAX_REGIONS_PER_PAGE) break;
  }

  assignFlowOrder(out);

  // Reading order inside a figure: explicit flow number first, then top-to-bottom, left-to-right.
  out.sort((a, b) => (a.seq || 1e6) - (b.seq || 1e6) || a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const withIds = out.map((r, i) => ({ ...r, chunkId: regionId(page, i) }));
  resolveHierarchyAndLinks(withIds);
  return withIds;
}

function resolveTargetIndex(ref, sourceIdx, regions, byTempId, byLabel) {
  if (!ref) return undefined;
  const trimmed = String(ref).trim();
  if (byTempId.has(trimmed)) return byTempId.get(trimmed);
  const candidates = byLabel.get(key(trimmed));
  if (!candidates?.length) return undefined;
  if (candidates.length === 1) return candidates[0];
  // Disambiguate duplicate labels (e.g. multiple "MUX" or "Check" boxes) by nearest spatial distance.
  const sc = centre(regions[sourceIdx].rect);
  let best = candidates[0];
  let bestDist = Infinity;
  for (const idx of candidates) {
    if (idx === sourceIdx) continue;
    const tc = centre(regions[idx].rect);
    const d = Math.hypot(tc.x - sc.x, tc.y - sc.y);
    if (d < bestDist) { bestDist = d; best = idx; }
  }
  return best;
}

function resolveHierarchyAndLinks(regions) {
  const byTempId = new Map();
  const byLabel = new Map();
  regions.forEach((r, i) => {
    if (r.tempId) byTempId.set(r.tempId, i);
    const k = key(r.label);
    if (!byLabel.has(k)) byLabel.set(k, []);
    byLabel.get(k).push(i);
  });

  regions.forEach((r, i) => {
    // Resolve target chunk IDs unambiguously so duplicate labels never cross-wire.
    const nextIds = [];
    for (const ref of r.next || []) {
      const targetIdx = resolveTargetIndex(ref, i, regions, byTempId, byLabel);
      if (targetIdx !== undefined && targetIdx !== i) {
        const cid = regions[targetIdx].chunkId;
        if (!nextIds.includes(cid)) nextIds.push(cid);
      }
    }
    r.nextIds = nextIds;

    if (r.fromTempId && byTempId.has(r.fromTempId)) {
      r.fromRegionId = regions[byTempId.get(r.fromTempId)].chunkId;
    }
    if (r.toTempId && byTempId.has(r.toTempId)) {
      r.toRegionId = regions[byTempId.get(r.toTempId)].chunkId;
    }

    // Resolve smallest enclosing container/stage parent.
    if (r.parentTempId && byTempId.has(r.parentTempId)) {
      const p = regions[byTempId.get(r.parentTempId)];
      if (p && p.chunkId !== r.chunkId) {
        r.parentRegionId = p.chunkId;
        return;
      }
    }
    const rArea = r.rect.w * r.rect.h;
    let bestParent = null;
    let bestArea = Infinity;
    for (const cand of regions) {
      if (cand.chunkId === r.chunkId) continue;
      if (!CONTAINER_ROLES.has(cand.role)) continue;
      const cArea = cand.rect.w * cand.rect.h;
      if (cArea <= rArea * 1.25) continue;
      if (containmentRatio(r.rect, cand.rect) >= 0.78 && cArea < bestArea) {
        bestArea = cArea;
        bestParent = cand.chunkId;
      }
    }
    if (bestParent) r.parentRegionId = bestParent;
  });
}

/**
 * When the model reports arrows as "this part flows into these parts" but gave no step numbers,
 * derive the step order by walking the graph from its start nodes (breadth first, cycle safe).
 * Mutates `regions`. Parts that are not in the graph keep seq 0.
 */
export function assignFlowOrder(regions) {
  if (regions.some((r) => r.seq > 0) || !regions.some((r) => r.next?.length)) return regions;

  const byTempId = new Map();
  const byLabel = new Map();
  regions.forEach((r, i) => {
    if (r.tempId) byTempId.set(r.tempId, i);
    const k = key(r.label);
    if (!byLabel.has(k)) byLabel.set(k, []);
    byLabel.get(k).push(i);
  });

  const out = regions.map((r, i) =>
    (r.next || [])
      .map((ref) => resolveTargetIndex(ref, i, regions, byTempId, byLabel))
      .filter((t) => t !== undefined && t !== i)
  );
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
  const nonRegion = textChunks.filter((c) => c.type !== 'image_region' && c.bbox);
  const byText = new Map();
  for (const c of nonRegion) byText.set(key(c.text), c);

  const findMatch = (labelKey) => {
    const exact = byText.get(labelKey);
    if (exact) return exact;
    if (labelKey.length < 4) return null;
    const hits = nonRegion.filter((c) => key(c.text).includes(labelKey));
    return hits.length === 1 ? hits[0] : null;
  };

  return regions.map((r) => {
    const chunk = findMatch(key(r.label));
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
    parentRegionId: region.parentRegionId || undefined,
    regionRole: region.role,
    regionSeq: region.seq,
    regionConfidence: region.confidence || 'high',
    figure: region.figure,
    label: region.label,
    regionNext: region.next || [],
    regionNextIds: region.nextIds || [],
    regionFromId: region.fromRegionId || undefined,
    regionToId: region.toRegionId || undefined,
    regionPolygon: region.polygon || [],
    regionPathType: region.pathType || 'rect',
    regionShapeType: region.shapeType || 'rect',
  };
}
