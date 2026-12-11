/**
 * Dedicated arrow, relationship, and highlight-shape post-pass.
 *
 * After component nodes are localized and pixel-refined, renders lightweight `[idx]` visual tags
 * onto a copy of the diagram image so the dedicated arrow key traces every connecting arrow,
 * branch label, bidirectional link, and missed shape type cleanly.
 */

import { loadCanvas } from '../ingest/figures.js';
import { shapeTypeToPolygon, refineArrowEdges } from './refine.js';
import { boxToRect, iou } from './regions.js';

const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
const PASSIVE_ARROW_ROLES = new Set(['diagram', 'container', 'stage', 'table', 'legend', 'label']);
const NON_RECT_SHAPES = new Set([
  'diamond', 'circle', 'oval', 'ellipse', 'pill', 'hexagon', 'parallelogram', 'cylinder', 'trapezoid', 'triangle', 'irregular',
]);

export function isEdgeItem(item) {
  const st = item?.shapeType || item?.shape_type;
  return (EDGE_ROLES.has(item?.role) || st === 'arrow') && st !== 'label';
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
    g.strokeStyle = 'rgba(14, 165, 233, 0.55)';
    g.lineWidth = 1.25;
    g.setLineDash([4, 3]);
    g.strokeRect(x, y, w, h);
    g.restore();

    // Compact numbered badge: place inside roomy components so incoming/outgoing arrows on box borders aren't covered
    const tag = `${idx}`;
    const metrics = g.measureText(tag);
    const padX = 4;
    const pillW = metrics.width + padX * 2;
    const pillH = 15;
    const fitsInside = w >= pillW + 8 && h >= pillH + 10;
    const px = fitsInside
      ? Math.max(2, Math.min(W - pillW - 2, x + 2))
      : Math.max(2, Math.min(W - pillW - 2, x));
    const py = fitsInside
      ? Math.max(2, Math.min(H - pillH - 2, y + 2))
      : Math.max(2, y >= pillH + 2 ? y - pillH - 1 : y + 2);

    g.fillStyle = 'rgba(15, 23, 42, 0.78)';
    g.fillRect(px, py, pillW, pillH);
    g.strokeStyle = '#38bdf8';
    g.lineWidth = 1;
    g.strokeRect(px, py, pillW, pillH);
    g.fillStyle = '#fde047';
    g.fillText(tag, px + padX, py + 1.5);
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

function distPointToSegment(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return { dist: Math.hypot(pt.x - a.x, pt.y - a.y), t: 0, proj: { x: a.x, y: a.y } };
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: Math.hypot(pt.x - proj.x, pt.y - proj.y), t, proj };
}

function closestOnPolyline(pt, poly) {
  let best = { dist: Infinity, segIdx: 0, t: 0, proj: pt };
  for (let i = 0; i < poly.length - 1; i++) {
    const m = distPointToSegment(pt, poly[i], poly[i + 1]);
    if (m.dist < best.dist) {
      best = { ...m, segIdx: i };
    }
  }
  return best;
}

function slicePolyline(poly, mStart, mEnd) {
  const posA = mStart.segIdx + mStart.t;
  const posB = mEnd.segIdx + mEnd.t;
  const pts = [mStart.proj];
  if (posA <= posB) {
    for (let i = mStart.segIdx + 1; i <= mEnd.segIdx; i++) {
      pts.push(poly[i]);
    }
  } else {
    for (let i = mStart.segIdx; i >= mEnd.segIdx + 1; i--) {
      pts.push(poly[i]);
    }
  }
  pts.push(mEnd.proj);
  const dedup = [];
  for (const p of pts) {
    const prev = dedup.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.002) dedup.push(p);
  }
  return dedup;
}

function containmentRatio(inner, outer) {
  if (!inner || !outer) return 0;
  const ix = Math.max(0, Math.min(inner.x + inner.w, outer.x + outer.w) - Math.max(inner.x, outer.x));
  const iy = Math.max(0, Math.min(inner.y + inner.h, outer.y + outer.h) - Math.max(inner.y, outer.y));
  const a = inner.w * inner.h;
  return a > 0 ? (ix * iy) / a : 0;
}

function isDiagonalTwoPointLine(poly) {
  if (!Array.isArray(poly) || poly.length !== 2) return false;
  return Math.abs(poly[1].x - poly[0].x) > 0.025 && Math.abs(poly[1].y - poly[0].y) > 0.025;
}

function pointCoveredByEdge(pt, ne, maxDist = 0.06) {
  if (Array.isArray(ne.polygon) && ne.polygon.length >= 2) {
    if (closestOnPolyline(pt, ne.polygon).dist <= maxDist) return true;
  }
  return distToRect(pt, ne.rect) <= maxDist * 0.5;
}

