import React from 'react';
import { SearchIcon, SparklesIcon, CloseIcon } from '../common/Icons.jsx';

export function SelectionToolbar({ position, text, hasMatchingSegment, onJumpToSegment, onAsk, onClear }) {
  if (!position) return null;

  return (
    <div
      className="selection-toolbar"
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{
        position: 'fixed',
        left: `${position.x}px`,
        top: `${position.y}px`,
        transform: 'translate(-50%, -115%)',
        zIndex: 100,
        backgroundColor: 'rgba(42, 42, 42, 0.96)',
        backdropFilter: 'blur(12px)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
        borderRadius: '9999px',
        padding: '5px 8px',
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        fontSize: '0.8rem',
      }}
    >
      {hasMatchingSegment && (
        <button
          className="btn btn-sm"
          onClick={onJumpToSegment}
          style={{ borderRadius: '9999px' }}
          title="Scroll AI chat to the explanation for this selection"
        >
          <SearchIcon size={13} />
          <span>View in AI chat</span>
        </button>
      )}
      <button
        className="btn btn-sm btn-primary"
        onClick={() => onAsk(text)}
        style={{ borderRadius: '9999px' }}
      >
        <SparklesIcon size={13} />
        <span>Ask AI</span>
      </button>
      <button
        className="btn btn-sm"
        onClick={onClear}
        style={{ padding: '4px 7px', borderRadius: '9999px' }}
        aria-label="Close selection toolbar"
      >
        <CloseIcon size={13} />
      </button>
    </div>
  );
}

