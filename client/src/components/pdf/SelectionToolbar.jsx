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

