const tokenize = (str) => {
  const s = String(str);
  const words = s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  const acronyms = (s.match(/\b[A-Z][A-Z0-9]{1,}\b/g) || []).map((a) => a.toLowerCase());
  return new Set([...words, ...acronyms]);
};

const numbersIn = (str) => new Set(String(str).match(/\d[\d,.]*\d|\d/g) || []);

/**
 * 'high' when the cited chunks plausibly support the segment, 'low' otherwise
 * (the UI draws a dashed highlight for 'low' so users double-check it).
 *  - not enough shared vocabulary with the cited text => low
 *  - a number in the explanation that never appears in the cited text => low
 */
export function computeConfidence(segmentText, citedChunks, { level, mode } = {}) {
  if (!citedChunks || citedChunks.length === 0) return 'low';

  const segWords = tokenize(segmentText);
  if (segWords.size === 0) return 'high';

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
  const threshold = mode === 'simplify' || level === 'beginner' ? 0.14 : hasRegions ? 0.16 : 0.25;
  if (numer / denom < threshold) return 'low';

  const chunkNums = numbersIn(chunkText);
  for (const n of numbersIn(segmentText)) {
    if (n.length >= 2 && !chunkNums.has(n)) return 'low';
  }
  return 'high';
}
