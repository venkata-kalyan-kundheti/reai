import React, { useId, useMemo } from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { normToPx, polyToSvgPoints, polylineToSvgPath, polyToSvgPath } from '../../lib/geometry.js';
import { findSegmentById } from '../../lib/segmentIndex.js';
import { layoutTagPills } from '../../lib/tagLayout.js';

export function HighlightLayer({ pageNumber, pageWidth, pageHeight }) {
  const uid = useId().replace(/:/g, '');
  const maskId = `dim-${uid}`;
  const glowId = `glow-${uid}`;
  const { segments, followups, chunkMap, flowGraph } = useDocStore();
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
  let hasAnySpotlightTarget = false;

  const polylineMidAnchor = (poly) => {
    const midIdx = Math.floor(poly.length / 2);
    const a = poly[Math.max(0, midIdx - 1)];
    const b = poly[midIdx];
    const mx = ((a.x + b.x) / 2) * pageWidth;
    const my = ((a.y + b.y) / 2) * pageHeight;
    return { left: mx - 6, top: my - 6, width: 12, height: 12 };
  };

  const addObstacle = (chunk, isPolyline) => {
    if (isPolyline && chunk.regionPolygon?.length >= 2) {
      labelObstacles.push(polylineMidAnchor(chunk.regionPolygon));
      return;
    }
    for (const rect of chunk.rects?.length ? chunk.rects : [chunk.bbox]) {
      const px = normToPx(rect, pageWidth, pageHeight);
      if (px) labelObstacles.push(px);
    }
  };

  const queueTagPill = (chunk, isPolyline, className) => {
    if (!regionLabelsEnabled || chunk.type !== 'image_region') return;
    const labelText = chunk.label || (chunk.text ? chunk.text.split(':')[0] : null);
    if (!labelText) return;
    const anchorRect = isPolyline && chunk.regionPolygon?.length >= 2
      ? polylineMidAnchor(chunk.regionPolygon)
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
      icon: chunk.regionSeq ? `#${chunk.regionSeq}` : '📍',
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
          <span className="region-tag-icon">{p.icon}</span>
          <span className="region-tag-label">{p.label}</span>
        </div>
      );
    }
  };

  const addCutoutOnly = (chunkId, className, keyPrefix) => {
    const chunk = chunkMap.get(chunkId);
    if (!chunk) return;
    hasAnySpotlightTarget = true;
    if (chunk.page !== pageNumber) return;

    const isRegion = chunk.type === 'image_region';
    const isPolyline = isRegion && chunk.regionPathType === 'polyline' && chunk.regionPolygon?.length >= 2;
    const hasPolygon = isRegion && !isPolyline && chunk.regionPolygon?.length >= 3;
    const strokeColor = className.includes('pinned') ? '#a855f7'
      : className.includes('active') ? '#facc15'
      : className.includes('cascade') ? '#06b6d4'
      : '#38bdf8';

    if (isPolyline) {
      const pathD = polylineToSvgPath(chunk.regionPolygon, pageWidth, pageHeight);
      holes.push({ polyline: chunk.regionPolygon });
      if (pathD) {
        svgElements.push(
          <g key={`${keyPrefix}-${chunkId}-spotlight-polyline`}>
            <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="6" strokeOpacity="0.35" strokeLinecap="round" strokeLinejoin="round" />
            <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
              className="arrow-flow-pulse" strokeDasharray="12 6" />
            {chunk.regionRole !== 'bus' && renderArrowhead(chunk.regionPolygon, pageWidth, pageHeight, strokeColor)}
          </g>
        );
      }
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
            filter={`url(#${glowId})`}
          />
        );
      }
    } else {
      for (const rect of chunk.rects?.length ? chunk.rects : [chunk.bbox]) {
        const px = normToPx(rect, pageWidth, pageHeight);
        if (!px) continue;
        holes.push(px);
        if (isRegion) {
          svgElements.push(
            <rect
              key={`${keyPrefix}-${chunkId}-spotlight-rect-${svgElements.length}`}
              x={px.left}
              y={px.top}
              width={px.width}
              height={px.height}
              rx={6}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2.5"
            />
          );
        }
      }
    }

    addObstacle(chunk, isPolyline);
    if (isRegion) queueTagPill(chunk, isPolyline, className);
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
    const hasPolygon = isRegion && !isPolyline && chunk.regionPolygon?.length >= 3;

    if (isPolyline && chunk.regionPolygon?.length >= 2) {
      const pathD = polylineToSvgPath(chunk.regionPolygon, pageWidth, pageHeight);
      if (pathD) {
        const strokeColor = className.includes('active') ? '#facc15' :
                           className.includes('pinned') ? '#a855f7' :
                           className.includes('cascade') ? '#06b6d4' : '#38bdf8';
        svgElements.push(
          <g key={`${keyPrefix}-${chunkId}-polyline`}>
            <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="6" strokeOpacity="0.3" strokeLinecap="round" strokeLinejoin="round" />
            <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
              className={isActive ? 'arrow-flow-pulse' : ''} strokeDasharray={isActive ? '12 6' : 'none'} />
            {chunk.regionRole !== 'bus' && renderArrowhead(chunk.regionPolygon, pageWidth, pageHeight, strokeColor)}
          </g>
        );
        if (!inBlueIntro && isActive) {
          holes.push({ polyline: chunk.regionPolygon });
        }
        addObstacle(chunk, true);
        if (isActive) queueTagPill(chunk, true, className);
      }
    } else if (hasPolygon && isRegion) {
      const points = polyToSvgPoints(chunk.regionPolygon, pageWidth, pageHeight);
      if (points) {
        const strokeColor = className.includes('active') ? '#facc15' :
                           className.includes('pinned') ? '#a855f7' :
                           className.includes('cascade') ? '#06b6d4' : '#38bdf8';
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
      for (const rect of chunk.rects?.length ? chunk.rects : [chunk.bbox]) {
        const px = normToPx(rect, pageWidth, pageHeight);
        if (!px) continue;
        if (!inBlueIntro && isRegion && isActive) {
          holes.push(px);
        }
        divElements.push(
          <div
            key={`${keyPrefix}-${chunkId}-${divElements.length}`}
            className={`highlight-box ${className} ${isRegion ? 'region' : ''}`}
            style={{ left: `${px.left}px`, top: `${px.top}px`, width: `${px.width}px`, height: `${px.height}px` }}
          />
        );
      }
      addObstacle(chunk, false);
      if (isRegion && isActive) queueTagPill(chunk, false, className);
    }
  };

  // Workflow walkthrough
  if (hasWalkthrough) {
    walkthrough.steps.forEach((segId, i) => {
      if (inClearSpotlight && i !== walkthrough.index) return;
      if (i > walkthrough.index) return;
      const seg = findSegmentById(segments, followups, segId);
      for (const src of seg?.sources || []) addChunk(src, i === walkthrough.index ? 'active walk-current' : 'walk-visited', `walk${i}`);
    });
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

  if (isSpotlight && isHovering) {
    // In spotlight mode, hovering focuses on the hovered chunk/segment and illuminates its pointing arrows
    if (hoveredChunkId) {
      addChunk(hoveredChunkId, 'hovered-direct hovered', 'hover-direct');
      for (const eId of cascadeEdgeIds) {
        if (eId !== hoveredChunkId) addChunk(eId, 'cascade', 'arrow-cascade');
      }
    } else if (hoveredSegmentId) {
      const hovered = findSegmentById(segments, followups, hoveredSegmentId);
      for (const sId of hovered?.sources || []) addChunk(sId, 'hovered', 'hover');
    }
    if (inBlueIntro) {
      for (const cascId of cascadeChunkIds) {
        if (cascId !== hoveredChunkId) addChunk(cascId, 'cascade', 'cascade');
      }
    }
  } else {
    if (pinnedSourceId) addChunk(pinnedSourceId, 'pinned active', 'pinned');

    const activeSegment = findSegmentById(segments, followups, activeSegmentId);
    if (activeSegment) {
      const cls = `active ${activeSegment.confidence === 'low' ? 'low-confidence' : ''}`;
      for (const sId of activeSegment.sources || []) addChunk(sId, cls, 'active');
    }

    if (hoveredSegmentId && hoveredSegmentId !== activeSegmentId) {
      const hovered = findSegmentById(segments, followups, hoveredSegmentId);
      for (const sId of hovered?.sources || []) addChunk(sId, 'hovered', 'hover');
    }

    if (hoveredChunkId && !activeSegment?.sources?.includes(hoveredChunkId) && pinnedSourceId !== hoveredChunkId) {
      addChunk(hoveredChunkId, 'hovered-direct hovered', 'hover-direct');
    }

    // Connected incident arrows always animate when a component is hovered or pinned.
    for (const eId of cascadeEdgeIds) {
      if (!activeSegment?.sources?.includes(eId) && eId !== pinnedSourceId && eId !== hoveredChunkId) {
        addChunk(eId, 'cascade', 'arrow-cascade');
      }
    }

    // Connected-path node cascade (box mode only when not spotlighting)
    if (!inClearSpotlight) {
      for (const cascId of cascadeChunkIds) {
        if (!activeSegment?.sources?.includes(cascId) && cascId !== pinnedSourceId && cascId !== hoveredChunkId && !cascadeEdgeIds.has(cascId)) {
          addChunk(cascId, 'cascade', 'cascade');
        }
      }
    }
  }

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
                  strokeWidth={18}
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
        fill={spotlight ? 'rgba(0, 0, 0, 0.78)' : 'rgba(2, 6, 23, 0.5)'}
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}
