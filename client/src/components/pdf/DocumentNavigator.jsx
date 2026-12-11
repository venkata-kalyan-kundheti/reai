import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { resolveSegmentForChunk } from '../../lib/segmentIndex.js';
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, CrosshairIcon, ListIcon, SearchIcon } from '../common/Icons.jsx';

export function DocumentNavigator() {
  const { chunks, segments, sourceToSegmentIndex, document: doc } = useDocStore();
  const {
    isOutlineOpen,
    setOutlineOpen,
    isSearchOpen,
    setSearchOpen,
    searchQuery,
    setSearchQuery,
    setPinnedSourceId,
    setActiveSegmentId,
    activePage,
  } = useViewStore();
  const { scrollToChunk, scrollToSegment, scrollToPage } = useScrollSync();
  const [matchIndex, setMatchIndex] = useState(0);
  const searchInputRef = useRef(null);

  useEffect(() => {
    if (isSearchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [isSearchOpen]);

  const matches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return chunks.filter((c) => {
      const hay = `${c.label || ''} ${c.figure || ''} ${c.text || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [chunks, searchQuery]);

  useEffect(() => {
    setMatchIndex(0);
  }, [searchQuery]);

  const jumpToChunkAndExplain = (chunk) => {
    if (!chunk) return;
    setPinnedSourceId(chunk.chunkId);
    scrollToChunk(chunk.chunkId);
    const pageChunks = chunks.filter((c) => c.page === chunk.page);
    const segId = resolveSegmentForChunk(chunk, pageChunks, sourceToSegmentIndex, segments);
    if (segId) {
      setActiveSegmentId(segId);
      scrollToSegment(segId, { switchTab: false });
    }
  };

  const goToMatch = (nextIdx) => {
    if (!matches.length) return;
    const wrapped = ((nextIdx % matches.length) + matches.length) % matches.length;
    setMatchIndex(wrapped);
    jumpToChunkAndExplain(matches[wrapped]);
  };

  const outlineItems = useMemo(() => {
    const headings = chunks.filter((c) => c.type === 'heading');
    const tables = chunks.filter((c) => c.type === 'table');
    const regions = chunks.filter(
      (c) =>
        c.type === 'image_region' &&
        !['edge', 'bus', 'control_signal'].includes(c.regionRole) &&
        (doc?.kind === 'image' || ['diagram', 'container', 'stage', 'table'].includes(c.regionRole) || c.regionSeq === 1)
    );
    return { headings, tables, regions };
  }, [chunks, doc?.kind]);

  const pageCount = doc?.pageCount || 1;

  if (!isSearchOpen && !isOutlineOpen) return null;

  return (
    <>
      {isSearchOpen && (
        <div className="doc-search-bar" role="search" aria-label="Search document chunks">
          <SearchIcon size={14} style={{ color: 'var(--text-muted)' }} />
          <input
            ref={searchInputRef}
            type="text"
            className="doc-search-input"
            placeholder="Search text, labels, tables, or diagram parts…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goToMatch(e.shiftKey ? matchIndex - 1 : matchIndex + 1);
              } else if (e.key === 'Escape') {
                setSearchOpen(false);
              }
            }}
          />
          {searchQuery.trim() && (
            <span className="doc-search-count">
              {matches.length ? `${matchIndex + 1} / ${matches.length}` : '0 matches'}
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm btn-nav-icon"
            onClick={() => goToMatch(matchIndex - 1)}
            disabled={!matches.length}
            title="Previous match"
            aria-label="Previous search match"
          >
            <ChevronLeftIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-nav-icon"
            onClick={() => goToMatch(matchIndex + 1)}
            disabled={!matches.length}
            title="Next match"
            aria-label="Next search match"
          >
            <ChevronRightIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-nav-icon"
            onClick={() => {
              setSearchQuery('');
              setSearchOpen(false);
            }}
            title="Close search"
            aria-label="Close document search"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}

      {isOutlineOpen && (
        <aside className="doc-outline-drawer" aria-label="Document outline">
          <div className="doc-outline-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <ListIcon size={14} />
              <span>Document Outline</span>
            </div>
            <button
              type="button"
              className="lg-popover-close"
              onClick={() => setOutlineOpen(false)}
              aria-label="Close outline"
            >
              <CloseIcon size={13} />
            </button>
          </div>

          <div className="doc-outline-body">
            {outlineItems.headings.length > 0 && (
              <div className="doc-outline-section">
                <div className="doc-outline-label">Headings</div>
                {outlineItems.headings.map((h) => (
                  <button
                    key={h.chunkId}
                    type="button"
                    className={`doc-outline-item ${activePage === h.page ? 'current-page' : ''}`}
                    onClick={() => jumpToChunkAndExplain(h)}
                    title={h.text}
                  >
                    <span className="doc-outline-title">{h.text.slice(0, 72)}</span>
                    <span className="doc-outline-page">p.{h.page}</span>
                  </button>
                ))}
              </div>
            )}

            {outlineItems.tables.length > 0 && (
              <div className="doc-outline-section">
                <div className="doc-outline-label">Tables ({outlineItems.tables.length})</div>
                {outlineItems.tables.map((t, i) => (
                  <button
                    key={t.chunkId}
                    type="button"
                    className="doc-outline-item"
                    onClick={() => jumpToChunkAndExplain(t)}
                  >
                    <span className="doc-outline-title">
                      Table {i + 1}: {t.text.split('\n')[0].replace(/\|/g, ' ').trim().slice(0, 56)}
                    </span>
                    <span className="doc-outline-page">p.{t.page}</span>
                  </button>
                ))}
              </div>
            )}

            {outlineItems.regions.length > 0 && (
              <div className="doc-outline-section">
                <div className="doc-outline-label">Diagrams &amp; Parts ({outlineItems.regions.length})</div>
                {outlineItems.regions.map((r) => (
                  <button
                    key={r.chunkId}
                    type="button"
                    className="doc-outline-item"
                    onClick={() => jumpToChunkAndExplain(r)}
                  >
                    <span className="doc-outline-title">
                      <CrosshairIcon size={11} style={{ marginRight: '5px', color: 'var(--highlight-hover-border)' }} />
                      {r.label || r.figure || 'Diagram region'}
                    </span>
                    <span className="doc-outline-page">p.{r.page}</span>
                  </button>
                ))}
              </div>
            )}

            {outlineItems.headings.length === 0 && outlineItems.regions.length === 0 && (
              <div className="doc-outline-section">
                <div className="doc-outline-label">Pages</div>
                <div className="doc-outline-pages-grid">
                  {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={`btn btn-sm ${activePage === p ? 'btn-active' : ''}`}
                      onClick={() => scrollToPage(p)}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </>
  );
}
