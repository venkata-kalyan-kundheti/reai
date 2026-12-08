import React from 'react';
import { ChevronsLeftIcon, ChevronsRightIcon } from '../common/Icons.jsx';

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
        {side === 'left' ? <ChevronsRightIcon size={13} /> : <ChevronsLeftIcon size={13} />}
      </span>
      <span>{label}</span>
    </button>
  );
}

