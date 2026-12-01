import React from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { normToPx, polyToSvgPoints } from '../../lib/geometry.js';

export function ChunkHitLayer({ pageNumber, pageWidth, pageHeight }) {
  const { chunks, sourceToSegmentIndex } = useDocStore();
  const {
    setActiveSegmentId,
    setHoveredChunkId,
    setHoveredSegmentId,
    setPinnedSourceId,
  } = useViewStore();

  const { scrollToSegment } = useScrollSync();

  if (!pageWidth || !pageHeight) return null;

  const pageChunks = chunks.filter((c) => c.page === pageNumber);
  const polyChunks = pageChunks.filter(c => c.type === 'image_region' && c.regionPolygon?.length >= 3);
  const rectChunks = pageChunks.filter(c => !(c.type === 'image_region' && c.regionPolygon?.length >= 3));

  const handleEnter = (chunk) => {
    const citingSegments = sourceToSegmentIndex.get(chunk.chunkId) || [];
    setHoveredChunkId(chunk.chunkId);
    if (citingSegments.length > 0) setHoveredSegmentId(citingSegments[0]);
  };

  const handleLeave = () => {
    setHoveredChunkId(null);
    setHoveredSegmentId(null);
  };

  const handleClick = (chunk, e) => {
    e.stopPropagation();
    const citingSegments = sourceToSegmentIndex.get(chunk.chunkId) || [];
    setPinnedSourceId(chunk.chunkId);
    if (citingSegments.length > 0) {
      const targetSegId = citingSegments[0];
      setActiveSegmentId(targetSegId);
      scrollToSegment(targetSegId);
    }
  };

  const getTitle = (chunk) => {
    const citingSegments = sourceToSegmentIndex.get(chunk.chunkId) || [];
    if (chunk.type === 'image_region') {
      return `${chunk.label || 'Part'}${chunk.regionRole ? ` [${chunk.regionRole}]` : ''}: ${chunk.text}${citingSegments.length > 0 ? ' • Click to jump to explanation' : ''}`;
    }
    return citingSegments.length > 0 ? 'Click to see the explaining AI segment' : undefined;
  };

  return (
    <div className="chunk-hit-layer">
      {/* SVG polygon hit areas for non-rectangular diagram components */}
      {polyChunks.length > 0 && (
        <svg className="chunk-hit-svg" width={pageWidth} height={pageHeight} viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
          {polyChunks.map((chunk) => (
            <polygon
              key={chunk.chunkId}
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
        </svg>
      )}

      {/* Rect hit areas (text chunks + fallback regions) */}
      {rectChunks.map((chunk) => {
        const px = normToPx(chunk.bbox, pageWidth, pageHeight);
        if (!px) return null;
        return (
          <div
            key={chunk.chunkId}
            id={`chunk-${chunk.chunkId}`}
            className={`chunk-hit-box ${chunk.type === 'image_region' ? 'region' : ''}`}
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
