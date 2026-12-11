import { describe, it, expect } from 'vitest';
import { buildLines, buildChunksForPage, medianFontSize } from './buildChunks.js';
import { orderLines } from './detectColumns.js';

const item = (str, x, y, w, h, fontSize = 10, isHorizontal = true) => ({
  str,
  rect: { x, y, w, h },
  fontSize,
  hasEOL: false,
  isHorizontal,
});

describe('table, formula, and rotated chart label ingestion', () => {
  it('groups multi-column tabular rows into structured Markdown table chunks without breaking 2-column prose', () => {
    const page = {
      number: 1,
      width: 600,
      height: 800,
      items: [
        // Table header + 3 rows across 3 columns
        item('Model', 0.10, 0.15, 0.08, 0.015),
        item('Latency', 0.35, 0.15, 0.09, 0.015),
        item('Accuracy', 0.60, 0.15, 0.10, 0.015),

        item('Flash', 0.10, 0.19, 0.07, 0.015),
        item('120ms', 0.35, 0.19, 0.08, 0.015),
        item('94.2%', 0.60, 0.19, 0.08, 0.015),

        item('Pro', 0.10, 0.23, 0.05, 0.015),
        item('450ms', 0.35, 0.23, 0.08, 0.015),
        item('97.8%', 0.60, 0.23, 0.08, 0.015),

        // Normal prose paragraph below
        item('The table above compares latency and accuracy across tiers.', 0.10, 0.35, 0.72, 0.015),
      ],
    };

    const lines = buildLines(page);
    const body = medianFontSize(lines);
    const chunks = buildChunksForPage(page, orderLines(lines), body, 0);

    const table = chunks.find((c) => c.type === 'table');
    expect(table).toBeDefined();
    expect(table.text).toContain('| Model | Latency | Accuracy |');
    expect(table.text).toContain('| Flash | 120ms | 94.2% |');
    expect(table.text).toContain('| Pro | 450ms | 97.8% |');
    expect(table.rects.length).toBeGreaterThanOrEqual(6);

    const prose = chunks.find((c) => c.type === 'paragraph');
    expect(prose).toBeDefined();
    expect(prose.text).toContain('compares latency and accuracy');
  });

  it('preserves rotated / vertical chart Y-axis labels as caption chunks instead of dropping them', () => {
    const page = {
      number: 1,
      width: 600,
      height: 800,
      items: [
        item('Latency (ms)', 0.05, 0.30, 0.02, 0.14, 10, false),
        item('Throughput chart compares request scaling under load.', 0.15, 0.60, 0.70, 0.016, 11, true),
      ],
    };

    const lines = buildLines(page);
    expect(lines.some((l) => l.isVertical && l.text.includes('Latency (ms)'))).toBe(true);
    const chunks = buildChunksForPage(page, orderLines(lines), 11, 0);
    expect(chunks.some((c) => c.type === 'caption' && c.text.includes('Latency (ms)'))).toBe(true);
    expect(chunks.some((c) => c.type === 'paragraph' && c.text.includes('Throughput chart'))).toBe(true);
  });

  it('keeps inline superscript/subscript math items grouped on their equation line', () => {
    const page = {
      number: 1,
      width: 600,
      height: 800,
      items: [
        item('E = mc', 0.10, 0.20, 0.08, 0.018, 12, true),
        item('2', 0.185, 0.193, 0.012, 0.012, 8, true), // raised superscript
        item('relates energy and mass.', 0.21, 0.20, 0.28, 0.018, 12, true),
      ],
    };

    const lines = buildLines(page);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toContain('E = mc');
    expect(lines[0].text).toContain('2');
    expect(lines[0].text).toContain('relates energy and mass.');
  });
});
