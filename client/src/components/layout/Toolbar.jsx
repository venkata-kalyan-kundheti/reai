import React, { useEffect, useState } from 'react';
import { useViewStore } from '../../store/useViewStore.js';
import { useDocStore } from '../../store/useDocStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import {
  EyeIcon,
  EyeOffIcon,
  FocusIcon,
  SquareIcon,
  TagIcon,
  TagOffIcon,
  BoxSelectIcon,
  SwapIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListIcon,
  SearchIcon,
} from '../common/Icons.jsx';

export function Toolbar() {
  const {
    activePage,
    zoom,
    zoomIn,
    zoomOut,
    pointingEnabled,
    togglePointing,
    regionLabelsEnabled,
    toggleRegionLabels,
    highlightMode,
    toggleHighlightMode,
    swapSides,
    isDrawingBox,
    setIsDrawingBox,
    isOutlineOpen,
    toggleOutline,
    isSearchOpen,
    toggleSearch,
  } = useViewStore();

  const { document } = useDocStore();
  const { scrollToPage } = useScrollSync();
  const pageCount = document?.pageCount || 1;
  const [pageInput, setPageInput] = useState(String(activePage));

  useEffect(() => {
    setPageInput(String(activePage));
  }, [activePage]);

  const commitPageJump = (rawVal) => {
    const parsed = parseInt(String(rawVal || '').trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(activePage));
      return;
    }
    const clamped = Math.max(1, Math.min(pageCount, parsed));
    setPageInput(String(clamped));
    scrollToPage(clamped);
  };

  return (
    <div className="toolbar">
      <div className="page-jump-group" aria-label="Page navigation">
        <button
          type="button"
          className="btn btn-sm btn-nav-icon"
          onClick={() => scrollToPage(Math.max(1, activePage - 1))}
          disabled={activePage <= 1}
          title="Previous page"
          aria-label="Previous page"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitPageJump(pageInput);
          }}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
        >
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Page</span>
          <input
            type="text"
            inputMode="numeric"
            className="page-jump-input"
            aria-label="Jump to page number"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
            onBlur={() => commitPageJump(pageInput)}
            disabled={pageCount <= 1}
          />
          <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>of {pageCount}</span>
        </form>
        <button
          type="button"
          className="btn btn-sm btn-nav-icon"
          onClick={() => scrollToPage(Math.min(pageCount, activePage + 1))}
          disabled={activePage >= pageCount}
          title="Next page"
          aria-label="Next page"
        >
          <ChevronRightIcon size={13} />
        </button>
      </div>

      <div style={{ height: '20px', width: '1px', background: 'var(--border-color)', margin: '0 2px' }} />

      <button
        type="button"
        className={`btn btn-sm ${isOutlineOpen ? 'btn-active' : ''}`}
        onClick={toggleOutline}
        title="Toggle document outline & figure index"
        aria-pressed={isOutlineOpen}
      >
        <ListIcon size={13} />
        <span>Outline</span>
      </button>

      <button
        type="button"
        className={`btn btn-sm ${isSearchOpen ? 'btn-active' : ''}`}
        onClick={toggleSearch}
        title="Search inside document"
        aria-pressed={isSearchOpen}
      >
        <SearchIcon size={13} />
        <span>Find</span>
      </button>

      <div style={{ height: '20px', width: '1px', background: 'var(--border-color)', margin: '0 2px' }} />

      <button className="btn btn-sm" onClick={zoomOut} title="Zoom Out (-)">
        -
      </button>
      <span style={{ fontSize: '0.8rem', minWidth: '42px', textAlign: 'center', fontFamily: 'var(--font-mono)' }}>
        {Math.round(zoom * 100)}%
      </span>
      <button className="btn btn-sm" onClick={zoomIn} title="Zoom In (+)">
        +
      </button>

      <div style={{ height: '20px', width: '1px', background: 'var(--border-color)', margin: '0 2px' }} />

      <button
        className={`btn btn-sm ${pointingEnabled ? 'btn-active' : ''}`}
        onClick={togglePointing}
        title="Toggle Citation Pointing"
      >
        {pointingEnabled ? <EyeIcon size={13} /> : <EyeOffIcon size={13} />}
        <span>Pointing {pointingEnabled ? 'On' : 'Off'}</span>
      </button>

      <button
        className={`btn btn-sm ${pointingEnabled && highlightMode === 'spotlight' ? 'btn-active' : ''}`}
        onClick={toggleHighlightMode}
        title="Switch highlight style: Spotlight (blue for 1s then darkens surroundings) or Blue Box Shade"
      >
        {highlightMode === 'spotlight' ? <FocusIcon size={13} /> : <SquareIcon size={13} />}
        <span>{highlightMode === 'spotlight' ? 'Spotlight' : 'Blue Box'}</span>
      </button>

      <button
        className={`btn btn-sm ${pointingEnabled && regionLabelsEnabled ? 'btn-active' : ''}`}
        onClick={toggleRegionLabels}
        disabled={!pointingEnabled}
        title="Show or hide floating component name labels without turning off highlights"
      >
        {regionLabelsEnabled ? <TagIcon size={13} /> : <TagOffIcon size={13} />}
        <span>Labels {regionLabelsEnabled ? 'On' : 'Off'}</span>
      </button>

      <button
        className={`btn btn-sm ${isDrawingBox ? 'btn-active' : ''}`}
        onClick={() => setIsDrawingBox(!isDrawingBox)}
        title={isDrawingBox ? 'Cancel box selection (or drag on the page)' : 'Draw a box on the PDF or image to ask a question'}
      >
        <BoxSelectIcon size={13} />
        <span>{isDrawingBox ? 'Drawing Box…' : 'Select Box'}</span>
      </button>

      <button className="btn btn-sm" onClick={swapSides} title="Swap Panes">
        <SwapIcon size={13} />
        <span>Swap</span>
      </button>
    </div>
  );
}
