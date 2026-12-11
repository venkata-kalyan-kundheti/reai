import React from 'react';
import { SourceBadge } from './SourceBadge.jsx';
import { LightbulbIcon, AlertTriangleIcon } from '../common/Icons.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';
import { renderRichSegmentContent } from '../../lib/richText.jsx';

const EDGE_ROLES = new Set(['edge', 'bus', 'control_signal']);
const normLabel = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function boxIou(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function dedupeDisplaySources(rawSources = [], chunkMap) {
  const unique = [];
  const seen = new Set();
  for (const sId of rawSources) {
    if (seen.has(sId)) continue;
    seen.add(sId);
    const c = chunkMap?.get(sId);
    if (c?.type !== 'image_region' || !c.label || !c.bbox) {
      unique.push(sId);
      continue;
    }
    const lbl = normLabel(c.label);
    const isEdge = EDGE_ROLES.has(c.regionRole) || c.regionShapeType === 'arrow';
    const dupIdx = unique.findIndex((kId) => {
      const k = chunkMap.get(kId);
      if (k?.type !== 'image_region' || k.page !== c.page || !k.bbox) return false;
      if (normLabel(k.label) !== lbl) return false;
      const kIsEdge = EDGE_ROLES.has(k.regionRole) || k.regionShapeType === 'arrow';
      if (boxIou(c.bbox, k.bbox) > 0.25) return true;
      const cx = c.bbox.x + c.bbox.w / 2;
      const cy = c.bbox.y + c.bbox.h / 2;
      const kx = k.bbox.x + k.bbox.w / 2;
      const ky = k.bbox.y + k.bbox.h / 2;
      if (Math.hypot(cx - kx, cy - ky) < 0.12) return true;
      if (isEdge !== kIsEdge) {
        const edgeBox = isEdge ? c.bbox : k.bbox;
        const pt = isEdge ? { x: kx, y: ky } : { x: cx, y: cy };
        const dx = Math.max(edgeBox.x - pt.x, 0, pt.x - (edgeBox.x + edgeBox.w));
        const dy = Math.max(edgeBox.y - pt.y, 0, pt.y - (edgeBox.y + edgeBox.h));
        return Math.hypot(dx, dy) <= 0.06;
      }
      return false;
    });
    if (dupIdx < 0) {
      unique.push(sId);
    } else {
      const prev = chunkMap.get(unique[dupIdx]);
      const prevIsEdge = EDGE_ROLES.has(prev.regionRole) || prev.regionShapeType === 'arrow';
      if (prevIsEdge && !isEdge) unique[dupIdx] = sId;
    }
  }
  return unique;
}

export function SegmentItem({ segment, onSimplify }) {
  const { chunkMap } = useDocStore();
  const {
    activeSegmentId,
    setActiveSegmentId,
    setPinnedSourceId,
    hoveredSegmentId,
    setHover,
    clearHover,
  } = useViewStore();

  const { scrollToChunk } = useScrollSync();

  const isActive = activeSegmentId === segment.segmentId;
  const isHovered = hoveredSegmentId === segment.segmentId;
  const isLowConfidence = segment.confidence === 'low';
  const displaySources = React.useMemo(
    () => dedupeDisplaySources(segment.sources || [], chunkMap),
    [segment.sources, chunkMap]
  );

  const handleClick = () => {
    setActiveSegmentId(segment.segmentId);
    if (displaySources.length > 0) {
      scrollToChunk(displaySources[0]);
    }
  };

  const verifyBadge = isLowConfidence ? (
    <span
      className="confidence-verify-badge"
      title={segment.confidenceReason || 'Low lexical overlap with cited source — verify directly in the document'}
      onClick={(e) => {
        e.stopPropagation();
        setActiveSegmentId(segment.segmentId);
        if (displaySources.length > 0) {
          setPinnedSourceId(displaySources[0]);
          scrollToChunk(displaySources[0]);
        }
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          setActiveSegmentId(segment.segmentId);
          if (displaySources.length > 0) {
            setPinnedSourceId(displaySources[0]);
            scrollToChunk(displaySources[0]);
          }
        }
      }}
    >
      <AlertTriangleIcon size={10} />
      <span>{displaySources.length ? 'Verify source' : 'Uncited'}</span>
    </span>
  ) : null;

  const badges =
    displaySources.length > 0 || verifyBadge ? (
      <span className="source-badge-list">
        {displaySources.map((sId) => (
          <SourceBadge key={sId} chunkId={sId} />
        ))}
        {verifyBadge}
      </span>
    ) : null;

  const renderContent = () => {
    switch (segment.type) {
      case 'heading': {
        const HeadingTag = `h${Math.min(3, segment.depth || 1)}`;
        return (
          <HeadingTag className={`segment-heading-${segment.depth || 1}`}>
            {renderRichSegmentContent(segment.text, { trailingBadges: badges })}
          </HeadingTag>
        );
      }
      case 'bullet':
        return (
          <div className="segment-bullet">
            <div style={{ minWidth: 0, flex: 1 }}>
              {renderRichSegmentContent(segment.text, { boldLeadPrefix: true, trailingBadges: badges })}
            </div>
          </div>
        );
      case 'step':
        return (
          <div className="segment-step">
            <span className="segment-step-num">{segment.order + 1}.</span>
            <div style={{ minWidth: 0, flex: 1 }}>
              {renderRichSegmentContent(segment.text, { boldLeadPrefix: true, trailingBadges: badges })}
            </div>
          </div>
        );
      case 'paragraph':
      default:
        return (
          <div className="segment-paragraph">
            {renderRichSegmentContent(segment.text, { trailingBadges: badges })}
          </div>
        );
    }
  };

  const handleKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleClick();
    }
  };

  return (
    <div
      id={`segment-${segment.segmentId}`}
      className={`segment-item segment-kind-${segment.type} ${isActive ? 'active' : ''} ${isHovered ? 'hovered' : ''} ${isLowConfidence ? 'low-confidence' : ''}`}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onMouseEnter={() => setHover(null, segment.segmentId)}
      onMouseLeave={() => clearHover()}
      role="button"
      tabIndex={0}
    >
      {renderContent()}

      {segment.type !== 'heading' && (
        <div className="segment-actions">
          <button
            className="segment-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onSimplify?.(segment);
            }}
            title="Explain this concept with simpler terms or an everyday analogy"
          >
            <LightbulbIcon size={13} />
            <span>I didn't get this</span>
          </button>
        </div>
      )}
    </div>
  );
}