function isExistingEdgeCovered(oldEdge, arrowEdges) {
  if (!oldEdge?.rect || !arrowEdges.length) return false;
  const oc = centerOf(oldEdge.rect);

  for (const ne of arrowEdges) {
    if (!ne?.rect) continue;
    if (iou(oldEdge.rect, ne.rect) > 0.45) return true;
    const nc = centerOf(ne.rect);
    if (Math.hypot(oc.x - nc.x, oc.y - nc.y) < 0.035) return true;

    const contained = containmentRatio(ne.rect, oldEdge.rect) >= 0.7 || containmentRatio(oldEdge.rect, ne.rect) >= 0.7;
    if (contained && Array.isArray(oldEdge.polygon) && oldEdge.polygon.length >= 2 && Array.isArray(ne.polygon) && ne.polygon.length >= 2) {
      const m0 = closestOnPolyline(ne.polygon[0], oldEdge.polygon);
      const m1 = closestOnPolyline(ne.polygon.at(-1), oldEdge.polygon);
      if (m0.dist <= 0.065 && m1.dist <= 0.065) return true;
    }
  }

  // Handle a Stage 1/2 feedback U-loop or multi-segment wire covered by Stage 3 polyline(s).
  if (Array.isArray(oldEdge.polygon) && oldEdge.polygon.length >= 2) {
    const samples = [oldEdge.polygon[0]];
    for (let i = 0; i < oldEdge.polygon.length - 1; i++) {
      const a = oldEdge.polygon[i];
      const b = oldEdge.polygon[i + 1];
      samples.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, b);
    }
    const insideCount = samples.filter((pt) => arrowEdges.some((ne) => pointCoveredByEdge(pt, ne, 0.055))).length;
    if (insideCount / samples.length >= 0.6) return true;
  }

  return false;
}

function isConnectableArrowNode(r) {
  if (!r?.rect || isEdgeItem(r)) return false;
  const st = r.shapeType || r.shape_type;
  return !PASSIVE_ARROW_ROLES.has(r.role) && st !== 'label';
}

function partitionArrowRegions(regions = []) {
  const existingEdges = [];
  const rawNonEdges = [];
  for (const r of regions) {
    if (isEdgeItem(r)) existingEdges.push({ ...r });
    else if (r?.rect) rawNonEdges.push({ ...r });
  }
  const active = rawNonEdges.filter(isConnectableArrowNode);
  if (active.length >= 2) {
    const activeSet = new Set(active);
    const passiveNodes = rawNonEdges.filter((r) => !activeSet.has(r));
    return { nodes: active, passiveNodes, existingEdges };
  }
  return { nodes: rawNonEdges, passiveNodes: [], existingEdges };
}

/**
 * Merge dedicated arrow-pass detections + node shape corrections back into `regions`.
 */
function buildArrowNodesAndEdges({ regions = [], arrowResult = {} }) {
  const { nodes, passiveNodes, existingEdges } = partitionArrowRegions(regions);

  // Ensure every node has a guaranteed-unique temporary ID even when upstream tiles/crops reused raw IDs like "n1".
  const usedIds = new Set();
  for (let i = 0; i < passiveNodes.length + nodes.length; i++) {
    const n = i < nodes.length ? nodes[i] : passiveNodes[i - nodes.length];
    if (i < nodes.length) n._origNext = Array.isArray(n.next) ? [...n.next] : [];
    let id = String(n.id || n.tempId || '').trim();
    if (!id || usedIds.has(id)) {
      const base = id ? `${id}_${i}` : `node_${i}`;
      id = base;
      while (usedIds.has(id)) id = `${base}_${usedIds.size}`;
    }
    usedIds.add(id);
    n.id = id;
    n.tempId = id;
    if (!Array.isArray(n.next)) n.next = [];
  }

  // 1. Apply any highlight-shape or clipped-box upgrades spotted by the arrow/highlighting pass.
  let updatedShapes = 0;
  for (const corr of arrowResult.nodeCorrections || []) {
    const idx = Number(corr?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= nodes.length) continue;
    const node = nodes[idx];
    const nextBox = boxToRect(corr.box_2d);
    if (nextBox && iou(nextBox, node.rect) >= 0.35 && nextBox.w * nextBox.h >= node.rect.w * node.rect.h * 0.85) {
      node.rect = nextBox;
      if (!node.shapeType || node.shapeType === 'rect' || node.shapeType === 'rectangle') {
        node.polygon = [];
        node.pathType = 'rect';
      }
      updatedShapes++;
    }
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

  return { nodes, passiveNodes, existingEdges, arrowEdges, updatedShapes };
}

export function applyArrowAnalysis({ regions = [], arrowResult = {} } = {}) {
  const built = buildArrowNodesAndEdges({ regions, arrowResult });
  return finalizeMergedEdges(built);
}

function finalizeMergedEdges({ nodes, passiveNodes = [], existingEdges, arrowEdges, updatedShapes }) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // Upgrade any remaining coarse 2-point diagonal Stage 3 edge by slicing from a matching multi-point Stage 1/2 curve.
  const refinedArrowEdges = arrowEdges.map((ne) => {
    if (!isDiagonalTwoPointLine(ne.polygon)) return ne;
    const fromNode = ne.fromTempId ? nodeById.get(ne.fromTempId) : null;
    const toNode = ne.toTempId ? nodeById.get(ne.toTempId) : null;
    for (const oldEdge of existingEdges) {
      if (!Array.isArray(oldEdge.polygon) || oldEdge.polygon.length < 3) continue;
      const m0 = closestOnPolyline(ne.polygon[0], oldEdge.polygon);
      const m1 = closestOnPolyline(ne.polygon[1], oldEdge.polygon);
      if (m0.dist <= 0.065 && m1.dist <= 0.065) {
        const sliced = slicePolyline(oldEdge.polygon, m0, m1);
        if (sliced.length >= 3) {
          const snapped = snapPolylineToNodes(sliced, fromNode?.rect, toNode?.rect);
          return { ...ne, polygon: snapped, rect: polylineToBox(snapped), pathType: 'polyline' };
        }
      }
    }
    return ne;
  });

  // Keep any existing edge that isn't covered/duplicated by directed Arrow-pass edges.
  const mergedEdges = [...refinedArrowEdges];
  for (const oldEdge of existingEdges) {
    if (!isExistingEdgeCovered(oldEdge, refinedArrowEdges)) {
      mergedEdges.push(oldEdge);
    }
  }

  return {
    regions: [...passiveNodes, ...nodes, ...mergedEdges],
    addedEdges: refinedArrowEdges.length,
    updatedShapes,
  };
}

