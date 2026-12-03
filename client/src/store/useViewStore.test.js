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
});
