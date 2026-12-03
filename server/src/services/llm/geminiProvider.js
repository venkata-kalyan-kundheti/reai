import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { env, getLlmApiKeys } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { LlmError, USER_MESSAGES, classifyError, backoffDelayMs } from './errors.js';
import { getScheduler, PRIORITY } from './gemini/scheduler.js';
import { sleep } from '../../utils/sleep.js';

export { PRIORITY };

const BLOCKING_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY']);
const DEFAULT_MODEL = 'gemini-3.8-flash';

const FLASH_FALLBACKS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-flash-latest',
  'gemini-3.1-flash-lite',
];

export function getModelCandidates(requested) {
  const primary = requested || env.LLM_MODEL || DEFAULT_MODEL;
  const customFallbacks = (env.LLM_FALLBACK_MODEL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const list = [];
  const add = (m) => {
    if (m && !seen.has(m)) {
      seen.add(m);
      list.push(m);
    }
  };

  add(primary);
  customFallbacks.forEach(add);

  // In non-test environments, ensure a resilient cascade across Flash models
  if (env.NODE_ENV !== 'test') {
    FLASH_FALLBACKS.forEach(add);
  }

  return list;
}

const clients = new Map(); // apiKey -> client (text and vision may use different keys)
let testClient = null;
let rrCursor = 0;

export function keyTag(apiKey) {
  if (!apiKey) return 'default';
  return 'k_' + crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 8);
}

export function getAi(apiKey = env.LLM_API_KEY) {
  if (testClient) return typeof testClient === 'function' ? testClient(apiKey) : testClient;
  const cacheKey = apiKey || '';
  if (!clients.has(cacheKey)) {
    clients.set(
      cacheKey,
      new GoogleGenAI({
        apiKey,
        // We own retries (so they respect the scheduler). Disable the SDK's hidden ones.
        httpOptions: { retryOptions: { attempts: 1 } },
      })
    );
  }
  return clients.get(cacheKey);
}

/** Test hook: inject a fake `{ models: { generateContentStream } }` client (or `(apiKey) => client`). */
export function _setAiForTests(fake) {
  testClient = fake;
}

export function estimateTokens(text = '') {
  // ~4 chars/token for English; use 3.5 so we over-estimate slightly (safer for TPM).
  return Math.ceil(String(text).length / 3.5);
}

export function schedulerFor(model, apiKey = env.LLM_API_KEY) {
  const tag = keyTag(apiKey);
  const bucket = tag === 'default' ? model : `${tag}:${model}`;
  return getScheduler(bucket, {
    rpm: env.LLM_RPM,
    tpm: env.LLM_TPM,
    maxConcurrent: env.LLM_MAX_CONCURRENT,
  });
}

export function thinkingConfigFor(model) {
  if (env.LLM_THINKING_BUDGET !== undefined && env.LLM_THINKING_BUDGET !== null) {
    return { thinkingBudget: env.LLM_THINKING_BUDGET };
  }
  // Explanations do not need hidden reasoning; turning it off is faster and uses far fewer tokens.
  if (/flash/i.test(model)) return { thinkingBudget: 0 };
  return undefined;
}

function resolveKeyPool({ apiKey, apiKeys, primaryKeyCount } = {}) {
  if (Array.isArray(apiKeys) && apiKeys.length) {
    const uniq = [...new Set(apiKeys.filter(Boolean))];
    if (uniq.length) return { keys: uniq, primaryCount: primaryKeyCount ?? uniq.length };
  }
  if (apiKey !== undefined) {
    return { keys: [apiKey], primaryCount: 1 };
  }
  const primary = getLlmApiKeys({ includeSpillover: false });
  const all = getLlmApiKeys({ includeSpillover: true });
  if (all.length) return { keys: all, primaryCount: primary.length || all.length };
  return { keys: [env.LLM_API_KEY], primaryCount: 1 };
}

