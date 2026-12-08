import { describe, it, expect } from 'vitest';
import { normToPx, pxToNorm, rectIntersects, pointInRect, findChunkAtPoint, findChunksInRect, polylineToSvgPath } from './geometry.js';

describe('client geometry', () => {
  it('converts normalized rect to pixel coordinates correctly', () => {
    const norm = { x: 0.1, y: 0.2, w: 0.5, h: 0.3 };
    const px = normToPx(norm, 1000, 2000);
    expect(px).toEqual({
      left: 100,
      top: 400,
      width: 500,
      height: 600,
    });
  });

  it('converts pixel rect to normalized coordinates with clamping', () => {
    const px = { left: 100, top: 400, width: 500, height: 600 };
    const norm = pxToNorm(px, 1000, 2000);
    expect(norm.x).toBeCloseTo(0.1);
    expect(norm.y).toBeCloseTo(0.2);
    expect(norm.w).toBeCloseTo(0.5);
    expect(norm.h).toBeCloseTo(0.3);
  });

  it('tests rect intersection accurately', () => {
    const r1 = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };
    const r2 = { x: 0.2, y: 0.2, w: 0.3, h: 0.3 };
    const r3 = { x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
    expect(rectIntersects(r1, r2)).toBe(true);
    expect(rectIntersects(r1, r3)).toBe(false);
  });

  it('tests point in rect accurately', () => {
    const r = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
    expect(pointInRect(0.3, 0.3, r)).toBe(true);
    expect(pointInRect(0.1, 0.3, r)).toBe(false);
  });

  it('finds chunk at point and chunks intersecting a selection rect on page 2', () => {
    const p1 = { chunkId: 'c_1_0', page: 1, bbox: { x: 0.1, y: 0.2, w: 0.8, h: 0.1 } };
    const p2a = { chunkId: 'c_2_0', page: 2, bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 } };
    const p2b = {
      chunkId: 'c_2_1',
      page: 2,
      bbox: { x: 0.1, y: 0.3, w: 0.8, h: 0.2 },
      rects: [{ x: 0.1, y: 0.3, w: 0.8, h: 0.05 }, { x: 0.1, y: 0.4, w: 0.5, h: 0.05 }],
    };
    expect(findChunkAtPoint([p2a, p2b], 0.2, 0.32)?.chunkId).toBe('c_2_1');
    // Line-gap fallback within paragraph bbox keeps hover from flickering to null
    expect(findChunkAtPoint([p2a, p2b], 0.2, 0.375)?.chunkId).toBe('c_2_1');
    expect(findChunkAtPoint([p2a, p2b], 0.2, 0.7)).toBeNull();
    expect(findChunksInRect([p1, p2a, p2b], 2, { x: 0.15, y: 0.28, w: 0.3, h: 0.14 }).map((c) => c.chunkId)).toEqual(['c_2_1']);
  });

  it('renders orthogonal L-bend arrow paths tightly around the corner vertex', () => {
    const d = polylineToSvgPath(
      [
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.1 },
        { x: 0.5, y: 0.5 },
      ],
      1000,
      1000
    );
    expect(d).toMatch(/^M100 100L490 100Q500 100 500 110L500 500$/);
  });
});

