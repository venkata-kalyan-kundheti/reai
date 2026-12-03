import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { fetchDocument, fetchChunks } from '../api/documents.js';
import { createGeneration, askFollowup, simplifySegment } from '../api/generations.js';
import { useDocStore } from '../store/useDocStore.js';
import { useViewStore } from '../store/useViewStore.js';
import { useGenerationStream } from '../hooks/useGenerationStream.js';
import { useHotkeys } from '../hooks/useHotkeys.js';
import { SplitLayout } from '../components/layout/SplitLayout.jsx';
import { PaneHeader } from '../components/layout/PaneHeader.jsx';
import { Toolbar } from '../components/layout/Toolbar.jsx';
import { PdfViewer } from '../components/pdf/PdfViewer.jsx';
import { ImageViewer } from '../components/pdf/ImageViewer.jsx';
import { AiPanel } from '../components/ai/AiPanel.jsx';
import { ErrorBanner } from '../components/common/ErrorBanner.jsx';
import { Spinner } from '../components/common/Spinner.jsx';

export function DocumentPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const {
    document: doc,
    setDocument,
    setChunks,
    generation,
    setGeneration,
    addFollowup,
    reset,
  } = useDocStore();

  const {
    level,
    goal,
    leftPane,
    collapsedPane,
    setCollapsedPane,
    setSelectionBox,
    setActiveAiTab,
  } = useViewStore();

  // level/goal are read through a ref so changing them never re-runs the document-loading effect
  const levelGoalRef = useRef({ level, goal });
  levelGoalRef.current = { level, goal };

  const [isLoadingDoc, setIsLoadingDoc] = useState(true);
  const [isRegenerating, setIsRegenerating] = useState(false); // createGeneration request in flight
  const [isAsking, setIsAsking] = useState(false); // ask / simplify request in flight
  const [pendingQuery, setPendingQuery] = useState(null);
  const [error, setError] = useState(null);
  const [askContext, setAskContext] = useState(null);

  useHotkeys();
  // finished runs are already complete in the store: only live ones need a stream
  useGenerationStream(generation && generation.status !== 'done' && generation.status !== 'failed' ? generation._id : null);

  const initGeneration = useCallback(
    async (docId, customLevel, customGoal) => {
      const lg = levelGoalRef.current;
      setIsRegenerating(true);
      setError(null);
      try {
        const res = await createGeneration({
          documentId: docId,
          level: customLevel ?? lg.level,
          goal: customGoal ?? lg.goal,
        });
        setGeneration(res.generation, res.documentFollowups);
      } catch (err) {
        setError(err.message || 'Failed to start AI generation');
      } finally {
        setIsRegenerating(false);
      }
    },
    [setGeneration]
  );

  useEffect(() => {
    let isMounted = true;
    async function load() {
      setIsLoadingDoc(true);
      setError(null);
      setPendingQuery(null);
      setCollapsedPane(null);
      setActiveAiTab('response');
      try {
        const [docRes, chunksRes] = await Promise.all([
          fetchDocument(id),
          fetchChunks(id),
        ]);

        if (!isMounted) return;
        setDocument(docRes.document);
        setChunks(chunksRes.chunks);

        await initGeneration(id);
      } catch (err) {
        if (!isMounted) return;
        setError(err.message || 'Failed to load document');
      } finally {
        if (isMounted) setIsLoadingDoc(false);
      }
    }

    load();
    return () => {
      isMounted = false;
      setCollapsedPane(null);
      setActiveAiTab('response');
      reset();
    };
  }, [id, setDocument, setChunks, initGeneration, reset, setCollapsedPane, setActiveAiTab]);

  const handleRegenerate = ({ level: newLevel, goal: newGoal }) => {
    setActiveAiTab('response');
    initGeneration(id, newLevel, newGoal);
  };

  // "Resume" / "Try again": the server continues from the last finished section when it can.
  const handleResume = () => initGeneration(id);

  // Diagram analysis runs in the background after upload: poll until it finishes, then load the regions.
  const visionStatus = doc?.visionStatus;
  useEffect(() => {
    if (!['pending', 'running'].includes(visionStatus)) return undefined;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const { document: fresh } = await fetchDocument(id);
        if (stopped) return;
        setDocument(fresh);
        if (!['pending', 'running'].includes(fresh.visionStatus) && fresh.regionCount > 0) {
          const { chunks } = await fetchChunks(id);
          if (!stopped) setChunks(chunks);
        }
      } catch {
        /* transient: try again on the next tick */
      }
    }, 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [visionStatus, id, setDocument, setChunks]);

  const analysing = ['pending', 'running'].includes(visionStatus) && (doc?.visionProgress?.total || 0) > 0;
  const figuresNotLinked = doc?.regionCount > 0 && generation && !String(generation.cacheKey || '').endsWith(':fig');
  const figureBanner =
    analysing || figuresNotLinked ? (
      <div className="figure-banner">
        {figuresNotLinked ? (
          <>
            <span>Found {doc.regionCount} diagram parts. Update the explanation to link them.</span>
            <button className="btn btn-sm btn-primary" onClick={handleResume} disabled={isRegenerating}>
              Update
            </button>
          </>
        ) : (
          <span>
            Analysing diagrams ({doc.visionProgress.done}/{doc.visionProgress.total})… you can keep reading.
          </span>
        )}
      </div>
    ) : null;

  const handleAsk = async (question, context) => {
    if (!generation?._id || isAsking) return;
    setIsAsking(true);
    setError(null);
    setPendingQuery({
      kind: 'ask',
      question,
      selectionText: context?.selectionText || null,
      selectionRect: context?.selectionRect || null,
    });
    setActiveAiTab('queries');
    try {
      const res = await askFollowup({
        generationId: generation._id,
        question,
        selectionText: context?.selectionText,
        selectionRect: context?.selectionRect,
        anchorSegmentId: context?.anchorSegmentId,
      });
      addFollowup({
        ...res.followup,
        generationId: generation._id,
        level: generation.level,
        goal: generation.goal,
      });
      setAskContext(null);
      setSelectionBox(null);
    } catch (err) {
      setError(err.message || 'Failed to submit question');
      if (useDocStore.getState().followups.length === 0) {
        setActiveAiTab('response');
      }
    } finally {
      setPendingQuery(null);
      setIsAsking(false);
    }
  };

  const handleSimplify = async (segment) => {
    if (!generation?._id || isAsking) return;
    setIsAsking(true);
    setError(null);
    setPendingQuery({
      kind: 'simplify',
      question: `Simpler: "${segment.text.slice(0, 80)}${segment.text.length > 80 ? '…' : ''}"`,
      anchorSegmentId: segment.segmentId,
    });
    setActiveAiTab('queries');
    try {
      const res = await simplifySegment({
        generationId: generation._id,
        segmentId: segment.segmentId,
      });
      addFollowup({
        ...res.followup,
        generationId: generation._id,
        level: generation.level,
        goal: generation.goal,
      });
    } catch (err) {
      setError(err.message || 'Failed to simplify concept');
      if (useDocStore.getState().followups.length === 0) {
        setActiveAiTab('response');
      }
    } finally {
      setPendingQuery(null);
      setIsAsking(false);
    }
  };

  const handleAskContext = useCallback(
    (ctx) => {
      setAskContext(ctx);
      const { leftPane: lp, collapsedPane: cp } = useViewStore.getState();
      const hiddenAiSide = lp === 'pdf' ? 'right' : 'left';
      if (cp === hiddenAiSide) {
        setCollapsedPane(null);
      }
    },
    [setCollapsedPane]
  );

  if (isLoadingDoc) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '16px' }}>
        <Spinner size={36} />
        <span style={{ color: 'var(--text-secondary)' }}>Loading document and extracted text coordinates...</span>
      </div>
    );
  }

  const pdfPaneSide = leftPane === 'pdf' ? 'left' : 'right';
  const aiPaneSide = leftPane === 'pdf' ? 'right' : 'left';
  const layoutMode =
    collapsedPane === null ? 'split' : collapsedPane === aiPaneSide ? 'pdf' : 'ai';

  const pdfHeader = (
    <PaneHeader
      title={doc?.originalName || 'Document'}
      icon={<span>{doc?.kind === 'image' ? '🖼️' : '📄'}</span>}
      onCollapse={() => setCollapsedPane(pdfPaneSide)}
      onRestoreSplit={() => setCollapsedPane(null)}
      isSplitCollapsed={collapsedPane !== null}
      extra={<Toolbar />}
    />
  );

  const pdfPanel = (
    <>
      {pdfHeader}
      {doc?.kind === 'image' ? (
        <ImageViewer onAskContext={handleAskContext} />
      ) : (
        <PdfViewer onAskContext={handleAskContext} />
      )}
    </>
  );

  const aiPanel = (
    <>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      <AiPanel
        onRegenerate={handleRegenerate}
        onAsk={handleAsk}
        onSimplify={handleSimplify}
        onResume={handleResume}
        figureBanner={figureBanner}
        askContext={askContext}
        onClearAskContext={() => {
          setAskContext(null);
          setSelectionBox(null);
        }}
        isRegenerating={isRegenerating}
        isAsking={isAsking}
        pendingQuery={pendingQuery}
        hasGeneration={Boolean(generation?._id)}
        onCollapsePane={() => setCollapsedPane(aiPaneSide)}
        onRestoreSplit={() => setCollapsedPane(null)}
        isSplitCollapsed={collapsedPane !== null}
      />
    </>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <header className="app-header">
        <div className="logo-area" onClick={() => navigate('/')} style={{ cursor: 'pointer' }}>
          <span>ReAI</span>
          <span className="logo-badge">Split-Screen</span>
        </div>

        <div className="layout-switcher" role="group" aria-label="Workspace layout">
          <button
            type="button"
            className={`layout-switch-btn ${layoutMode === 'pdf' ? 'active' : ''}`}
            onClick={() => setCollapsedPane(aiPaneSide)}
            title={`Show only ${doc?.kind === 'image' ? 'image' : 'document'}`}
            aria-pressed={layoutMode === 'pdf'}
          >
            <span aria-hidden="true">{doc?.kind === 'image' ? '🖼️' : '📄'}</span>
            <span>{doc?.kind === 'image' ? 'Image' : 'Document'}</span>
          </button>
          <button
            type="button"
            className={`layout-switch-btn ${layoutMode === 'split' ? 'active' : ''}`}
            onClick={() => setCollapsedPane(null)}
            title="Show both panes side by side"
            aria-pressed={layoutMode === 'split'}
          >
            <span aria-hidden="true">◫</span>
            <span>Split Screen</span>
          </button>
          <button
            type="button"
            className={`layout-switch-btn ${layoutMode === 'ai' ? 'active' : ''}`}
            onClick={() => setCollapsedPane(pdfPaneSide)}
            title="Show only AI explanation"
            aria-pressed={layoutMode === 'ai'}
          >
            <span aria-hidden="true">✨</span>
            <span>AI Chat</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button className="btn btn-sm" onClick={() => navigate('/')}>
            + Upload New
          </button>
        </div>
      </header>

      <SplitLayout pdfPanel={pdfPanel} aiPanel={aiPanel} />
    </div>
  );
}

