import { useCallback } from 'react';
import { useDocStore } from '../store/useDocStore.js';
import { useViewStore } from '../store/useViewStore.js';

function scrollRectIntoPdfContainer(pdfContainer, pageEl, rect) {
  if (!pdfContainer || !pageEl || !rect || typeof pdfContainer.scrollTo !== 'function') return false;
  const cRect = pdfContainer.getBoundingClientRect();
  const pRect = pageEl.getBoundingClientRect();
  if (!pRect.height || !pdfContainer.clientHeight) return false;

  const centerYInPage = (rect.y + rect.h / 2) * pRect.height;
  const centerYInScroll = pRect.top - cRect.top + pdfContainer.scrollTop + centerYInPage;
  const maxTop = Math.max(0, pdfContainer.scrollHeight - pdfContainer.clientHeight);
  const top = Math.min(maxTop, Math.max(0, centerYInScroll - pdfContainer.clientHeight / 2));

  const maxLeft = Math.max(0, pdfContainer.scrollWidth - pdfContainer.clientWidth);
  let left = pdfContainer.scrollLeft;
  if (maxLeft > 0 && pRect.width > 0) {
    const centerXInPage = (rect.x + rect.w / 2) * pRect.width;
    const centerXInScroll = pRect.left - cRect.left + pdfContainer.scrollLeft + centerXInPage;
    left = Math.min(maxLeft, Math.max(0, centerXInScroll - pdfContainer.clientWidth / 2));
  }

  pdfContainer.scrollTo({ top, left, behavior: 'smooth' });
  return true;
}

export function useScrollSync() {
  const scrollToRect = useCallback((pageNumber, rect) => {
    const page = Math.max(1, Number(pageNumber) || 1);
    const pdfContainer = document.querySelector('.pdf-scroll-area');
    useViewStore.getState().setActivePage(page);
    const pageEl = document.getElementById(`pdf-page-${page}`);
    if (scrollRectIntoPdfContainer(pdfContainer, pageEl, rect)) return;
    pageEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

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

    const pageEl = document.getElementById(`pdf-page-${chunk.page}`);
    if (scrollRectIntoPdfContainer(pdfContainer, pageEl, chunk.bbox)) {
      return;
    }

    // Fallback when container geometry is unavailable (e.g. jsdom tests or unmeasured layout)
    const targetEl = document.getElementById(`chunk-${chunkId}`);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } else if (pageEl) {
      pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

  const scrollToPage = useCallback((pageNumber) => {
    const num = Math.max(1, Number(pageNumber) || 1);
    const pdfContainer = document.querySelector('.pdf-scroll-area');
    if (pdfContainer) {
      useViewStore.getState().pushHistory({
        page: useViewStore.getState().activePage || 1,
        scrollTop: pdfContainer.scrollTop,
      });
    }
    useViewStore.getState().setActivePage(num);
    const pageEl = document.getElementById(`pdf-page-${num}`);
    if (pageEl) {
      pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  return { scrollToChunk, scrollToRect, scrollToSegment, scrollToPage };
}

