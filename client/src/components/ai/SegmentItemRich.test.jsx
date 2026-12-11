// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SegmentItem } from './SegmentItem.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';

describe('SegmentItem rich rendering and confidence surfacing', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    useDocStore.getState().reset();
    useViewStore.getState().resetDocumentView();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders inline and display KaTeX math, fenced code blocks, and Markdown tables cleanly', () => {
    const seg = {
      segmentId: 's_0',
      order: 0,
      type: 'paragraph',
      depth: 1,
      text: [
        'Scaled dot-product attention computes $Attention(Q, K, V)$:',
        '$$\\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$',
        '```python\nscores = q @ k.T\n```',
        '| Layer | Complexity |\n| --- | --- |\n| Self-Attention | $O(n^2 d)$ |',
      ].join('\n'),
      sources: [],
      confidence: 'high',
    };

    const { container } = render(<SegmentItem segment={seg} />);
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('.segment-code-block')).toBeTruthy();
    expect(container.querySelector('.segment-code-lang').textContent).toBe('python');
    expect(container.querySelector('table.segment-table')).toBeTruthy();
    expect(screen.getByText('Self-Attention')).toBeTruthy();
  });

  it('shows a Verify source badge with reason tooltip for low-confidence segments', () => {
    useDocStore.getState().setChunks([
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'paragraph', text: 'Source chunk', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.05 } },
    ]);
    const seg = {
      segmentId: 's_1',
      order: 1,
      type: 'paragraph',
      depth: 1,
      text: 'Claim needing verification.',
      sources: ['c_1_0'],
      confidence: 'low',
      confidenceReason: 'Contains figure "42" not seen in cited source.',
    };

    render(<SegmentItem segment={seg} />);
    const badge = screen.getByText('Verify source');
    expect(badge).toBeTruthy();
    fireEvent.click(badge);
    expect(useViewStore.getState().pinnedSourceId).toBe('c_1_0');
  });

  it('preserves arrow target visibility in SourceBadge labels instead of colliding with source node names', () => {
    useDocStore.getState().setChunks([
      {
        chunkId: 'r_1_44',
        page: 1,
        type: 'image_region',
        label: 'Data memory address, write data',
        text: 'Data memory address, write data: RAM block',
        bbox: { x: 0.74, y: 0.48, w: 0.08, h: 0.16 },
      },
      {
        chunkId: 'r_1_59',
        page: 1,
        type: 'image_region',
        label: 'EX/MEM -> Data memory address, write data',
        text: 'EX/MEM -> Data memory address, write data: ALU addr bus',
        bbox: { x: 0.71, y: 0.48, w: 0.04, h: 0.02 },
      },
      {
        chunkId: 'r_1_60',
        page: 1,
        type: 'image_region',
        label: 'Data memory address, write data -> MEM/WB',
        text: 'Data memory address, write data -> MEM/WB: Read data bus',
        bbox: { x: 0.82, y: 0.48, w: 0.02, h: 0.02 },
      },
    ]);

    const seg = {
      segmentId: 's_mem',
      order: 2,
      type: 'paragraph',
      depth: 1,
      text: 'MEM stage reads/writes data memory.',
      sources: ['r_1_44', 'r_1_59', 'r_1_60'],
      confidence: 'high',
    };

    render(<SegmentItem segment={seg} />);
    expect(screen.getByText('Data memory address, write')).toBeTruthy();
    expect(screen.getByText('EX/MEM -> Data memory addr')).toBeTruthy();
    expect(screen.getByText('Data memory addr -> MEM/WB')).toBeTruthy();
  });
});
