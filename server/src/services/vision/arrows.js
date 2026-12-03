/**
 * Dedicated arrow, relationship, and highlight-shape post-pass.
 *
 * After component nodes are localized and pixel-refined, renders lightweight `[idx]` visual tags
 * onto a copy of the diagram image so the dedicated arrow key traces every connecting arrow,
 * branch label, bidirectional link, and missed shape type cleanly.
 */

import { loadCanvas } from '../ingest/figures.js';
import { shapeTypeToPolygon } from './refine.js';
import { boxToRect, iou } from './regions.js';

const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
const NON_RECT_SHAPES = new Set([
  'diamond', 'circle', 'oval', 'ellipse', 'pill', 'hexagon', 'parallelogram', 'cylinder', 'trapezoid', 'triangle', 'irregular',
]);

export function isEdgeItem(item) {
  return EDGE_ROLES.has(item?.role) || item?.shapeType === 'arrow' || item?.shape_type === 'arrow';
}

/**
 * Draw crisp numbered `[0]`, `[1]`, ... node markers on an in-memory copy of the diagram so the
 * arrow model can point accurately from component ID to component ID across crowded workflows.
 */
export async function buildAnnotatedArrowImage(imageBuffer, nodes, { maxSide = 2000 } = {}) {
  const canvasMod = await loadCanvas();
  if (!canvasMod || !nodes.length) return { buffer: imageBuffer, mimeType: 'image/png' };

  const img = await canvasMod.loadImage(imageBuffer);
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const W = Math.max(1, Math.round(img.width * scale));
  const H = Math.max(1, Math.round(img.height * scale));

  const canvas = canvasMod.createCanvas(W, H);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.drawImage(img, 0, 0, W, H);

  g.font = `bold ${Math.max(11, Math.min(15, Math.round(W / 110)))}px sans-serif`;
  g.textBaseline = 'top';

  nodes.forEach((node, idx) => {
    if (!node?.rect) return;
    const x = node.rect.x * W;
    const y = node.rect.y * H;
    const w = node.rect.w * W;
    const h = node.rect.h * H;

    // Thin dashed outline around each detected component
    g.save();
    g.strokeStyle = 'rgba(14, 165, 233, 0.72)';
    g.lineWidth = 1.5;
    g.setLineDash([4, 3]);
    g.strokeRect(x, y, w, h);
    g.restore();

    // Small numbered badge near top-left corner of the node
    const tag = `${idx}`;
    const metrics = g.measureText(tag);
    const padX = 4;
    const pillW = metrics.width + padX * 2;
    const pillH = 16;
    const px = Math.max(2, Math.min(W - pillW - 2, x));
    const py = Math.max(2, y >= pillH + 2 ? y - pillH - 1 : y + 2);

    g.fillStyle = 'rgba(15, 23, 42, 0.88)';
    g.fillRect(px, py, pillW, pillH);
    g.strokeStyle = '#38bdf8';
    g.lineWidth = 1;
    g.strokeRect(px, py, pillW, pillH);
    g.fillStyle = '#fde047';
    g.fillText(tag, px + padX, py + 2);
  });

  const buf = canvas.toBuffer('image/png');
  if (buf.length > 4 * 1024 * 1024) {
    return { buffer: canvas.toBuffer('image/jpeg', 90), mimeType: 'image/jpeg' };
  }
  return { buffer: buf, mimeType: 'image/png' };
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}

function nearestPointOnRectBorder(pt, rect) {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.w;
  const y1 = rect.y + rect.h;

  // Outside rect: project directly onto nearest edge
  if (pt.x < x0 || pt.x > x1 || pt.y < y0 || pt.y > y1) {
    return {
      x: Math.max(x0, Math.min(x1, pt.x)),
      y: Math.max(y0, Math.min(y1, pt.y)),
    };
  }
  // Inside rect: push to nearest boundary edge
  const dl = pt.x - x0;
  const dr = x1 - pt.x;
  const dt = pt.y - y0;
  const db = y1 - pt.y;
  const m = Math.min(dl, dr, dt, db);
  if (m === dl) return { x: x0, y: pt.y };
  if (m === dr) return { x: x1, y: pt.y };
  if (m === dt) return { x: pt.x, y: y0 };
  return { x: pt.x, y: y1 };
}

