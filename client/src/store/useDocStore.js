import { create } from 'zustand';
import { buildSourceToSegmentIndex } from '../lib/segmentIndex.js';

const IDLE_STREAM = { status: 'idle', progress: null, notice: null, error: null };

function mergeFollowups(...lists) {
  const seen = new Set();
  const merged = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.followupId || seen.has(item.followupId)) continue;
      seen.add(item.followupId);
      merged.push(item);
    }
  }
  merged.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  return merged;
}

const normalizeLabel = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const rectCentre = (r) => (r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : { x: 0.5, y: 0.5 });

function buildFlowGraph(chunks) {
  const regionChunks = chunks.filter((c) => c.type === 'image_region');
  const byId = new Map();
  const byLabel = new Map();
  regionChunks.forEach((c) => {
    byId.set(c.chunkId, c);
    if (c.label) {
      const k = normalizeLabel(c.label);
      if (!byLabel.has(k)) byLabel.set(k, []);
      byLabel.get(k).push(c);
    }
  });

  const downstream = new Map();
  const upstream = new Map();
  const incidentEdges = new Map();
  const edgeEndpoints = new Map();

  const addLink = (fromId, toId) => {
    if (!fromId || !toId || fromId === toId) return;
    if (!downstream.has(fromId)) downstream.set(fromId, []);
    if (!downstream.get(fromId).includes(toId)) downstream.get(fromId).push(toId);
    if (!upstream.has(toId)) upstream.set(toId, []);
    if (!upstream.get(toId).includes(fromId)) upstream.get(toId).push(fromId);
  };

  const addIncident = (nodeId, edgeId) => {
    if (!nodeId || !edgeId) return;
    if (!incidentEdges.has(nodeId)) incidentEdges.set(nodeId, []);
    if (!incidentEdges.get(nodeId).includes(edgeId)) incidentEdges.get(nodeId).push(edgeId);
  };

  regionChunks.forEach((c) => {
    const isEdge = ['edge', 'bus', 'control_signal'].includes(c.regionRole) || c.regionPathType === 'polyline';
    if (isEdge && (c.regionFromId || c.regionToId)) {
      const fromId = byId.has(c.regionFromId) ? c.regionFromId : null;
      const toId = byId.has(c.regionToId) ? c.regionToId : null;
      edgeEndpoints.set(c.chunkId, { fromId, toId });
      if (fromId) addIncident(fromId, c.chunkId);
      if (toId) addIncident(toId, c.chunkId);
      if (fromId && toId) addLink(fromId, toId);
    }

    let targets = [];
    if (c.regionNextIds?.length) {
      targets = c.regionNextIds.filter((id) => byId.has(id) && id !== c.chunkId);
    } else if (c.regionNext?.length) {
      const sc = rectCentre(c.bbox);
      targets = c.regionNext
        .map((label) => {
          const candidates = byLabel.get(normalizeLabel(label)) || [];
          if (!candidates.length) return null;
          if (candidates.length === 1) return candidates[0].chunkId;
          let best = null;
          let bestDist = Infinity;
          for (const cand of candidates) {
            if (cand.chunkId === c.chunkId) continue;
            const tc = rectCentre(cand.bbox);
            const d = Math.hypot(tc.x - sc.x, tc.y - sc.y);
            if (d < bestDist) { bestDist = d; best = cand.chunkId; }
          }
          return best;
        })
        .filter(Boolean);
    }
    if (!isEdge) targets.forEach((t) => addLink(c.chunkId, t));
  });

  return { downstream, upstream, incidentEdges, edgeEndpoints };
}

export const useDocStore = create((set, get) => ({
  document: null,
  chunks: [],
  chunkMap: new Map(),
  flowGraph: { downstream: new Map(), upstream: new Map(), incidentEdges: new Map(), edgeEndpoints: new Map() },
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

  setGeneration: (generation, documentFollowups) => {
    const segments = generation?.segments || [];
    const prevDocId = get().generation?.documentId || get().document?._id;
    const nextDocId = generation?.documentId;
    const sameDoc = Boolean(prevDocId && nextDocId && String(prevDocId) === String(nextDocId));
    const followups = mergeFollowups(
      documentFollowups,
      sameDoc ? get().followups : [],
      generation?.followups || []
    );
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
      flowGraph: { downstream: new Map(), upstream: new Map(), incidentEdges: new Map(), edgeEndpoints: new Map() },
      generation: null,
      segments: [],
      followups: [],
      sourceToSegmentIndex: new Map(),
      isPolling: false,
      streamState: IDLE_STREAM,
    }),
}));
