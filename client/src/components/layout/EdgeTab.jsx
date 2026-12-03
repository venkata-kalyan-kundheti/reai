import React from 'react';

export function EdgeTab({ side = 'left', label, onClick }) {
  return (
    <button
      type="button"
      className={`edge-tab ${side === 'left' ? 'edge-tab-left' : 'edge-tab-right'}`}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      <span className="edge-tab-arrow" aria-hidden="true">
        {side === 'left' ? '»' : '«'}
      </span>
      <span>{label}</span>
    </button>
  );
}

