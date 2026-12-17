import { regionId } from '../../utils/ids.js';

export const clamp01 = (n) => Math.max(0, Math.min(1, n));
const MAX_REGIONS_PER_PAGE = 250;
const MIN_AREA = 0.00004; // allows small icons/ports on dense workflows while still dropping 2px noise dots
const MAX_AREA = 0.92;
export const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
export const CONTAINER_ROLES = new Set(['container', 'stage', 'diagram', 'table']);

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

export function similarLabelText(a, b) {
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

/** Fraction of `inner` rect area covered by `outer` rect. */
export function containmentRatio(inner, outer) {
  if (!inner || !outer) return 0;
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
    const label = String(item.label || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!label) continue;

    const cat = roleCategory(role, shapeType);
    const labelKey = key(label);
    const area = rect.w * rect.h;
    const ctr = centre(rect);

    const dupIdx = out.findIndex((o) => {
      const oCat = roleCategory(o.role, o.shapeType);
      if ((cat === 'edge') !== (oCat === 'edge')) return false;
      const overlap = iou(o.rect, rect);
      if (cat === 'edge') {
        if (overlap <= 0.85 && !(key(o.label) === labelKey && overlap > 0.55)) return false;
        // Crossing arrows can share a bounding box while connecting different node pairs.
        return (
          (!o.fromTempId && !item.fromTempId) ||
          (o.fromTempId === item.fromTempId && o.toTempId === item.toTempId)
        );
      }
      if (oCat === cat && overlap > 0.85) return true;
      const oArea = o.rect.w * o.rect.h;
      const areaRatio = Math.max(oArea, area) / Math.max(1e-6, Math.min(oArea, area));
      if (oCat === cat && cat !== 'edge') {
        if (cat === 'container' && similarLabelText(key(o.label), labelKey)) {
          if (containmentRatio(o.rect, rect) >= 0.72 || containmentRatio(rect, o.rect) >= 0.72) return true;
        }
        if (areaRatio < 1.85) {
          if (overlap > 0.72) return true;
          if (overlap > 0.55 && similarLabelText(key(o.label), labelKey)) return true;
        }
      }
      if (key(o.label) === labelKey) {
        const oc = centre(o.rect);
        const cd = Math.hypot(oc.x - ctr.x, oc.y - ctr.y);
        if (cat === 'container' && oCat === 'container') {
          if (containmentRatio(o.rect, rect) >= 0.75 || containmentRatio(rect, o.rect) >= 0.75) return true;
        }
        return (overlap > 0.42 && areaRatio < 2.2) || overlap > 0.72 || (cd < 0.025 && areaRatio < 1.8);
      }
      return false;
    });

    const candidate = {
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
    };

    if (dupIdx >= 0) {
      const prev = out[dupIdx];
      const oCat = roleCategory(prev.role, prev.shapeType);
      const oArea = prev.rect.w * prev.rect.h;
      const enclosingContainer =
        cat === 'container' &&
        oCat === 'container' &&
        similarLabelText(key(prev.label), labelKey) &&
        containmentRatio(prev.rect, candidate.rect) >= 0.72 &&
        area > oArea * 1.15 &&
        candidate.confidence !== 'low';
      const innerContainer =
        cat === 'container' &&
        oCat === 'container' &&
        similarLabelText(key(prev.label), labelKey) &&
        containmentRatio(candidate.rect, prev.rect) >= 0.72 &&
        oArea > area * 1.15 &&
        prev.confidence !== 'low';
      const better =
        !innerContainer &&
        (enclosingContainer ||
          (prev.confidence === 'low' && candidate.confidence !== 'low') ||
          (!prev.polygon?.length && candidate.polygon?.length > 0) ||
          (!prev.seq && candidate.seq > 0 && prev.role !== 'edge'));
      if (better) {
        out[dupIdx] = {
          ...prev,
          ...candidate,
          next: candidate.next.length ? candidate.next : prev.next,
          seq: candidate.seq || prev.seq,
          tempId: candidate.tempId || prev.tempId,
        };
      }
      continue;
    }

    out.push(candidate);
    if (out.length >= MAX_REGIONS_PER_PAGE) break;
  }

  // Remove redundant header/title label regions inside a container whose label duplicates the enclosing box
  const referencedIds = new Set();
  for (const r of out) {
    for (const ref of r.next || []) referencedIds.add(String(ref).trim());
    if (r.fromTempId) referencedIds.add(r.fromTempId);
    if (r.toTempId) referencedIds.add(r.toTempId);
  }
  const clean = out.filter((r) => {
    if (r.role !== 'label' || r.next?.length || (r.tempId && referencedIds.has(r.tempId))) return true;
    return !out.some((p) => {
      if (p === r || !CONTAINER_ROLES.has(p.role)) return false;
      const pArea = p.rect.w * p.rect.h;
      const rArea = r.rect.w * r.rect.h;
      return pArea > rArea * 1.5 && containmentRatio(r.rect, p.rect) >= 0.75 && similarLabelText(key(r.label), key(p.label));
    });
  });

  assignFlowOrder(clean);

  // Reading order inside a figure: explicit flow number first, then top-to-bottom, left-to-right.
  clean.sort((a, b) => (a.seq || 1e6) - (b.seq || 1e6) || a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const withIds = clean.map((r, i) => ({ ...r, chunkId: regionId(page, i) }));
  resolveHierarchyAndLinks(withIds);
  expandDiagramContainers(withIds);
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

function rectGap(a, b) {
  const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
  const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
  return Math.hypot(dx, dy);
}

/**
 * Ensure `diagram` containers enclose all parts of their figure (including bottom feedback loops
 * connected in the flow graph or sharing the same figure name within close proximity).
 */
function expandDiagramContainers(regions) {
  const byId = new Map(regions.map((r) => [r.chunkId, r]));
  const adj = new Map(regions.map((r) => [r.chunkId, new Set()]));
  const link = (a, b) => {
    if (!a || !b || a === b) return;
    adj.get(a)?.add(b);
    adj.get(b)?.add(a);
  };
  for (const r of regions) {
    for (const tid of r.nextIds || []) link(r.chunkId, tid);
    if (r.fromRegionId) link(r.chunkId, r.fromRegionId);
    if (r.toRegionId) link(r.chunkId, r.toRegionId);
    if (r.fromRegionId && r.toRegionId) link(r.fromRegionId, r.toRegionId);
  }

  for (const diag of regions) {
    if (diag.role !== 'diagram' || !diag.rect) continue;
    const diagFig = key(diag.figure || diag.label);
    const members = new Set();
    let union = { ...diag.rect };

    const addRect = (r) => {
      const x0 = Math.min(union.x, r.x);
      const y0 = Math.min(union.y, r.y);
      const x1 = Math.max(union.x + union.w, r.x + r.w);
      const y1 = Math.max(union.y + union.h, r.y + r.h);
      union = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    };

    for (const r of regions) {
      if (r.chunkId === diag.chunkId || CONTAINER_ROLES.has(r.role)) continue;
      if (r.parentRegionId === diag.chunkId || containmentRatio(r.rect, diag.rect) >= 0.5) {
        members.add(r.chunkId);
        addRect(r.rect);
      }
    }

    let changed = true;
    while (changed) {
      changed = false;
      for (const r of regions) {
        if (r.chunkId === diag.chunkId || CONTAINER_ROLES.has(r.role) || members.has(r.chunkId)) continue;
        if (r.parentRegionId && r.parentRegionId !== diag.chunkId) {
          const parent = byId.get(r.parentRegionId);
          if (parent?.role === 'diagram') continue;
        }
        const gap = rectGap(r.rect, union);
        if (gap > 0.085) continue;
        const rFig = key(r.figure);
        const sameFigure = Boolean(diagFig && rFig && (rFig === diagFig || rFig === key(diag.label)));
        const connectedToMember = [...(adj.get(r.chunkId) || [])].some((nid) => members.has(nid));
        if (sameFigure || connectedToMember) {
          members.add(r.chunkId);
          addRect(r.rect);
          changed = true;
        }
      }
    }

    if (members.size > 0) {
      const pad = 0.004;
      const x = clamp01(union.x - pad);
      const y = clamp01(union.y - pad);
      const x2 = clamp01(union.x + union.w + pad);
      const y2 = clamp01(union.y + union.h + pad);
      const expanded = { x, y, w: Math.max(0.01, x2 - x), h: Math.max(0.01, y2 - y) };
      if (expanded.w > diag.rect.w + 0.005 || expanded.h > diag.rect.h + 0.005 ||
          expanded.x < diag.rect.x - 0.005 || expanded.y < diag.rect.y - 0.005) {
        diag.rect = expanded;
        if (!diag.shapeType || diag.shapeType === 'rect' || diag.shapeType === 'rectangle') {
          diag.polygon = [];
          diag.pathType = 'rect';
        }
      }
      for (const id of members) {
        const m = byId.get(id);
        if (m && !m.parentRegionId) m.parentRegionId = diag.chunkId;
      }
    }
  }
}

/**
 * Trim PDF `diagram` / `table` / `container` boxes if they accidentally bleed upward/downward
 * onto surrounding body prose paragraphs or figure headings outside the diagram's child components.
 */
export function clipContainersFromBodyText(regions = [], textChunks = []) {
  const nonRegion = textChunks.filter((c) => c.type !== 'image_region' && c.bbox);
  if (!nonRegion.length || !regions.length) return regions;

  return regions.map((r) => {
    if (!CONTAINER_ROLES.has(r.role) || !r.rect) return r;
    const children = regions.filter(
      (c) =>
        c.chunkId !== r.chunkId &&
        !CONTAINER_ROLES.has(c.role) &&
        c.rect &&
        (c.parentRegionId === r.chunkId || containmentRatio(c.rect, r.rect) >= 0.5)
    );
    if (!children.length) return r;

    const childMinY = Math.min(...children.map((c) => c.rect.y));
    const childMaxY = Math.max(...children.map((c) => c.rect.y + c.rect.h));
    let top = r.rect.y;
    let bottom = r.rect.y + r.rect.h;
    const rLeft = r.rect.x;
    const rRight = r.rect.x + r.rect.w;
    const diagLabelKey = key(r.label);

    for (const tc of nonRegion) {
      const horizOverlap = Math.min(tc.bbox.x + tc.bbox.w, rRight) - Math.max(tc.bbox.x, rLeft);
      if (horizOverlap <= 0.01) continue;
      const isProse =
        (tc.type === 'paragraph' && (tc.text || '').trim().length >= 90 && tc.bbox.w >= 0.4) ||
        tc.type === 'list_item' ||
        (tc.type === 'heading' && diagLabelKey && key(tc.text) === diagLabelKey);
      if (!isProse) continue;

      const tcTop = tc.bbox.y;
      const tcBottom = tc.bbox.y + tc.bbox.h;
      if (tcBottom <= childMinY + 0.004 && top < tcBottom) {
        top = Math.min(childMinY, tcBottom + 0.004);
      } else if (tcTop >= childMaxY - 0.004 && bottom > tcTop) {
        bottom = Math.max(childMaxY, tcTop - 0.004);
      }
    }

    if (top === r.rect.y && bottom === r.rect.y + r.rect.h) return r;
    if (bottom - top < 0.02) return r;
    const trimmed = { x: r.rect.x, y: top, w: r.rect.w, h: bottom - top };
    return {
      ...r,
      rect: trimmed,
      ...(!r.shapeType || r.shapeType === 'rect' || r.shapeType === 'rectangle' ? { polygon: [], pathType: 'rect' } : {}),
    };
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

function isProseChunk(chunk, labelKey, regionRect, isExact) {
  if (chunk.type === 'heading' || chunk.type === 'list_item') return true;
  const textKey = key(chunk.text);
  if (!textKey || textKey.length > 90) return true;
  if (chunk.bbox?.w > 0.45 && regionRect?.w < 0.35) return true;
  if (!isExact) {
    if (textKey.length > Math.max(40, labelKey.length * 2.5 + 18)) return true;
    if (/[.!?]\s+\S/.test(chunk.text || '')) return true;
  }
  return false;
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

  const findMatch = (labelKey, rect) => {
    const exact = byText.get(labelKey);
    if (exact && !isProseChunk(exact, labelKey, rect, true)) return exact;
    if (labelKey.length < 4) return null;
    const hits = nonRegion.filter((c) => !isProseChunk(c, labelKey, rect, false) && key(c.text).includes(labelKey));
    return hits.length === 1 ? hits[0] : null;
  };

  return regions.map((r) => {
    // Containers/diagrams often carry a section heading above the figure, and arrows have no single centered label.
    if (CONTAINER_ROLES.has(r.role) || EDGE_ROLES.has(r.role) || r.shapeType === 'arrow') return r;
    const chunk = findMatch(key(r.label), r.rect);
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
