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
import {
  SparklesIcon,
  MessageSquareIcon,
  LightbulbIcon,
  LayoutSplitIcon,
  ChevronDownIcon,
  ArrowUpRightIcon,
  CloseIcon,
} from '../common/Icons.jsx';

function formatContextTag(item) {
  if (item.selectionText) {
    return `Re: "${item.selectionText.slice(0, 60)}${item.selectionText.length > 60 ? '…' : ''}"`;
  }
  if (item.selectionRect) {
    return item.selectionRect.page ? `Re: Selected region on page ${item.selectionRect.page}` : 'Re: Selected region';
  }
  return null;
}

function FollowupTurnList({
  items,
  pendingItem,
  caption,
  emptyTitle,
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  pendingText,
  fileNoun,
  segments,
  askFollowups,
  onSimplify,
  onJumpToSourceSegment,
  onShowSelectionBox,
}) {
  return (
    <div className="ai-panel-container">
      <div className="ai-queries-caption">{caption}</div>

      {items.length === 0 && !pendingItem && (
        <div className="ai-tab-empty">
          <div className="ai-tab-empty-title">{emptyTitle}</div>
          <div className="ai-tab-empty-desc">{emptyDescription}</div>
          {emptyActionLabel && onEmptyAction && (
            <button type="button" className="btn btn-sm" onClick={onEmptyAction}>
              {emptyActionLabel}
            </button>
          )}
        </div>
      )}

      {items.map((f) => {
        const contextTag = formatContextTag(f);
        const inMainResponse = f.anchorSegmentId && segments.some((s) => s.segmentId === f.anchorSegmentId);
        const inQueries =
          !inMainResponse &&
          Boolean(f.anchorSegmentId) &&
          askFollowups.some((q) => q.answerSegments?.some((s) => s.segmentId === f.anchorSegmentId));
        const canJumpToAnchor = f.kind === 'simplify' && (inMainResponse || inQueries);

        return (
          <div key={f.followupId} className="query-turn-group">
            <div className="chat-message-user-row">
              <div className="chat-user-bubble">
                {(f.kind === 'simplify' || (f.level && f.goal)) && (
                  <div className="chat-user-meta-row">
                    {f.kind === 'simplify' && (
                      <span className="chat-user-kind-badge">
                        <LightbulbIcon size={11} />
                        <span>Simplified explanation</span>
                      </span>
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
                      onClick={() => onShowSelectionBox(f.selectionRect)}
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
                    onClick={() => onJumpToSourceSegment(f.anchorSegmentId)}
                  >
                    <ArrowUpRightIcon size={12} />
                    <span>{inMainResponse ? 'View original point in AI Response' : 'View original point in Queries'}</span>
                  </button>
                )}
              </div>
            </div>

            {f.answerSegments?.length > 0 && (
              <div className="chat-message-assistant">
                <div className="chat-avatar" title="ReAI"><SparklesIcon size={14} /></div>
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

      {pendingItem && (
        <div className="query-turn-group">
          <div className="chat-message-user-row">
            <div className="chat-user-bubble">
              {pendingItem.kind === 'simplify' && (
                <div className="chat-user-meta-row">
                  <span className="chat-user-kind-badge">
                    <LightbulbIcon size={11} />
                    <span>Simplified explanation</span>
                  </span>
                </div>
              )}
              {formatContextTag(pendingItem) && (
                <div className="chat-user-context-tag">{formatContextTag(pendingItem)}</div>
              )}
              <div>{pendingItem.question}</div>
            </div>
          </div>

          <div className="chat-message-assistant">
            <div className="chat-avatar" title="ReAI"><SparklesIcon size={14} /></div>
            <div className="query-pending-row">
              <Spinner size={16} />
              <span>{pendingText || `Searching this ${fileNoun} & writing answer…`}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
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
  const { level, goal, activeAiTab, setActiveAiTab, setActiveSegmentId, setSelectionBox, clearHover } = useViewStore();
  const { scrollToSegment } = useScrollSync();
  const queriesScrollRef = useRef(null);
  const simplifyScrollRef = useRef(null);
  const popoverWrapRef = useRef(null);
  const [isPrefsOpen, setIsPrefsOpen] = useState(false);

  const effectiveRegenerating = isRegenerating || isLoading;
  const effectiveAsking = isAsking;
  const isResponseStreaming = effectiveRegenerating || streamState.status === 'streaming';
  const waitingForFirstSegment = isResponseStreaming && segments.length === 0;

  const askFollowups = followups.filter((f) => f.kind !== 'simplify');
  const simplifyFollowups = followups.filter((f) => f.kind === 'simplify');
  const isPendingSimplify = pendingQuery?.kind === 'simplify';
  const isPendingAsk = Boolean(pendingQuery) && !isPendingSimplify;
  const currentTab = activeAiTab || 'response';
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
    const ref = currentTab === 'queries' ? queriesScrollRef : currentTab === 'simplify' ? simplifyScrollRef : null;
    if (!ref?.current) return;
    const el = ref.current;
    requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
  }, [currentTab, askFollowups.length, simplifyFollowups.length, pendingQuery]);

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
    <div className="ai-panel-shell" onMouseLeave={() => clearHover()}>
      <div className="ai-pane-topbar">
        <div className="ai-topbar-left">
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
              <SparklesIcon size={13} />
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
              <MessageSquareIcon size={13} />
              <span>Queries</span>
              {(askFollowups.length > 0 || isPendingAsk) && (
                <span className="ai-tab-count">
                  {isPendingAsk ? <Spinner size={11} /> : askFollowups.length}
                </span>
              )}
            </button>

            <button
              id="ai-tab-simplify"
              type="button"
              role="tab"
              aria-selected={currentTab === 'simplify'}
              aria-controls="ai-tabpanel-simplify"
              className={`ai-tab-btn ${currentTab === 'simplify' ? 'active' : ''}`}
              onClick={() => setActiveAiTab('simplify')}
            >
              <LightbulbIcon size={13} />
              <span>I didn&apos;t get this</span>
              {(simplifyFollowups.length > 0 || isPendingSimplify) && (
                <span className="ai-tab-count">
                  {isPendingSimplify ? <Spinner size={11} /> : simplifyFollowups.length}
                </span>
              )}
            </button>
          </div>

          {(isResponseStreaming || effectiveAsking) && (
            <div className="ai-topbar-status" role="status">
              <Spinner size={12} />
              <span>{effectiveAsking ? (isPendingSimplify ? 'Simplifying…' : 'Answering…') : 'Generating…'}</span>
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
              <ChevronDownIcon size={13} className="lg-trigger-caret" />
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
                    <CloseIcon size={13} />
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
              <LayoutSplitIcon size={14} />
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
                <CloseIcon size={14} />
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
        aria-labelledby="ai-tab-response"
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
              <div className="chat-avatar"><SparklesIcon size={14} /></div>
              <Spinner size={16} />
              <span>Thinking through your {fileNoun}…</span>
            </div>
          )}

          {segments.length > 0 && (
            <div className="chat-message-assistant">
              <div className="chat-avatar" title="ReAI"><SparklesIcon size={14} /></div>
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

      <div
        id="ai-tabpanel-queries"
        ref={queriesScrollRef}
        className="ai-panel-scroll"
        role="tabpanel"
        aria-label="Queries"
        aria-labelledby="ai-tab-queries"
        hidden={currentTab !== 'queries'}
      >
        <FollowupTurnList
          items={askFollowups}
          pendingItem={isPendingAsk ? pendingQuery : null}
          caption={`Your questions about this ${fileNoun} — separate from AI Response.`}
          emptyTitle="No questions yet"
          emptyDescription={`Ask a question below, select text, or draw a box on the ${fileNoun} to get a targeted answer here.`}
          pendingText={`Searching this ${fileNoun} & writing answer…`}
          fileNoun={fileNoun}
          segments={segments}
          askFollowups={askFollowups}
          onSimplify={onSimplify}
          onJumpToSourceSegment={handleJumpToSourceSegment}
          onShowSelectionBox={handleShowSelectionBox}
        />
      </div>

      <div
        id="ai-tabpanel-simplify"
        ref={simplifyScrollRef}
        className="ai-panel-scroll"
        role="tabpanel"
        aria-label="I didn't get this"
        aria-labelledby="ai-tab-simplify"
        hidden={currentTab !== 'simplify'}
      >
        <FollowupTurnList
          items={simplifyFollowups}
          pendingItem={isPendingSimplify ? pendingQuery : null}
          caption={`Simpler explanations for points in this ${fileNoun} — separate from AI Response.`}
          emptyTitle="No simpler explanations yet"
          emptyDescription={`Hover any point in AI Response and click "I didn't get this" to open an easier breakdown here.`}
          emptyActionLabel="Go to AI Response"
          onEmptyAction={() => setActiveAiTab('response')}
          pendingText="Writing a simpler explanation…"
          fileNoun={fileNoun}
          segments={segments}
          askFollowups={askFollowups}
          onSimplify={onSimplify}
          onJumpToSourceSegment={handleJumpToSourceSegment}
          onShowSelectionBox={handleShowSelectionBox}
        />
      </div>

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

