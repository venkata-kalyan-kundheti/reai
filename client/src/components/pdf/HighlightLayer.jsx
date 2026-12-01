import React, { useMemo } from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { normToPx, polyToSvgPoints, polylineToSvgPath, polyToSvgPath } from '../../lib/geometry.js';
import { findSegmentById } from '../../lib/segmentIndex.js';

export function HighlightLayer({ pageNumber, pageWidth, pageHeight }) {
  const { segments, followups, chunkMap, flowGraph } = useDocStore();
  const {
    activeSegmentId,
    hoveredSegmentId,
    hoveredChunkId,
    pinnedSourceId,
    pointingEnabled,
    walkthrough,
  } = useViewStore();

  // Gather connected chunks for cascade highlighting
  const cascadeChunkIds = useMemo(() => {
    const primary = hoveredChunkId || pinnedSourceId;
    if (!primary || !flowGraph) return new Set();
    const ids = new Set();
    const down = flowGraph.downstream.get(primary) || [];
    down.forEach(id => ids.add(id));
    const up = flowGraph.upstream.get(primary) || [];
    up.forEach(id => ids.add(id));
    return ids;
  }, [hoveredChunkId, pinnedSourceId, flowGraph]);

  if (!pointingEnabled || !pageWidth || !pageHeight) return null;

  const svgElements = [];
  const divElements = [];
  const holes = [];

  const addChunk = (chunkId, className, keyPrefix) => {
    const chunk = chunkMap.get(chunkId);
    if (!chunk || chunk.page !== pageNumber) return;
    const isRegion = chunk.type === 'image_region';
    if (isRegion && chunk.regionConfidence === 'low') className += ' low-confidence';

    const isActive = className.includes('active') || className.includes('hover') || className.includes('pinned');
    const hasPolygon = isRegion && chunk.regionPolygon?.length >= 3;
    const isPolyline = isRegion && chunk.regionPathType === 'polyline' && chunk.regionPolygon?.length >= 2;
    const labelText = chunk.label || (chunk.text ? chunk.text.split(':')[0] : null);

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
            {renderArrowhead(chunk.regionPolygon, pageWidth, pageHeight, strokeColor)}
          </g>
        );
      }
    } else if (hasPolygon && isRegion) {
      const points = polyToSvgPoints(chunk.regionPolygon, pageWidth, pageHeight);
      if (points) {
        const strokeColor = className.includes('active') ? '#facc15' :
                           className.includes('pinned') ? '#a855f7' :
                           className.includes('cascade') ? '#06b6d4' : '#38bdf8';
        const fillOpacity = className.includes('active') ? 0.12 :
                           className.includes('pinned') ? 0.15 :
                           className.includes('cascade') ? 0.08 : 0.08;
        svgElements.push(
          <g key={`${keyPrefix}-${chunkId}-poly`}>
            <polygon points={points} fill="none" stroke={strokeColor} strokeWidth="4" strokeOpacity="0.4" className="svg-region-glow" />
            <polygon points={points} fill={strokeColor} fillOpacity={fillOpacity} stroke={strokeColor} strokeWidth="2" />
          </g>
        );
        if (isActive) {
          holes.push({ polygon: chunk.regionPolygon });
        }
        if (isActive && labelText) {
          const px = normToPx(chunk.bbox, pageWidth, pageHeight);
          if (px) {
            divElements.push(
              <div key={`${keyPrefix}-${chunkId}-label`} className="region-tag-pill" style={{ left: `${px.left}px`, top: `${px.top - 26}px`, position: 'absolute' }}>
                <span className="region-tag-icon">{chunk.regionSeq ? `#${chunk.regionSeq}` : '📍'}</span>
                <span className="region-tag-label">{labelText}</span>
              </div>
            );
          }
        }
      }
    } else {
      // Fallback: CSS div rectangle (original behavior)
      for (const rect of chunk.rects?.length ? chunk.rects : [chunk.bbox]) {
        const px = normToPx(rect, pageWidth, pageHeight);
        if (!px) continue;
        if (isRegion && isActive) {
          holes.push(px);
        }
        divElements.push(
          <div
            key={`${keyPrefix}-${chunkId}-${divElements.length}`}
            className={`highlight-box ${className} ${isRegion ? 'region' : ''}`}
            style={{ left: `${px.left}px`, top: `${px.top}px`, width: `${px.width}px`, height: `${px.height}px` }}
          >
            {isRegion && labelText && isActive && (
              <div className="region-tag-pill">
                <span className="region-tag-icon">{chunk.regionSeq ? `#${chunk.regionSeq}` : '📍'}</span>
                <span className="region-tag-label">{labelText}</span>
              </div>
            )}
          </div>
        );
      }
    }
  };

  // Workflow walkthrough
  if (walkthrough.steps.length) {
    walkthrough.steps.forEach((segId, i) => {
      if (i > walkthrough.index) return;
      const seg = findSegmentById(segments, followups, segId);
      for (const src of seg?.sources || []) addChunk(src, i === walkthrough.index ? 'active walk-current' : 'walk-visited', `walk${i}`);
    });
    return (
      <div className="highlight-layer">
        {dimMask(holes, pageWidth, pageHeight)}
        {svgElements.length > 0 && (
          <svg className="highlight-svg-layer" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
            <defs>{glowFilter()}</defs>
            {svgElements}
          </svg>
        )}
        {divElements}
      </div>
    );
  }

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

  // Connected-path cascade
  for (const cascId of cascadeChunkIds) {
    if (!activeSegment?.sources?.includes(cascId) && cascId !== pinnedSourceId && cascId !== hoveredChunkId) {
      addChunk(cascId, 'cascade', 'cascade');
    }
  }

  return (
    <div className="highlight-layer">
      {dimMask(holes, pageWidth, pageHeight)}
      {svgElements.length > 0 && (
        <svg className="highlight-svg-layer" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
          <defs>{glowFilter()}</defs>
          {svgElements}
        </svg>
      )}
      {divElements}
    </div>
  );
}

