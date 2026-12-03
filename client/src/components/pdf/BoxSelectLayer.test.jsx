// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { BoxSelectLayer } from './BoxSelectLayer.jsx';
import { AskBar } from '../ai/AskBar.jsx';
import { useViewStore } from '../../store/useViewStore.js';

describe('BoxSelectLayer and AskBar box query flow', () => {
  beforeEach(() => {
    useViewStore.setState({ isDrawingBox: true, selectionBox: null });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('completes box drag even when mouseup occurs outside the page element and normalizes coordinates', () => {
    const onBoxDrawn = vi.fn();
    const { container } = render(
      <BoxSelectLayer pageNumber={1} pageWidth={400} pageHeight={200} onBoxDrawn={onBoxDrawn} />
    );

    const layer = container.querySelector('.box-select-layer');
    layer.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 200 });

    fireEvent.mouseDown(layer, { button: 0, clientX: 140, clientY: 70 }); // x=40 (0.1), y=20 (0.1)
    fireEvent.mouseMove(window, { clientX: 340, clientY: 170 }); // x=240 (0.6), y=120 (0.6)
    fireEvent.mouseUp(window); // outside container

    expect(onBoxDrawn).toHaveBeenCalledTimes(1);
    const box = onBoxDrawn.mock.calls[0][0];
    expect(box.page).toBe(1);
    expect(box.rect.x).toBeCloseTo(0.1);
    expect(box.rect.y).toBeCloseTo(0.1);
    expect(box.rect.w).toBeCloseTo(0.5);
    expect(box.rect.h).toBeCloseTo(0.5);
  });

  it('shows box target pill, pre-fills hint when empty, preserves custom user text, and submits context', () => {
    const onAsk = vi.fn();
    const boxCtx = {
      selectionRect: { page: 2, rect: { x: 0.2, y: 0.3, w: 0.3, h: 0.2 } },
      questionHint: 'Explain the selected region on page 2',
    };

    const { rerender } = render(
      <AskBar onAsk={onAsk} context={boxCtx} onClearContext={vi.fn()} isLoading={false} />
    );

    expect(screen.getByText('Targeting: Selected box (page 2)')).toBeTruthy();
    const input = screen.getByRole('textbox');
    expect(input.value).toBe('Explain the selected region on page 2');

    // User replaces hint with a custom question, then draws a refined box -> custom question is preserved
    fireEvent.change(input, { target: { value: 'What happens in this step?' } });
    const refinedCtx = {
      selectionRect: { page: 2, rect: { x: 0.25, y: 0.35, w: 0.2, h: 0.15 } },
      questionHint: 'Explain the selected region on page 2',
    };
    rerender(<AskBar onAsk={onAsk} context={refinedCtx} onClearContext={vi.fn()} isLoading={false} />);
    expect(input.value).toBe('What happens in this step?');

    fireEvent.submit(input.closest('form'));
    expect(onAsk).toHaveBeenCalledWith('What happens in this step?', refinedCtx);
  });
});
