import mongoose from 'mongoose';
import { Generation } from '../../models/Generation.js';
import { Document } from '../../models/Document.js';
import { Chunk } from '../../models/Chunk.js';
import { getLlmProvider } from '../llm/index.js';
import { buildSystemPrompt } from '../llm/prompts.js';
import { classifyError, USER_MESSAGES } from '../llm/errors.js';
import { sectionChunks, targetSegmentCount } from './sectioning.js';
import { buildOutline, dedupeDiagramTextChunks } from './context.js';
import { prepareSegment } from './validateSegments.js';
import { verifySuspectSegments } from './confidence.js';
import { runSection } from './sectionRunner.js';
import { loadDocumentVisualParts } from './visualContext.js';
import { runner } from './runner.js';
import { logger } from '../../utils/logger.js';
import { env, getLlmApiKeys } from '../../config/env.js';

/** Errors a user can fix by simply trying again later (everything else needs a config/content change). */
const NOT_RESUMABLE = new Set(['AUTH_ERROR', 'MODEL_NOT_FOUND', 'BAD_REQUEST', 'CONTENT_BLOCKED']);

/**
 * Register the job synchronously (so "is it running?" is always accurate) and start it
 * on the next tick, after the HTTP response has been sent.
 */
export function startGeneration(gen, { resume = false } = {}) {
  runner.reset(gen._id);
  runner.register(gen._id, { documentId: gen.documentId, guestId: gen.ownerGuestId });
  setImmediate(() => {
    runGeneration(gen._id, { resume }).catch((err) => logger.error({ err }, 'runGeneration crashed'));
  });
}

