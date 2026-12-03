export function buildSourceToSegmentIndex(segments = []) {
  const index = new Map(); // chunkId -> Array of segmentId
  for (const seg of segments) {
    if (Array.isArray(seg.sources)) {
      for (const sId of seg.sources) {
        if (!index.has(sId)) index.set(sId, []);
        index.get(sId).push(seg.segmentId);
      }
    }
  }
  return index;
}

/** Pick the most specific citing segmentId (prefer body segment with fewest citations over generic headings). */
export function pickBestSegmentId(segmentIds = [], segments = []) {
  if (!segmentIds.length) return null;
  if (segmentIds.length === 1 || !segments.length) return segmentIds[0];
  const byId = new Map(segments.map((s) => [s.segmentId, s]));
  let bestId = segmentIds[0];
  let bestScore = Infinity;
  for (const id of segmentIds) {
    const seg = byId.get(id);
    if (!seg) continue;
    const headingPenalty = seg.type === 'heading' ? 100 : 0;
    const specificity = (seg.sources?.length || 1) + headingPenalty;
    if (specificity < bestScore) {
      bestScore = specificity;
      bestId = id;
    }
  }
  return bestId;
}

/** Resolve the best AI segment for a clicked chunk, falling back to an adjacent same-page heading/paragraph pair. */
export function resolveSegmentForChunk(chunk, pageChunks = [], sourceToSegmentIndex, segments = []) {
  if (!chunk || !sourceToSegmentIndex) return null;
  const direct = sourceToSegmentIndex.get(chunk.chunkId) || [];
  if (direct.length > 0) return pickBestSegmentId(direct, segments);

  const idx = pageChunks.findIndex((c) => c.chunkId === chunk.chunkId);
  if (idx === -1) return null;

  // If user clicked a heading without direct citation, check the immediately following paragraph on the same page.
  if (chunk.type === 'heading') {
    const next = pageChunks[idx + 1];
    if (next && next.page === chunk.page) {
      const ids = sourceToSegmentIndex.get(next.chunkId) || [];
      if (ids.length > 0) return pickBestSegmentId(ids, segments);
    }
  }
  return null;
}

/** Look a segment up in the main explanation AND in follow-up answers (Ask / "I didn't get this"). */
export function findSegmentById(segments = [], followups = [], id) {
  if (!id) return null;
  const main = segments.find((s) => s.segmentId === id);
  if (main) return main;
  for (const f of followups) {
    const hit = f.answerSegments?.find((s) => s.segmentId === id);
    if (hit) return hit;
  }
  return null;
}

/**
 * Steps of a diagram walkthrough: "step" segments that cite at least one figure region (r_*),
 * in explanation order. Needs 2+ to be worth playing.
 */
export function getWalkthroughSteps(segments = []) {
  const steps = segments.filter((s) => s.type === 'step' && s.sources?.some((id) => id.startsWith('r_')));
  return steps.length >= 2 ? steps : [];
}
