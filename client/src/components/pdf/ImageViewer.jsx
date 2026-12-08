import React, { useEffect, useRef, useState, useCallback } from 'react';
import { HighlightLayer } from './HighlightLayer.jsx';
import { ChunkHitLayer } from './ChunkHitLayer.jsx';
import { BoxSelectLayer } from './BoxSelectLayer.jsx';
import { BackToWhereIWas } from '../common/BackToWhereIWas.jsx';
import { Spinner } from '../common/Spinner.jsx';
import { useViewStore } from '../../store/useViewStore.js';
import { useDocStore } from '../../store/useDocStore.js';
import { getDocumentPdfUrl } from '../../api/documents.js';

/**
 * Shows an uploaded image as a ONE-page document. It deliberately reuses the PDF viewer's scroll area,
 * page wrapper ids and overlay layers, so hover, click, highlight, back-to-where-I-was and box-select
 * work identically; there is just no text layer (select text is replaced by "draw a box").
 */
export function ImageViewer({ onAskContext }) {
  const { zoom, isDrawingBox, setActivePage, setSelectionBox, setIsDrawingBox } = useViewStore();
  const docData = useDocStore((s) => s.document);
  const scrollRef = useRef(null);
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [containerWidth, setContainerWidth] = useState(600);

  const load = useCallback(async (docId, signal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(getDocumentPdfUrl(docId), { credentials: 'include', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (signal?.aborted) return;
      setSrc(URL.createObjectURL(blob));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setError(err.message || 'Could not load the image');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!docData?._id) return undefined;
    const ac = new AbortController();
    load(docData._id, ac.signal);
    return () => ac.abort();
  }, [docData?._id, load]);

  useEffect(() => () => src && URL.revokeObjectURL(src), [src]);
  useEffect(() => setActivePage(1), [setActivePage]);

  // fit-to-width at zoom 1, never upscale beyond the image's own size
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const update = () => setContainerWidth(Math.max(240, el.clientWidth - 48));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const page = docData?.pages?.[0];
  const baseWidth = page ? Math.min(page.width, containerWidth) : containerWidth;
  const width = Math.round(baseWidth * zoom);
  const height = page ? Math.round((width * page.height) / page.width) : 0;

  const handleBoxDrawn = (box) => {
    setSelectionBox(box);
    setIsDrawingBox(false);
    onAskContext?.({ selectionRect: box, questionHint: 'Explain the selected part of this image' });
  };

  return (
    <div style={{ position: 'relative', width: '100%', flex: 1, minHeight: 0 }}>
      {isDrawingBox && (
        <div className="box-select-banner" role="status">
          <span>Drag a rectangle over any part of this image to query it</span>
          <button type="button" className="btn btn-sm" onClick={() => setIsDrawingBox(false)}>
            Cancel
          </button>
        </div>
      )}
      <div className="pdf-scroll-area" ref={scrollRef}>
        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '60px', color: 'var(--text-secondary)' }}>
            <Spinner size={24} />
            <span>Loading image...</span>
          </div>
        )}
        {error && (
          <div style={{ padding: '40px', textAlign: 'center', color: '#ef4444' }}>
            <div style={{ fontWeight: 600, marginBottom: '8px' }}>Unable to show the image</div>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '16px' }}>{error}</div>
            <button className="btn btn-sm btn-primary" onClick={() => docData?._id && load(docData._id)}>
              Retry
            </button>
          </div>
        )}
        {src && page && (
          <div id="pdf-page-1" className="pdf-page-wrapper image-page" style={{ width: `${width}px`, height: `${height}px` }}>
            <img src={src} alt={docData.originalName} draggable={false} style={{ width: '100%', height: '100%', display: 'block', userSelect: 'none' }} />
            <HighlightLayer pageNumber={1} pageWidth={width} pageHeight={height} />
            <ChunkHitLayer pageNumber={1} pageWidth={width} pageHeight={height} />
            <BoxSelectLayer pageNumber={1} pageWidth={width} pageHeight={height} onBoxDrawn={handleBoxDrawn} />
          </div>
        )}
      </div>
      <BackToWhereIWas />
    </div>
  );
}