function distToRect(pt, rect) {
  const dx = Math.max(rect.x - pt.x, 0, pt.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - pt.y, 0, pt.y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

/** Trim/snap arrow start and tip points onto connected source/target component borders cleanly. */
export function snapPolylineToNodes(polyline, fromRect, toRect) {
  if (!Array.isArray(polyline) || polyline.length < 2) return polyline;
  const pts = polyline.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));

  if (fromRect && distToRect(pts[0], fromRect) <= 0.035) {
    pts[0] = nearestPointOnRectBorder(pts[0], fromRect);
  }
  const lastIdx = pts.length - 1;
  if (toRect && distToRect(pts[lastIdx], toRect) <= 0.035) {
    pts[lastIdx] = nearestPointOnRectBorder(pts[lastIdx], toRect);
  }
  return pts;
}

function polylineToBox(pts, pad = 0.008) {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x0 = clamp01(Math.min(...xs) - pad);
  const y0 = clamp01(Math.min(...ys) - pad);
  const x1 = clamp01(Math.max(...xs) + pad);
  const y1 = clamp01(Math.max(...ys) + pad);
  return { x: x0, y: y0, w: Math.max(0.012, x1 - x0), h: Math.max(0.012, y1 - y0) };
}

function centerOf(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function parsePathPoints(rawPts) {
  if (!Array.isArray(rawPts) || rawPts.length < 2) return [];
  const pts = [];
  for (const pair of rawPts) {
    if (Array.isArray(pair) && pair.length >= 2 && Number.isFinite(Number(pair[0])) && Number.isFinite(Number(pair[1]))) {
      pts.push({ x: clamp01(Number(pair[1]) / 1000), y: clamp01(Number(pair[0]) / 1000) });
    } else if (pair && Number.isFinite(Number(pair.x)) && Number.isFinite(Number(pair.y))) {
      const nx = Number(pair.x) > 1 ? Number(pair.x) / 1000 : Number(pair.x);
      const ny = Number(pair.y) > 1 ? Number(pair.y) / 1000 : Number(pair.y);
      pts.push({ x: clamp01(nx), y: clamp01(ny) });
    }
  }
  const deduped = [];
  for (const p of pts) {
    const prev = deduped.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.002) deduped.push(p);
  }
  return deduped.length >= 2 ? deduped : [];
}

/**
 * Merge dedicated arrow-pass detections + node shape corrections back into `regions`.
 */
