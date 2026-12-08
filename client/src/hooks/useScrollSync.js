import { useCallback } from 'react';
import { useDocStore } from '../store/useDocStore.js';
import { useViewStore } from '../store/useViewStore.js';

export function useScrollSync() {
  const scrollToChunk = useCallback((chunkId) => {
    const chunk = useDocStore.getState().chunkMap.get(chunkId);
    if (!chunk) return;

    const pdfContainer = document.querySelector('.pdf-scroll-area');
    if (pdfContainer) {
      useViewStore.getState().pushHistory({
        page: chunk.page,
        scrollTop: pdfContainer.scrollTop,
      });
    }

    useViewStore.getState().setActivePage(chunk.page);

    // Find page element or chunk element
    const targetEl = document.getElementById(`chunk-${chunkId}`);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      const pageEl = document.getElementById(`pdf-page-${chunk.page}`);
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, []);

  const scrollToSegment = useCallback((segmentId, { switchTab = true } = {}) => {
    if (!segmentId) return;
    const { segments, followups } = useDocStore.getState();
    const { activeAiTab, setActiveAiTab } = useViewStore.getState();

    let targetTab = null;
    if (segments.some((s) => s.segmentId === segmentId)) {
      targetTab = 'response';
    } else {
      const matchedFollowup = followups.find((f) => f.answerSegments?.some((s) => s.segmentId === segmentId));
      if (matchedFollowup) {
        targetTab = matchedFollowup.kind === 'simplify' ? 'simplify' : 'queries';
      }
    }

    const scrollNow = () => {
      const el = document.getElementById(`segment-${segmentId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };

    if (targetTab && activeAiTab !== targetTab) {
      if (!switchTab) return;
      setActiveAiTab(targetTab);
      requestAnimationFrame(() => {
        requestAnimationFrame(scrollNow);
      });
      return;
    }

    scrollNow();
  }, []);

  return { scrollToChunk, scrollToSegment };
}

