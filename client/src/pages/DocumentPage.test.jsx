// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { DocumentPage } from './DocumentPage.jsx';
import * as documentsApi from '../api/documents.js';
import * as generationsApi from '../api/generations.js';
import { useDocStore } from '../store/useDocStore.js';
import { useViewStore } from '../store/useViewStore.js';

describe('DocumentPage hook stability across loading -> ready transition', () => {
  beforeEach(() => {
    global.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['img'], { type: 'image/png' }),
    });
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    useDocStore.getState().reset();
    useViewStore.setState({
      level: 'medium',
      goal: 'understanding',
      leftPane: 'pdf',
      collapsedPane: null,
      activeAiTab: 'response',
      isDrawingBox: false,
      selectionBox: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('transitions from loading spinner to split-screen image + AI explanation without hook-order errors', async () => {
    vi.spyOn(documentsApi, 'fetchDocument').mockResolvedValue({
      document: {
        _id: 'doc1',
        kind: 'image',
        originalName: 'rag.png',
        status: 'ready',
        pageCount: 1,
        pages: [{ number: 1, width: 800, height: 600 }],
        visionStatus: 'done',
        regionCount: 0,
      },
    });
    vi.spyOn(documentsApi, 'fetchChunks').mockResolvedValue({ chunks: [] });
    vi.spyOn(generationsApi, 'createGeneration').mockResolvedValue({
      generation: {
        _id: 'gen1',
        documentId: 'doc1',
        level: 'medium',
        goal: 'understanding',
        status: 'done',
        segments: [
          { segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'RAG diagram overview.', sources: [] },
        ],
        followups: [],
      },
      documentFollowups: [],
    });

    render(
      <MemoryRouter initialEntries={['/doc/doc1']}>
        <Routes>
          <Route path="/doc/:id" element={<DocumentPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText(/Loading document/i)).toBeTruthy();
    expect(await screen.findByText('RAG diagram overview.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Split Screen/i })).toBeTruthy();
    expect(screen.getByText('rag.png')).toBeTruthy();
  });
});

