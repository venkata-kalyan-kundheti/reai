import { segmentSchema } from '../../schemas/segment.js';
import { logger } from '../../utils/logger.js';

function parseNdjsonLine(rawLine, validChunkIdsSet = null) {
  let line = String(rawLine || '').trim();
  // Strip markdown code fences and stray array brackets/commas
  line = line.replace(/^```json\s*/i, '').replace(/^```\s*/, '').replace(/```$/, '').trim();
  if (line.startsWith('[')) line = line.slice(1).trim();
  line = line.replace(/,\s*$/, '').replace(/\]\s*$/, '').trim();

  if (!line || line === '[' || line === ']') return null;

  try {
    const obj = JSON.parse(line);
    // Normalize common type synonyms
    if (obj.type === 'header' || obj.type === 'subheading') obj.type = 'heading';
    if (obj.type === 'point' || obj.type === 'item') obj.type = 'bullet';

    const validated = segmentSchema.safeParse(obj);
    if (!validated.success) {
      logger.warn({ err: validated.error, line }, 'Dropping invalid segment schema');
      return null;
    }

    const seg = validated.data;
    if (validChunkIdsSet) {
      seg.sources = seg.sources.filter((s) => validChunkIdsSet.has(s));
    }
    return seg;
  } catch {
    // Skip malformed line
    return null;
  }
}

export async function* parseNdjsonStream(asyncIterable, validChunkIdsSet = null) {
  let buffer = '';

  for await (const chunk of asyncIterable) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      const seg = parseNdjsonLine(rawLine, validChunkIdsSet);
      if (seg) yield seg;
    }
  }

  const finalSeg = parseNdjsonLine(buffer, validChunkIdsSet);
  if (finalSeg) yield finalSeg;
}