export async function runGeneration(generationId, { resume = false, parallel } = {}) {
  const id = String(generationId);
  const signal = runner.getSignal(id);
  let lookahead = null;

  try {
    const gen = await Generation.findById(generationId);
    if (!gen) return;

    const chunks = await Chunk.find({ documentId: gen.documentId })
      .sort({ order: 1 })
      .select('chunkId page order type text bbox parentRegionId regionRole regionSeq figure label regionNext regionNextIds regionFromId regionToId')
      .lean();
    if (!chunks.length) throw Object.assign(new Error('Document has no extractable text'), { code: 'NO_CHUNKS' });

    let doc = null;
    let imageVisual = { parts: [], extraTokens: 0, mediaResolution: undefined };
    if (env.LLM_PROVIDER === 'gemini' && mongoose.connection.readyState === 1) {
      doc = await Document.findById(gen.documentId).select('kind mimeType storageKey').lean();
      if (doc?.kind === 'image') {
        imageVisual = await loadDocumentVisualParts(doc);
      }
    }

    const chunkMap = new Map(chunks.map((c) => [c.chunkId, c]));
    const validChunkIds = new Set(chunkMap.keys());
    const cleanChunks = dedupeDiagramTextChunks(chunks);
    const sections = sectionChunks(cleanChunks);
    const outline = buildOutline(cleanChunks);
    const llm = getLlmProvider();
    const system = buildSystemPrompt(gen.level, gen.goal, 'explain');

    const startIndex = resume ? Math.min(gen.progress?.sectionIndex || 0, sections.length) : 0;
    const emitted = resume ? gen.segments.map((s) => s.toObject?.() ?? s) : [];
    let order = emitted.length;

    await Generation.updateOne(
      { _id: gen._id },
      {
        status: 'streaming',
        startedAt: gen.startedAt || new Date(),
        provider: env.LLM_PROVIDER,
        model: env.LLM_MODEL || 'default',
        errorCode: null,
        errorMessage: null,
        'progress.sectionCount': sections.length,
        ...(resume ? {} : { 'progress.sectionIndex': 0 }),
      }
    );

    runner.emitEvent(id, 'meta', {
      generationId: id,
      status: 'streaming',
      level: gen.level,
      goal: gen.goal,
      question: gen.question,
      resumed: resume,
      sectionCount: sections.length,
    });

    let usageCalls = 0;
    let usageTokens = 0;
    const canParallel =
      (parallel ?? (env.LLM_PROVIDER === 'gemini' && getLlmApiKeys({ includeSpillover: false }).length >= 2)) &&
      sections.length - startIndex > 1;

    const pushSegment = async (raw, secIdx) => {
      const seg = prepareSegment(raw, order++, chunkMap, { section: secIdx, level: gen.level, mode: 'explain' });
      emitted.push(seg);
      await Generation.updateOne({ _id: gen._id }, { $push: { segments: seg } });
      runner.emitEvent(id, 'segment', seg);
    };

    const visualForSection = async (secChunks) => {
      if (!doc || env.LLM_PROVIDER !== 'gemini') return imageVisual;
      return doc.kind === 'image' ? imageVisual : loadDocumentVisualParts(doc, secChunks);
    };

    const launchLookahead = async (secIdx) => {
      const ac = new AbortController();
      const onOuterAbort = () => ac.abort(signal.reason);
      signal?.addEventListener('abort', onOuterAbort, { once: true });

      const sec = sections[secIdx];
      const secVisual = await visualForSection(sec);
      const prevChunks = sections[secIdx - 1] || [];
      const tailHint = prevChunks.slice(-2).map((c) => c.text.slice(0, 140));
      const buffered = [];

      const promise = runSection({
        llm,
        system,
        chunks: sec,
        sectionIndex: secIdx,
        sectionCount: sections.length,
        outline,
        question: gen.question,
        previousTail: tailHint,
        targetSegments: targetSegmentCount(sec.length),
        validChunkIds,
        signal: ac.signal,
        initialWritten: [],
        parts: secVisual.parts,
        extraTokens: secVisual.extraTokens,
        mediaResolution: secVisual.mediaResolution,
        onNotice: (n) => runner.emitEvent(id, 'notice', n),
        onSegment: async (raw) => {
          buffered.push(raw);
        },
      })
        .then(
          (res) => ({ ok: true, res, buffered }),
          (err) => ({ ok: false, err })
        )
        .finally(() => {
          signal?.removeEventListener('abort', onOuterAbort);
        });

      return { secIdx, promise, ac };
    };

    for (let i = startIndex; i < sections.length; i++) {
      if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' });

      runner.emitEvent(id, 'progress', { sectionIndex: i, sectionCount: sections.length, state: 'writing' });

      const currentLookahead = lookahead && lookahead.secIdx === i ? lookahead : null;
      lookahead = null;

      if (canParallel && i + 1 < sections.length) {
        lookahead = await launchLookahead(i + 1);
      }

      let result;
      if (currentLookahead) {
        const out = await currentLookahead.promise;
        if (!out.ok) throw out.err;
        for (const raw of out.buffered) {
          if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' });
          await pushSegment(raw, i);
        }
        result = out.res;
      } else {
        const section = sections[i];
        const secVisual = await visualForSection(section);
        const previousTail = emitted.slice(-3).map((s) => s.text.slice(0, 140));
        const initialWritten = emitted.filter((s) => s.section === i);

        result = await runSection({
          llm,
          system,
          chunks: section,
          sectionIndex: i,
          sectionCount: sections.length,
          outline,
          question: gen.question,
          previousTail: initialWritten.length ? [] : previousTail,
          targetSegments: targetSegmentCount(section.length),
          validChunkIds,
          signal,
          initialWritten,
          parts: secVisual.parts,
          extraTokens: secVisual.extraTokens,
          mediaResolution: secVisual.mediaResolution,
          onNotice: (n) => runner.emitEvent(id, 'notice', n),
          onSegment: async (raw) => pushSegment(raw, i),
        });
      }

      usageCalls += result.calls;
      usageTokens += result.tokens;

      // Verify any low-confidence segments in this section against their cited chunks without delaying streaming.
      const secSegments = emitted.filter((s) => s.section === i);
      const verifiedUpdates = await verifySuspectSegments({ segments: secSegments, chunkMap, signal });
      for (const upd of verifiedUpdates) {
        const idx = emitted.findIndex((s) => s.segmentId === upd.segmentId);
        if (idx >= 0) emitted[idx] = upd;
        await Generation.updateOne(
          { _id: gen._id, 'segments.segmentId': upd.segmentId },
          { $set: { 'segments.$.confidence': upd.confidence, 'segments.$.confidenceReason': upd.confidenceReason || null } }
        );
        runner.emitEvent(id, 'segment', upd);
      }

      await Generation.updateOne(
        { _id: gen._id },
        { 'progress.sectionIndex': i + 1, $inc: { 'usage.calls': result.calls, 'usage.tokens': result.tokens } }
      );
      runner.emitEvent(id, 'progress', { sectionIndex: i + 1, sectionCount: sections.length, state: 'done' });
    }

    const finishedAt = new Date();
    await Generation.updateOne({ _id: gen._id }, { status: 'done', finishedAt });
    runner.emitEvent(id, 'done', { segmentCount: emitted.length, finishedAt, calls: usageCalls, tokens: usageTokens });
  } catch (err) {
    if (lookahead) {
      lookahead.ac?.abort('stopped');
      await lookahead.promise.catch(() => {});
    }
    const superseded = signal?.aborted && signal.reason === 'superseded';
    const e = classifyError(err);

    let code = e.code;
    let message = USER_MESSAGES[e.code] || e.message;
    let retryable = !NOT_RESUMABLE.has(e.code);

    if (err?.code === 'NO_CHUNKS') {
      code = 'NO_TEXT';
      message = 'This document has no readable text to explain.';
      retryable = false;
    } else if (signal?.aborted) {
      code = 'CANCELLED';
      message = superseded
        ? 'Paused because you switched to another view. Press Resume to continue.'
        : 'Generation was cancelled.';
      retryable = true;
    }

    const retryAfterSec = e.retryAfterMs ? Math.ceil(e.retryAfterMs / 1000) : undefined;
    logger.error({ err: e, code, generationId: id }, 'Generation stopped');

    await Generation.updateOne(
      { _id: generationId },
      { status: 'failed', errorCode: code, errorMessage: message, errorRetryable: retryable, retryAfterSec }
    ).catch(() => {});

    runner.emitEvent(id, 'error', { code, message, retryable, retryAfterSec });
  } finally {
    runner.unregister(id);
  }
}
