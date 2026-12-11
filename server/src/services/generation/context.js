import { cosineSimilarity } from '../llm/embeddings.js';

/**
 * Everything that decides WHICH document text the model sees.
 * Pure functions (no DB, no network) so they are easy to test.
 */

const STOPWORDS = new Set(
  ('the a an and or but if then else of to in on at by for with from as is are was were be been being this that these those it its ' +
    'what why how when where which who whom do does did can could should would will may might about into over under between than so ' +
    'not no yes you your i we they he she them his her our their me my explain please tell give show mean means').split(' ')
);

const SYNONYM_GROUPS = [
  ['cache', 'caching', 'cached', 'memoize', 'memoization', 'buffer'],
  ['throttle', 'throttling', 'ratelimit', 'quota', 'overload', 'backpressure'],
  ['speed', 'fast', 'latency', 'performance', 'throughput', 'delay'],
  ['error', 'fail', 'failure', 'fault', 'exception', 'crash', 'bug'],
  ['auth', 'authentication', 'login', 'signin', 'session', 'cookie', 'token'],
  ['store', 'storage', 'persist', 'persistence', 'database', 'save'],
  ['parallel', 'concurrent', 'concurrency', 'async', 'pipeline'],
  ['neural', 'brain', 'biological', 'neuron', 'synapse', 'network'],
  ['train', 'training', 'learn', 'learning', 'gradient', 'backprop', 'backpropagation', 'optimize', 'optimisation', 'optimization'],
  ['regularize', 'regularization', 'regularisation', 'dropout', 'overfit', 'overfitting'],
  ['memory', 'ram', 'register', 'cache', 'buffer'],
  ['branch', 'jump', 'conditional', 'hazard', 'stall', 'flush'],
];

const SYNONYM_CANON = new Map();
for (const group of SYNONYM_GROUPS) {
  const canon = group[0];
  for (const w of group) SYNONYM_CANON.set(w, canon);
}

function stemWord(w) {
  if (SYNONYM_CANON.has(w)) return SYNONYM_CANON.get(w);
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 5 && s.endsWith('tion')) s = s.slice(0, -4);
  else if (s.length > 4 && s.endsWith('ied')) s = s.slice(0, -3) + 'y';
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s')) s = s.slice(0, -1);
  return SYNONYM_CANON.get(s) || s;
}

