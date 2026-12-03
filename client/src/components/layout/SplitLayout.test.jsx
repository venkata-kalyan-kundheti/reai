// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SplitLayout } from './SplitLayout.jsx';
import { PaneHeader } from './PaneHeader.jsx';
import { useViewStore } from '../../store/useViewStore.js';

function Harness() {
  const { leftPane, collapsedPane, setCollapsedPane } = useViewStore();
  const pdfSide = leftPane === 'pdf' ? 'left' : 'right';
  const aiSide = leftPane === 'pdf' ? 'right' : 'left';

  return (
    <SplitLayout
      pdfPanel={
        <div>
          <PaneHeader
            title="Doc"
            onCollapse={() => setCollapsedPane(pdfSide)}
            onRestoreSplit={() => setCollapsedPane(null)}
            isSplitCollapsed={collapsedPane !== null}
          />
          <div>PDF Content</div>
        </div>
      }
      aiPanel={
        <div>
          <PaneHeader
            title="AI"
            onCollapse={() => setCollapsedPane(aiSide)}
            onRestoreSplit={() => setCollapsedPane(null)}
            isSplitCollapsed={collapsedPane !== null}
          />
          <div>AI Content</div>
        </div>
      }
    />
  );
}

describe('SplitLayout collapse and restore', () => {
  beforeEach(() => {
    useViewStore.setState({ leftPane: 'pdf', collapsedPane: null });
  });

  afterEach(() => {
    cleanup();
  });

  it('restores split-screen when clicking either the EdgeTab or the remaining PaneHeader Split Screen button', () => {
    render(<Harness />);

    expect(screen.getByText('PDF Content')).toBeTruthy();
    expect(screen.getByText('AI Content')).toBeTruthy();

    // Collapse the right (AI) pane via its X button
    const hideButtons = screen.getAllByRole('button', { name: 'Hide this pane' });
    fireEvent.click(hideButtons[1]);

    expect(useViewStore.getState().collapsedPane).toBe('right');
    expect(screen.getByText('PDF Content')).toBeTruthy();
    expect(screen.queryByText('AI Content')).toBeNull();

    // Remaining header shows Split Screen restore button, and EdgeTab is also available
    const restoreBtn = screen.getByRole('button', { name: 'Restore split screen' });
    fireEvent.click(restoreBtn);

    expect(useViewStore.getState().collapsedPane).toBeNull();
    expect(screen.getByText('PDF Content')).toBeTruthy();
    expect(screen.getByText('AI Content')).toBeTruthy();

    // Collapse the left (PDF) pane after swapping sides
    useViewStore.getState().swapSides();
    const swappedHideButtons = screen.getAllByRole('button', { name: 'Hide this pane' });
    fireEvent.click(swappedHideButtons[0]); // AI is now on left
    expect(useViewStore.getState().collapsedPane).toBe('left');
    expect(screen.queryByText('AI Content')).toBeNull();

    // Reopen via EdgeTab
    fireEvent.click(screen.getByRole('button', { name: /Open AI Explanation/i }));
    expect(useViewStore.getState().collapsedPane).toBeNull();
    expect(screen.getByText('AI Content')).toBeTruthy();
    expect(screen.getByText('PDF Content')).toBeTruthy();
  });
});
