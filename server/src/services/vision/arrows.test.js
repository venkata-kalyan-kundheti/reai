import { describe, it, expect } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import {
  buildAnnotatedArrowImage,
  snapPolylineToNodes,
  applyArrowAnalysis,
  selectArrowNodes,
  enrichWithArrowPass,
} from './arrows.js';
import { refineArrowEdges } from './refine.js';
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

  it('upgrades 2-point diagonal arrow onto existing U-curve and drops redundant overlapping loop edge', () => {
    const regions = [
      { id: 'n0', label: 'Identify opportunity', role: 'node', rect: { x: 0.05, y: 0.5, w: 0.12, h: 0.18 } },
      { id: 'n5', label: 'Trade executed', role: 'node', rect: { x: 0.75, y: 0.5, w: 0.12, h: 0.18 } },
      { id: 'n6', label: 'Monitor position', role: 'node', rect: { x: 0.3, y: 0.76, w: 0.32, h: 0.06 } },
      {
        label: 'Monitor position',
        role: 'edge',
        shapeType: 'arrow',
        pathType: 'polyline',
        rect: { x: 0.1, y: 0.68, w: 0.72, h: 0.14 },
        polygon: [
          { x: 0.81, y: 0.68 },
          { x: 0.81, y: 0.79 },
          { x: 0.62, y: 0.79 },
          { x: 0.3, y: 0.79 },
          { x: 0.11, y: 0.79 },
          { x: 0.11, y: 0.68 },
        ],
      },
    ];

    const arrowResult = {
      edges: [
        // Coarse 2-point diagonal shortcuts splitting the feedback U-loop around n6
        { from_id: 1, to_id: 2, label: 'Trade executed -> Monitor', path_points: [[680, 810], [790, 620]], box_2d: [680, 620, 800, 820] },
        { from_id: 2, to_id: 0, label: 'Monitor -> Identify', path_points: [[790, 300], [680, 110]], box_2d: [680, 100, 800, 300] },
      ],
    };

    const applied = applyArrowAnalysis({ regions, arrowResult });
    const edges = applied.regions.filter((r) => r.role === 'edge');
    // Old full U-loop edge is covered by the two directed edges, so it must NOT duplicate on top!
    expect(edges).toHaveLength(2);
    // And each half-edge inherits the exact 90-degree corner waypoint instead of staying a 2-point diagonal
    const rightHalf = edges.find((e) => e.label === 'Trade executed -> Monitor');
    expect(rightHalf.polygon.length).toBeGreaterThanOrEqual(3);
    expect(rightHalf.polygon.some((p) => Math.hypot(p.x - 0.81, p.y - 0.79) < 0.03)).toBe(true);
  });

  it('pixel-refines 2-point diagonal Stage 3 arrows along L-bend ink while masking box interiors', async () => {
    const c = createCanvas(600, 400);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 600, 400);
    g.strokeStyle = '#111111';
    g.lineWidth = 3;
    // Box A at top-right, Box B at bottom-left
    g.strokeRect(420, 40, 120, 80);
    g.strokeRect(80, 260, 160, 60);
    // L-bend feedback line: down from Box A bottom (480, 120) -> corner (480, 290) -> left to Box B (240, 290)
    g.beginPath();
    g.moveTo(480, 120);
    g.lineTo(480, 290);
    g.lineTo(240, 290);
    g.stroke();

    const regions = [
      { id: 'a', label: 'Trade executed', role: 'node', rect: { x: 420 / 600, y: 40 / 400, w: 120 / 600, h: 80 / 400 } },
      { id: 'b', label: 'Monitor', role: 'node', rect: { x: 80 / 600, y: 260 / 400, w: 160 / 600, h: 60 / 400 } },
    ];

    const out = await enrichWithArrowPass({
      provider: {
        analyzeArrows: async () => ({
          edges: [
            {
              from_id: 0,
              to_id: 1,
              label: 'Trade executed -> Monitor',
              path_points: [[300, 800], [725, 400]], // coarse diagonal 2-point shortcut
              box_2d: [295, 395, 735, 810],
            },
          ],
          nodeCorrections: [],
        }),
      },
      imageBuffer: c.toBuffer('image/png'),
      regions,
    });

    const edge = out.find((r) => r.role === 'edge');
    expect(edge).toBeDefined();
    expect(edge.polygon.length).toBeGreaterThanOrEqual(3);
    // Must pass near real bottom-right elbow (480/600 = 0.8, 290/400 = 0.725)
    expect(edge.polygon.some((p) => Math.hypot(p.x - 0.8, p.y - 0.725) < 0.05)).toBe(true);
  });

  it('deduplicates overlapping cross-role detections (stage vs node) while preserving far duplicate labels', () => {
    const norm = normalizeRegions(
      [
        { id: 's1', label: 'Trade executed', role: 'stage', box_2d: [500, 750, 680, 870], seq: 6 },
        { id: 'n1', label: 'Trade executed', role: 'node', box_2d: [505, 755, 675, 868], seq: 6 },
        { id: 'm1', label: 'MUX', role: 'node', box_2d: [100, 100, 180, 160] },
        { id: 'm2', label: 'MUX', role: 'node', box_2d: [100, 500, 180, 560] },
      ],
      1
    );
    expect(norm.filter((r) => r.label === 'Trade executed')).toHaveLength(1);
    expect(norm.filter((r) => r.label === 'MUX')).toHaveLength(2);
  });

  it('drops hallucinated Stage 3 edges whose endpoints lie far in blank margins and removes stale node.next links', async () => {
    const c = createCanvas(800, 500);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 800, 500);
    g.strokeStyle = '#111827';
    g.lineWidth = 2;
    // Valid horizontal arrow between node 0 and node 1
    g.strokeRect(100, 220, 120, 70);
    g.strokeRect(520, 220, 120, 70);
    g.beginPath();
    g.moveTo(220, 255);
    g.lineTo(520, 255);
    g.stroke();
    // Third box far down-left, with empty top margin (no arrow to it)
    g.strokeRect(40, 340, 70, 90);

    const regions = normalizeRegions(
      [
        { id: 'n1', label: 'A == B?', role: 'node', box_2d: [440, 125, 580, 275] },
        { id: 'n2', label: 'ALU', role: 'node', box_2d: [440, 650, 580, 800] },
        { id: 'n3', label: 'PC mux', role: 'node', box_2d: [680, 50, 860, 138] },
      ],
      1
    );

    const out = await enrichWithArrowPass({
      provider: {
        analyzeArrows: async () => ({
          edges: [
            {
              from_id: 0,
              to_id: 1,
              label: 'A == B? -> ALU',
              path_points: [[275, 510], [650, 510]],
              box_2d: [495, 275, 525, 650],
            },
            {
              from_id: 0,
              to_id: 2,
              label: 'A == B? -> PC mux',
              // Hallucinated path terminating in top blank title margin (y=20 -> 0.02), >0.6 away from PC mux (y=0.68)
              path_points: [[200, 440], [200, 20], [90, 20], [90, 40]],
              box_2d: [20, 90, 440, 200],
            },
          ],
          nodeCorrections: [],
        }),
      },
      imageBuffer: c.toBuffer('image/png'),
      regions,
    });

    const edges = out.filter((r) => r.role === 'edge');
    expect(edges).toHaveLength(1);
    expect(edges[0].label).toBe('A == B? -> ALU');
    const aEqB = out.find((r) => r.label === 'A == B?');
    const alu = out.find((r) => r.label === 'ALU');
    const pcMux = out.find((r) => r.label === 'PC mux');
    expect(aEqB.next).toContain(alu.id);
    expect(aEqB.next).not.toContain(pcMux.id);
  });

  it('snaps an off-track orthogonal Stage 3 polyline span onto real horizontal diagram ink', async () => {
    const c = createCanvas(800, 500);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 800, 500);
    g.strokeStyle = '#111827';
    g.lineWidth = 2;
    g.strokeRect(640, 220, 80, 120);
    g.strokeRect(120, 220, 90, 120);
    // Real U-turn wire runs along y = 450 (0.90), while model guessed y = 478 (0.956)
    g.beginPath();
    g.moveTo(680, 340);
    g.lineTo(680, 450);
    g.lineTo(165, 450);
    g.lineTo(165, 340);
    g.stroke();

    const nodes = [
      { id: 'src', rect: { x: 640 / 800, y: 220 / 500, w: 80 / 800, h: 120 / 500 } },
      { id: 'dst', rect: { x: 120 / 800, y: 220 / 500, w: 90 / 800, h: 120 / 500 } },
    ];
    const [snapped] = await refineArrowEdges(
      c.toBuffer('image/png'),
      [
        {
          id: 'e_1',
          fromTempId: 'src',
          toTempId: 'dst',
          rect: { x: 165 / 800, y: 340 / 500, w: 515 / 800, h: 138 / 500 },
          polygon: [
            { x: 680 / 800, y: 340 / 500 },
            { x: 680 / 800, y: 478 / 500 },
            { x: 165 / 800, y: 478 / 500 },
            { x: 165 / 800, y: 340 / 500 },
          ],
        },
      ],
      nodes
    );

    expect(snapped.invalidEdge).toBeUndefined();
    expect(Math.abs(snapped.polygon[1].y - 0.9)).toBeLessThan(0.015);
    expect(Math.abs(snapped.polygon[2].y - 0.9)).toBeLessThan(0.015);
  });

  it('routes a coarse 2-point shortcut around an intervening component along real loop ink instead of slicing across it', async () => {
    const c = createCanvas(800, 500);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 800, 500);
    g.strokeStyle = '#111827';
    g.lineWidth = 3;
    // Box A (left), Obstacle C (middle), Box B (right) all aligned on y = 180..260
    g.strokeRect(60, 180, 100, 80);
    g.strokeRect(280, 180, 140, 80);
    g.strokeRect(540, 180, 100, 80);

    // Real arrow loops UP over Box C at y = 90
    g.beginPath();
    g.moveTo(110, 180);
    g.lineTo(110, 90);
    g.lineTo(590, 90);
    g.lineTo(590, 180);
    g.stroke();

    const nodes = [
      { id: 'a', role: 'node', rect: { x: 60 / 800, y: 180 / 500, w: 100 / 800, h: 80 / 500 } },
      { id: 'obs', role: 'node', rect: { x: 280 / 800, y: 180 / 500, w: 140 / 800, h: 80 / 500 } },
      { id: 'b', role: 'node', rect: { x: 540 / 800, y: 180 / 500, w: 100 / 800, h: 80 / 500 } },
    ];
    const [routed] = await refineArrowEdges(
      c.toBuffer('image/png'),
      [
        {
          id: 'bypass',
          fromTempId: 'a',
          toTempId: 'b',
          rect: { x: 110 / 800, y: 175 / 500, w: 480 / 800, h: 90 / 500 },
          // Coarse straight diagonal shortcut right across Obstacle C's interior
          polygon: [{ x: 110 / 800, y: 220 / 500 }, { x: 590 / 800, y: 220 / 500 }],
        },
      ],
      nodes
    );

    expect(routed.invalidEdge).toBeUndefined();
    expect(routed.polygon.length).toBeGreaterThanOrEqual(3);
    // Must pass up along y ≈ 90 (0.18) around Obstacle C instead of cutting through y = 220 (0.44)
    expect(Math.min(...routed.polygon.map((p) => p.y))).toBeLessThan(125 / 500);
  });

  it('rejects phantom Stage 3 arrows across blank space or obstacle boxes even when endpoint IDs look close', async () => {
    const out = await enrichWithArrowPass({
      provider: {
        analyzeArrows: async () => ({
          edges: [
            {
              from_id: 0,
              to_id: 1,
              label: 'Ghost -> Edge',
              // Multi-point path across pure white canvas (sampleDiagram has no arrows between box 0 and box 1)
              path_points: [[400, 275], [300, 350], [400, 450]],
              box_2d: [300, 275, 420, 450],
            },
          ],
          nodeCorrections: [],
        }),
      },
      imageBuffer: sampleDiagram(),
      regions: [
        { id: 'n0', label: 'Start', role: 'node', rect: { x: 60 / 800, y: 120 / 400, w: 160 / 800, h: 80 / 400 } },
        { id: 'n1', label: 'Decide', role: 'node', rect: { x: 360 / 800, y: 120 / 400, w: 160 / 800, h: 80 / 400 } },
      ],
    });

    expect(out.filter((r) => r.role === 'edge')).toHaveLength(0);
    expect(out.find((r) => r.label === 'Start').next).toEqual([]);
  });

  it('excludes passive containers, stages, tables, and labels from selectArrowNodes', () => {
    const regions = [
      { id: 'd', role: 'diagram', label: 'Outer', rect: { x: 0.02, y: 0.02, w: 0.96, h: 0.96 } },
      { id: 's', role: 'stage', label: 'Stage 1', rect: { x: 0.05, y: 0.05, w: 0.4, h: 0.8 } },
      { id: 'l', role: 'control_signal', shapeType: 'label', label: 'sel=1', rect: { x: 0.1, y: 0.1, w: 0.08, h: 0.03 } },
      { id: 'n1', role: 'node', label: 'Fetch', rect: { x: 0.1, y: 0.2, w: 0.15, h: 0.1 } },
      { id: 'n2', role: 'unit', label: 'Decode', rect: { x: 0.5, y: 0.2, w: 0.15, h: 0.1 } },
    ];
    const selected = selectArrowNodes(regions);
    expect(selected.map((n) => n.id)).toEqual(['n1', 'n2']);
  });

  it('prevents colliding tile node IDs from cross-wiring arrows and ignores dashed container borders as wire ink', async () => {
    const c = createCanvas(800, 500);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 800, 500);
    g.strokeStyle = '#111827';
    g.lineWidth = 2;
    // Check diamond top-left (x=220..300, y=60..130), Generate Response top-right (x=580..680, y=70..130)
    g.strokeRect(220, 60, 80, 70);
    g.strokeRect(580, 70, 100, 60);
    // Dead-end oval below Check (x=190..330, y=180..225) with real short 'No' arrow at x=260, y=130..180
    g.strokeRect(190, 180, 140, 45);
    g.beginPath();
    g.moveTo(260, 130);
    g.lineTo(260, 180);
    g.stroke();

    // Dashed container below oval (x=170..640, y=245..345) — NO arrow connects Oval -> Generate Response!
    g.setLineDash([6, 4]);
    g.strokeRect(170, 245, 470, 100);
    g.setLineDash([]);

    // Colliding raw id: 'n4' reused on both Check and Generate Response from separate tiles
    const regions = [
      { id: 'n4', label: 'Check?', role: 'node', rect: { x: 220 / 800, y: 60 / 500, w: 80 / 800, h: 70 / 500 } },
      { id: 'n4', label: 'Generate Response', role: 'node', rect: { x: 580 / 800, y: 70 / 500, w: 100 / 800, h: 60 / 500 } },
      { id: 'n5', label: 'Use general knowledge', role: 'node', rect: { x: 190 / 800, y: 180 / 500, w: 140 / 800, h: 45 / 500 } },
      { id: 'c1', label: 'RAG Pipeline', role: 'container', rect: { x: 170 / 800, y: 245 / 500, w: 470 / 800, h: 100 / 500 } },
    ];

    const out = await enrichWithArrowPass({
      provider: {
        analyzeArrows: async () => ({
          edges: [
            { from_id: 0, to_id: 2, label: 'No', path_points: [[130, 325], [180, 325]], box_2d: [130, 320, 180, 330] },
            // Hallucinated edge attempting to walk down from Oval onto RAG Pipeline dashed border to Generate Response
            { from_id: 2, to_id: 1, label: 'Hallucinated', path_points: [[450, 325], [490, 325], [490, 760], [260, 760]], box_2d: [255, 320, 495, 765] },
          ],
          nodeCorrections: [],
        }),
      },
      imageBuffer: c.toBuffer('image/png'),
      regions,
    });

    const norm = normalizeRegions(out, 1);
    const edges = norm.filter((r) => r.role === 'edge');
    expect(edges).toHaveLength(1);
    expect(edges[0].label).toBe('No');
    const fromNode = norm.find((n) => n.chunkId === edges[0].fromRegionId);
    const toNode = norm.find((n) => n.chunkId === edges[0].toRegionId);
    expect(fromNode.label).toBe('Check?');
    expect(toNode.label).toBe('Use general knowledge');
  });
});
