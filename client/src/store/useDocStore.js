import { create } from 'zustand';
import { buildSourceToSegmentIndex } from '../lib/segmentIndex.js';

const IDLE_STREAM = { status: 'idle', progress: null, notice: null, error: null };

const normalizeLabel = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();

function buildFlowGraph(chunks) {
  const byLabel = new Map();
  chunks.filter(c => c.type === 'image_region').forEach(c => {
    if (c.label) byLabel.set(normalizeLabel(c.label), c.chunkId);
  });

  const downstream = new Map();
  const upstream = new Map();

  chunks.filter(c => c.regionNext?.length).forEach(c => {
    const targets = c.regionNext
      .map(label => byLabel.get(normalizeLabel(label)))
      .filter(Boolean);
    if (targets.length) {
      downstream.set(c.chunkId, targets);
      targets.forEach(t => {
        if (!upstream.has(t)) upstream.set(t, []);
        upstream.get(t).push(c.chunkId);
      });
    }
  });

  return { downstream, upstream };
}

export const useDocStore = create((set, get) => ({
  document: null,
  chunks: [],
  chunkMap: new Map(),
  flowGraph: { downstream: new Map(), upstream: new Map() },
  generation: null,
  segments: [],
  followups: [],
  sourceToSegmentIndex: new Map(),
  isPolling: false,
  // status / progress / notice / error of the running generation (drives the status bar)
  streamState: IDLE_STREAM,

  setDocument: (document) => set({ document }),

  setChunks: (chunks) => {
    const chunkMap = new Map();
    for (const c of chunks) chunkMap.set(c.chunkId, c);
    const flowGraph = buildFlowGraph(chunks);
    set({ chunks, chunkMap, flowGraph });
  },

  setGeneration: (generation) => {
    const segments = generation?.segments || [];
    const followups = generation?.followups || [];
    let streamState = IDLE_STREAM;
    if (generation) {
      if (generation.status === 'done') streamState = { ...IDLE_STREAM, status: 'done' };
      else if (generation.status === 'failed') {
        streamState = {
          ...IDLE_STREAM,
          status: 'failed',
          error: {
            code: generation.errorCode,
            message: generation.errorMessage || 'Generation stopped.',
            retryable: generation.errorRetryable !== false,
            retryAfterSec: generation.retryAfterSec,
          },
        };
      } else {
        streamState = { ...IDLE_STREAM, status: 'streaming' };
      }
    }
    set({ generation, segments, followups, sourceToSegmentIndex: buildSourceToSegmentIndex(segments), streamState });
  },

  /** Upsert by segmentId: stream replays after a reconnect or for a cached run must never duplicate. */
  addSegment: (segment) => {
    const current = get().segments;
    const i = current.findIndex((s) => s.segmentId === segment.segmentId);
    const segments = i >= 0 ? current.map((s, n) => (n === i ? segment : s)) : [...current, segment];
    segments.sort((a, b) => a.order - b.order);
    set({ segments, sourceToSegmentIndex: buildSourceToSegmentIndex(segments) });
  },

  addFollowup: (followup) => {
    if (get().followups.some((f) => f.followupId === followup.followupId)) return;
    set({ followups: [...get().followups, followup] });
  },

  setStreamState: (patch) => set({ streamState: { ...get().streamState, ...patch } }),

  setIsPolling: (isPolling) => set({ isPolling }),

  reset: () =>
    set({
      document: null,
      chunks: [],
      chunkMap: new Map(),
      flowGraph: { downstream: new Map(), upstream: new Map() },
      generation: null,
      segments: [],
      followups: [],
      sourceToSegmentIndex: new Map(),
      isPolling: false,
      streamState: IDLE_STREAM,
    }),
}));
