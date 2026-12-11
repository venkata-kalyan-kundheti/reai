// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Toolbar } from '../layout/Toolbar.jsx';
import { DocumentNavigator } from './DocumentNavigator.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';

describe('Document navigation (page jump, outline drawer, and chunk search)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    useDocStore.getState().reset();
    useViewStore.getState().resetDocumentView();
    useDocStore.getState().setDocument({ _id: 'd1', kind: 'pdf', pageCount: 5, originalName: 'paper.pdf' });
    useDocStore.getState().setChunks([
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'heading', text: '1. Introduction', bbox: { x: 0.1, y: 0.1, w: 0.4, h: 0.04 } },
      { chunkId: 'c_2_0', page: 2, order: 1, type: 'paragraph', text: 'Transformer attention reduces sequential computation.', bbox: { x: 0.1, y: 0.2, w: 0.6, h: 0.05 } },
      { chunkId: 'c_3_0', page: 3, order: 2, type: 'table', text: '| Model | BLEU |\n| --- | --- |\n| Base | 27.3 |', bbox: { x: 0.1, y: 0.3, w: 0.7, h: 0.15 } },
    ]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('jumps pages via Toolbar page-jump input and toggles Outline + Search', () => {
    render(
      <>
        <Toolbar />
        <DocumentNavigator />
      </>
    );

    const pageInput = screen.getByLabelText('Jump to page number');
    fireEvent.change(pageInput, { target: { value: '4' } });
    fireEvent.submit(pageInput.closest('form'));
    expect(useViewStore.getState().activePage).toBe(4);

    // Open Outline and click heading
    fireEvent.click(screen.getByRole('button', { name: /Outline/i }));
    expect(screen.getByText('Document Outline')).toBeTruthy();
    fireEvent.click(screen.getByText('1. Introduction'));
    expect(useViewStore.getState().pinnedSourceId).toBe('c_1_0');
    expect(useViewStore.getState().activePage).toBe(1);

    // Open Find and search for BLEU
    fireEvent.click(screen.getByRole('button', { name: /Find/i }));
    const searchInput = screen.getByPlaceholderText(/Search text, labels, tables/i);
    fireEvent.change(searchInput, { target: { value: 'BLEU' } });
    expect(screen.getByText('1 / 1')).toBeTruthy();
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(useViewStore.getState().pinnedSourceId).toBe('c_3_0');
    expect(useViewStore.getState().activePage).toBe(3);
  });
});