export function applyArrowAnalysis({ regions = [], arrowResult = {} }) {
  const nodes = [];
  const existingEdges = [];
  for (const r of regions) {
    if (isEdgeItem(r)) existingEdges.push({ ...r });
    else nodes.push({ ...r });
  }

  // Ensure every node has a stable temporary ID so directed arrow endpoints bind deterministically.
  nodes.forEach((n, idx) => {
    if (!n.id && !n.tempId) n.id = `node_${idx}`;
    else if (!n.id) n.id = n.tempId;
    if (!Array.isArray(n.next)) n.next = [];
  });

  // 1. Apply any highlight-shape upgrades spotted by the arrow/highlighting pass.
  let updatedShapes = 0;
  for (const corr of arrowResult.nodeCorrections || []) {
    const idx = Number(corr?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= nodes.length) continue;
    const node = nodes[idx];
    const nextShape = String(corr.shape_type || corr.shapeType || '').toLowerCase().trim();
    if (nextShape && NON_RECT_SHAPES.has(nextShape) && nextShape !== node.shapeType) {
      node.shapeType = nextShape;
      node.shape_type = nextShape;
      if (!node.polygon?.length || node.polygon.length <= 4) {
        const geom = shapeTypeToPolygon(node.rect, nextShape);
        if (geom.length >= 3) {
          node.polygon = geom;
          node.pathType = 'polygon';
        }
      }
      updatedShapes++;
    }
  }

  // 2. Build directed edge items + enrich source -> target links on nodes.
  const arrowEdges = [];
  for (const e of arrowResult.edges || []) {
    const fromIdx = Number.isInteger(e.from_id) ? e.from_id : -1;
    const toIdx = Number.isInteger(e.to_id) ? e.to_id : -1;
    const fromNode = fromIdx >= 0 && fromIdx < nodes.length ? nodes[fromIdx] : null;
    const toNode = toIdx >= 0 && toIdx < nodes.length ? nodes[toIdx] : null;

    if (fromNode && toNode && fromNode !== toNode) {
      if (!fromNode.next.includes(toNode.id)) fromNode.next.push(toNode.id);
      if (e.bidirectional && !toNode.next.includes(fromNode.id)) toNode.next.push(fromNode.id);
    }

    let polyline = parsePathPoints(e.path_points);
    if (polyline.length < 2 && fromNode && toNode) {
      polyline = [centerOf(fromNode.rect), centerOf(toNode.rect)];
    }
    if (polyline.length >= 2) {
      polyline = snapPolylineToNodes(polyline, fromNode?.rect, toNode?.rect);
    }

    const rawBox = boxToRect(e.box_2d) || (polyline.length >= 2 ? polylineToBox(polyline) : null);
    if (!rawBox) continue;

    const label = String(e.label || '').replace(/\s+/g, ' ').trim() ||
      (fromNode && toNode ? `${fromNode.label} -> ${toNode.label}` : 'Flow connection');

    arrowEdges.push({
      label,
      role: EDGE_ROLES.has(e.role) ? e.role : 'edge',
      shapeType: 'arrow',
      shape_type: 'arrow',
      description: String(e.description || '').replace(/\s+/g, ' ').trim() ||
        (fromNode && toNode ? `Directs flow from ${fromNode.label} to ${toNode.label}` : ''),
      figure: fromNode?.figure || toNode?.figure || '',
      confidence: 'high',
      seq: 0,
      next: toNode ? [toNode.id] : [],
      fromTempId: fromNode?.id || '',
      toTempId: toNode?.id || '',
      rect: rawBox,
      polygon: polyline,
      pathType: polyline.length >= 2 ? 'polyline' : 'rect',
    });
  }

  // Keep any existing edge that isn't closely duplicated by a directed Arrow-pass edge.
  const mergedEdges = [...arrowEdges];
  for (const oldEdge of existingEdges) {
    const dup = arrowEdges.some((ne) => {
      if (!oldEdge.rect || !ne.rect) return false;
      if (iou(oldEdge.rect, ne.rect) > 0.45) return true;
      const oc = centerOf(oldEdge.rect);
      const nc = centerOf(ne.rect);
      return Math.hypot(oc.x - nc.x, oc.y - nc.y) < 0.035;
    });
    if (!dup) mergedEdges.push(oldEdge);
  }

  return {
    regions: [...nodes, ...mergedEdges],
    addedEdges: arrowEdges.length,
    updatedShapes,
  };
}

/** Select indexed non-edge component nodes to pass into `buildAnnotatedArrowImage`. */
export function selectArrowNodes(regions = []) {
  return regions.filter((r) => r?.rect && !isEdgeItem(r));
}

/**
 * Shared Stage 3 helper: run the dedicated arrow & highlight-shape pass when supported by the provider,
 * keeping existing regions untouched if the pass is unavailable or fails.
 */
export async function enrichWithArrowPass({ provider, imageBuffer, regions = [], logger = null } = {}) {
  if (typeof provider?.analyzeArrows !== 'function') return regions;
  const arrowNodes = selectArrowNodes(regions);
  if (arrowNodes.length < 2) return regions;

  try {
    const annotated = await buildAnnotatedArrowImage(imageBuffer, arrowNodes);
    const arrowResult = await provider.analyzeArrows({
      imageBuffer: annotated.buffer,
      mimeType: annotated.mimeType,
      nodes: arrowNodes,
    });
    if (!arrowResult?.edges?.length && !arrowResult?.nodeCorrections?.length) return regions;
    const merged = applyArrowAnalysis({ regions, arrowResult });
    return merged.regions;
  } catch (err) {
    logger?.warn?.({ err: err?.message }, 'Dedicated arrow pass skipped; keeping Stage 1/2 detections');
    return regions;
  }
}
