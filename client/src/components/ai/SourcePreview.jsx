import React from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { CrosshairIcon } from '../common/Icons.jsx';

export function SourcePreview() {
  const { previewSource } = useViewStore();
  const { chunkMap } = useDocStore();

  if (!previewSource) return null;

  const chunk = chunkMap.get(previewSource.chunkId);
  if (!chunk) return null;

  const left = Math.max(12, Math.min(window.innerWidth - 380, previewSource.x));
  const top = Math.max(12, Math.min(window.innerHeight - 160, previewSource.y));

  return (
    <div
      className="source-preview-popover"
      style={{
        left: `${left}px`,
        top: `${top}px`,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          fontWeight: 600,
          color: chunk.type === 'image_region' ? 'var(--highlight-hover-border)' : 'var(--text-primary)',
          marginBottom: '5px',
        }}
      >
        {chunk.type === 'image_region' ? (
          <>
            <CrosshairIcon size={13} />
            <span>
              {chunk.label || 'Diagram Part'}
              {chunk.regionSeq ? ` (Step ${chunk.regionSeq})` : ''} • Page {chunk.page}
            </span>
          </>
        ) : (
          <span>Page {chunk.page} • Source Snippet</span>
        )}
      </div>
      <div style={{ color: 'var(--text-secondary)', lineHeight: 1.48 }}>
        "{chunk.text.slice(0, 220)}{chunk.text.length > 220 ? '...' : ''}"
      </div>
    </div>
  );
}

