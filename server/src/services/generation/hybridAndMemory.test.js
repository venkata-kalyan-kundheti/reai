import { describe, it, expect, afterEach } from 'vitest';
import { rankHybrid, assembleContext } from './context.js';
import { evaluateConfidence, computeConfidence } from './confidence.js';
import { buildAskPrompt } from '../llm/prompts.js';
import { cosineSimilarity, _setEmbedderForTests } from '../llm/embeddings.js';

describe('hybrid retrieval, multi-turn memory, and smarter confidence', () => {
  afterEach(() => {
    _setEmbedderForTests(null);
  });

  it('rankHybrid matches synonyms/paraphrases via local semantic fallback when no vector embeddings exist', () => {
    const chunks = [
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'paragraph', text: 'The UI uses dark mode CSS tokens for buttons.' },
      { chunkId: 'c_1_1', page: 1, order: 1, type: 'paragraph', text: 'Memoization and rate-limiting prevent server overload under traffic spikes.' },
      { chunkId: 'c_1_2', page: 1, order: 2, type: 'paragraph', text: 'MongoDB stores document metadata with TTL expiration.' },
    ];

    const hits = rankHybrid(chunks, 'how does caching stop overload?');
    expect(hits[0].chunkId).toBe('c_1_1');
  });

  it('rankHybrid fuses dense embedding cosine similarity with BM25 via RRF', () => {
    const chunks = [
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'paragraph', text: 'Unrelated generic intro paragraph.', embedding: [1, 0, 0] },
      { chunkId: 'c_1_1', page: 1, order: 1, type: 'paragraph', text: 'Attention mechanisms weight token pairs dynamically.', embedding: [0.05, 0.99, 0] },
    ];

    expect(cosineSimilarity([0, 1, 0], [0.05, 0.99, 0])).toBeGreaterThan(0.95);
    const hits = rankHybrid(chunks, 'contextual weighting', { queryEmbedding: [0, 1, 0], limit: 2 });
    expect(hits[0].chunkId).toBe('c_1_1');
  });

  it('assembleContext includes priorTurn chunks and buildAskPrompt formats recent Q&A turns', () => {
    const chunks = [
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'heading', text: 'Pipeline Stages' },
      { chunkId: 'c_1_1', page: 1, order: 1, type: 'paragraph', text: 'Stage 3 handles instruction decode and register fetch.' },
      { chunkId: 'c_1_2', page: 1, order: 2, type: 'paragraph', text: 'Forwarding resolves RAW hazards without stalling.' },
    ];

    const { chunks: ctx } = assembleContext(chunks, {
      priorTurn: [chunks[1]],
      query: 'Why does that avoid a stall?',
      neighbourRadius: 1,
    });
    expect(ctx.map((c) => c.chunkId)).toContain('c_1_1');

    const prompt = buildAskPrompt({
      question: 'Why does that avoid a stall?',
      chunks: ctx,
      previousTurns: [
        {
          question: 'What happens in stage 3?',
          answerSummary: 'Stage 3 decodes instructions and reads registers.',
          sources: ['c_1_1'],
        },
      ],
    });
    expect(prompt).toContain('RECENT Q&A CONVERSATION HISTORY');
    expect(prompt).toContain('What happens in stage 3?');
    expect(prompt).toContain('[sources: c_1_1]');
  });

  it('evaluateConfidence returns actionable reasons on uncited claims and numeric mismatches', () => {
    const uncited = evaluateConfidence('This introduces a major bottleneck.', [], { type: 'paragraph' });
    expect(uncited.confidence).toBe('low');
    expect(uncited.reason).toMatch(/No source chunks cited/i);

    const numMismatch = evaluateConfidence(
      'Latency dropped by 85 percent across 12 nodes.',
      [{ type: 'paragraph', text: 'Latency dropped across 12 nodes.' }]
    );
    expect(numMismatch.confidence).toBe('low');
    expect(numMismatch.reason).toContain('85');

    const beginnerAnalogy = computeConfidence(
      'Think of the multiplexer like a railroad track switch routing trains onto the main line.',
      [{ type: 'paragraph', text: 'A multiplexer selects one input signal onto the output line.' }],
      { level: 'beginner' }
    );
    expect(beginnerAnalogy).toBe('high');
  });
});