function glowFilter() {
  return (
    <filter id="region-glow" x="-50%" y="-50%" width="200%" height="200%">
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
  const prev = polyline[polyline.length - 2];
  const lx = last.x * pageW, ly = last.y * pageH;
  const px = prev.x * pageW, py = prev.y * pageH;
  const angle = Math.atan2(ly - py, lx - px);
  const size = 10;
  const x1 = lx - size * Math.cos(angle - 0.4);
  const y1 = ly - size * Math.sin(angle - 0.4);
  const x2 = lx - size * Math.cos(angle + 0.4);
  const y2 = ly - size * Math.sin(angle + 0.4);
  return <polygon points={`${lx},${ly} ${x1},${y1} ${x2},${y2}`} fill={color} />;
}

/** Dim veil with holes for active regions: supports polygon and rect holes. */
function dimMask(holes, w, h) {
  if (!holes.length) return null;
  const pad = 4;
  let d = `M0 0H${w}V${h}H0Z`;
  for (const p of holes) {
    if (p.polygon?.length >= 3) {
      const pts = p.polygon.map(pt => ({ x: pt.x * w, y: pt.y * h }));
      const cx = pts.reduce((s, pt) => s + pt.x, 0) / pts.length;
      const cy = pts.reduce((s, pt) => s + pt.y, 0) / pts.length;
      const padded = pts.map(pt => {
        const dx = pt.x - cx;
        const dy = pt.y - cy;
        const dist = Math.hypot(dx, dy) || 1;
        return { x: pt.x + (dx / dist) * pad, y: pt.y + (dy / dist) * pad };
      });
      d += `M${padded.map(pt => `${pt.x} ${pt.y}`).join('L')}Z`;
    } else {
      const x = Math.max(0, (p.left || 0) - pad);
      const y = Math.max(0, (p.top || 0) - pad);
      const pw = (p.width || 0) + pad * 2;
      const ph = (p.height || 0) + pad * 2;
      d += `M${x} ${y}h${pw}v${ph}h${-pw}Z`;
    }
  }
  return <div className="dim-mask" style={{ clipPath: `path(evenodd, "${d}")` }} />;
}
