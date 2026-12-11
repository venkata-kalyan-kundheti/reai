import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Document, pdfjs } from 'react-pdf';
import 'react-pdf/dist/esm/Page/TextLayer.css';
import { PdfPage } from './PdfPage.jsx';
import { SelectionToolbar } from './SelectionToolbar.jsx';
import { BackToWhereIWas } from '../common/BackToWhereIWas.jsx';
import { Spinner } from '../common/Spinner.jsx';
import { AlertTriangleIcon } from '../common/Icons.jsx';
import { useViewStore } from '../../store/useViewStore.js';
import { useDocStore } from '../../store/useDocStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { getDocumentPdfUrl } from '../../api/documents.js';
import { pxToNorm, findChunksInRect } from '../../lib/geometry.js';
import { resolveSegmentForChunk } from '../../lib/segmentIndex.js';

// Setup local pdfjs worker from public folder matching pdfjs.version
pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.mjs?v=${pdfjs.version}`;

export function PdfViewer({ onAskContext }) {
  const zoom = useViewStore((s) => s.zoom);
  const isDrawingBox = useViewStore((s) => s.isDrawingBox);
  const setIsDrawingBox = useViewStore((s) => s.setIsDrawingBox);
  const docData = useDocStore((s) => s.document);
  const { scrollToSegment } = useScrollSync();
  const [numPages, setNumPages] = useState(0);
  const [pageHeights, setPageHeights] = useState({});
  const [selectionPrompt, setSelectionPrompt] = useState(null);
  const [pdfData, setPdfData] = useState(null);
  const [pdfError, setPdfError] = useState(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(false);
  const [containerWidth, setContainerWidth] = useState(600);
  const loadedDocRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const update = () => setContainerWidth(Math.max(240, el.clientWidth - 36));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fileProp = React.useMemo(() => (pdfData ? { data: pdfData } : null), [pdfData]);

  const loadPdfData = useCallback(async (docId, signal) => {
    if (!docId) return;
    setIsLoadingPdf(true);
    setPdfError(null);
    try {
      const url = getDocumentPdfUrl(docId);
      const res = await fetch(url, { credentials: 'include', signal });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const json = await res.json();
          msg = json?.error?.message || msg;
        } catch {
          // not json
        }
        throw new Error(msg);
      }
      const buffer = await res.arrayBuffer();
      if (signal?.aborted) return;
      loadedDocRef.current = docId;
      // Pass as Uint8Array object so pdfjs parses directly from memory
      setPdfData(new Uint8Array(buffer));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      console.error('Failed to download PDF:', err);
      setPdfError(err.message || 'Could not load PDF file');
    } finally {
      if (!signal?.aborted) setIsLoadingPdf(false);
    }
  }, []);

  useEffect(() => {
    if (!docData?._id || loadedDocRef.current === docData._id) return undefined;
    setPdfData(null);
    setNumPages(0);
    setPageHeights({});
    setSelectionPrompt(null);
    const ac = new AbortController();
    loadPdfData(docData._id, ac.signal);
    return () => ac.abort();
  }, [docData?._id, loadPdfData]);

  // Handle text selection on any PDF page
  useEffect(() => {
    const handleMouseDown = (e) => {
      if (useViewStore.getState().isDrawingBox || e.target?.closest?.('.box-select-layer')) return;
      if (e.target?.closest?.('.selection-toolbar')) return;
      setSelectionPrompt(null);
    };

    const handleMouseUp = (e) => {
      if (useViewStore.getState().isDrawingBox || e.target?.closest?.('.box-select-layer')) return;
      if (e.target?.closest?.('.selection-toolbar')) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim() || sel.rangeCount === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      if (!scrollRef.current?.contains(range.commonAncestorContainer)) {
        return;
      }

      const text = sel.toString().replace(/\s+/g, ' ').trim();
      const rangeRect = range.getBoundingClientRect();
      if (!rangeRect.width && !rangeRect.height) return;

      const startNode = range.startContainer;
      const startEl = startNode?.nodeType === 1 ? startNode : startNode?.parentElement;
      let pageEl = startEl?.closest?.('.pdf-page-wrapper');
      if (!pageEl) {
        const pageEls = scrollRef.current.querySelectorAll('.pdf-page-wrapper');
        for (const el of pageEls) {
          const pr = el.getBoundingClientRect();
          if (rangeRect.bottom >= pr.top && rangeRect.top <= pr.bottom) {
            pageEl = el;
            break;
          }
        }
      }

      let selectionRect;
      let matchedSegmentId = null;
      let primaryChunkId = null;
      if (pageEl) {
        const pageNumber = Number(String(pageEl.id || '').replace('pdf-page-', '')) || 1;
        const pr = pageEl.getBoundingClientRect();
        const rawRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        const rects = rawRects.length ? rawRects : [rangeRect];
        const minL = Math.max(pr.left, Math.min(...rects.map((r) => r.left)));
        const minT = Math.max(pr.top, Math.min(...rects.map((r) => r.top)));
        const maxR = Math.min(pr.right, Math.max(...rects.map((r) => r.right)));
        const maxB = Math.min(pr.bottom, Math.max(...rects.map((r) => r.bottom)));
        const normRect = pxToNorm(
          {
            left: minL - pr.left,
            top: minT - pr.top,
            width: Math.max(1, maxR - minL),
            height: Math.max(1, maxB - minT),
          },
          pr.width,
          pr.height
        );
        if (normRect) {
          selectionRect = { page: pageNumber, rect: normRect };
          const { chunks: curChunks, segments: curSegments, sourceToSegmentIndex: curIndex } = useDocStore.getState();
          const pageChunks = curChunks.filter((c) => c.page === pageNumber);
          const matchedChunks = findChunksInRect(curChunks, pageNumber, normRect);
          primaryChunkId = matchedChunks[0]?.chunkId || null;
          for (const mc of matchedChunks) {
            const segId = resolveSegmentForChunk(mc, pageChunks, curIndex, curSegments);
            if (segId) {
              matchedSegmentId = segId;
              break;
            }
          }
        }
      }

      const x = Math.max(150, Math.min(window.innerWidth - 150, rangeRect.left + rangeRect.width / 2));
      const y = Math.max(72, rangeRect.top);

      setSelectionPrompt({
        text,
        selectionRect,
        matchedSegmentId,
        primaryChunkId,
        position: { x, y },
      });
    };

    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const handleDocumentLoadSuccess = useCallback(({ numPages }) => {
    setNumPages(numPages);
    setPdfError(null);
  }, []);

  const handleDocumentLoadError = useCallback((err) => {
    console.error('react-pdf document load error:', err);
    setPdfError(err?.message || 'Failed to render PDF preview');
  }, []);

  const handlePageLoaded = useCallback((pageNumber, height) => {
    setPageHeights((prev) => (prev[pageNumber] === height ? prev : { ...prev, [pageNumber]: height }));
  }, []);

  const handleBoxDrawn = useCallback(
    (box) => {
      const { setSelectionBox, setIsDrawingBox: stopDrawing } = useViewStore.getState();
      setSelectionBox(box);
      stopDrawing(false);
      onAskContext?.({
        selectionRect: box,
        questionHint: `Explain the selected region on page ${box.page}`,
      });
    },
    [onAskContext]
  );

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const { scrollTop } = scrollRef.current;
    let accumulated = 0;

    for (let n = 1; n <= numPages; n++) {
      const h = pageHeights[n] || 800;
      accumulated += h + 20;
      if (accumulated > scrollTop + 200) {
        const view = useViewStore.getState();
        if (view.activePage !== n) view.setActivePage(n);
        break;
      }
    }
  };

  return (
    <div style={{ position: 'relative', width: '100%', flex: 1, minHeight: 0 }}>
      {isDrawingBox && (
        <div className="box-select-banner" role="status">
          <span>Drag a rectangle over any part of a page to query it</span>
          <button type="button" className="btn btn-sm" onClick={() => setIsDrawingBox(false)}>
            Cancel
          </button>
        </div>
      )}
      <div className="pdf-scroll-area" ref={scrollRef} onScroll={handleScroll}>
        {isLoadingPdf && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '60px', color: 'var(--text-secondary)' }}>
            <Spinner size={24} />
            <span>Loading PDF document...</span>
          </div>
        )}

        {pdfError && (
          <div style={{ padding: '40px', textAlign: 'center', maxWidth: '400px', margin: 'auto' }}>
            <div style={{ marginBottom: '10px', color: '#f87171', display: 'flex', justifyContent: 'center' }}>
              <AlertTriangleIcon size={28} />
            </div>
            <div style={{ color: '#f87171', fontWeight: 600, marginBottom: '8px' }}>
              Unable to preview PDF
            </div>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '16px' }}>
              {pdfError}
            </div>
            <button
              className="btn btn-sm btn-primary"
              onClick={() => docData?._id && loadPdfData(docData._id)}
            >
              Retry
            </button>
          </div>
        )}

        {!isLoadingPdf && !pdfError && fileProp && (
          <Document
            file={fileProp}
            onLoadSuccess={handleDocumentLoadSuccess}
            onLoadError={handleDocumentLoadError}
            loading={
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '40px' }}>
                <Spinner size={24} />
                <span>Rendering pages...</span>
              </div>
            }
          >
            {Array.from(new Array(numPages), (el, index) => (
              <PdfPage
                key={`page_${index + 1}`}
                pageNumber={index + 1}
                scale={zoom}
                containerWidth={containerWidth}
                onPageLoaded={handlePageLoaded}
                onBoxDrawn={handleBoxDrawn}
                onAskContext={onAskContext}
              />
            ))}
          </Document>
        )}
      </div>

      <BackToWhereIWas />

      {selectionPrompt && (
        <SelectionToolbar
          position={selectionPrompt.position}
          text={selectionPrompt.text}
          hasMatchingSegment={Boolean(selectionPrompt.matchedSegmentId)}
          onJumpToSegment={() => {
            const { pinnedSourceId, setPinnedSourceId, setActiveSegmentId } = useViewStore.getState();
            if (selectionPrompt.primaryChunkId && pinnedSourceId !== selectionPrompt.primaryChunkId) {
              setPinnedSourceId(selectionPrompt.primaryChunkId);
            }
            if (selectionPrompt.matchedSegmentId) {
              setActiveSegmentId(selectionPrompt.matchedSegmentId);
              scrollToSegment(selectionPrompt.matchedSegmentId);
            }
            setSelectionPrompt(null);
            window.getSelection()?.removeAllRanges();
          }}
          onAsk={(text) => {
            onAskContext?.({
              selectionText: text,
              selectionRect: selectionPrompt.selectionRect,
              anchorSegmentId: selectionPrompt.matchedSegmentId || undefined,
              questionHint: selectionPrompt.selectionRect
                ? `Explain this from page ${selectionPrompt.selectionRect.page}: "${text.slice(0, 70)}${text.length > 70 ? '…' : ''}"`
                : undefined,
            });
            setSelectionPrompt(null);
            window.getSelection()?.removeAllRanges();
          }}
          onClear={() => {
            setSelectionPrompt(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}
    </div>
  );
}