function scoreCandidate(sched, isSpillover, orderTie) {
  const s = sched.stats();
  const wait = sched.estimateWaitMs();
  const busy = s.inFlight >= env.LLM_MAX_CONCURRENT || wait > 0;
  // Prefer un-throttled primary-pool keys first, then free spillover keys, then least-loaded
  const tierPenalty = isSpillover ? (busy ? 10_000_000 : 100_000) : busy ? 500_000 : 0;
  return tierPenalty + wait * 10 + s.queued * 5000 + s.inFlight * 1000 + s.requestsLastMinute * 10 + orderTie;
}

function chooseCandidates(requested, keyPoolOpts) {
  const models = getModelCandidates(requested);
  const { keys, primaryCount } = resolveKeyPool(keyPoolOpts);
  const now = Date.now();
  const startOffset = keys.length > 1 ? rrCursor++ % keys.length : 0;

  const allPairs = [];
  for (let mi = 0; mi < models.length; mi++) {
    const m = models[mi];
    const healthyForModel = [];
    const fallbackForModel = [];
    for (let i = 0; i < keys.length; i++) {
      const idx = (i + startOffset) % keys.length;
      const k = keys[idx];
      const isSpillover = idx >= primaryCount;
      const sched = schedulerFor(m, k);
      const blocked = Boolean(sched.blockedUntil && sched.blockedUntil > now);
      const cooling = sched.isCoolingDown(1500);
      const entry = { model: m, apiKey: k, isSpillover, score: scoreCandidate(sched, isSpillover, i) };
      if (!blocked && !cooling) healthyForModel.push(entry);
      else if (!blocked) fallbackForModel.push(entry);
    }
    healthyForModel.sort((a, b) => a.score - b.score);
    fallbackForModel.sort((a, b) => a.score - b.score);
    allPairs.push(...healthyForModel, ...fallbackForModel);
  }

  // If every single pair was blocked, keep the primary pair so caller gets its fast-fail blockedError.
  if (!allPairs.length) {
    allPairs.push({ model: models[0], apiKey: keys[0], isSpillover: false, score: 0 });
  }

  return {
    model: allPairs[0].model,
    apiKey: allPairs[0].apiKey,
    candidates: allPairs,
    candidateIndex: 0,
    primary: models[0],
    fallback: models[1] || models[0],
  };
}

/**
 * Stream text from Gemini safely.
 *
 * Guarantees:
 *  - never exceeds the configured RPM / TPM / concurrency for the model (scheduler)
 *  - retries 429 / 5xx / timeouts / network errors with backoff (only BEFORE any text was yielded)
 *  - first-token, idle and hard timeouts so a hung stream can never block a job forever
 *  - falls over to LLM_FALLBACK_MODEL when the primary is rate limited or unavailable
 *  - reports `meta.finishReason` so the caller can continue a MAX_TOKENS cut-off
 *  - a failure AFTER text was yielded throws LlmError{ partial: true } (caller decides how to continue)
 *
 * @param {object}   p
 * @param {string}   p.system
 * @param {string}   p.prompt
 * @param {string=}  p.model
 * @param {AbortSignal=} p.signal      caller cancellation
 * @param {number=}  p.priority        PRIORITY.*
 * @param {number=}  p.estimatedTokens override the automatic estimate
 * @param {object=}  p.meta            filled with { model, finishReason, usage, attempts }
 * @param {Function=} p.onNotice       ({ type, ... }) for UI messages ("waiting", "retrying")
 */
