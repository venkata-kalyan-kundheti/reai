import { env, getLlmApiKeys } from '../../config/env.js';
import { getAi } from './geminiProvider.js';
import { Chunk } from '../../models/Chunk.js';
import { logger } from '../../utils/logger.js';

const EMBED_DIM = 256;
const BATCH_SIZE = 48;
let testEmbedder = null;

/** Test hook: `(texts, opts) => number[][] | null` */
export function _setEmbedderForTests(fn) {
  testEmbedder = fn;
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Generate dense embeddings via Gemini (`text-embedding-004`).
 * Gracefully returns `null` if running in mock mode, offline, or quota-limited so callers fall back seamlessly.
 */
export async function embedTexts(texts, { taskType = 'RETRIEVAL_DOCUMENT', signal } = {}) {
  const clean = (texts || []).map((t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 2000));
  if (!clean.length) return [];

  if (testEmbedder) {
    return testEmbedder(clean, { taskType, signal });
  }
  if (env.LLM_PROVIDER !== 'gemini') return null;

  const keys = getLlmApiKeys({ includeSpillover: true });
  if (!keys.length) return null;

  const ai = getAi(keys[0]);
  const out = [];

  try {
    for (let i = 0; i < clean.length; i += BATCH_SIZE) {
      if (signal?.aborted) return null;
      const slice = clean.slice(i, i + BATCH_SIZE).map((t) => t || ' ');
      const res = await ai.models.embedContent({
        model: env.EMBEDDING_MODEL || 'text-embedding-004',
        contents: slice,
        config: {
          taskType,
          outputDimensionality: EMBED_DIM,
          abortSignal: signal,
        },
      });
      const vectors = (res?.embeddings || []).map((e) => e?.values || []);
      if (vectors.length !== slice.length || vectors.some((v) => !v.length)) {
        return null;
      }
      out.push(...vectors);
    }
    return out;
  } catch (err) {
    logger.warn({ err: err?.message }, 'Gemini embedding call failed; using BM25 + local semantic fallback');
    return null;
  }
}

/**
 * Background / lazy helper: embed all chunks of a document that lack stored embeddings.
 */
export async function indexDocumentEmbeddings(documentId, { maxChunks = 240 } = {}) {
  if (env.LLM_PROVIDER !== 'gemini' && !testEmbedder) return 0;
  try {
    const chunks = await Chunk.find({
      documentId,
      $or: [{ embedding: { $exists: false } }, { embedding: { $size: 0 } }],
    })
      .sort({ order: 1 })
      .limit(maxChunks)
      .select('_id text label figure')
      .lean();

    if (!chunks.length) return 0;
    const texts = chunks.map((c) => [c.figure, c.label, c.text].filter(Boolean).join(' — '));
    const vectors = await embedTexts(texts, { taskType: 'RETRIEVAL_DOCUMENT' });
    if (!vectors || vectors.length !== chunks.length) return 0;

    await Chunk.bulkWrite(
      chunks.map((c, idx) => ({
        updateOne: {
          filter: { _id: c._id },
          update: { $set: { embedding: vectors[idx] } },
        },
      }))
    );
    return chunks.length;
  } catch (err) {
    logger.warn({ err: err?.message, documentId: String(documentId) }, 'Background chunk embedding skipped');
    return 0;
  }
}
