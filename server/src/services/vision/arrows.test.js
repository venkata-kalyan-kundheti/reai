import { describe, it, expect } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import {
  buildAnnotatedArrowImage,
  snapPolylineToNodes,
  applyArrowAnalysis,
  enrichWithArrowPass,
} from './arrows.js';
import { normalizeRegions, regionToChunk } from './regions.js';

function sampleDiagram() {
  const c = createCanvas(800, 400);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 800, 400);
  g.strokeStyle = '#111';
  g.lineWidth = 3;
  g.strokeRect(60, 120, 160, 80);
  g.strokeRect(360, 120, 160, 80);
  g.strokeRect(360, 260, 160, 80);
  return c.toBuffer('image/png');
}

describe('dedicated arrow & highlighting pass', () => {
  it('draws annotated numbered badges on node copies cleanly', async () => {
    const buf = sampleDiagram();
    const out = await buildAnnotatedArrowImage(buf, [
      { label: 'Start', rect: { x: 60 / 800, y: 120 / 400, w: 160 / 800, h: 80 / 400 } },
      { label: 'Decide', rect: { x: 360 / 800, y: 120 / 400, w: 160 / 800, h: 80 / 400 } },
    ]);
    expect(out.buffer.length).toBeGreaterThan(1000);
    expect(out.mimeType).toBe('image/png');
  });

  it('snaps polyline start and arrowhead endpoints onto connected box borders cleanly', () => {
    const fromRect = { x: 0.1, y: 0.2, w: 0.2, h: 0.2 };
    const toRect = { x: 0.6, y: 0.2, w: 0.2, h: 0.2 };
    const snapped = snapPolylineToNodes(
      [
        { x: 0.28, y: 0.3 }, // slightly inside source box
        { x: 0.45, y: 0.3 },
        { x: 0.62, y: 0.3 }, // slightly inside target box
      ],
      fromRect,
      toRect
    );
    expect(snapped[0].x).toBeCloseTo(0.3, 5);
    expect(snapped[2].x).toBeCloseTo(0.6, 5);
  });

  it('merges directed edges, crossing arrows, shape corrections, and regionFromId/regionToId links', () => {
    const regions = [
      { id: 'n0', label: 'Validate', role: 'node', shapeType: 'rect', rect: { x: 0.1, y: 0.1, w: 0.15, h: 0.15 } },
      { id: 'n1', label: 'Check', role: 'node', shapeType: 'rect', rect: { x: 0.5, y: 0.1, w: 0.15, h: 0.15 } },
      { id: 'n2', label: 'Check', role: 'node', shapeType: 'rect', rect: { x: 0.1, y: 0.5, w: 0.15, h: 0.15 } },
      { id: 'n3', label: 'Finish', role: 'node', shapeType: 'rect', rect: { x: 0.5, y: 0.5, w: 0.15, h: 0.15 } },
      { label: 'rough edge', role: 'edge', shapeType: 'arrow', rect: { x: 0.25, y: 0.15, w: 0.25, h: 0.04 } },
    ];

    const arrowResult = {
      nodeCorrections: [{ index: 1, shape_type: 'diamond' }],
      edges: [
        // Diagonal crossing X arrows (share overlapping bboxes!)
        { from_id: 0, to_id: 3, label: 'fast path', path_points: [[250, 250], [500, 500]], box_2d: [240, 240, 510, 510] },
        { from_id: 2, to_id: 1, label: 'retry path', path_points: [[500, 250], [250, 500]], box_2d: [240, 240, 510, 510] },
        // Replaces rough edge 0 -> 1
        { from_id: 0, to_id: 1, label: 'next step', path_points: [[175, 250], [175, 500]], box_2d: [155, 250, 195, 500] },
      ],
    };

    const applied = applyArrowAnalysis({ regions, arrowResult });
    expect(applied.updatedShapes).toBe(1);
    expect(applied.addedEdges).toBe(3);

    const norm = normalizeRegions(applied.regions, 1);
    const decide = norm.find((r) => r.tempId === 'n1');
    expect(decide.shapeType).toBe('diamond');
    expect(decide.polygon).toHaveLength(4);

    // Crossing X arrows must BOTH be kept despite matching bounding boxes
    const crossing = norm.filter((r) => r.label === 'fast path' || r.label === 'retry path');
    expect(crossing).toHaveLength(2);
    expect(crossing[0].fromRegionId).toBeDefined();
    expect(crossing[0].toRegionId).toBeDefined();

    const chunk = regionToChunk(crossing[0], { documentId: 'd1', page: 1, order: 1 });
    expect(chunk.regionFromId).toBe(crossing[0].fromRegionId);
    expect(chunk.regionToId).toBe(crossing[0].toRegionId);
  });

  it('gracefully skips if analyzeArrows fails', async () => {
    const regions = [
      { label: 'A', role: 'node', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } },
      { label: 'B', role: 'node', rect: { x: 0.5, y: 0.1, w: 0.2, h: 0.2 } },
    ];
    const out = await enrichWithArrowPass({
      provider: { analyzeArrows: async () => { throw new Error('rate limit'); } },
      imageBuffer: sampleDiagram(),
      regions,
    });
    expect(out).toBe(regions);
  });
});
