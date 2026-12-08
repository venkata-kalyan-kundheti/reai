// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AiPanel } from './AiPanel.jsx';
import { UploadPage } from '../../pages/UploadPage.jsx';
import { useDocStore } from '../../store/useDocStore.js';
import { useViewStore } from '../../store/useViewStore.js';
import * as documentsApi from '../../api/documents.js';

describe('AiPanel sticky controls and separated Response vs Queries tabs', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    useDocStore.getState().reset();
    useViewStore.setState({
      level: 'medium',
      goal: 'understanding',
      activeAiTab: 'response',
      activeSegmentId: null,
      hoveredSegmentId: null,
      hoveredChunkId: null,
      pinnedSourceId: null,
      walkthrough: { playing: false, steps: [], index: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('pins Level & Goal and Tour trigger inside the unified topbar outside scroll, and opens Level & Goal popover cleanly', () => {
    useDocStore.getState().setDocument({ _id: 'd1', kind: 'pdf', originalName: 'paper.pdf' });
    useDocStore.getState().setGeneration({
      _id: 'g1',
      documentId: 'd1',
      status: 'done',
      segments: [
        { segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Generated PDF summary', sources: [] },
        { segmentId: 's_1', order: 1, type: 'step', depth: 1, text: 'Step 1', sources: ['r_1_0'] },
        { segmentId: 's_2', order: 2, type: 'step', depth: 1, text: 'Step 2', sources: ['r_1_1'] },
      ],
      followups: [],
    });

    const onRegenerate = vi.fn();
    const { container } = render(
      <AiPanel
        onRegenerate={onRegenerate}
        onAsk={vi.fn()}
        onSimplify={vi.fn()}
        onResume={vi.fn()}
      />
    );

    const topbar = container.querySelector('.ai-pane-topbar');
    const scrollArea = container.querySelector('.ai-panel-scroll');
    expect(topbar).toBeTruthy();
    expect(scrollArea).toBeTruthy();

    // Level & Goal trigger and compact walkthrough tour button stay docked in the topbar, never inside scroll
    const lgTrigger = screen.getByRole('button', { name: /Explanation Level and Goal: Medium, Understanding/i });
    expect(topbar.contains(lgTrigger)).toBe(true);
    expect(scrollArea.querySelector('.chat-controls-bar')).toBeNull();
    expect(topbar.textContent).toContain('Tour · 2');

    // All three tabs (AI Response, Queries, I didn't get this) are available from the topbar and main response is visible
    expect(screen.getByRole('tab', { name: /AI Response/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Queries/i })).toBeTruthy();
    const simplifyTab = screen.getByRole('tab', { name: /I didn't get this/i });
    expect(simplifyTab).toBeTruthy();
    expect(screen.getByText('Generated PDF summary')).toBeTruthy();

    // Clicking the "I didn't get this" tab opens its tabpanel directly
    fireEvent.click(simplifyTab);
    expect(useViewStore.getState().activeAiTab).toBe('simplify');
    expect(container.querySelector('#ai-tabpanel-simplify').hidden).toBe(false);
    expect(container.querySelector('#ai-tabpanel-response').hidden).toBe(true);
    expect(screen.getByText('No simpler explanations yet')).toBeTruthy();

    // Switch back to AI Response
    fireEvent.click(screen.getByRole('tab', { name: /AI Response/i }));
    expect(useViewStore.getState().activeAiTab).toBe('response');

    // Open Level & Goal popover from anywhere and switch options
    fireEvent.click(lgTrigger);
    expect(screen.getByRole('dialog', { name: 'Explanation Level and Goal' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Beginner' }));
    expect(onRegenerate).toHaveBeenCalledWith({ level: 'beginner', goal: 'understanding' });

    // Close popover with Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Explanation Level and Goal' })).toBeNull();
  });

  it('separates AI Response, Queries, and I didn\'t get this tabs without mixing them (works for image & PDF)', () => {
    useDocStore.getState().setDocument({ _id: 'img1', kind: 'image', originalName: 'diagram.png' });
    useDocStore.getState().setGeneration({
      _id: 'g_img',
      documentId: 'img1',
      status: 'done',
      segments: [
        { segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Main diagram explanation', sources: [] },
      ],
      followups: [
        {
          followupId: 'f_q1',
          kind: 'ask',
          question: 'How does the ALU connect?',
          answerSegments: [
            { segmentId: 'fs_f_q1_0', order: 0, type: 'paragraph', depth: 1, text: 'The ALU connects via bus B.', sources: [] },
          ],
        },
        {
          followupId: 'f_s1',
          kind: 'simplify',
          anchorSegmentId: 's_0',
          question: 'Simpler: "Main diagram explanation"',
          answerSegments: [
            { segmentId: 'fs_f_s1_0', order: 0, type: 'paragraph', depth: 1, text: 'Simple analogy for the diagram.', sources: [] },
          ],
        },
      ],
    });
    useViewStore.getState().setActiveAiTab('queries');

    const { container } = render(
      <AiPanel
        onRegenerate={vi.fn()}
        onAsk={vi.fn()}
        onSimplify={vi.fn()}
        onResume={vi.fn()}
      />
    );

    const responseTab = screen.getByRole('tab', { name: /AI Response/i });
    const queriesTab = screen.getByRole('tab', { name: /Queries/i });
    const simplifyTab = screen.getByRole('tab', { name: /I didn't get this/i });
    expect(responseTab.getAttribute('aria-selected')).toBe('false');
    expect(queriesTab.getAttribute('aria-selected')).toBe('true');
    expect(simplifyTab.getAttribute('aria-selected')).toBe('false');

    // Image-specific composer placeholder
    expect(screen.getByPlaceholderText('Ask a question about this image…')).toBeTruthy();

    // Queries panel shows only ask followups while AI Response and I didn't get this are hidden (no mixing!)
    const responsePanel = container.querySelector('#ai-tabpanel-response');
    const queriesPanel = container.querySelector('#ai-tabpanel-queries');
    const simplifyPanel = container.querySelector('#ai-tabpanel-simplify');
    expect(responsePanel.hidden).toBe(true);
    expect(queriesPanel.hidden).toBe(false);
    expect(simplifyPanel.hidden).toBe(true);
    expect(queriesPanel.textContent).toContain('How does the ALU connect?');
    expect(queriesPanel.textContent).toContain('The ALU connects via bus B.');
    expect(queriesPanel.textContent).not.toContain('Main diagram explanation');
    expect(queriesPanel.textContent).not.toContain('Simple analogy for the diagram.');
    expect(responsePanel.textContent).not.toContain('How does the ALU connect?');

    // Switch to "I didn't get this" tab and verify only simplify followups show there
    fireEvent.click(simplifyTab);
    expect(useViewStore.getState().activeAiTab).toBe('simplify');
    expect(simplifyPanel.hidden).toBe(false);
    expect(queriesPanel.hidden).toBe(true);
    expect(simplifyPanel.textContent).toContain('Simple analogy for the diagram.');
    expect(simplifyPanel.textContent).not.toContain('How does the ALU connect?');

    // Toggle back to AI Response tab
    fireEvent.click(responseTab);
    expect(useViewStore.getState().activeAiTab).toBe('response');
    expect(responsePanel.hidden).toBe(false);
    expect(queriesPanel.hidden).toBe(true);
    expect(simplifyPanel.hidden).toBe(true);
  });

  it('shows pending query state in Queries and pending simplify state in I didn\'t get this with jump back to AI Response', () => {
    useDocStore.getState().setDocument({ _id: 'pdf1', kind: 'pdf', originalName: 'guide.pdf' });
    useDocStore.getState().setGeneration({
      _id: 'g_pdf',
      documentId: 'pdf1',
      status: 'done',
      segments: [
        { segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Pipeline hazard details.', sources: [] },
      ],
      followups: [
        {
          followupId: 'f_simp',
          kind: 'simplify',
          anchorSegmentId: 's_0',
          level: 'medium',
          goal: 'understanding',
          question: 'Simpler: "Pipeline hazard details."',
          answerSegments: [
            { segmentId: 'fs_f_simp_0', order: 0, type: 'paragraph', depth: 1, text: 'Like waiting for a dryer to finish.', sources: [] },
          ],
        },
      ],
    });
    useViewStore.getState().setActiveAiTab('queries');

    const { rerender } = render(
      <AiPanel
        onRegenerate={vi.fn()}
        onAsk={vi.fn()}
        onSimplify={vi.fn()}
        onResume={vi.fn()}
        pendingQuery={{ kind: 'ask', question: 'What happens on branch mispredict?' }}
        isAsking={true}
      />
    );

    expect(screen.getByPlaceholderText('Ask a question about this document…')).toBeTruthy();
    expect(screen.getByText('What happens on branch mispredict?')).toBeTruthy();
    expect(screen.getByText(/Searching this document & writing answer/i)).toBeTruthy();

    // Switch to "I didn't get this" tab with a pending simplify item
    useViewStore.getState().setActiveAiTab('simplify');
    rerender(
      <AiPanel
        onRegenerate={vi.fn()}
        onAsk={vi.fn()}
        onSimplify={vi.fn()}
        onResume={vi.fn()}
        pendingQuery={{ kind: 'simplify', question: 'Simpler: "Pipeline hazard details."' }}
        isAsking={true}
      />
    );

    expect(screen.getAllByText('Simplified explanation')).toHaveLength(2);
    expect(screen.getByText(/Writing a simpler explanation/i)).toBeTruthy();

    // Clicking the jump link sets activeSegmentId and switches tab back to AI Response
    fireEvent.click(screen.getByRole('button', { name: /View original point in AI Response/i }));
    expect(useViewStore.getState().activeSegmentId).toBe('s_0');
    expect(useViewStore.getState().activeAiTab).toBe('response');
  });

  it('allows selecting Level and Goal on UploadPage before and during upload', async () => {
    vi.spyOn(documentsApi, 'uploadDocument').mockReturnValue(new Promise(() => {}));

    const { container } = render(
      <MemoryRouter>
        <UploadPage />
      </MemoryRouter>
    );

    const beginnerBtn = screen.getByRole('button', { name: 'Beginner' });
    const examBtn = screen.getByRole('button', { name: 'Exam' });
    fireEvent.click(beginnerBtn);
    fireEvent.click(examBtn);

    expect(useViewStore.getState().level).toBe('beginner');
    expect(useViewStore.getState().goal).toBe('exam');

    // Start an upload (stays pending)
    const fileInput = container.querySelector('input[type="file"]');
    const file = new File(['dummy'], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText('Uploading document...')).toBeTruthy();

    // User can STILL change Level and Goal while uploading!
    const experiencedBtn = screen.getByRole('button', { name: 'Experienced' });
    expect(experiencedBtn.disabled).toBe(false);
    fireEvent.click(experiencedBtn);
    expect(useViewStore.getState().level).toBe('experienced');
    expect(screen.getByText(/Preparing Experienced · Exam explanation/i)).toBeTruthy();
  });
});
