import React from 'react';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { CrosshairIcon } from '../common/Icons.jsx';

export function SourceBadge({ chunkId }) {
  const { chunkMap } = useDocStore();
  const { setPreviewSource, setPinnedSourceId, setHoveredChunkId, pinnedSourceId } = useViewStore();
  const { scrollToChunk } = useScrollSync();

  const chunk = chunkMap.get(chunkId);
  const isRegion = chunk?.type === 'image_region';

  let label = chunkId;
  if (chunk) {
    if (isRegion) {
      const partName = chunk.label || chunk.text.split(':')[0] || 'Part';
      label = partName.slice(0, 26);
    } else {
      label = `p.${chunk.page} #${chunk.chunkId.split('_')[2] || 0}`;
    }
  }

  const isPinned = pinnedSourceId === chunkId;

  const activate = (e) => {
    e.stopPropagation();
    setPinnedSourceId(chunkId);
    scrollToChunk(chunkId);
  };

  return (
    <span
      role="button"
      tabIndex={0}
      className={`source-badge ${isPinned ? 'pinned' : ''} ${isRegion ? 'region-badge' : ''}`}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate(e);
        }
      }}
      onMouseEnter={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoveredChunkId(chunkId);
        setPreviewSource({
          chunkId,
          x: rect.left,
          y: rect.bottom + 8,
        });
      }}
      onMouseLeave={() => {
        setHoveredChunkId(null);
        setPreviewSource(null);
      }}
      title={isRegion ? `Jump to diagram part: ${chunk.label || chunk.text}` : 'Click to jump to citation in document'}
    >
      {isRegion && <CrosshairIcon size={11} />}
      <span>{label}</span>
    </span>
  );
}

