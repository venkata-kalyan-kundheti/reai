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
  activeAiTab: 'response', // 'response' | 'queries'
  // diagram walkthrough: steps are segment ids, index points at the one being shown
  walkthrough: { playing: false, steps: [], index: 0 },

  setActiveSegmentId: (id) => set({ activeSegmentId: id }),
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
  setZoom: (zoom) => set({ zoom: Math.max(0.5, Math.min(2.5, zoom)) }),
  zoomIn: () => set((state) => ({ zoom: Math.min(2.5, state.zoom + 0.15) })),
  zoomOut: () => set((state) => ({ zoom: Math.max(0.5, state.zoom - 0.15) })),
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
  resumeWalkthrough: () => set((s) => ({ walkthrough: { ...s.walkthrough, playing: s.walkthrough.steps.length > 0 } })),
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

  pushHistory: (item) =>
    set((state) => ({ historyStack: [...state.historyStack.slice(-10), item] })),
  popHistory: () => {
    const stack = [...get().historyStack];
    const prev = stack.pop();
    set({ historyStack: stack });
    return prev;
  },
  clearHistory: () => set({ historyStack: [] }),
}));

