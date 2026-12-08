import { describe, it, expect } from 'vitest';
import { getVisiblePageRange } from './pageLayout.js';

describe('getVisiblePageRange', () => {
  it('returns [1, 1] when pageHeights is empty', () => {
    expect(getVisiblePageRange(0, 600, [])).toEqual([1, 1]);
  });

  it('tracks visible start and end pages accurately even when scrolled into the gap before a page', () => {
    const heights = [500, 500, 500];
    // Page 1: [0, 500], gap: (500, 520), Page 2: [520, 1020], gap: (1020, 1040), Page 3: [1040, 1540]
    expect(getVisiblePageRange(0, 600, heights)).toEqual([1, 2]);
    // Scrolled into gap after page 1: page 1 bottom (500) < 510, page 2 starts at 520
    expect(getVisiblePageRange(510, 600, heights)).toEqual([2, 3]);
    expect(getVisiblePageRange(1050, 400, heights)).toEqual([3, 3]);
  });
});
