import { useEffect } from 'react';
import { useViewStore } from '../store/useViewStore.js';
import { useDocStore } from '../store/useDocStore.js';
import { findSegmentById } from '../lib/segmentIndex.js';
import { useScrollSync } from './useScrollSync.js';

export function useHotkeys() {
  const {
    activeSegmentId,
    setActiveSegmentId,
    pinnedSourceId,
    setPinnedSourceId,
    setSelectionBox,
    setIsDrawingBox,
    activeAiTab,
    zoomIn,
    zoomOut,
  } = useViewStore();

  const { segments, followups } = useDocStore();
  const { scrollToSegment } = useScrollSync();

  useEffect(() => {
    const tabSegments =
      activeAiTab === 'queries'
        ? followups.flatMap((f) => f.answerSegments || [])
        : segments;

    function handleKeyDown(e) {
      // Don't trigger hotkeys if user is typing in an input or textarea
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

      if (e.key === 'Escape') {
        setActiveSegmentId(null);
        setSelectionBox(null);
        setIsDrawingBox(false);
      } else if (e.key === 'p' || e.key === 'P') {
        if (activeSegmentId) {
          const seg = findSegmentById(segments, followups, activeSegmentId);
          if (seg && seg.sources?.length > 0) {
            setPinnedSourceId(seg.sources[0]);
          }
        }
      } else if (e.key === 'j') {
        // Next segment in active tab
        if (tabSegments.length === 0) return;
        const idx = tabSegments.findIndex((s) => s.segmentId === activeSegmentId);
        const nextIdx = idx === -1 ? 0 : Math.min(tabSegments.length - 1, idx + 1);
        const nextId = tabSegments[nextIdx].segmentId;
        setActiveSegmentId(nextId);
        scrollToSegment(nextId, { switchTab: false });
      } else if (e.key === 'k') {
        // Prev segment in active tab
        if (tabSegments.length === 0) return;
        const idx = tabSegments.findIndex((s) => s.segmentId === activeSegmentId);
        const prevIdx = idx <= 0 ? 0 : idx - 1;
        const prevId = tabSegments[prevIdx].segmentId;
        setActiveSegmentId(prevId);
        scrollToSegment(prevId, { switchTab: false });
      } else if (e.key === '=' || e.key === '+') {
        zoomIn();
      } else if (e.key === '-') {
        zoomOut();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeSegmentId,
    setActiveSegmentId,
    pinnedSourceId,
    setPinnedSourceId,
    setSelectionBox,
    setIsDrawingBox,
    activeAiTab,
    segments,
    followups,
    scrollToSegment,
    zoomIn,
    zoomOut,
  ]);
}

