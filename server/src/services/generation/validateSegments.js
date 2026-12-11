import { segmentId } from '../../utils/ids.js';
import { evaluateConfidence } from './confidence.js';

const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
const normLabel = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function boxIou(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function dedupeSources(rawSources = [], chunkMap) {
  const valid = [];
  const seenIds = new Set();
  for (const sId of rawSources) {
    if (!chunkMap.has(sId) || seenIds.has(sId)) continue;
    seenIds.add(sId);
    valid.push(sId);
  }
  if (valid.length <= 1) return valid;

  const kept = [];
  for (const sId of valid) {
    const c = chunkMap.get(sId);
    if (c?.type !== 'image_region' || !c.label || !c.bbox) {
      kept.push(sId);
      continue;
    }
    const lbl = normLabel(c.label);
    const isEdge = EDGE_ROLES.has(c.regionRole) || c.regionShapeType === 'arrow';
    const dupIdx = kept.findIndex((kId) => {
      const k = chunkMap.get(kId);
      if (k?.type !== 'image_region' || k.page !== c.page || !k.bbox) return false;
      if (normLabel(k.label) !== lbl) return false;
      const kIsEdge = EDGE_ROLES.has(k.regionRole) || k.regionShapeType === 'arrow';
      if (boxIou(c.bbox, k.bbox) > 0.3) return true;
      const cx = c.bbox.x + c.bbox.w / 2;
      const cy = c.bbox.y + c.bbox.h / 2;
      const kx = k.bbox.x + k.bbox.w / 2;
      const ky = k.bbox.y + k.bbox.h / 2;
      if (Math.hypot(cx - kx, cy - ky) < 0.12) return true;
      if (isEdge !== kIsEdge) {
        const edgeBox = isEdge ? c.bbox : k.bbox;
        const pt = isEdge ? { x: kx, y: ky } : { x: cx, y: cy };
        const dx = Math.max(edgeBox.x - pt.x, 0, pt.x - (edgeBox.x + edgeBox.w));
        const dy = Math.max(edgeBox.y - pt.y, 0, pt.y - (edgeBox.y + edgeBox.h));
        return Math.hypot(dx, dy) <= 0.06;
      }
      return false;
    });
    if (dupIdx < 0) {
      kept.push(sId);
    } else {
      const prev = chunkMap.get(kept[dupIdx]);
      const prevIsEdge = EDGE_ROLES.has(prev.regionRole) || prev.regionShapeType === 'arrow';
      // Prefer keeping a non-edge numbered node over a same-labeled edge when deduplicating identical badges.
      if (prevIsEdge && !isEdge) kept[dupIdx] = sId;
    }
  }
  return kept;
}

export function prepareSegment(rawSegment, order, chunkMap, { idFn = segmentId, section, level, mode } = {}) {
  const sources = dedupeSources(rawSegment.sources || [], chunkMap);
  const citedChunks = sources.map((sId) => chunkMap.get(sId));
  const { confidence, reason } = evaluateConfidence(rawSegment.text, citedChunks, {
    level,
    mode,
    type: rawSegment.type,
  });

  return {
    segmentId: idFn(order),
    order,
    type: rawSegment.type,
    depth: rawSegment.type === 'heading' ? Math.max(1, Math.min(3, rawSegment.depth || 1)) : 1,
    text: rawSegment.text,
    sources,
    confidence,
    ...(reason ? { confidenceReason: reason } : {}),
    ...(section !== undefined ? { section } : {}),
  };
}
