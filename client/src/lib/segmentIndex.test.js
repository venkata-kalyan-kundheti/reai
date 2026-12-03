import { describe, it, expect } from 'vitest';
import {
  buildSourceToSegmentIndex,
  findSegmentById,
  getWalkthroughSteps,
  pickBestSegmentId,
  resolveSegmentForChunk,
} from './segmentIndex.js';

const segs = [
  { segmentId: 's_0', type: 'heading', sources: ['c_1_0'] },
  { segmentId: 's_1', type: 'step', sources: ['r_2_0'] },
  { segmentId: 's_2', type: 'step', sources: ['r_2_1', 'c_2_1'] },
  { segmentId: 's_3', type: 'step', sources: ['c_2_2'] },
];

describe('segmentIndex', () => {
  it('maps chunks to the segments citing them', () => {
    expect(buildSourceToSegmentIndex(segs).get('r_2_1')).toEqual(['s_2']);
  });
  it('finds follow-up segments too (ids never collide with the main ones)', () => {
    const followups = [{ answerSegments: [{ segmentId: 'fs_f_ab_0', text: 'x' }] }];
    expect(findSegmentById(segs, followups, 'fs_f_ab_0').text).toBe('x');
    expect(findSegmentById(segs, followups, 's_1').segmentId).toBe('s_1');
    expect(findSegmentById(segs, followups, 'nope')).toBeNull();
  });
  it('walkthrough = steps that cite figure regions, needs at least two', () => {
    expect(getWalkthroughSteps(segs).map((s) => s.segmentId)).toEqual(['s_1', 's_2']);
    expect(getWalkthroughSteps(segs.slice(0, 2))).toEqual([]);
  });
  it('prefers specific body segments and falls back from uncited heading on page 2 to next paragraph', () => {
    const multiSegs = [
      { segmentId: 's_h', type: 'heading', sources: ['c_2_1', 'c_2_2'] },
      { segmentId: 's_p', type: 'paragraph', sources: ['c_2_1'] },
    ];
    const index = buildSourceToSegmentIndex(multiSegs);
    expect(pickBestSegmentId(['s_h', 's_p'], multiSegs)).toBe('s_p');
    const page2Chunks = [
      { chunkId: 'c_2_0', page: 2, type: 'heading' },
      { chunkId: 'c_2_1', page: 2, type: 'paragraph' },
    ];
    expect(resolveSegmentForChunk(page2Chunks[0], page2Chunks, index, multiSegs)).toBe('s_p');
  });
});
