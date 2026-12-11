import React, { useMemo } from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { normToPx, polyToSvgPoints, polylineToSvgPath } from '../../lib/geometry.js';
import { resolveSegmentForChunk } from '../../lib/segmentIndex.js';

const CONTAINER_ROLES = new Set(['container', 'stage', 'diagram', 'table']);
const areaOf = (c) => (c.bbox ? c.bbox.w * c.bbox.h : 1);
const isContainer = (c) => CONTAINER_ROLES.has(c.regionRole);
const isPolylineChunk = (c) => c.type === 'image_region' && c.regionPathType === 'polyline' && c.regionPolygon?.length >= 2;
const isPolygonChunk = (c) => c.type === 'image_region' && !isPolylineChunk(c) && c.regionPolygon?.length >= 3;
const sortForHitLayer = (list) =>
  [...list].sort((a, b) => (isContainer(b) ? 1 : 0) - (isContainer(a) ? 1 : 0) || areaOf(b) - areaOf(a));

export function ChunkHitLayer({ pageNumber, pageWidth, pageHeight }) {
  const { chunks, segments, sourceToSegmentIndex } = useDocStore();
  const {
    setActiveSegmentId,
    setHover,
    clearHover,
    setPinnedSourceId,
    highlightMode,
    hoverSpotlightReady,
    pointingEnabled,
  } = useViewStore();

  const { scrollToSegment } = useScrollSync();

  const { pageChunks, polyChunks, polylineChunks, rectChunks, resolvedSegmentMap } = useMemo(() => {
    const pageList = chunks.filter((c) => c.page === pageNumber);
    const resolved = new Map();
    for (const c of pageList) {
      resolved.set(c.chunkId, resolveSegmentForChunk(c, pageList, sourceToSegmentIndex, segments));
    }
    return {
      pageChunks: pageList,
      polylineChunks: sortForHitLayer(pageList.filter(isPolylineChunk)),
      polyChunks: sortForHitLayer(pageList.filter(isPolygonChunk)),
      rectChunks: sortForHitLayer(pageList.filter((c) => !isPolylineChunk(c) && !isPolygonChunk(c))),
      resolvedSegmentMap: resolved,
    };
  }, [chunks, pageNumber, sourceToSegmentIndex, segments]);

  if (!pageWidth || !pageHeight) return null;

  const handleEnter = (chunk) => {
    const targetSegId = resolvedSegmentMap.get(chunk.chunkId) || null;
    setHover(chunk.chunkId, targetSegId);
  };

  const handleLeave = () => {
    clearHover();
  };

  const handleClick = (chunk, e) => {
    e.stopPropagation();
    const targetSegId = resolvedSegmentMap.get(chunk.chunkId) || null;
    setPinnedSourceId(chunk.chunkId);
    if (targetSegId) {
      setActiveSegmentId(targetSegId);
      scrollToSegment(targetSegId);
    }
  };

  const getTitle = (chunk) => {
    const targetSegId = resolvedSegmentMap.get(chunk.chunkId);
    if (chunk.type === 'image_region') {
      return `${chunk.label || 'Part'}${chunk.regionRole ? ` [${chunk.regionRole}]` : ''}: ${chunk.text}${targetSegId ? ' • Click to jump to explanation' : ''}`;
    }
    return targetSegId ? 'Click to see the explaining AI segment' : 'Click to ask AI about this paragraph';
  };

  const spotlightClear = pointingEnabled && highlightMode === 'spotlight' && hoverSpotlightReady;

  return (
    <div className={`chunk-hit-layer ${spotlightClear ? 'spotlight-clear' : ''}`}>
      {/* SVG polygon and polyline hit areas for non-rectangular diagram components */}
      {(polyChunks.length > 0 || polylineChunks.length > 0) && (
        <svg className="chunk-hit-svg" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
          {polyChunks.map((chunk) => (
            <polygon
              key={chunk.chunkId}
              id={`chunk-${chunk.chunkId}`}
              points={polyToSvgPoints(chunk.regionPolygon, pageWidth, pageHeight)}
              fill="transparent"
              cursor="pointer"
              onMouseEnter={() => handleEnter(chunk)}
              onMouseLeave={handleLeave}
              onClick={(e) => handleClick(chunk, e)}
            >
              <title>{getTitle(chunk)}</title>
            </polygon>
          ))}
          {polylineChunks.map((chunk) => (
            <path
              key={chunk.chunkId}
              id={`chunk-${chunk.chunkId}`}
              d={polylineToSvgPath(chunk.regionPolygon, pageWidth, pageHeight)}
              fill="none"
              stroke="transparent"
              strokeWidth="14"
              strokeLinecap="round"
              cursor="pointer"
              onMouseEnter={() => handleEnter(chunk)}
              onMouseLeave={handleLeave}
              onClick={(e) => handleClick(chunk, e)}
            >
              <title>{getTitle(chunk)}</title>
            </path>
          ))}
        </svg>
      )}

      {/* Rect hit areas (text chunks + fallback regions) */}
      {rectChunks.map((chunk) => {
        const px = normToPx(chunk.bbox, pageWidth, pageHeight);
        if (!px) return null;
        const containerClass = isContainer(chunk) ? 'container-region' : '';
        return (
          <div
            key={chunk.chunkId}
            id={`chunk-${chunk.chunkId}`}
            className={`chunk-hit-box ${chunk.type === 'image_region' ? 'region' : ''} ${containerClass}`}
            style={{
              left: `${px.left}px`,
              top: `${px.top}px`,
              width: `${px.width}px`,
              height: `${px.height}px`,
            }}
            onMouseEnter={() => handleEnter(chunk)}
            onMouseLeave={handleLeave}
            onClick={(e) => handleClick(chunk, e)}
            title={getTitle(chunk)}
          />
        );
      })}
    </div>
  );
}
