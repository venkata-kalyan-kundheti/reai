import { describe, it, expect, beforeEach } from 'vitest';
import { useDocStore } from './useDocStore.js';

describe('useDocStore followup preservation across Level/Goal switches', () => {
  beforeEach(() => {
    useDocStore.getState().reset();
  });

  it('preserves followups across Level/Goal generation switches for the same document and deduplicates by followupId', () => {
    useDocStore.getState().setDocument({ _id: 'doc1', kind: 'image', originalName: 'arch.png' });

    useDocStore.getState().setGeneration({
      _id: 'gen1',
      documentId: 'doc1',
      level: 'medium',
      goal: 'understanding',
      status: 'done',
      segments: [{ segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Medium overview', sources: ['r_1_0'] }],
      followups: [
        {
          followupId: 'f_1',
          kind: 'ask',
          question: 'What does box A do?',
          answerSegments: [{ segmentId: 'fs_f_1_0', order: 0, type: 'paragraph', depth: 1, text: 'Box A routes traffic.', sources: ['r_1_0'] }],
          createdAt: '2026-01-01T00:00:01Z',
        },
      ],
    });

    expect(useDocStore.getState().followups).toHaveLength(1);

    // Switch Level to beginner -> returns a different generation for the same doc
    useDocStore.getState().setGeneration(
      {
        _id: 'gen2',
        documentId: 'doc1',
        level: 'beginner',
        goal: 'exam',
        status: 'done',
        segments: [{ segmentId: 's_0', order: 0, type: 'paragraph', depth: 1, text: 'Beginner overview', sources: ['r_1_0'] }],
        followups: [],
      },
      [
        {
          followupId: 'f_1',
          kind: 'ask',
          question: 'What does box A do?',
          answerSegments: [{ segmentId: 'fs_f_1_0', order: 0, type: 'paragraph', depth: 1, text: 'Box A routes traffic.', sources: ['r_1_0'] }],
          createdAt: '2026-01-01T00:00:01Z',
        },
        {
          followupId: 'f_2',
          kind: 'simplify',
          question: 'Simpler: "..."',
          answerSegments: [{ segmentId: 'fs_f_2_0', order: 0, type: 'paragraph', depth: 1, text: 'Like a traffic cop.', sources: ['r_1_0'] }],
          createdAt: '2026-01-01T00:00:02Z',
        },
      ]
    );

    const state = useDocStore.getState();
    expect(state.segments[0].text).toBe('Beginner overview');
    expect(state.followups.map((f) => f.followupId)).toEqual(['f_1', 'f_2']);
  });

  it('replaces followups cleanly when loading a different document', () => {
    useDocStore.getState().setGeneration({
      _id: 'gen1',
      documentId: 'doc1',
      status: 'done',
      segments: [],
      followups: [{ followupId: 'f_doc1', kind: 'ask', question: 'Q1', answerSegments: [] }],
    });

    useDocStore.getState().setGeneration({
      _id: 'gen_other',
      documentId: 'doc2',
      status: 'done',
      segments: [],
      followups: [],
    });

    expect(useDocStore.getState().followups).toEqual([]);
  });
});
