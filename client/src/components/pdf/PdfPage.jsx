import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Page } from 'react-pdf';
import { HighlightLayer } from './HighlightLayer.jsx';
import { ChunkHitLayer } from './ChunkHitLayer.jsx';
import { BoxSelectLayer } from './BoxSelectLayer.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { findChunkAtPoint } from '../../lib/geometry.js';
import { resolveSegmentForChunk } from '../../lib/segmentIndex.js';

const MAX_FIT_WIDTH = 960;

// Keep react-pdf Page isolated so hover/highlight store updates never cancel or rebuild its TextLayer.
const PdfPageCanvas = React.memo(function PdfPageCanvas({ pageNumber, width, onLoadSuccess }) {
  return (
    <Page
      pageNumber={pageNumber}
      width={width}
      onLoadSuccess={onLoadSuccess}
      renderAnnotationLayer={false}
      renderTextLayer={true}
    />
  );
});

export function PdfPage({ pageNumber, scale, containerWidth = 600, onPageLoaded, onBoxDrawn, onAskContext }) {
  const pageMeta = useDocStore((s) => s.document?.pages?.[pageNumber - 1]);
  const chunks = useDocStore((s) => s.chunks);
  const segments = useDocStore((s) => s.segments);
  const sourceToSegmentIndex = useDocStore((s) => s.sourceToSegmentIndex);
  const isDrawingBox = useViewStore((s) => s.isDrawingBox);
  const { scrollToSegment } = useScrollSync();

  const wrapperRef = useRef(null);
  const downPosRef = useRef(null);
  const hoveredIdRef = useRef(null);

  const [baseSize, setBaseSize] = useState(() =>
    pageMeta?.width && pageMeta?.height ? { width: pageMeta.width, height: pageMeta.height } : null
  );

  const pageChunks = useMemo(() => chunks.filter((c) => c.page === pageNumber), [chunks, pageNumber]);
  const textChunks = useMemo(() => pageChunks.filter((c) => c.type !== 'image_region'), [pageChunks]);

  const handlePageLoadSuccess = useCallback((page) => {
    const viewport = page.getViewport({ scale: 1 });
    setBaseSize((prev) =>
      prev && Math.abs(prev.width - viewport.width) < 0.5 && Math.abs(prev.height - viewport.height) < 0.5
        ? prev
        : { width: viewport.width, height: viewport.height }
    );
  }, []);

  const targetWidth = Math.max(200, Math.round(Math.min(containerWidth, MAX_FIT_WIDTH) * scale));

  const dimensions = useMemo(() => {
    if (!baseSize?.width || !baseSize?.height) return null;
    return {
      width: targetWidth,
      height: Math.round((targetWidth * baseSize.height) / baseSize.width),
    };
  }, [baseSize, targetWidth]);

  useEffect(() => {
    if (dimensions?.height) onPageLoaded?.(pageNumber, dimensions.height);
  }, [pageNumber, dimensions?.height, onPageLoaded]);

  const getNormCoords = (e) => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
  };

  const handleMouseMove = (e) => {
    if (isDrawingBox || !dimensions) return;
    if (e.target?.closest?.('.chunk-hit-box.region, .chunk-hit-svg')) {
      // Reset cached text hover ID so moving back out of a region onto the same text chunk re-triggers hover
      hoveredIdRef.current = null;
      wrapperRef.current?.removeAttribute('title');
      return;
    }
    const pt = getNormCoords(e);
    const hit = pt ? findChunkAtPoint(textChunks, pt.x, pt.y) : null;
    const nextId = hit?.chunkId || null;
    if (nextId === hoveredIdRef.current) return;
    hoveredIdRef.current = nextId;
    const { setHover, clearHover } = useViewStore.getState();
    if (!hit) {
      wrapperRef.current?.removeAttribute('title');
      clearHover();
      return;
    }
    const targetSegId = resolveSegmentForChunk(hit, pageChunks, sourceToSegmentIndex, segments);
    if (wrapperRef.current) {
      wrapperRef.current.title = targetSegId
        ? 'Click to see the explaining AI segment (or drag to select text)'
        : 'Click to ask AI about this paragraph (or drag to select text)';
    }
    setHover(hit.chunkId, targetSegId);
  };

  const handleMouseLeave = () => {
    if (hoveredIdRef.current !== null) {
      hoveredIdRef.current = null;
      wrapperRef.current?.removeAttribute('title');
    }
    useViewStore.getState().clearHover();
  };

  const handleMouseDown = (e) => {
    downPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e) => {
    if (isDrawingBox || !dimensions || e.target?.closest?.('.chunk-hit-box.region, .chunk-hit-svg')) return;
    const down = downPosRef.current;
    downPosRef.current = null;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 5) return;

    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;

    const pt = getNormCoords(e);
    const hit = pt ? findChunkAtPoint(textChunks, pt.x, pt.y) : null;
    if (!hit) return;

    const { setPinnedSourceId, setActiveSegmentId } = useViewStore.getState();
    const targetSegId = resolveSegmentForChunk(hit, pageChunks, sourceToSegmentIndex, segments);
    setPinnedSourceId(hit.chunkId);
    if (targetSegId) {
      setActiveSegmentId(targetSegId);
      scrollToSegment(targetSegId);
    } else if (hit.text) {
      const preview = hit.text.replace(/\s+/g, ' ').trim();
      onAskContext?.({
        selectionText: preview,
        selectionRect: hit.bbox ? { page: pageNumber, rect: hit.bbox } : undefined,
        questionHint: `Explain this part from page ${pageNumber}: "${preview.slice(0, 70)}${preview.length > 70 ? '…' : ''}"`,
      });
    }
  };

  return (
    <div
      ref={wrapperRef}
      id={`pdf-page-${pageNumber}`}
      className="pdf-page-wrapper"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      style={{
        width: `${targetWidth}px`,
        minHeight: dimensions ? `${dimensions.height}px` : '600px',
      }}
    >
      <PdfPageCanvas
        pageNumber={pageNumber}
        width={targetWidth}
        onLoadSuccess={handlePageLoadSuccess}
      />

      {dimensions && (
        <>
          <HighlightLayer
            pageNumber={pageNumber}
            pageWidth={dimensions.width}
            pageHeight={dimensions.height}
          />
          <ChunkHitLayer
            pageNumber={pageNumber}
            pageWidth={dimensions.width}
            pageHeight={dimensions.height}
          />
          <BoxSelectLayer
            pageNumber={pageNumber}
            pageWidth={dimensions.width}
            pageHeight={dimensions.height}
            onBoxDrawn={onBoxDrawn}
          />
        </>
      )}
    </div>
  );
}

