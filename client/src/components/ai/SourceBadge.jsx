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

  const formatRegionLabel = (partName, maxLen = 26) => {
    if (partName.length <= maxLen) return partName;
    const arrowMatch = partName.match(/^(.*?)\s*(->|→)\s*(.+)$/);
    if (!arrowMatch) return partName.slice(0, maxLen);
    const src = arrowMatch[1].trim();
    const dst = arrowMatch[3].trim();
    const sep = ` ${arrowMatch[2]} `;
    const budget = maxLen - sep.length;
    if (budget <= 2) return partName.slice(0, maxLen);
    const half = Math.floor(budget / 2);
    let srcLen = Math.min(src.length, half);
    const dstLen = Math.min(dst.length, budget - srcLen);
    if (srcLen + dstLen < budget) {
      srcLen = Math.min(src.length, budget - dstLen);
    }
    return `${src.slice(0, srcLen).trimEnd()}${sep}${dst.slice(0, dstLen).trimEnd()}`.slice(0, maxLen);
  };

  let label = chunkId;
  if (chunk) {
    if (isRegion) {
      const partName = chunk.label || chunk.text.split(':')[0] || 'Part';
      label = formatRegionLabel(partName);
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

