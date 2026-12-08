import { describe, it, expect } from 'vitest';
import { parseNdjsonStream } from './ndjsonParser.js';

async function* chunksOf(arr) {
  for (const item of arr) yield item;
}

async function collect(gen) {
  const out = [];
  for await (const item of gen) out.push(item);
  return out;
}

describe('parseNdjsonStream', () => {
  it('parses chunked NDJSON lines and flushes a final line without a trailing newline', async () => {
    const raw = chunksOf([
      '```json\n{"type":"header","depth":1,"text":"Intro","sources":["c_1_0"]}\n',
      '{"type":"point","depth":1,"text":"Key idea",',
      '"sources":["c_1_1","c_9_9"]}\n',
      '{"type":"paragraph","depth":1,"text":"Trailing summary","sources":["c_1_0"]}',
    ]);

    const valid = new Set(['c_1_0', 'c_1_1']);
    const segs = await collect(parseNdjsonStream(raw, valid));

    expect(segs).toEqual([
      { type: 'heading', depth: 1, text: 'Intro', sources: ['c_1_0'] },
      { type: 'bullet', depth: 1, text: 'Key idea', sources: ['c_1_1'] },
      { type: 'paragraph', depth: 1, text: 'Trailing summary', sources: ['c_1_0'] },
    ]);
  });

  it('skips malformed lines, code fences, and array brackets safely', async () => {
    const raw = chunksOf([
      '[\n',
      'not valid json\n',
      '{"type":"paragraph","text":"Valid line","sources":["r_1_0"]},\n',
      ']\n',
      '```',
    ]);

    const segs = await collect(parseNdjsonStream(raw));
    expect(segs).toEqual([
      { type: 'paragraph', depth: 1, text: 'Valid line', sources: ['r_1_0'] },
    ]);
  });
});
