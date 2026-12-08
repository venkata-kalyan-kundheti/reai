import mongoose from 'mongoose';
import { Generation } from '../models/Generation.js';
import { HttpError } from '../utils/httpError.js';
import { toHttpError } from '../utils/llmHttp.js';
import { consumeGuestQuota } from '../utils/guestQuota.js';
import { askFollowupSchema, simplifyFollowupSchema } from '../schemas/api.js';
import { askQuestion } from '../services/generation/ask.js';
import { simplifySegment } from '../services/generation/simplify.js';
import { env } from '../config/env.js';

async function loadOwnedGeneration(req) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'GENERATION_NOT_FOUND', 'Generation not found');
  const gen = await Generation.findOne({ _id: id, ownerGuestId: req.guestId }).select('_id status');
  if (!gen) throw new HttpError(404, 'GENERATION_NOT_FOUND', 'Generation not found');
  return gen;
}

const INTERACTIVE_DEADLINE_MS = 90_000;

/**
 * Abort the upstream LLM call if the browser goes away (saves quota) or if the whole
 * interactive request (queue wait + retries + generation) exceeds a hard deadline.
 */
function interactiveSignal(res) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort('deadline'), INTERACTIVE_DEADLINE_MS);
  timer.unref?.();
  const onClose = () => {
    clearTimeout(timer);
    if (!res.writableEnded) ac.abort('client-closed');
  };
  res.on('close', onClose);
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      res.off('close', onClose);
    },
  };
}

function mapError(err, signal) {
  if (signal.reason === 'deadline') {
    return new HttpError(504, 'TIMEOUT', 'The AI service took too long. Please try again.');
  }
  return toHttpError(err);
}

async function runInteractiveFollowup(req, res, schema, buildArgs, runnerFn) {
  const gen = await loadOwnedGeneration(req);
  const body = schema.parse(req.body);
  consumeGuestQuota(req.guestId, 'ask', env.ASKS_PER_10_MIN);

  const { signal, cleanup } = interactiveSignal(res);
  try {
    const followup = await runnerFn({
      generationId: gen._id,
      ...buildArgs(body),
      signal,
    });
    res.json({ followup });
  } catch (err) {
    throw mapError(err, signal);
  } finally {
    cleanup();
  }
}

export async function handleAsk(req, res) {
  return runInteractiveFollowup(
    req,
    res,
    askFollowupSchema,
    (body) => ({
      question: body.question,
      selectionText: body.selectionText,
      selectionRect: body.selectionRect,
      anchorSegmentId: body.anchorSegmentId,
    }),
    askQuestion
  );
}

export async function handleSimplify(req, res) {
  return runInteractiveFollowup(
    req,
    res,
    simplifyFollowupSchema,
    (body) => ({ segmentId: body.segmentId }),
    simplifySegment
  );
}
