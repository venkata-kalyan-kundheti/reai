import React from 'react';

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
        backgroundColor: '#2f2f2f',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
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
          🔍 View in AI chat
        </button>
      )}
      <button
        className="btn btn-sm btn-primary"
        onClick={() => onAsk(text)}
        style={{ borderRadius: '9999px' }}
      >
        ✨ Ask AI
      </button>
      <button
        className="btn btn-sm"
        onClick={onClear}
        style={{ padding: '2px 7px', borderRadius: '9999px' }}
        aria-label="Close selection toolbar"
      >
        ✕
      </button>
    </div>
  );
}

