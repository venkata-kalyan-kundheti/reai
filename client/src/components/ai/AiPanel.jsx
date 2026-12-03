import React, { useEffect, useRef, useState } from 'react';
import { SegmentItem } from './SegmentItem.jsx';
import { LevelGoalChips, LEVEL_OPTIONS, GOAL_OPTIONS } from './LevelGoalChips.jsx';
import { SourcePreview } from './SourcePreview.jsx';
import { AskBar } from './AskBar.jsx';
import { GenerationStatus } from './GenerationStatus.jsx';
import { WalkthroughControls } from './WalkthroughControls.jsx';
import { Spinner } from '../common/Spinner.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import { useScrollSync } from '../../hooks/useScrollSync.js';

function formatContextTag(item) {
  if (item.selectionText) {
    return `Re: "${item.selectionText.slice(0, 60)}${item.selectionText.length > 60 ? '…' : ''}"`;
  }
  if (item.selectionRect) {
    return item.selectionRect.page ? `Re: Selected region on page ${item.selectionRect.page}` : 'Re: Selected region';
  }
  return null;
}

export function AiPanel({
  onRegenerate,
  onAsk,
  onSimplify,
  onResume,
  askContext,
  onClearAskContext,
  isRegenerating = false,
  isAsking = false,
  isLoading = false,
  pendingQuery = null,
  hasGeneration = true,
  figureBanner,
  onCollapsePane,
  onRestoreSplit,
  isSplitCollapsed = false,
}) {
  const { segments, followups, streamState, document: doc } = useDocStore();
  const { level, goal, activeAiTab, setActiveAiTab, setActiveSegmentId, setSelectionBox } = useViewStore();
  const { scrollToSegment } = useScrollSync();
  const queriesScrollRef = useRef(null);
  const popoverWrapRef = useRef(null);
  const [isPrefsOpen, setIsPrefsOpen] = useState(false);

  const effectiveRegenerating = isRegenerating || isLoading;
  const effectiveAsking = isAsking;
  const isResponseStreaming = effectiveRegenerating || streamState.status === 'streaming';
  const waitingForFirstSegment = isResponseStreaming && segments.length === 0;

  const hasQueries = followups.length > 0 || Boolean(pendingQuery);
  const currentTab = hasQueries ? activeAiTab : 'response';
  const fileNoun = doc?.kind === 'image' ? 'image' : 'document';

  const levelLabel = LEVEL_OPTIONS.find((o) => o.value === level)?.label || 'Medium';
  const goalLabel = GOAL_OPTIONS.find((o) => o.value === goal)?.label || 'Understanding';

  useEffect(() => {
    if (!isPrefsOpen) return undefined;
    const handlePointerDown = (e) => {
      if (popoverWrapRef.current && !popoverWrapRef.current.contains(e.target)) {
        setIsPrefsOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsPrefsOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPrefsOpen]);

  useEffect(() => {
    if (currentTab !== 'queries' || !queriesScrollRef.current) return;
    const el = queriesScrollRef.current;
    requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
  }, [currentTab, followups.length, pendingQuery]);

  const handleJumpToSourceSegment = (segmentId) => {
    if (!segmentId) return;
    setActiveSegmentId(segmentId);
    scrollToSegment(segmentId);
  };

  const handleShowSelectionBox = (selectionRect) => {
    if (!selectionRect?.rect) return;
    setSelectionBox(selectionRect);
    const pageEl = document.getElementById(`pdf-page-${selectionRect.page || 1}`);
    pageEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div className="ai-panel-shell">
      <div className="ai-pane-topbar">
        <div className="ai-topbar-left">
          {hasQueries ? (
            <div className="ai-tabs-bar" role="tablist" aria-label="AI chat views">
              <button
                id="ai-tab-response"
                type="button"
                role="tab"
                aria-selected={currentTab === 'response'}
                aria-controls="ai-tabpanel-response"
                className={`ai-tab-btn ${currentTab === 'response' ? 'active' : ''}`}
                onClick={() => setActiveAiTab('response')}
              >
                <span aria-hidden="true">✦</span>
                <span>AI Response</span>
                {isResponseStreaming && (
                  <span className="ai-tab-live-dot" title="Generating response" aria-label="Streaming" />
                )}
              </button>

              <button
                id="ai-tab-queries"
                type="button"
                role="tab"
                aria-selected={currentTab === 'queries'}
                aria-controls="ai-tabpanel-queries"
                className={`ai-tab-btn ${currentTab === 'queries' ? 'active' : ''}`}
                onClick={() => setActiveAiTab('queries')}
              >
                <span aria-hidden="true">💬</span>
                <span>Queries</span>
                <span className="ai-tab-count">
                  {pendingQuery ? <Spinner size={11} /> : followups.length}
                </span>
              </button>
            </div>
          ) : (
            <div className="ai-topbar-title" title="Interactive AI Explanation">
              <span aria-hidden="true">✨</span>
              <span>AI Explanation</span>
            </div>
          )}

          {(isResponseStreaming || effectiveAsking) && (
            <div className="ai-topbar-status" role="status">
              <Spinner size={12} />
              <span>{effectiveAsking ? 'Answering…' : 'Generating…'}</span>
            </div>
          )}
        </div>

        <div className="ai-topbar-actions">
          <WalkthroughControls variant="trigger" />

          <div className="lg-popover-wrap" ref={popoverWrapRef}>
            <button
              type="button"
              className={`btn btn-sm lg-trigger-btn ${isPrefsOpen ? 'open' : ''}`}
              onClick={() => setIsPrefsOpen((v) => !v)}
              aria-expanded={isPrefsOpen}
              aria-haspopup="dialog"
              aria-label={`Explanation Level and Goal: ${levelLabel}, ${goalLabel}`}
              title={`Level: ${levelLabel} · Goal: ${goalLabel} (click to change)`}
            >
              <span className="lg-trigger-label">Level &amp; Goal:</span>
              <span className="lg-trigger-value">{levelLabel} · {goalLabel}</span>
              <span className="lg-trigger-caret" aria-hidden="true">▾</span>
            </button>

            {isPrefsOpen && (
              <div className="lg-popover" role="dialog" aria-label="Explanation Level and Goal">
                <div className="lg-popover-head">
                  <span>Explanation Level &amp; Goal</span>
                  <button
                    type="button"
                    className="lg-popover-close"
                    onClick={() => setIsPrefsOpen(false)}
                    aria-label="Close Level and Goal menu"
                  >
                    ✕
                  </button>
                </div>
                <LevelGoalChips mode="popover" onRegenerate={onRegenerate} isLoading={effectiveRegenerating} />
              </div>
            )}
          </div>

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
            onCollapsePane && (
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={onCollapsePane}
                title="Hide this pane"
                aria-label="Hide this pane"
              >
                ✕
              </button>
            )
          )}
        </div>
      </div>

      <WalkthroughControls variant="bar" />

      <div
        id="ai-tabpanel-response"
        className="ai-panel-scroll"
        role="tabpanel"
        aria-label="AI Response"
        aria-labelledby={hasQueries ? 'ai-tab-response' : undefined}
        hidden={currentTab !== 'response'}
      >
        <div className="ai-panel-container">
          <GenerationStatus onResume={onResume} />
          {figureBanner}

          {waitingForFirstSegment && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px 4px',
                color: 'var(--text-secondary)',
                fontSize: '0.88rem',
              }}
            >
              <div className="chat-avatar">✦</div>
              <Spinner size={16} />
              <span>Thinking through your {fileNoun}…</span>
            </div>
          )}

          {segments.length > 0 && (
            <div className="chat-message-assistant">
              <div className="chat-avatar" title="ReAI">✦</div>
              <div className="chat-message-body">
                {segments.map((segment) => (
                  <SegmentItem
                    key={segment.segmentId}
                    segment={segment}
                    onSimplify={onSimplify}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {hasQueries && (
        <div
          id="ai-tabpanel-queries"
          ref={queriesScrollRef}
          className="ai-panel-scroll"
          role="tabpanel"
          aria-label="Queries"
          aria-labelledby="ai-tab-queries"
          hidden={currentTab !== 'queries'}
        >
          <div className="ai-panel-container">
            <div className="ai-queries-caption">
              Your questions &amp; simplified explanations for this {fileNoun} — separate from AI Response.
            </div>

            {followups.map((f) => {
              const contextTag = formatContextTag(f);
              const canJumpToAnchor =
                f.kind === 'simplify' &&
                f.anchorSegmentId &&
                segments.some((s) => s.segmentId === f.anchorSegmentId);

              return (
                <div key={f.followupId} className="query-turn-group">
                  <div className="chat-message-user-row">
                    <div className="chat-user-bubble">
                      {(f.kind === 'simplify' || (f.level && f.goal)) && (
                        <div className="chat-user-meta-row">
                          {f.kind === 'simplify' && (
                            <span className="chat-user-kind-badge">💡 Simplified explanation</span>
                          )}
                          {f.level && f.goal && (
                            <span className="chat-user-style-badge">
                              {f.level} · {f.goal}
                            </span>
                          )}
                        </div>
                      )}
                      {contextTag &&
                        (f.selectionRect?.rect ? (
                          <button
                            type="button"
                            className="chat-user-context-btn"
                            onClick={() => handleShowSelectionBox(f.selectionRect)}
                            title="Highlight this selected box in the document"
                          >
                            {contextTag}
                          </button>
                        ) : (
                          <div className="chat-user-context-tag">{contextTag}</div>
                        ))}
                      <div>{f.question}</div>
                      {canJumpToAnchor && (
                        <button
                          type="button"
                          className="chat-user-jump-link"
                          onClick={() => handleJumpToSourceSegment(f.anchorSegmentId)}
                        >
                          ↗ View original point in AI Response
                        </button>
                      )}
                    </div>
                  </div>

                  {f.answerSegments?.length > 0 && (
                    <div className="chat-message-assistant">
                      <div className="chat-avatar" title="ReAI">✦</div>
                      <div className="chat-message-body">
                        {f.answerSegments.map((ansSeg) => (
                          <SegmentItem
                            key={ansSeg.segmentId}
                            segment={ansSeg}
                            onSimplify={onSimplify}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {pendingQuery && (
              <div className="query-turn-group">
                <div className="chat-message-user-row">
                  <div className="chat-user-bubble">
                    {pendingQuery.kind === 'simplify' && (
                      <div className="chat-user-meta-row">
                        <span className="chat-user-kind-badge">💡 Simplified explanation</span>
                      </div>
                    )}
                    {formatContextTag(pendingQuery) && (
                      <div className="chat-user-context-tag">{formatContextTag(pendingQuery)}</div>
                    )}
                    <div>{pendingQuery.question}</div>
                  </div>
                </div>

                <div className="chat-message-assistant">
                  <div className="chat-avatar" title="ReAI">✦</div>
                  <div className="query-pending-row">
                    <Spinner size={16} />
                    <span>
                      {pendingQuery.kind === 'simplify'
                        ? 'Writing a simpler explanation…'
                        : `Searching this ${fileNoun} & writing answer…`}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <AskBar
        onAsk={onAsk}
        context={askContext}
        onClearContext={onClearAskContext}
        isLoading={effectiveAsking}
        disabled={!hasGeneration}
        placeholder={`Ask a question about this ${fileNoun}…`}
      />

      <SourcePreview />
    </div>
  );
}

