import React, { useId, useMemo } from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { normToPx, polyToSvgPoints, polylineToSvgPath, polyToSvgPath } from '../../lib/geometry.js';
import { findSegmentById } from '../../lib/segmentIndex.js';
import { layoutTagPills } from '../../lib/tagLayout.js';
import { CrosshairIcon } from '../common/Icons.jsx';

function highlightStrokeColor(className) {
  if (className.includes('pinned')) return '#c084fc';
  if (className.includes('active')) return '#fbbf24';
  if (className.includes('cascade')) return '#22d3ee';
  return '#38bdf8';
}

function polylineMidAnchor(poly, pageWidth, pageHeight) {
  const midIdx = Math.floor(poly.length / 2);
  const a = poly[Math.max(0, midIdx - 1)];
  const b = poly[midIdx];
  const mx = ((a.x + b.x) / 2) * pageWidth;
  const my = ((a.y + b.y) / 2) * pageHeight;
  return { left: mx - 6, top: my - 6, width: 12, height: 12 };
}

function distPtToSegNorm(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return { dist: Math.hypot(pt.x - a.x, pt.y - a.y), t: 0, proj: { x: a.x, y: a.y } };
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: Math.hypot(pt.x - proj.x, pt.y - proj.y), t, proj };
}

function closestOnPolyNorm(pt, poly) {
  let best = { dist: Infinity, segIdx: 0, t: 0, proj: pt };
  for (let i = 0; i < poly.length - 1; i++) {
    const m = distPtToSegNorm(pt, poly[i], poly[i + 1]);
    if (m.dist < best.dist) best = { ...m, segIdx: i };
  }
  return best;
}

