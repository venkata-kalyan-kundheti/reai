import React from 'react';
import { useViewStore } from '../../store/useViewStore.js';
import { useDocStore } from '../../store/useDocStore.js';
import {
  EyeIcon,
  EyeOffIcon,
  FocusIcon,
  SquareIcon,
  TagIcon,
  TagOffIcon,
  BoxSelectIcon,
  SwapIcon,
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
  } = useViewStore();

  const { document } = useDocStore();
  const pageCount = document?.pageCount || 1;

  return (
    <div className="toolbar">
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.85rem' }}>
        <span>Page {activePage} of {pageCount}</span>
      </div>

      <div style={{ height: '20px', width: '1px', background: 'var(--border-color)', margin: '0 4px' }} />

      <button className="btn btn-sm" onClick={zoomOut} title="Zoom Out (-)">
        -
      </button>
      <span style={{ fontSize: '0.8rem', minWidth: '42px', textAlign: 'center', fontFamily: 'var(--font-mono)' }}>
        {Math.round(zoom * 100)}%
      </span>
      <button className="btn btn-sm" onClick={zoomIn} title="Zoom In (+)">
        +
      </button>

      <div style={{ height: '20px', width: '1px', background: 'var(--border-color)', margin: '0 4px' }} />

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

