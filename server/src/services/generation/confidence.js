import { env } from '../../config/env.js';
import { getLlmProvider } from '../llm/index.js';
import { PRIORITY } from '../llm/gemini/scheduler.js';
import { formatChunk } from './context.js';
import { logger } from '../../utils/logger.js';

const stem = (w) => {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith('tion')) return w.slice(0, -4);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
};

const tokenize = (str) => {
  const s = String(str);
  const words = s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .map(stem);
  const acronyms = (s.match(/\b[A-Z][A-Z0-9]{1,}\b/g) || []).map((a) => a.toLowerCase());
  return new Set([...words, ...acronyms]);
};

const numbersIn = (str) => new Set(String(str).match(/\d[\d,.]*\d|\d/g) || []);
const ANALOGY_RE = /\b(think of|like a|like an|imagine|analogy|for example|similar to)\b/i;

/**
 * Evaluate confidence and produce a concise human-readable reason for low-confidence segments.
 * @returns {{ confidence: 'high' | 'low', reason?: string }}
 */
export function evaluateConfidence(segmentText, citedChunks, { level, mode, type } = {}) {
  if (!citedChunks || citedChunks.length === 0) {
    if (type === 'heading') return { confidence: 'high' };
    return { confidence: 'low', reason: 'No source chunks cited — verify against the document.' };
  }

  const segWords = tokenize(segmentText);
  if (segWords.size === 0) return { confidence: 'high' };

  const chunkText = citedChunks
    .map((c) => [c.text, c.label, c.figure].filter(Boolean).join(' '))
    .join(' ');
  const chunkWords = tokenize(chunkText);

  let matches = 0;
  for (const w of segWords) if (chunkWords.has(w)) matches++;

  const hasRegions = citedChunks.some((c) => c.type === 'image_region');
  const labelHit =
    hasRegions &&
    citedChunks.some((c) => {
      const lbl = String(c.label || '').toLowerCase().trim();
      return lbl.length >= 2 && String(segmentText).toLowerCase().includes(lbl);
    });

  const denom = segWords.size + (labelHit ? 1 : 0);
  const numer = matches + (labelHit ? 1 : 0);

  const isAnalogy = (level === 'beginner' || mode === 'simplify') && ANALOGY_RE.test(segmentText);
  const threshold = isAnalogy ? 0.08 : mode === 'simplify' || level === 'beginner' ? 0.14 : hasRegions ? 0.16 : 0.22;

  if (numer / denom < threshold) {
    return { confidence: 'low', reason: 'Low overlap with cited source text — verify directly.' };
  }

  const chunkNums = numbersIn(chunkText);
  for (const n of numbersIn(segmentText)) {
    if (n.length >= 2 && !chunkNums.has(n)) {
      return { confidence: 'low', reason: `Contains figure "${n}" not seen in cited source.` };
    }
  }
  return { confidence: 'high' };
}

/**
 * 'high' when the cited chunks plausibly support the segment, 'low' otherwise
 * (the UI draws a dashed highlight for 'low' so users double-check it).
 */
export function computeConfidence(segmentText, citedChunks, opts = {}) {
  return evaluateConfidence(segmentText, citedChunks, opts).confidence;
}

const VERIFY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    results: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          segmentId: { type: 'STRING' },
          verdict: { type: 'STRING' }, // 'supported' | 'partial' | 'unsupported'
          reason: { type: 'STRING' },
        },
        required: ['segmentId', 'verdict'],
      },
    },
  },
  required: ['results'],
};

/**
 * Optional lightweight citation-verification pass on suspect segments (`confidence === 'low'` with sources).
 * Upgrades valid paraphrases/analogies to `'high'` and refines `confidenceReason` on genuine mismatches.
 * Never throws: if unavailable or rate-limited, returns the original segments untouched.
 */
export async function verifySuspectSegments({ segments = [], chunkMap, signal } = {}) {
  if (env.LLM_PROVIDER !== 'gemini' || env.LLM_VERIFY_CITATIONS === false) return [];
  const suspects = segments
    .filter((s) => s.confidence === 'low' && Array.isArray(s.sources) && s.sources.length > 0 && s.type !== 'heading')
    .slice(0, 8);
  if (!suspects.length) return [];

  const citedIds = new Set(suspects.flatMap((s) => s.sources));
  const citedChunks = [...citedIds].map((id) => chunkMap.get(id)).filter(Boolean);
  if (!citedChunks.length) return [];

  const system = `You are a strict factual grounding verifier. Compare each explanation segment ONLY against its cited source chunks.
Return JSON: {"results":[{"segmentId":"...","verdict":"supported"|"partial"|"unsupported","reason":"short 6-12 word note"}]}
- "supported": the factual claims accurately reflect or faithfully explain/analogy the cited chunks.
- "partial": mostly grounded but includes minor extra detail or imprecise phrasing.
- "unsupported": contradicts or invents facts/numbers not supported by the cited chunks.`;

  const prompt = `SOURCE CHUNKS:\n${citedChunks.map(formatChunk).join('\n')}\n\nSEGMENTS TO VERIFY:\n${suspects
    .map((s) => `- id=${s.segmentId} sources=[${s.sources.join(',')}]: ${s.text.slice(0, 450)}`)
    .join('\n')}\n\nReturn JSON only.`;

  try {
    const llm = getLlmProvider();
    const stream = llm.generateStream({
      system,
      prompt,
      signal,
      priority: PRIORITY.BACKGROUND,
      maxOutputTokens: 1024,
      responseSchema: VERIFY_SCHEMA,
      thinkingBudget: 0,
    });
    let raw = '';
    for await (const part of stream) raw += part;
    const cleaned = raw.replace(/^```json\s*|```$/g, '').trim();
    const parsed = JSON.parse(cleaned);
    const byId = new Map((parsed?.results || []).map((r) => [r.segmentId, r]));

    const updates = [];
    for (const seg of suspects) {
      const verdict = byId.get(seg.segmentId);
      if (!verdict) continue;
      if (verdict.verdict === 'supported') {
        updates.push({
          ...seg,
          confidence: 'high',
          confidenceReason: undefined,
        });
      } else if (verdict.reason) {
        updates.push({
          ...seg,
          confidence: 'low',
          confidenceReason: String(verdict.reason).slice(0, 140),
        });
      }
    }
    return updates;
  } catch (err) {
    logger.warn({ err: err?.message }, 'Citation verification pass skipped');
    return [];
  }
}