export async function* generateStream({
  system,
  prompt,
  model,
  signal,
  priority = PRIORITY.GENERATION,
  estimatedTokens,
  meta = {},
  onNotice,
  queueTimeoutMs,
  maxOutputTokens,
  parts = [], // extra content parts, e.g. an inline image for the vision model
  extraTokens = 0, // rough token cost of those parts (counted against TPM)
  responseSchema, // when set, Gemini is forced to return JSON matching this schema
  thinkingBudget, // undefined = automatic (off for flash), null = model default, number = tokens
  mediaResolution, // e.g. 'MEDIA_RESOLUTION_HIGH' for images where fine detail matters
  apiKey,
  apiKeys,
  primaryKeyCount,
}) {
  const maxOut = maxOutputTokens || env.LLM_MAX_OUTPUT_TOKENS;
  const inTokens = estimateTokens(system) + estimateTokens(prompt) + extraTokens;
  const est = estimatedTokens ?? inTokens + Math.min(maxOut, Math.max(1500, Math.round(inTokens * 0.5)));
  const queueTimeout =
    queueTimeoutMs ?? (priority === PRIORITY.INTERACTIVE ? env.LLM_INTERACTIVE_QUEUE_TIMEOUT_MS : env.LLM_QUEUE_TIMEOUT_MS);

  let picked = chooseCandidates(model, { apiKey, apiKeys, primaryKeyCount });
  let useThinking = true;
  let useMedia = Boolean(mediaResolution);
  const maxAttempts = Math.max(env.LLM_MAX_RETRIES + 1, (picked.candidates?.length || 1) + 1);
  meta.attempts = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    meta.attempts = attempt + 1;
    const ai = getAi(picked.apiKey);
    const sched = schedulerFor(picked.model, picked.apiKey);

    const eta = sched.estimateWaitMs();
    if (eta > 3000) onNotice?.({ type: 'waiting', waitMs: eta, model: picked.model });

    const lease = await sched.acquire({ priority, estimatedTokens: est, signal, queueTimeoutMs: queueTimeout });

    const ac = new AbortController();
    const onCallerAbort = () => ac.abort();
    signal?.addEventListener('abort', onCallerAbort, { once: true });

    let timedOut = false;
    const fireTimeout = () => {
      timedOut = true;
      ac.abort();
    };
    let idleTimer = setTimeout(fireTimeout, env.LLM_FIRST_TOKEN_TIMEOUT_MS);
    const hardTimer = setTimeout(fireTimeout, env.LLM_REQUEST_TIMEOUT_MS);

    let yielded = false;
    let usage = null;
    let finishReason = null;
    let blockReason = null;
    let retryDelay = 0;

    try {
      logger.info({ model: picked.model, key: keyTag(picked.apiKey), attempt: attempt + 1, estTokens: est, priority }, 'Gemini request');

      const config = {
        systemInstruction: system,
        temperature: 0.2,
        maxOutputTokens: maxOut,
        abortSignal: ac.signal,
      };
      let thinking;
      if (useThinking) {
        if (thinkingBudget === undefined) thinking = thinkingConfigFor(picked.model);
        else if (thinkingBudget !== null) thinking = { thinkingBudget };
      }
      if (thinking) config.thinkingConfig = thinking;
      if (useMedia) config.mediaResolution = mediaResolution;
      if (responseSchema) {
        config.responseMimeType = 'application/json';
        config.responseSchema = responseSchema;
      }

      const stream = await ai.models.generateContentStream({
        model: picked.model,
        contents: [{ role: 'user', parts: [{ text: prompt }, ...parts] }],
        config,
      });

      for await (const chunk of stream) {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(fireTimeout, env.LLM_IDLE_TIMEOUT_MS);

        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) finishReason = cand.finishReason;
        if (chunk.promptFeedback?.blockReason) blockReason = chunk.promptFeedback.blockReason;
        if (chunk.usageMetadata?.totalTokenCount) usage = chunk.usageMetadata.totalTokenCount;

        let text = '';
        try {
          text = chunk.text || '';
        } catch {
          text = '';
        }
        if (text) {
          yielded = true;
          yield text;
        }
      }

      if (!yielded) {
        if (blockReason || BLOCKING_FINISH.has(finishReason)) {
          throw new LlmError('CONTENT_BLOCKED', USER_MESSAGES.CONTENT_BLOCKED, { retryable: false });
        }
        throw new LlmError('EMPTY_RESPONSE', USER_MESSAGES.EMPTY_RESPONSE, { retryable: true });
      }

      meta.model = picked.model;
      meta.keyTag = keyTag(picked.apiKey);
      meta.finishReason = finishReason || 'STOP';
      meta.usage = usage;
      return;
    } catch (rawErr) {
      const err = classifyError(rawErr, { timedOut, callerAborted: Boolean(signal?.aborted) });
      if (yielded) err.partial = true;
      meta.model = picked.model;
      meta.keyTag = keyTag(picked.apiKey);
      meta.finishReason = finishReason || 'ERROR';

      logger.warn(
        { model: picked.model, key: keyTag(picked.apiKey), attempt: attempt + 1, code: err.code, status: err.status, partial: err.partial },
        'Gemini request failed'
      );

      if (err.code === 'RATE_LIMITED') sched.penalize(err.retryAfterMs ?? 15000);
      if (err.code === 'QUOTA_EXHAUSTED' || err.code === 'MODEL_NOT_FOUND' || err.code === 'AUTH_ERROR') {
        // Block this (key, model) bucket so queued/new work fails over immediately.
        sched.blockDaily(err.code === 'MODEL_NOT_FOUND' ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000, err);
      }

      if (err.dropThinking && useThinking) useThinking = false;
      if (err.dropMedia && useMedia) useMedia = false;

      // Never retry after text was already streamed - the caller must continue instead.
      if (err.partial) throw err;

      // Advance to the next unblocked candidate if one exists.
      let nextIdx = (picked.candidateIndex || 0) + 1;
      const now = Date.now();
      while (nextIdx < picked.candidates.length) {
        const c = picked.candidates[nextIdx];
        const cSched = schedulerFor(c.model, c.apiKey);
        if (cSched.blockedUntil && cSched.blockedUntil > now) {
          nextIdx++;
          continue;
        }
        break;
      }

      const hasNextCandidate = nextIdx < picked.candidates.length;
      const isSwitchableError = ['RATE_LIMITED', 'UPSTREAM_UNAVAILABLE', 'TIMEOUT', 'QUOTA_EXHAUSTED', 'MODEL_NOT_FOUND', 'AUTH_ERROR'].includes(err.code);
      const canSwitch = hasNextCandidate && isSwitchableError;

      const retryable = err.retryable || canSwitch;
      if (!retryable || attempt >= maxAttempts - 1) throw err;

      if (canSwitch) {
        const fromModel = picked.model;
        const fromKey = picked.apiKey;
        picked.candidateIndex = nextIdx;
        picked.model = picked.candidates[nextIdx].model;
        picked.apiKey = picked.candidates[nextIdx].apiKey;
        retryDelay = picked.apiKey !== fromKey ? 50 : 200;
        logger.warn(
          {
            fromModel,
            toModel: picked.model,
            fromKey: keyTag(fromKey),
            toKey: keyTag(picked.apiKey),
            code: err.code,
            remaining: picked.candidates.length - picked.candidateIndex,
          },
          'Dynamically switched to next Gemini key/model candidate'
        );
        if (picked.model !== fromModel) {
          onNotice?.({ type: 'model_fallback', from: fromModel, to: picked.model, reason: err.code });
        } else {
          onNotice?.({ type: 'key_failover', model: picked.model, reason: err.code });
        }
      } else {
        retryDelay = backoffDelayMs(attempt, err.retryAfterMs);
      }
      onNotice?.({ type: 'retrying', code: err.code, attempt: attempt + 1, delayMs: retryDelay, model: picked.model });
    } finally {
      clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      signal?.removeEventListener('abort', onCallerAbort);
      lease.release(usage);
    }

    // Reached only after a retryable failure (every other path returns or throws above).
    // Sleeping here - after the lease was released - keeps the slot free for other work.
    await sleep(retryDelay, signal);
  }
}
