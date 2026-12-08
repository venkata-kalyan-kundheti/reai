import React from 'react';
import { SourceBadge } from './SourceBadge.jsx';
import { LightbulbIcon } from '../common/Icons.jsx';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';

function renderInlineMarkdown(text) {
  const str = String(text || '');
  const tokens = str.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i} style={{ color: '#ffffff', fontWeight: 600 }}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return <code key={i} className="segment-inline-code">{tok.slice(1, -1)}</code>;
    }
    return tok;
  });
}

function renderFormattedText(text, boldLeadPrefix = false) {
  const str = String(text || '');
  if (boldLeadPrefix && !str.startsWith('**')) {
    const colonIdx = str.indexOf(': ');
    if (colonIdx > 1 && colonIdx <= 48 && !str.slice(0, colonIdx).includes('.')) {
      return (
        <>
          <strong style={{ color: '#ffffff', fontWeight: 600 }}>{str.slice(0, colonIdx + 1)}</strong>{' '}
          {renderInlineMarkdown(str.slice(colonIdx + 2))}
        </>
      );
    }
  }
  return renderInlineMarkdown(str);
}

export function SegmentItem({ segment, onSimplify }) {
  const {
    activeSegmentId,
    setActiveSegmentId,
    hoveredSegmentId,
    setHover,
    clearHover,
  } = useViewStore();

  const { scrollToChunk } = useScrollSync();

  const isActive = activeSegmentId === segment.segmentId;
  const isHovered = hoveredSegmentId === segment.segmentId;

  const handleClick = () => {
    setActiveSegmentId(segment.segmentId);
    if (segment.sources?.length > 0) {
      scrollToChunk(segment.sources[0]);
    }
  };

  const badges = segment.sources?.length > 0 ? (
    <span className="source-badge-list">
      {segment.sources.map((sId) => (
        <SourceBadge key={sId} chunkId={sId} />
      ))}
    </span>
  ) : null;

  const renderContent = () => {
    switch (segment.type) {
      case 'heading': {
        const HeadingTag = `h${Math.min(3, segment.depth || 1)}`;
        return (
          <HeadingTag className={`segment-heading-${segment.depth || 1}`}>
            {renderFormattedText(segment.text)}
            {badges}
          </HeadingTag>
        );
      }
      case 'bullet':
        return (
          <div className="segment-bullet">
            <div>
              {renderFormattedText(segment.text, true)}
              {badges}
            </div>
          </div>
        );
      case 'step':
        return (
          <div className="segment-step">
            <span className="segment-step-num">{segment.order + 1}.</span>
            <div>
              {renderFormattedText(segment.text, true)}
              {badges}
            </div>
          </div>
        );
      case 'paragraph':
      default:
        return (
          <div className="segment-paragraph">
            {renderFormattedText(segment.text)}
            {badges}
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
      className={`segment-item segment-kind-${segment.type} ${isActive ? 'active' : ''} ${isHovered ? 'hovered' : ''}`}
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

