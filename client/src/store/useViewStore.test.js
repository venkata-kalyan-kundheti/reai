import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useViewStore } from './useViewStore.js';

describe('useViewStore spotlight & highlightMode', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useViewStore.setState({
      highlightMode: 'spotlight',
      regionLabelsEnabled: true,
      hoveredChunkId: null,
      hoveredSegmentId: null,
      hoverKey: null,
      hoverSpotlightReady: false,
      activeSegmentId: null,
      pinnedSourceId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults to spotlight mode and toggles cleanly between spotlight and box', () => {
    expect(useViewStore.getState().highlightMode).toBe('spotlight');
    useViewStore.getState().toggleHighlightMode();
    expect(useViewStore.getState().highlightMode).toBe('box');
    useViewStore.getState().toggleHighlightMode();
    expect(useViewStore.getState().highlightMode).toBe('spotlight');
  });

  it('toggles floating regionLabelsEnabled independently of pointingEnabled and highlightMode', () => {
    expect(useViewStore.getState().regionLabelsEnabled).toBe(true);
    useViewStore.getState().toggleRegionLabels();
    expect(useViewStore.getState().regionLabelsEnabled).toBe(false);
    expect(useViewStore.getState().highlightMode).toBe('spotlight');
    useViewStore.getState().toggleRegionLabels();
    expect(useViewStore.getState().regionLabelsEnabled).toBe(true);
  });

  it('starts hover with blue intro (hoverSpotlightReady=false) and transitions to spotlight after 1s', () => {
    useViewStore.getState().setHoveredChunkId('r_1_0');
    expect(useViewStore.getState().hoverSpotlightReady).toBe(false);

    vi.advanceTimersByTime(999);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(false);

    vi.advanceTimersByTime(1);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(true);

    // Leaving clears immediately
    useViewStore.getState().setHoveredChunkId(null);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(false);
    expect(useViewStore.getState().hoverKey).toBeNull();
  });

  it('does not reset the 1s timer when ChunkHitLayer sets hoveredSegmentId for the already-hovered chunk', () => {
    useViewStore.getState().setHoveredChunkId('r_1_2');
    vi.advanceTimersByTime(600);
    useViewStore.getState().setHoveredSegmentId('s_0');
    vi.advanceTimersByTime(400);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(true);
  });

  it('resets the 1s timer when hovering a different target', () => {
    useViewStore.getState().setHoveredSegmentId('s_0');
    vi.advanceTimersByTime(1000);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(true);

    useViewStore.getState().setHoveredSegmentId('s_1');
    expect(useViewStore.getState().hoverSpotlightReady).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(true);
  });

  it('resets transient document view state without overwriting user preferences', () => {
    useViewStore.setState({
      level: 'experienced',
      goal: 'exam',
      leftPane: 'ai',
      highlightMode: 'box',
      pointingEnabled: false,
      activeSegmentId: 's_4',
      pinnedSourceId: 'r_1_2',
      activePage: 5,
      collapsedPane: 'left',
      activeAiTab: 'queries',
      selectionBox: { page: 2, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } },
      historyStack: [{ page: 1, scrollTop: 100 }],
      walkthrough: { playing: true, steps: ['s_1', 's_2'], index: 1 },
    });

    useViewStore.getState().resetDocumentView();
    const s = useViewStore.getState();

    expect(s.activeSegmentId).toBeNull();
    expect(s.pinnedSourceId).toBeNull();
    expect(s.activePage).toBe(1);
    expect(s.collapsedPane).toBeNull();
    expect(s.activeAiTab).toBe('response');
    expect(s.selectionBox).toBeNull();
    expect(s.historyStack).toEqual([]);
    expect(s.walkthrough).toEqual({ playing: false, steps: [], index: 0 });

    // User preferences stay intact
    expect(s.level).toBe('experienced');
    expect(s.goal).toBe('exam');
    expect(s.leftPane).toBe('ai');
    expect(s.highlightMode).toBe('box');
    expect(s.pointingEnabled).toBe(false);
  });

  it('restarts walkthrough from step 0 when resumed from the final step and avoids zoom float drift', () => {
    useViewStore.getState().startWalkthrough(['s_1', 's_2', 's_3']);
    useViewStore.getState().stepWalkthrough(2);
    useViewStore.getState().pauseWalkthrough();
    expect(useViewStore.getState().walkthrough).toEqual({ playing: false, steps: ['s_1', 's_2', 's_3'], index: 2 });

    useViewStore.getState().resumeWalkthrough();
    expect(useViewStore.getState().walkthrough).toEqual({ playing: true, steps: ['s_1', 's_2', 's_3'], index: 0 });

    useViewStore.getState().setZoom(1.0);
    useViewStore.getState().zoomIn();
    useViewStore.getState().zoomIn();
    useViewStore.getState().zoomIn();
    expect(useViewStore.getState().zoom).toBe(1.45);
  });

  it('clears stale hoveredChunkId atomically when hovering another segment via setHover', () => {
    useViewStore.getState().setHover('c_1_0', 's_0');
    vi.advanceTimersByTime(1000);
    expect(useViewStore.getState().hoverSpotlightReady).toBe(true);

    useViewStore.getState().setHover(null, 's_2');
    const s = useViewStore.getState();
    expect(s.hoveredChunkId).toBeNull();
    expect(s.hoveredSegmentId).toBe('s_2');
    expect(s.hoverKey).toBe('s:s_2');
    expect(s.hoverSpotlightReady).toBe(false);
  });
});
