import React from 'react';

export function PaneHeader({ title, icon, onCollapse, onRestoreSplit, isSplitCollapsed = false, extra }) {
  return (
    <div className="pane-header">
      <div className="pane-header-title" title={title}>
        {icon}
        <span className="pane-header-title-text">{title}</span>
      </div>
      <div className="pane-header-actions">
        {extra}
        {isSplitCollapsed && onRestoreSplit ? (
          <button
            type="button"
            className="btn btn-sm btn-restore-split"
            onClick={onRestoreSplit}
            title="Restore split-screen with both panes"
            aria-label="Restore split screen"
          >
            <span aria-hidden="true">◫</span>
            <span>Split Screen</span>
          </button>
        ) : (
          onCollapse && (
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={onCollapse}
              title="Hide this pane"
              aria-label="Hide this pane"
            >
              ✕
            </button>
          )
        )}
      </div>
    </div>
  );
}