export function tokenize(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function semanticTokens(str = '') {
  return tokenize(str).map(stemWord);
}

function charTrigrams(str = '') {
  const clean = String(str).toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  const map = new Map();
  if (clean.length < 3) return map;
  for (let i = 0; i <= clean.length - 3; i++) {
    const tri = clean.slice(i, i + 3);
    if (tri.trim().length < 2) continue;
    map.set(tri, (map.get(tri) || 0) + 1);
  }
  return map;
}

function sparseCosine(m1, m2) {
  if (!m1.size || !m2.size) return 0;
  let dot = 0;
  let n1 = 0;
  let n2 = 0;
  for (const v of m1.values()) n1 += v * v;
  for (const v of m2.values()) n2 += v * v;
  for (const [k, v] of m1) {
    const b = m2.get(k);
    if (b) dot += v * b;
  }
  const denom = Math.sqrt(n1) * Math.sqrt(n2);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Lightweight zero-API semantic fallback: combines stemmed/synonym token overlap with character trigram cosine.
 */
export function localSemanticScore(query, docText) {
  const qStems = new Set(semanticTokens(query));
  const dStems = new Set(semanticTokens(docText));
  let stemScore = 0;
  if (qStems.size && dStems.size) {
    let hits = 0;
    for (const q of qStems) if (dStems.has(q)) hits++;
    stemScore = hits / Math.sqrt(qStems.size * Math.max(1, dStems.size * 0.5));
  }
  const triScore = sparseCosine(charTrigrams(query), charTrigrams(docText));
  return stemScore * 0.7 + triScore * 0.3;
}

/** Compact table of contents: "p3 Introduction", capped so it stays cheap. */
export function buildOutline(chunks, { maxEntries = 60, maxChars = 3000 } = {}) {
  const lines = [];
  let used = 0;
  for (const c of chunks) {
    if (c.type !== 'heading') continue;
    const line = `p${c.page} ${c.text.replace(/\s+/g, ' ').slice(0, 90)}`;
    if (lines.length >= maxEntries || used + line.length > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines;
}

export function formatChunk(c) {
  if (c.type === 'image_region') {
    const details = [];
    if (c.figure) details.push(`Figure: ${c.figure}`);
    if (c.label) details.push(`Part: ${c.label}`);
    if (c.regionRole) details.push(`Role: ${c.regionRole}`);
    if (c.parentRegionId) details.push(`Inside: ${c.parentRegionId}`);
    if (c.regionFromId || c.regionToId) details.push(`Connects: ${c.regionFromId || '?'} -> ${c.regionToId || '?'}`);
    if (c.regionSeq) details.push(`Step: ${c.regionSeq}`);
    if (c.regionNext?.length) details.push(`Points To: ${c.regionNext.join('; ')}`);
    const tag = details.length ? `, ${details.join(', ')}` : ', figure part';
    return `[${c.chunkId}] (Page ${c.page}${tag}): ${c.text.replace(/\s+/g, ' ')}`;
  }
  if (c.type === 'table') {
    return `[${c.chunkId}] (Page ${c.page}, Table):\n${c.text}`;
  }
  return `[${c.chunkId}] (Page ${c.page}): ${c.text.replace(/\s+/g, ' ')}`;
}

/**
 * Filter out short fragmented PDF text chunks (`paragraph` / `list_item` <= 140 chars) whose bbox sits inside
 * extracted diagram/container `image_region`s on the same page, so diagram box labels aren't duplicated as body prose.
 */
export function dedupeDiagramTextChunks(chunks = []) {
  const byPageRegions = new Map();
  for (const c of chunks) {
    if (c.type !== 'image_region' || !c.bbox) continue;
    if (!byPageRegions.has(c.page)) byPageRegions.set(c.page, []);
    byPageRegions.get(c.page).push(c);
  }
  if (!byPageRegions.size) return chunks;

  const containment = (inner, outer) => {
    const ix = Math.max(0, Math.min(inner.x + inner.w, outer.x + outer.w) - Math.max(inner.x, outer.x));
    const iy = Math.max(0, Math.min(inner.y + inner.h, outer.y + outer.h) - Math.max(inner.y, outer.y));
    const area = inner.w * inner.h;
    return area > 0 ? (ix * iy) / area : 0;
  };

  return chunks.filter((c) => {
    if (c.type === 'image_region' || c.type === 'heading' || c.type === 'caption' || c.type === 'table') return true;
    if (!c.bbox || (c.text || '').length > 140) return true;
    const regions = byPageRegions.get(c.page);
    if (!regions?.length) return true;
    return !regions.some((r) => containment(c.bbox, r.bbox) >= 0.8);
  });
}

export function rectsOverlap(a, b) {
  return !(a.x > b.x + b.w || a.x + a.w < b.x || a.y > b.y + b.h || a.y + a.h < b.y);
}

function overlapArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

const CONTAINER_ROLES = new Set(['container', 'stage', 'diagram', 'table']);

/**
 * Chunks on `page` whose geometry intersects the user's selection rectangle,
 * ordered so tight inner matches rank ahead of broad outer containers.
 */
export function chunksInRegion(chunks, page, rect) {
  if (!rect) return [];
  const selArea = Math.max(1e-6, rect.w * rect.h);
  const scored = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (c.page !== page || !c.bbox) continue;
    const boxes = c.rects?.length ? c.rects : [c.bbox];
    if (!boxes.some((r) => rectsOverlap(r, rect))) continue;

    const inter = boxes.reduce((max, r) => Math.max(max, overlapArea(r, rect)), 0);
    const chunkArea = Math.max(1e-6, c.bbox.w * c.bbox.h);
    const containmentInChunk = inter / chunkArea;
    const coverageOfSelection = inter / selArea;
    const containerPenalty = CONTAINER_ROLES.has(c.regionRole) ? 0.35 : 0;
    const score = containmentInChunk * 2 + coverageOfSelection - containerPenalty;
    scored.push({ c, score, idx: i });
  }
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.c);
}

/** BM25-lite: rank chunks by how well they match the query words. */
export function rankByKeywords(chunks, query, limit = 8) {
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const docs = chunks.map((c) => ({ c, tokens: tokenize(c.text) }));
  const N = docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = docs.reduce((s, d) => s + d.tokens.length, 0) / N || 1;
  const k1 = 1.4;
  const b = 0.75;

  const scored = [];
  for (const d of docs) {
    const tf = new Map();
    for (const t of d.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const term of q) {
      const f = tf.get(term);
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(term) || 0) + 0.5) / ((df.get(term) || 0) + 0.5));
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.tokens.length) / avgLen));
    }
    if (score > 0) scored.push({ c: d.c, score });
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map((s) => s.c);
}