function slicePolyNorm(poly, m0, m1) {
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

function isDiagonalTwoPt(poly) {
  return (
    Array.isArray(poly) &&
    poly.length === 2 &&
    Math.abs(poly[1].x - poly[0].x) > 0.025 &&
    Math.abs(poly[1].y - poly[0].y) > 0.025
  );
}

function normBoxIou(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function renderPolylineHighlight(chunk, className, key, pageWidth, pageHeight, animated, overridePolygon = null) {
  const poly = overridePolygon || chunk.regionPolygon;
  const pathD = polylineToSvgPath(poly, pageWidth, pageHeight);
  if (!pathD) return null;
  const strokeColor = highlightStrokeColor(className);
  return (
    <g key={key}>
      <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="6" strokeOpacity="0.3" strokeLinecap="round" strokeLinejoin="round" />
      <path
        d={pathD}
        fill="none"
        stroke={strokeColor}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={animated ? 'arrow-flow-pulse' : ''}
        strokeDasharray={animated ? '12 6' : 'none'}
      />
      {chunk.regionRole !== 'bus' && renderArrowhead(poly, pageWidth, pageHeight, strokeColor)}
    </g>
  );
}

export function HighlightLayer({ pageNumber, pageWidth, pageHeight }) {
  const uid = useId().replace(/:/g, '');
  const maskId = `dim-${uid}`;
  const glowId = `glow-${uid}`;
  const { segments, followups, chunks, chunkMap, flowGraph } = useDocStore();
  const {
    activeSegmentId,
    hoveredSegmentId,
    hoveredChunkId,
    hoverSpotlightReady,
    pinnedSourceId,
    pointingEnabled,
    regionLabelsEnabled,
    highlightMode,
    walkthrough,
  } = useViewStore();

  // Gather connected nodes and incident arrows for cascade highlighting
  const { cascadeChunkIds, cascadeEdgeIds } = useMemo(() => {
    const primary = hoveredChunkId || pinnedSourceId;
    if (!primary || !flowGraph) return { cascadeChunkIds: new Set(), cascadeEdgeIds: new Set() };
    const nodeIds = new Set();
    const edgeIds = new Set();
    const down = flowGraph.downstream.get(primary) || [];
    down.forEach((id) => nodeIds.add(id));
    const up = flowGraph.upstream.get(primary) || [];
    up.forEach((id) => nodeIds.add(id));
    const inc = flowGraph.incidentEdges?.get(primary) || [];
    inc.forEach((id) => edgeIds.add(id));
    const ep = flowGraph.edgeEndpoints?.get(primary);
    if (ep?.fromId) nodeIds.add(ep.fromId);
    if (ep?.toId) nodeIds.add(ep.toId);
    return { cascadeChunkIds: nodeIds, cascadeEdgeIds: edgeIds };
  }, [hoveredChunkId, pinnedSourceId, flowGraph]);

  const pageCurves = useMemo(
    () =>
      chunks.filter(
        (c) =>
          c.page === pageNumber &&
          c.type === 'image_region' &&
          c.regionPathType === 'polyline' &&
          Array.isArray(c.regionPolygon) &&
          c.regionPolygon.length >= 3
      ),
    [chunks, pageNumber]
  );

  if (!pointingEnabled || !pageWidth || !pageHeight) return null;

  const isSpotlight = highlightMode === 'spotlight';
  const isHovering = Boolean(hoveredChunkId || hoveredSegmentId);
  const inBlueIntro = isSpotlight && isHovering && !hoverSpotlightReady;
  const hasWalkthrough = walkthrough.steps.length > 0;
  const inClearSpotlight =
    isSpotlight && !inBlueIntro && (isHovering || Boolean(activeSegmentId || pinnedSourceId || hasWalkthrough));

  const svgElements = [];
  const divElements = [];
  const holes = [];
  const pillRequests = [];
  const labelObstacles = [];
  const drawnChunkIds = new Set();
  const drawnNonEdgeRegions = [];
  const drawnPolylines = [];
  const queuedChunkIds = new Set();
  let hasAnySpotlightTarget = false;

  const findCoveringCurve = (chunk) => {
    if (!isDiagonalTwoPt(chunk?.regionPolygon) || !pageCurves.length) return null;
    const p0 = chunk.regionPolygon[0];
    const p1 = chunk.regionPolygon[1];
    for (const curve of pageCurves) {
      if (curve.chunkId === chunk.chunkId) continue;
      const m0 = closestOnPolyNorm(p0, curve.regionPolygon);
      const m1 = closestOnPolyNorm(p1, curve.regionPolygon);
      if (m0.dist <= 0.065 && m1.dist <= 0.065) {
        return { curve, m0, m1 };
      }
    }
    return null;
  };

  const resolvePolylineGeometry = (chunk) => {
    const match = findCoveringCurve(chunk);
    if (!match) return { poly: chunk.regionPolygon, coveredByDrawnCurve: false };
    if (queuedChunkIds.has(match.curve.chunkId)) {
      return { poly: chunk.regionPolygon, coveredByDrawnCurve: true };
    }
    const sliced = slicePolyNorm(match.curve.regionPolygon, match.m0, match.m1);
    return {
      poly: sliced.length >= 3 ? sliced : chunk.regionPolygon,
      coveredByDrawnCurve: false,
    };
  };

  const addObstacle = (chunk, isPolyline, effectivePoly = null) => {
    const poly = effectivePoly || chunk.regionPolygon;
    if (isPolyline && poly?.length >= 2) {
      labelObstacles.push(polylineMidAnchor(poly, pageWidth, pageHeight));
      return;
    }
    for (const rect of chunk.rects?.length ? chunk.rects : [chunk.bbox]) {
      const px = normToPx(rect, pageWidth, pageHeight);
      if (px) labelObstacles.push(px);
    }
  };

  const queueTagPill = (chunk, isPolyline, className, effectivePoly = null) => {
    if (!regionLabelsEnabled || chunk.type !== 'image_region') return;
    const labelText = chunk.label || (chunk.text ? chunk.text.split(':')[0] : null);
    if (!labelText) return;
    const poly = effectivePoly || chunk.regionPolygon;
    const anchorRect = isPolyline && poly?.length >= 2
      ? polylineMidAnchor(poly, pageWidth, pageHeight)
      : normToPx(chunk.bbox, pageWidth, pageHeight);
    if (!anchorRect) return;

    const priority = className.includes('pinned') ? 4
      : className.includes('hovered-direct') ? 3
      : className.includes('active') ? 2
      : className.includes('cascade') ? 0
      : 1;

    pillRequests.push({
      chunkId: chunk.chunkId,
      label: labelText,
      icon: chunk.regionSeq ? `#${chunk.regionSeq}` : 'pin',
      anchorRect,
      isEdge: isPolyline,
      priority: isPolyline ? priority - 0.5 : priority,
    });
  };

  const flushTagPills = () => {
    if (!regionLabelsEnabled || !pillRequests.length) return;
    const placed = layoutTagPills({ requests: pillRequests, obstacles: labelObstacles, pageWidth, pageHeight });
    for (const p of placed) {
      if (p.leader) {
        svgElements.push(
          <line
            key={`leader-${p.chunkId}`}
            x1={p.leader.x1}
            y1={p.leader.y1}
            x2={p.leader.x2}
            y2={p.leader.y2}
            stroke="rgba(56, 189, 248, 0.7)"
            strokeWidth="1.25"
            strokeDasharray="3 3"
          />
        );
      }
      divElements.push(
        <div
          key={`tag-${p.chunkId}`}
          className="region-tag-pill"
          style={{ left: `${p.left}px`, top: `${p.top}px`, maxWidth: `${p.width}px`, position: 'absolute' }}
        >
          <span className="region-tag-icon">
            {p.icon === 'pin' ? <CrosshairIcon size={10} /> : p.icon}
          </span>
          <span className="region-tag-label">{p.label}</span>
        </div>
      );
    }
  };

  const shouldSkipDuplicateChunk = (chunk, isPolyline, effectivePoly = null) => {
    if (drawnChunkIds.has(chunk.chunkId)) return true;
    if (chunk.type !== 'image_region' || !chunk.bbox || !chunk.label) return false;
    const lbl = chunk.label.toLowerCase().replace(/\s+/g, ' ').trim();
    if (isPolyline) {
      const poly = effectivePoly || chunk.regionPolygon || [];
      const p0 = poly[0];
      const p1 = poly.at(-1);
      const isDup = drawnPolylines.some((prev) => {
        if (prev.label !== lbl) return false;
        if (normBoxIou(prev.bbox, chunk.bbox) > 0.7) return true;
        if (!p0 || !p1 || !prev.p0 || !prev.p1) return false;
        return (
          (Math.hypot(p0.x - prev.p0.x, p0.y - prev.p0.y) < 0.04 && Math.hypot(p1.x - prev.p1.x, p1.y - prev.p1.y) < 0.04) ||
          (Math.hypot(p0.x - prev.p1.x, p0.y - prev.p1.y) < 0.04 && Math.hypot(p1.x - prev.p0.x, p1.y - prev.p0.y) < 0.04)
        );
      });
      if (!isDup) drawnPolylines.push({ label: lbl, bbox: chunk.bbox, p0, p1 });
      return isDup;
    }
    const isDup = drawnNonEdgeRegions.some(
      (prev) => prev.label === lbl && normBoxIou(prev.bbox, chunk.bbox) > 0.42
    );
    if (!isDup) drawnNonEdgeRegions.push({ label: lbl, bbox: chunk.bbox });
    return isDup;
  };

  const addCutoutOnly = (chunkId, className, keyPrefix) => {
    const chunk = chunkMap.get(chunkId);
    if (!chunk) return;
    hasAnySpotlightTarget = true;
    if (chunk.page !== pageNumber) return;

    const isRegion = chunk.type === 'image_region';
    const isLowConf = className.includes('low-confidence') || (isRegion && chunk.regionConfidence === 'low');
    const isPolyline = isRegion && chunk.regionPathType === 'polyline' && chunk.regionPolygon?.length >= 2;
    let effectivePoly = chunk.regionPolygon;
    if (isPolyline) {
      const resolved = resolvePolylineGeometry(chunk);
      if (resolved.coveredByDrawnCurve) return;
      effectivePoly = resolved.poly;
    }
    if (shouldSkipDuplicateChunk(chunk, isPolyline, effectivePoly)) return;
    drawnChunkIds.add(chunkId);

    const hasPolygon = isRegion && !isPolyline && chunk.regionPolygon?.length >= 3;
    const strokeColor = isLowConf ? '#fb923c' : highlightStrokeColor(className);
    const dashPattern = isLowConf ? '6 4' : undefined;

    if (isPolyline) {
      holes.push({ polyline: effectivePoly });
      const el = renderPolylineHighlight(chunk, className, `${keyPrefix}-${chunkId}-spotlight-polyline`, pageWidth, pageHeight, true, effectivePoly);
      if (el) svgElements.push(el);
    } else if (hasPolygon) {
      holes.push({ polygon: chunk.regionPolygon });
      const points = polyToSvgPoints(chunk.regionPolygon, pageWidth, pageHeight);
      if (points) {
        svgElements.push(
          <polygon
            key={`${keyPrefix}-${chunkId}-spotlight-poly`}
            points={points}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.5"
            strokeDasharray={dashPattern}
            filter={`url(#${glowId})`}
          />
        );
      }
    } else {
      const rects = chunk.rects?.length ? chunk.rects : [chunk.bbox];
      rects.forEach((rect, rIdx) => {
        const px = normToPx(rect, pageWidth, pageHeight);
        if (!px) return;
        holes.push(px);
        if (isRegion || isLowConf) {
          svgElements.push(
            <rect
              key={`${keyPrefix}-${chunkId}-spotlight-rect-${rIdx}`}
              x={px.left}
              y={px.top}
              width={px.width}
              height={px.height}
              rx={isRegion ? 6 : 3}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2.5"
              strokeDasharray={dashPattern}
            />
          );
        }
      });
    }

    addObstacle(chunk, isPolyline, effectivePoly);
    if (isRegion) queueTagPill(chunk, isPolyline, className, effectivePoly);
  };

  const addChunk = (chunkId, className, keyPrefix) => {
    if (inClearSpotlight) {
      addCutoutOnly(chunkId, className, keyPrefix);
      return;
    }

    const chunk = chunkMap.get(chunkId);
    if (!chunk || chunk.page !== pageNumber) return;
    const isRegion = chunk.type === 'image_region';
    if (isRegion && chunk.regionConfidence === 'low') className += ' low-confidence';

    const isActive = className.includes('active') || className.includes('hover') || className.includes('pinned');
    const isPolyline = isRegion && chunk.regionPathType === 'polyline' && chunk.regionPolygon?.length >= 2;
    let effectivePoly = chunk.regionPolygon;
    if (isPolyline && chunk.regionPolygon?.length >= 2) {
      const resolved = resolvePolylineGeometry(chunk);
      if (resolved.coveredByDrawnCurve) return;
      effectivePoly = resolved.poly;
    }
    if (shouldSkipDuplicateChunk(chunk, isPolyline, effectivePoly)) return;
    drawnChunkIds.add(chunkId);

    const hasPolygon = isRegion && !isPolyline && chunk.regionPolygon?.length >= 3;

    if (isPolyline && chunk.regionPolygon?.length >= 2) {
      const el = renderPolylineHighlight(chunk, className, `${keyPrefix}-${chunkId}-polyline`, pageWidth, pageHeight, isActive, effectivePoly);
      if (el) {
        svgElements.push(el);
        if (!inBlueIntro && isActive) {
          holes.push({ polyline: effectivePoly });
        }
        addObstacle(chunk, true, effectivePoly);
        if (isActive) queueTagPill(chunk, true, className, effectivePoly);
      }
    } else if (hasPolygon && isRegion) {
      const points = polyToSvgPoints(chunk.regionPolygon, pageWidth, pageHeight);
      if (points) {
        const strokeColor = highlightStrokeColor(className);
        const fillOpacity = className.includes('active') ? 0.12 :
                           className.includes('pinned') ? 0.15 :
                           className.includes('cascade') ? 0.08 : 0.14;
        svgElements.push(
          <g key={`${keyPrefix}-${chunkId}-poly`}>
            <polygon points={points} fill="none" stroke={strokeColor} strokeWidth="4" strokeOpacity="0.4" filter={`url(#${glowId})`} />
            <polygon points={points} fill={strokeColor} fillOpacity={fillOpacity} stroke={strokeColor} strokeWidth="2" />
          </g>
        );
        if (!inBlueIntro && isActive) {
          holes.push({ polygon: chunk.regionPolygon });
        }
        addObstacle(chunk, false);
        if (isActive) queueTagPill(chunk, false, className);
      }
    } else {
      // CSS div rectangle
      const rects = chunk.rects?.length ? chunk.rects : [chunk.bbox];
      rects.forEach((rect, rIdx) => {
        const px = normToPx(rect, pageWidth, pageHeight);
        if (!px) return;
        if (!inBlueIntro && isRegion && isActive) {
          holes.push(px);
        }
        divElements.push(
          <div
            key={`${keyPrefix}-${chunkId}-${rIdx}`}
            className={`highlight-box ${className} ${isRegion ? 'region' : ''}`}
            style={{ left: `${px.left}px`, top: `${px.top}px`, width: `${px.width}px`, height: `${px.height}px` }}
          />
        );
      });
      addObstacle(chunk, false);
      if (isRegion && isActive) queueTagPill(chunk, false, className);
    }
  };

  // Pre-collect active/hovered chunk IDs so straight 2-point diagonal shortcuts yield to active curves cleanly.
  const queueDrawList = (entries) => {
    for (const [id] of entries) queuedChunkIds.add(id);
    for (const [id, cls, prefix] of entries) addChunk(id, cls, prefix);
  };

  // Workflow walkthrough
  if (hasWalkthrough) {
    const walkEntries = [];
    walkthrough.steps.forEach((segId, i) => {
      if (inClearSpotlight && i !== walkthrough.index) return;
      if (i > walkthrough.index) return;
      const seg = findSegmentById(segments, followups, segId);
      for (const src of seg?.sources || []) walkEntries.push([src, i === walkthrough.index ? 'active walk-current' : 'walk-visited', `walk${i}`]);
    });
    queueDrawList(walkEntries);
    flushTagPills();
    return (
      <div className="highlight-layer">
        {dimMask(holes, pageWidth, pageHeight, { maskId, spotlight: inClearSpotlight, force: inClearSpotlight && hasAnySpotlightTarget })}
        {svgElements.length > 0 && (
          <svg className="highlight-svg-layer" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
            <defs>{glowFilter(glowId)}</defs>
            {svgElements}
          </svg>
        )}
        {divElements}
      </div>
    );
  }

  const drawEntries = [];
  if (isSpotlight && isHovering) {
    // In spotlight mode, hovering focuses on the hovered chunk/segment and illuminates its pointing arrows
    if (hoveredChunkId) {
      drawEntries.push([hoveredChunkId, 'hovered-direct hovered', 'hover-direct']);
      for (const eId of cascadeEdgeIds) {
        if (eId !== hoveredChunkId) drawEntries.push([eId, 'cascade', 'arrow-cascade']);
      }
    } else if (hoveredSegmentId) {
      const hovered = findSegmentById(segments, followups, hoveredSegmentId);
      for (const sId of hovered?.sources || []) drawEntries.push([sId, 'hovered', 'hover']);
    }
    if (inBlueIntro) {
      for (const cascId of cascadeChunkIds) {
        if (cascId !== hoveredChunkId) drawEntries.push([cascId, 'cascade', 'cascade']);
      }
    }
  } else {
    if (pinnedSourceId) drawEntries.push([pinnedSourceId, 'pinned active', 'pinned']);

    const activeSegment = findSegmentById(segments, followups, activeSegmentId);
    if (activeSegment) {
      const cls = `active ${activeSegment.confidence === 'low' ? 'low-confidence' : ''}`;
      for (const sId of activeSegment.sources || []) drawEntries.push([sId, cls, 'active']);
    }

    if (hoveredSegmentId && hoveredSegmentId !== activeSegmentId) {
      const hovered = findSegmentById(segments, followups, hoveredSegmentId);
      for (const sId of hovered?.sources || []) drawEntries.push([sId, 'hovered', 'hover']);
    }

    if (hoveredChunkId && !activeSegment?.sources?.includes(hoveredChunkId) && pinnedSourceId !== hoveredChunkId) {
      drawEntries.push([hoveredChunkId, 'hovered-direct hovered', 'hover-direct']);
    }

    // Connected incident arrows always animate when a component is hovered or pinned.
    for (const eId of cascadeEdgeIds) {
      if (!activeSegment?.sources?.includes(eId) && eId !== pinnedSourceId && eId !== hoveredChunkId) {
        drawEntries.push([eId, 'cascade', 'arrow-cascade']);
      }
    }

    // Connected-path node cascade (box mode only when not spotlighting)
    if (!inClearSpotlight) {
      for (const cascId of cascadeChunkIds) {
        if (!activeSegment?.sources?.includes(cascId) && cascId !== pinnedSourceId && cascId !== hoveredChunkId && !cascadeEdgeIds.has(cascId)) {
          drawEntries.push([cascId, 'cascade', 'cascade']);
        }
      }
    }
  }
  queueDrawList(drawEntries);

  flushTagPills();

  return (
    <div className="highlight-layer">
      {dimMask(holes, pageWidth, pageHeight, { maskId, spotlight: inClearSpotlight, force: inClearSpotlight && hasAnySpotlightTarget })}
      {svgElements.length > 0 && (
        <svg className="highlight-svg-layer" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
          <defs>{glowFilter(glowId)}</defs>
          {svgElements}
        </svg>
      )}
      {divElements}
    </div>
  );
}

function glowFilter(glowId) {
  return (
    <filter id={glowId} x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="4" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  );
}

function renderArrowhead(polyline, pageW, pageH, color) {
  if (polyline.length < 2) return null;
  const last = polyline[polyline.length - 1];
  const lx = last.x * pageW;
  const ly = last.y * pageH;
  // Walk back along the polyline until >= 10px away so micro-steps don't twist the arrowhead angle.
  let prev = polyline[0];
  for (let i = polyline.length - 2; i >= 0; i--) {
    const cand = polyline[i];
    if (Math.hypot(lx - cand.x * pageW, ly - cand.y * pageH) >= 10) {
      prev = cand;
      break;
    }
  }
  const px = prev.x * pageW;
  const py = prev.y * pageH;
  if (Math.hypot(lx - px, ly - py) < 2) return null;
  const angle = Math.atan2(ly - py, lx - px);
  const size = 11;
  const x1 = lx - size * Math.cos(angle - 0.42);
  const y1 = ly - size * Math.sin(angle - 0.42);
  const x2 = lx - size * Math.cos(angle + 0.42);
  const y2 = ly - size * Math.sin(angle + 0.42);
  return <polygon points={`${lx},${ly} ${x1},${y1} ${x2},${y2}`} fill={color} />;
}

/** Dim veil with holes for active regions using SVG mask so overlapping lines never invert. */
function dimMask(holes, w, h, { maskId = 'dim-mask', spotlight = false, force = false } = {}) {
  if (!holes.length && !force) return null;
  const pad = spotlight ? 5 : 4;
  return (
    <svg
      className={`dim-mask-svg ${spotlight ? 'spotlight-mask' : ''}`}
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
    >
      <defs>
        <mask id={maskId}>
          <rect x={0} y={0} width={w} height={h} fill="white" />
          {holes.map((p, idx) => {
            if (p.polyline?.length >= 2) {
              const pathD = polylineToSvgPath(p.polyline, w, h);
              return (
                <path
                  key={idx}
                  d={pathD}
                  fill="none"
                  stroke="black"
                  strokeWidth={12}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              );
            }
            if (p.polygon?.length >= 3) {
              const pts = p.polygon.map((pt) => ({ x: pt.x * w, y: pt.y * h }));
              const cx = pts.reduce((s, pt) => s + pt.x, 0) / pts.length;
              const cy = pts.reduce((s, pt) => s + pt.y, 0) / pts.length;
              const points = pts
                .map((pt) => {
                  const dx = pt.x - cx;
                  const dy = pt.y - cy;
                  const dist = Math.hypot(dx, dy) || 1;
                  return `${pt.x + (dx / dist) * pad},${pt.y + (dy / dist) * pad}`;
                })
                .join(' ');
              return <polygon key={idx} points={points} fill="black" />;
            }
            const x = Math.max(0, (p.left || 0) - pad);
            const y = Math.max(0, (p.top || 0) - pad);
            const pw = Math.min(w - x, (p.width || 0) + pad * 2);
            const ph = Math.min(h - y, (p.height || 0) + pad * 2);
            return <rect key={idx} x={x} y={y} width={Math.max(0, pw)} height={Math.max(0, ph)} rx={4} fill="black" />;
          })}
        </mask>
      </defs>
      <rect
        x={0}
        y={0}
        width={w}
        height={h}
        fill={spotlight ? 'rgba(4, 7, 13, 0.78)' : 'rgba(4, 7, 13, 0.5)'}
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}
