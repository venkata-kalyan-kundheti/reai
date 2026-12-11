// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ChunkHitLayer } from '../components/pdf/ChunkHitLayer.jsx';
import { useScrollSync } from './useScrollSync.js';
import { useDocStore } from '../store/useDocStore.js';
import { useViewStore } from '../store/useViewStore.js';

function ScrollHarness({ onReady }) {
  const api = useScrollSync();
  React.useEffect(() => {
    onReady(api);
  }, [api, onReady]);
  return null;
}

describe('ChunkHitLayer SVG IDs and useScrollSync image-region centering', () => {
  const chunks = [
    {
      chunkId: 'c_1_0',
      page: 1,
      order: 0,
      type: 'paragraph',
      text: 'Intro text',
      bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.05 },
    },
    {
      chunkId: 'r_1_1',
      page: 1,
      order: 1.002,
      type: 'image_region',
      regionRole: 'stage',
      regionPathType: 'polygon',
      label: 'Analyze market',
      text: 'Analyze market: step 2',
      bbox: { x: 0.22, y: 0.7, w: 0.12, h: 0.11 },
      regionPolygon: [
        { x: 0.22, y: 0.7 },
        { x: 0.34, y: 0.7 },
        { x: 0.34, y: 0.81 },
        { x: 0.22, y: 0.81 },
      ],
    },
    {
      chunkId: 'r_1_8',
      page: 1,
      order: 1.008,
      type: 'image_region',
      regionRole: 'edge',
      regionPathType: 'polyline',
      label: 'Identify -> Analyze',
      text: 'Arrow between step 1 and step 2',
      bbox: { x: 0.19, y: 0.74, w: 0.03, h: 0.02 },
      regionPolygon: [
        { x: 0.19, y: 0.75 },
        { x: 0.22, y: 0.75 },
      ],
    },
  ];

  beforeEach(() => {
    useDocStore.getState().reset();
    useViewStore.getState().resetDocumentView();
    useDocStore.getState().setChunks(chunks);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('assigns chunk-<id> to SVG polygon and path hit areas and falls back to centering them when container size is 0', () => {
    const pageScrollIntoView = vi.fn();
    const polyScrollIntoView = vi.fn();
    const pathScrollIntoView = vi.fn();

    let api;
    const { container } = render(
      <div className="pdf-scroll-area">
        <div id="pdf-page-1">
          <ChunkHitLayer pageNumber={1} pageWidth={800} pageHeight={1000} />
        </div>
        <ScrollHarness onReady={(a) => { api = a; }} />
      </div>
    );

    const pageEl = container.querySelector('#pdf-page-1');
    const polyEl = container.querySelector('#chunk-r_1_1');
    const pathEl = container.querySelector('#chunk-r_1_8');
    expect(polyEl?.tagName.toLowerCase()).toBe('polygon');
    expect(pathEl?.tagName.toLowerCase()).toBe('path');

    pageEl.scrollIntoView = pageScrollIntoView;
    polyEl.scrollIntoView = polyScrollIntoView;
    pathEl.scrollIntoView = pathScrollIntoView;

    api.scrollToChunk('r_1_1');
    expect(polyScrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    expect(pageScrollIntoView).not.toHaveBeenCalled();

    api.scrollToChunk('r_1_8');
    expect(pathScrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    expect(pageScrollIntoView).not.toHaveBeenCalled();
  });

  it('centers .pdf-scroll-area vertically on the image region bbox rather than page start', () => {
    let api;
    const { container } = render(
      <div className="pdf-scroll-area">
        <div id="pdf-page-1">
          <ChunkHitLayer pageNumber={1} pageWidth={800} pageHeight={1000} />
        </div>
        <ScrollHarness onReady={(a) => { api = a; }} />
      </div>
    );

    const scroller = container.querySelector('.pdf-scroll-area');
    const pageEl = container.querySelector('#pdf-page-1');
    const scrollToMock = vi.fn();
    scroller.scrollTo = scrollToMock;
    Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(scroller, 'scrollWidth', { value: 800, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 0, configurable: true });
    Object.defineProperty(scroller, 'scrollLeft', { value: 0, configurable: true });

    scroller.getBoundingClientRect = () => ({ top: 0, left: 0, width: 800, height: 500, right: 800, bottom: 500 });
    pageEl.getBoundingClientRect = () => ({ top: 20, left: 0, width: 800, height: 1000, right: 800, bottom: 1020 });

    api.scrollToChunk('r_1_1');

    // Center Y = 20 + (0.70 + 0.11 / 2) * 1000 = 775; targetTop = 775 - 500 / 2 = 525
    expect(scrollToMock).toHaveBeenCalledWith({ top: 525, left: 0, behavior: 'smooth' });
  });
});