/**
 * Hybrid retrieval using Reciprocal Rank Fusion (RRF) over BM25 keywords + dense embeddings (or local semantic fallback).
 */
export function rankHybrid(chunks, query, { queryEmbedding = null, limit = 8 } = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !chunks.length) return [];

  const poolSize = Math.max(limit * 3, 24);
  const bm25List = rankByKeywords(chunks, cleanQuery, poolSize);

  const hasEmbeddings = Array.isArray(queryEmbedding) && queryEmbedding.length > 0;
  const semanticScored = [];
  for (const c of chunks) {
    let sem = 0;
    if (hasEmbeddings && Array.isArray(c.embedding) && c.embedding.length === queryEmbedding.length) {
      sem = cosineSimilarity(queryEmbedding, c.embedding);
    } else {
      sem = localSemanticScore(cleanQuery, [c.figure, c.label, c.text].filter(Boolean).join(' '));
    }
    if (sem > 0.08) semanticScored.push({ c, sem });
  }
  semanticScored.sort((a, b) => b.sem - a.sem);
  const semList = semanticScored.slice(0, poolSize).map((x) => x.c);

  const K = 60;
  const rrf = new Map();
  bm25List.forEach((c, rank) => {
    rrf.set(c.chunkId, { c, score: (rrf.get(c.chunkId)?.score || 0) + 1 / (K + rank + 1) });
  });
  semList.forEach((c, rank) => {
    rrf.set(c.chunkId, { c, score: (rrf.get(c.chunkId)?.score || 0) + 1 / (K + rank + 1) });
  });

  return [...rrf.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.c);
}

/**
 * Assemble the evidence for an Ask / Simplify call.
 * Priority (kept first when the budget is tight): selected > anchor > priorTurn > neighbours > hybrid hits.
 * Result is returned in document order so the text reads naturally.
 */
export function assembleContext(
  allChunks,
  {
    selected = [],
    anchor = [],
    priorTurn = [],
    query = '',
    queryEmbedding = null,
    neighbourRadius = 2,
    maxChars = 14000,
    keywordLimit = 6,
  } = {}
) {
  const byId = new Map(allChunks.map((c, i) => [c.chunkId, { c, i }]));
  const picked = new Map();
  let used = 0;

  const add = (chunk, role) => {
    if (!chunk || picked.has(chunk.chunkId)) return;
    if (used + chunk.text.length > maxChars && picked.size > 0) return;
    picked.set(chunk.chunkId, { chunk, role });
    used += chunk.text.length;
  };

  for (const c of selected) add(c, 'selected');
  for (const c of anchor) add(c, 'anchor');
  for (const c of priorTurn) add(c, 'priorTurn');

  const core = [...selected, ...anchor];
  for (const c of core) {
    const idx = byId.get(c.chunkId)?.i;
    if (idx === undefined) continue;
    for (let d = 1; d <= neighbourRadius; d++) {
      add(allChunks[idx - d], 'neighbour');
      add(allChunks[idx + d], 'neighbour');
    }
    // nearest heading above, so the model knows which section it is in
    for (let j = idx - 1; j >= 0; j--) {
      if (allChunks[j].type === 'heading') {
        add(allChunks[j], 'heading');
        break;
      }
    }
  }

  for (const c of rankHybrid(allChunks, query, { queryEmbedding, limit: keywordLimit })) {
    add(c, 'keyword');
  }

  const ordered = [...picked.values()].sort((a, b) => byId.get(a.chunk.chunkId).i - byId.get(b.chunk.chunkId).i);
  return {
    chunks: ordered.map((p) => p.chunk),
    selectedIds: ordered.filter((p) => p.role === 'selected' || p.role === 'anchor').map((p) => p.chunk.chunkId),
  };
}