/** Select indexed connectable component nodes to pass into `buildAnnotatedArrowImage`. */
export function selectArrowNodes(regions = []) {
  return partitionArrowRegions(regions).nodes;
}

/**
 * Shared Stage 3 helper: run the dedicated arrow & highlight-shape pass when supported by the provider,
 * pixel-refining both Stage 3 and surviving Stage 1/2 edges with obstacle/ink validation before merging.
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
    if (!arrowResult?.edges?.length && !arrowResult?.nodeCorrections?.length) {
      // Even if Stage 3 found nothing new, still validate/prune bad Stage 1/2 edges against node & container boundaries.
      if (!imageBuffer) return regions;
      const { nodes, passiveNodes, existingEdges } = partitionArrowRegions(regions);
      if (!existingEdges.length) return regions;
      const validOld = (await refineArrowEdges(imageBuffer, existingEdges, [...nodes, ...passiveNodes])).filter((e) => !e.invalidEdge);
      return [...passiveNodes, ...nodes, ...validOld];
    }

    const built = buildArrowNodesAndEdges({ regions, arrowResult });
    const maskAll = [...built.nodes, ...built.passiveNodes];
    if (imageBuffer) {
      const nodeById = new Map(built.nodes.map((n) => [n.id, n]));
      if (built.arrowEdges.length) {
        const tracedNew = await refineArrowEdges(imageBuffer, built.arrowEdges, maskAll);
        const validEdges = [];
        for (const ne of tracedNew) {
          if (ne.invalidEdge) continue;
          if (ne.refined === 'edge' && ne.polygon?.length >= 2) {
            const fromNode = ne.fromTempId ? nodeById.get(ne.fromTempId) : null;
            const toNode = ne.toTempId ? nodeById.get(ne.toTempId) : null;
            const snapped = snapPolylineToNodes(ne.polygon, fromNode?.rect, toNode?.rect);
            validEdges.push({ ...ne, polygon: snapped, rect: polylineToBox(snapped) });
          } else {
            validEdges.push(ne);
          }
        }
        built.arrowEdges = validEdges;
      }

      if (built.existingEdges.length) {
        const validatedOld = await refineArrowEdges(imageBuffer, built.existingEdges, maskAll);
        built.existingEdges = validatedOld.filter((e) => !e.invalidEdge);
      }

      // Rebuild node.next from original stage links + validated arrow edges so dropped hallucinated arrows don't leave ghost links
      for (const n of built.nodes) {
        n.next = Array.isArray(n._origNext) ? [...n._origNext] : [];
        delete n._origNext;
      }
      for (const ve of built.arrowEdges) {
        if (ve.fromTempId && ve.toTempId && ve.fromTempId !== ve.toTempId) {
          const fn = nodeById.get(ve.fromTempId);
          if (fn && !fn.next.includes(ve.toTempId)) fn.next.push(ve.toTempId);
        }
      }
    } else {
      for (const n of built.nodes) delete n._origNext;
    }

    return finalizeMergedEdges(built).regions;
  } catch (err) {
    logger?.warn?.({ err: err?.message }, 'Dedicated arrow pass skipped; keeping Stage 1/2 detections');
    return regions;
  }
}
