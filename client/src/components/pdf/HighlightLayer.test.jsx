// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { HighlightLayer } from './HighlightLayer.jsx';
import { SegmentItem } from '../ai/SegmentItem.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';

describe('HighlightLayer & SegmentItem duplicate and straight-diagonal glitch prevention', () => {
  const chunks = [
    {
      chunkId: 'r_2_6',
      page: 2,
      order: 6,
      type: 'image_region',
      regionRole: 'node',
      regionSeq: 7,
      label: 'Monitor the position • Manage risk • Plan exits',
      text: 'Monitor the position • Manage risk • Plan exits: feedback pill',
      bbox: { x: 0.3, y: 0.76, w: 0.32, h: 0.06 },
      rects: [{ x: 0.3, y: 0.76, w: 0.32, h: 0.06 }],
    },
    {
      chunkId: 'r_2_7',
      page: 2,
      order: 7,
      type: 'image_region',
      regionRole: 'stage',
      regionSeq: 7,
      label: 'Monitor the position • Manage risk • Plan exits',
      text: 'Monitor the position • Manage risk • Plan exits: duplicate detection',
      bbox: { x: 0.31, y: 0.76, w: 0.31, h: 0.06 },
      rects: [{ x: 0.31, y: 0.76, w: 0.31, h: 0.06 }],
    },
    {
      chunkId: 'r_2_8',
      page: 2,
      order: 8,
      type: 'image_region',
      regionRole: 'edge',
      regionSeq: 0,
      regionPathType: 'polyline',
      label: 'Monitor the position • Manage risk • Plan exits',
      text: 'Feedback loop arrow',
      bbox: { x: 0.1, y: 0.68, w: 0.72, h: 0.14 },
      rects: [{ x: 0.1, y: 0.68, w: 0.72, h: 0.14 }],
      regionPolygon: [
        { x: 0.81, y: 0.68 },
        { x: 0.81, y: 0.79 },
        { x: 0.62, y: 0.79 },
        { x: 0.3, y: 0.79 },
        { x: 0.11, y: 0.79 },
        { x: 0.11, y: 0.68 },
      ],
    },
    {
      chunkId: 'r_2_9',
      page: 2,
      order: 9,
      type: 'image_region',
      regionRole: 'edge',
      regionSeq: 0,
      regionPathType: 'polyline',
      label: 'Trade executed -> Monitor',
      text: 'Directs flow from Trade executed to Monitor',
      bbox: { x: 0.62, y: 0.68, w: 0.19, h: 0.11 },
      rects: [{ x: 0.62, y: 0.68, w: 0.19, h: 0.11 }],
      // Legacy straight 2-point diagonal shortcut cutting across whitespace
      regionPolygon: [
        { x: 0.81, y: 0.68 },
        { x: 0.62, y: 0.79 },
      ],
    },
  ];

  const segment = {
    segmentId: 's_23',
    order: 23,
    type: 'step',
    depth: 1,
    text: 'Monitor & Manage risks and plan exits.',
    sources: ['r_2_6', 'r_2_7', 'r_2_8', 'r_2_9'],
    confidence: 'high',
  };

  beforeEach(() => {
    useDocStore.getState().reset();
    useViewStore.getState().resetDocumentView();
    useDocStore.getState().setChunks(chunks);
    useDocStore.getState().setGeneration({
      _id: 'g1',
      documentId: 'd1',
      status: 'done',
      segments: [segment],
      followups: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('suppresses straight diagonal duplicate polyline and duplicate pills when U-curve is active', () => {
    useViewStore.setState({
      activeSegmentId: 's_23',
      pointingEnabled: true,
      regionLabelsEnabled: true,
      highlightMode: 'spotlight',
    });

    const { container } = render(<HighlightLayer pageNumber={2} pageWidth={1000} pageHeight={700} />);

    // Only ONE polyline group (the accurate U-curve r_2_8) should be drawn — NOT the 2-pt diagonal r_2_9
    const svgLayer = container.querySelector('.highlight-svg-layer');
    const pathEls = [...svgLayer.querySelectorAll('path')];
    expect(pathEls.length).toBe(2); // outer glow + inner flow stroke for 1 polyline
    expect(pathEls[1].getAttribute('d')).toContain('Q810 553'); // follows the 90-degree bottom-right corner!

    // Only ONE floating pill for "Monitor the position • Manage risk • Plan exits"
    const pills = [...container.querySelectorAll('.region-tag-pill')];
    expect(pills).toHaveLength(1);
    expect(pills[0].textContent).toContain('#7');
  });

  it('slices the U-curve elbow path when hovering the 2-point diagonal edge alone', () => {
    useViewStore.setState({
      hoveredChunkId: 'r_2_9',
      pointingEnabled: true,
      regionLabelsEnabled: false,
      highlightMode: 'box',
    });

    const { container } = render(<HighlightLayer pageNumber={2} pageWidth={1000} pageHeight={700} />);
    const pathEls = [...container.querySelectorAll('.highlight-svg-layer path')];
    // Should trace through corner (810, 553) instead of drawing a straight diagonal line
    expect(pathEls[1].getAttribute('d')).toContain('810 553');
  });

  it('collapses duplicate same-label region source badges in SegmentItem', () => {
    render(<SegmentItem segment={segment} />);
    const badges = screen.getAllByRole('button').filter((el) => el.classList.contains('source-badge'));
    expect(badges).toHaveLength(2); // 1x Monitor the position + 1x Trade executed -> Monitor
  });
});
