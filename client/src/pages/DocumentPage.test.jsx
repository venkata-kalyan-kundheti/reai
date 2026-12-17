// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { DocumentPage } from './DocumentPage.jsx';
import * as documentsApi from '../api/documents.js';
import { getApiBase } from '../api/http.js';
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

  it('opens the "I didn\'t get this" tab on the chat pane when clicking "I didn\'t get this" on a segment', async () => {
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
          { segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Complex RAG retrieval step.', sources: [] },
        ],
        followups: [],
      },
      documentFollowups: [],
    });
    const simplifySpy = vi.spyOn(generationsApi, 'simplifySegment').mockResolvedValue({
      followup: {
        followupId: 'f_s1',
        kind: 'simplify',
        anchorSegmentId: 's_0',
        question: 'Simpler: "Complex RAG retrieval step."',
        answerSegments: [
          { segmentId: 'fs_f_s1_0', order: 0, type: 'paragraph', depth: 1, text: 'Like looking up an index before answering.', sources: [] },
        ],
      },
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/doc/doc1']}>
        <Routes>
          <Route path="/doc/:id" element={<DocumentPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Complex RAG retrieval step.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^I didn't get this$/i }));

    expect(simplifySpy).toHaveBeenCalledWith({ generationId: 'gen1', segmentId: 's_0' });
    expect(useViewStore.getState().activeAiTab).toBe('simplify');
    expect(await screen.findByText('Like looking up an index before answering.')).toBeTruthy();
    expect(container.querySelector('#ai-tabpanel-simplify').hidden).toBe(false);
    expect(container.querySelector('#ai-tabpanel-queries').hidden).toBe(true);
    expect(container.querySelector('#ai-tabpanel-response').hidden).toBe(true);
  });

  it('shows error view with Back to Upload when document fails to load and resets view state on unmount', async () => {
    useViewStore.setState({ activeSegmentId: 's_stale', pinnedSourceId: 'c_1_0', activePage: 4 });
    vi.spyOn(documentsApi, 'fetchDocument').mockRejectedValue(new Error('Document not found'));
    vi.spyOn(documentsApi, 'fetchChunks').mockResolvedValue({ chunks: [] });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/doc/missing']}>
        <Routes>
          <Route path="/doc/:id" element={<DocumentPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Document not found')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to Upload' })).toBeTruthy();

    unmount();
    expect(useViewStore.getState().activeSegmentId).toBeNull();
    expect(useViewStore.getState().pinnedSourceId).toBeNull();
    expect(useViewStore.getState().activePage).toBe(1);
  });

  it('retries transient network errors in fetchDocumentFile without retrying permanent 4xx errors', async () => {
    const okRes = { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) };
    global.fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okRes);

    const res = await documentsApi.fetchDocumentFile('doc1', { retries: 2, retryDelayMs: 5 });
    expect(res).toBe(okRes);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: { message: 'Document missing' } }),
    });
    await expect(documentsApi.fetchDocumentFile('missing', { retries: 2, retryDelayMs: 5 })).rejects.toThrow(
      'Document missing'
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('derives API base URL from the active LAN/localhost browser hostname', () => {
    expect(getApiBase()).toBe('http://localhost:4000');
    vi.stubGlobal('location', { protocol: 'http:', hostname: '10.130.245.156' });
    try {
      expect(getApiBase()).toBe('http://10.130.245.156:4000');
      expect(documentsApi.getDocumentPdfUrl('doc1')).toBe('http://10.130.245.156:4000/api/documents/doc1/file');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

