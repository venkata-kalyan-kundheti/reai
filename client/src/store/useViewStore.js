import { create } from 'zustand';

const SPOTLIGHT_DELAY_MS = 1000;
let hoverTimer = null;

function syncHoverTimer(set, get, hoveredChunkId, hoveredSegmentId) {
  const nextKey = hoveredChunkId ? `c:${hoveredChunkId}` : hoveredSegmentId ? `s:${hoveredSegmentId}` : null;
  if (nextKey === get().hoverKey) return {};

  clearTimeout(hoverTimer);
  hoverTimer = null;

  if (!nextKey) {
    return { hoverKey: null, hoverSpotlightReady: false };
  }

  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (get().hoverKey === nextKey) {
      set({ hoverSpotlightReady: true });
    }
  }, SPOTLIGHT_DELAY_MS);

  return { hoverKey: nextKey, hoverSpotlightReady: false };
}

export const useViewStore = create((set, get) => ({
  activeSegmentId: null,
  hoveredSegmentId: null,
  hoveredChunkId: null,
  hoverKey: null,
  hoverSpotlightReady: false,
  pinnedSourceId: null,
  activePage: 1,
  zoom: 1.0,
  pointingEnabled: true,
  regionLabelsEnabled: true,
  highlightMode: 'spotlight', // 'spotlight' | 'box'
  leftPane: 'pdf', // 'pdf' or 'ai'
  collapsedPane: null, // null | 'pdf' | 'ai'
  previewSource: null, // { chunkId, x, y }
  historyStack: [],
  selectionBox: null, // { page, rect }
  isDrawingBox: false,
  level: 'medium',
  goal: 'understanding',
  activeAiTab: 'response', // 'response' | 'queries' | 'simplify'
  isOutlineOpen: false,
  isSearchOpen: false,
  searchQuery: '',
  // diagram walkthrough: steps are segment ids, index points at the one being shown
  walkthrough: { playing: false, steps: [], index: 0 },

  setActiveSegmentId: (id) => set({ activeSegmentId: id }),
  setHover: (hoveredChunkId, hoveredSegmentId = null) =>
    set(() => ({
      hoveredChunkId,
      hoveredSegmentId,
      ...syncHoverTimer(set, get, hoveredChunkId, hoveredSegmentId),
    })),
  clearHover: () =>
    set(() => ({
      hoveredChunkId: null,
      hoveredSegmentId: null,
      ...syncHoverTimer(set, get, null, null),
    })),
  setHoveredSegmentId: (id) =>
    set((state) => ({
      hoveredSegmentId: id,
      ...syncHoverTimer(set, get, state.hoveredChunkId, id),
    })),
  setHoveredChunkId: (id) =>
    set((state) => ({
      hoveredChunkId: id,
      ...syncHoverTimer(set, get, id, state.hoveredSegmentId),
    })),
  setPinnedSourceId: (id) =>
    set((state) => ({ pinnedSourceId: state.pinnedSourceId === id ? null : id })),
  setActivePage: (page) => set({ activePage: page }),
  setZoom: (zoom) => set({ zoom: Math.round(Math.max(0.5, Math.min(2.5, zoom)) * 100) / 100 }),
  zoomIn: () => set((state) => ({ zoom: Math.round(Math.min(2.5, state.zoom + 0.15) * 100) / 100 })),
  zoomOut: () => set((state) => ({ zoom: Math.round(Math.max(0.5, state.zoom - 0.15) * 100) / 100 })),
  togglePointing: () => set((state) => ({ pointingEnabled: !state.pointingEnabled })),
  toggleRegionLabels: () => set((state) => ({ regionLabelsEnabled: !state.regionLabelsEnabled })),
  setHighlightMode: (highlightMode) => set({ highlightMode }),
  toggleHighlightMode: () =>
    set((state) => ({ highlightMode: state.highlightMode === 'spotlight' ? 'box' : 'spotlight' })),
  swapSides: () => set((state) => ({ leftPane: state.leftPane === 'pdf' ? 'ai' : 'pdf' })),
  setCollapsedPane: (pane) => set({ collapsedPane: pane }),
  setPreviewSource: (preview) => set({ previewSource: preview }),
  setSelectionBox: (box) => set({ selectionBox: box }),
  setIsDrawingBox: (isDrawing) => set({ isDrawingBox: isDrawing }),
  startWalkthrough: (steps) => set({ walkthrough: { playing: true, steps, index: 0 } }),
  pauseWalkthrough: () => set((s) => ({ walkthrough: { ...s.walkthrough, playing: false } })),
  resumeWalkthrough: () =>
    set((s) => {
      const n = s.walkthrough.steps.length;
      if (!n) return {};
      const nextIndex = s.walkthrough.index >= n - 1 ? 0 : s.walkthrough.index;
      return { walkthrough: { ...s.walkthrough, playing: true, index: nextIndex } };
    }),
  stepWalkthrough: (delta) =>
    set((s) => {
      const n = s.walkthrough.steps.length;
      if (!n) return {};
      return { walkthrough: { ...s.walkthrough, index: Math.max(0, Math.min(n - 1, s.walkthrough.index + delta)) } };
    }),
  stopWalkthrough: () => set({ walkthrough: { playing: false, steps: [], index: 0 } }),
  setLevel: (level) => set({ level }),
  setGoal: (goal) => set({ goal }),
  setActiveAiTab: (activeAiTab) => set({ activeAiTab }),
  toggleOutline: () => set((s) => ({ isOutlineOpen: !s.isOutlineOpen })),
  setOutlineOpen: (isOutlineOpen) => set({ isOutlineOpen }),
  toggleSearch: () => set((s) => ({ isSearchOpen: !s.isSearchOpen })),
  setSearchOpen: (isSearchOpen) => set({ isSearchOpen }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),

  pushHistory: (item) =>
    set((state) => ({ historyStack: [...state.historyStack.slice(-10), item] })),
  popHistory: () => {
    const stack = [...get().historyStack];
    const prev = stack.pop();
    set({ historyStack: stack });
    return prev;
  },
  clearHistory: () => set({ historyStack: [] }),

  /** Clear transient per-document viewer/highlight state while keeping user preferences (level, goal, pane layout, modes). */
  resetDocumentView: () => {
    clearTimeout(hoverTimer);
    hoverTimer = null;
    set({
      activeSegmentId: null,
      hoveredSegmentId: null,
      hoveredChunkId: null,
      hoverKey: null,
      hoverSpotlightReady: false,
      pinnedSourceId: null,
      activePage: 1,
      collapsedPane: null,
      previewSource: null,
      historyStack: [],
      selectionBox: null,
      isDrawingBox: false,
      activeAiTab: 'response',
      isOutlineOpen: false,
      isSearchOpen: false,
      searchQuery: '',
      walkthrough: { playing: false, steps: [], index: 0 },
    });
  },
}));

