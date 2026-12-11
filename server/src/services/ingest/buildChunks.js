import { unionRects, verticalOverlap, isValidRect } from './normalizeRect.js';
import * as C from './constants.js';
import { chunkId } from '../../utils/ids.js';

const SHY = String.fromCharCode(173); // soft hyphen

function joinItems(items, pageW) {
  let text = '';
  let prev = null;
  for (const it of items) {
    if (prev) {
      const gapPts = (it.rect.x - (prev.rect.x + prev.rect.w)) * pageW + 2 * C.PAD_RATIO * prev.fontSize;
      if (gapPts > 0.12 * prev.fontSize && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
    }
    text += it.str;
    prev = it;
  }
  return text.normalize('NFKC').split(SHY).join('').replace(/ +/g, ' ').trim();
}

function makeLine(items, page, extra = {}) {
  const text = joinItems(items, page.width);
  if (!text) return null;
  const rect = unionRects(items.map((i) => i.rect));
  if (!rect) return null;
  const chars = items.reduce((s, i) => s + i.str.length, 0) || 1;
  const fontSize = items.reduce((s, i) => s + i.fontSize * i.str.length, 0) / chars;
  return {
    page: page.number,
    text,
    rect,
    fontSize,
    chars: text.length,
    centerY: rect.y + rect.h / 2,
    isFurniture: false,
    column: 0,
    ...extra,
  };
}

function horizontalOverlap(a, b) {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const overlap = Math.max(0, right - left);
  const minW = Math.min(a.w, b.w);
  return minW > 0 ? overlap / minW : 0;
}

function buildVerticalLines(verticalItems, page) {
  if (!verticalItems.length) return [];
  const sorted = [...verticalItems].sort((a, b) => a.rect.x - b.rect.x || a.rect.y - b.rect.y);
  const bands = [];
  for (const it of sorted) {
    const g = bands.find((b) => horizontalOverlap(b.rect, it.rect) >= 0.45);
    if (g) {
      g.items.push(it);
      g.rect = unionRects([g.rect, it.rect]);
    } else {
      bands.push({ items: [it], rect: it.rect });
    }
  }
  const lines = [];
  for (const b of bands) {
    // Keep nearby rotated fragments together; split if far apart vertically (> 15% of page height)
    const byY = b.items.sort((a, c) => a.rect.y - c.rect.y);
    let cur = [byY[0]];
    for (let i = 1; i < byY.length; i++) {
      const prev = byY[i - 1];
      const it = byY[i];
      if (it.rect.y - (prev.rect.y + prev.rect.h) > 0.08) {
        const line = makeVerticalLine(cur, page);
        if (line) lines.push(line);
        cur = [it];
      } else {
        cur.push(it);
      }
    }
    const line = makeVerticalLine(cur, page);
    if (line) lines.push(line);
  }
  return lines;
}

function makeVerticalLine(items, page) {
  const text = items
    .map((it) => it.str.trim())
    .filter(Boolean)
    .join(' ')
    .normalize('NFKC')
    .replace(/ +/g, ' ')
    .trim();
  if (!text) return null;
  const rect = unionRects(items.map((i) => i.rect));
  if (!rect) return null;
  const chars = items.reduce((s, i) => s + i.str.length, 0) || 1;
  const fontSize = items.reduce((s, i) => s + i.fontSize * i.str.length, 0) / chars;
  return {
    page: page.number,
    text,
    rect,
    fontSize,
    chars: text.length,
    centerY: rect.y + rect.h / 2,
    isFurniture: false,
    isVertical: true,
    column: 0,
  };
}

function isSmallScriptGroup(g) {
  const totalLen = g.items.reduce((s, it) => s + it.str.trim().length, 0);
  return totalLen > 0 && totalLen <= 10;
}

function canAttachScriptGroup(scriptGroup, mainGroup, pageW) {
  if (scriptGroup === mainGroup) return false;
  if (scriptGroup.maxFont > mainGroup.maxFont * 0.92) return false;
  const cy = scriptGroup.rect.y + scriptGroup.rect.h / 2;
  const nearY = cy >= mainGroup.rect.y - mainGroup.rect.h * 0.5 && cy <= mainGroup.rect.y + mainGroup.rect.h * 1.5;
  if (!nearY) return false;
  const hGapPts =
    Math.max(
      mainGroup.rect.x - (scriptGroup.rect.x + scriptGroup.rect.w),
      scriptGroup.rect.x - (mainGroup.rect.x + mainGroup.rect.w),
      0
    ) * pageW;
  return hGapPts <= 2.0 * mainGroup.maxFont;
}

export function buildLines(page) {
  const horizontalItems = page.items.filter((it) => it.isHorizontal !== false);
  const verticalItems = page.items.filter((it) => it.isHorizontal === false);

  const items = [...horizontalItems].sort((a, b) => a.rect.y + a.rect.h / 2 - (b.rect.y + b.rect.h / 2));
  const rawGroups = [];
  for (const it of items) {
    const g = rawGroups[rawGroups.length - 1];
    if (g && verticalOverlap(g.rect, it.rect) >= C.LINE_OVERLAP_MIN) {
      g.items.push(it);
      g.rect = unionRects([g.rect, it.rect]);
      g.maxFont = Math.max(g.maxFont, it.fontSize);
    } else {
      rawGroups.push({ items: [it], rect: it.rect, maxFont: it.fontSize });
    }
  }

  // Merge raised superscript / lowered subscript groups into their nearest base equation line
  const mergedAway = new Set();
  for (let i = 0; i < rawGroups.length; i++) {
    const sg = rawGroups[i];
    if (!isSmallScriptGroup(sg)) continue;
    let bestTarget = null;
    let bestDy = Infinity;
    for (let j = Math.max(0, i - 3); j <= Math.min(rawGroups.length - 1, i + 3); j++) {
      if (i === j || mergedAway.has(j)) continue;
      const cand = rawGroups[j];
      if (!canAttachScriptGroup(sg, cand, page.width)) continue;
      const dy = Math.abs(sg.rect.y + sg.rect.h / 2 - (cand.rect.y + cand.rect.h / 2));
      if (dy < bestDy) {
        bestDy = dy;
        bestTarget = cand;
      }
    }
    if (bestTarget) {
      bestTarget.items.push(...sg.items);
      bestTarget.rect = unionRects([bestTarget.rect, sg.rect]);
      bestTarget.maxFont = Math.max(bestTarget.maxFont, sg.maxFont);
      mergedAway.add(i);
    }
  }
  const groups = rawGroups.filter((_, idx) => !mergedAway.has(idx));

  const lines = [];
  for (let rowIdx = 0; rowIdx < groups.length; rowIdx++) {
    const g = groups[rowIdx];
    const sorted = g.items.sort((a, b) => a.rect.x - b.rect.x);
    const cells = [];
    let cur = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const p = sorted[i - 1];
      const it = sorted[i];
      const gapPts = (it.rect.x - (p.rect.x + p.rect.w)) * page.width;
      if (gapPts > C.LINE_SPLIT_GAP_EM * Math.max(p.fontSize, it.fontSize)) {
        cells.push(cur);
        cur = [it];
      } else {
        cur.push(it);
      }
    }
    cells.push(cur);

    const rowKey = `${page.number}:${rowIdx}`;
    for (const cellItems of cells) {
      const line = makeLine(cellItems, page, {
        rowKey: cells.length >= 2 ? rowKey : undefined,
        rowCellCount: cells.length,
      });
      if (line) lines.push(line);
    }
  }

  lines.push(...buildVerticalLines(verticalItems, page));
  return lines;
}

export function medianFontSize(allLines) {
  const pairs = allLines.filter((l) => !l.isFurniture && !l.isVertical).map((l) => [l.fontSize, l.chars]);
  pairs.sort((a, b) => a[0] - b[0]);
  const total = pairs.reduce((s, p) => s + p[1], 0);
  let acc = 0;
  for (const [fs, c] of pairs) {
    acc += c;
    if (acc >= total / 2) return fs;
  }
  return 10;
}

const BULLET_RE = /^([-*•◦▪‣–—]|[0-9]{1,3}[.)]|[a-zA-Z][.)]|[(][0-9a-zA-Z]{1,3}[)]) /;
const CAPTION_RE = /^(figure|fig[.]|table) *[0-9]+/i;
const NUM_HEADING_RE = /^[0-9]+([.][0-9]+)+[.]? +[A-Z]/;
const SENTENCE_END_RE = /[.?!:)”]$/;
const PAGE_NUMBER_RE = /^[0-9]{1,4}$/;
const MATH_HINT_RE = /[=+\-*/^_∑∏∫√≈≠≤≥±×÷α-ωΑ-Ω{}()[\]]/;

function lineKind(line, bodySize) {
  if (line.isVertical) return 'caption';
  const t = line.text;
  if (CAPTION_RE.test(t)) return 'caption';
  const big = line.fontSize >= bodySize * C.HEADING_FONT_RATIO && t.length <= 200;
  const letters = t.replace(/[^A-Za-z]/g, '');
  const allCaps = letters.length >= 3 && letters === letters.toUpperCase() && t.length <= 80;
  const numbered = NUM_HEADING_RE.test(t) && t.length <= 60 && !SENTENCE_END_RE.test(t);
  if (big || allCaps || numbered) return 'heading';
  if (BULLET_RE.test(t)) return 'list_item';
  return 'paragraph';
}

function shouldBreak(prev, line, kind, cur, page) {
  if (line.isVertical || prev.isVertical) return true;
  if (line.column !== prev.column) return true;
  if (kind === 'caption' || kind === 'list_item') return true;
  if (cur.kind === 'heading') {
    if (kind !== 'heading') return true;
    return Math.abs(line.fontSize - prev.fontSize) > prev.fontSize * 0.1;
  }
  if (kind === 'heading') return true;
  const dy = (line.centerY - prev.centerY) * page.height;
  if (dy > C.PARA_GAP_FACTOR * prev.fontSize || dy < -0.5 * prev.fontSize) return true;
  if (Math.abs(line.fontSize - prev.fontSize) > prev.fontSize * 0.15) {
    // Allow inline small formula tokens / subscripts / symbols to stay inside their equation/paragraph
    const inlineMath =
      (line.text.length <= 24 && MATH_HINT_RE.test(line.text)) ||
      (prev.text.length <= 24 && MATH_HINT_RE.test(prev.text));
    if (!inlineMath) return true;
  }
  const indent = (line.rect.x - cur.lines[0].rect.x) * page.width;
  if (cur.kind === 'paragraph' && indent > prev.fontSize && SENTENCE_END_RE.test(prev.text)) return true;
  const size = cur.lines.reduce((s, l) => s + l.text.length, 0);
  if (size + line.text.length > C.MAX_CHUNK_CHARS && SENTENCE_END_RE.test(prev.text)) return true;
  return false;
}

function joinLines(lines) {
  let text = '';
  for (const l of lines) {
    if (!text) text = l.text;
    else if (text.endsWith('-') && /^[a-z]/.test(l.text)) text = text.slice(0, -1) + l.text;
    else text += ' ' + l.text;
  }
  return text;
}

function finishBlock(cur, pageNumber, index) {
  const text = joinLines(cur.lines).trim();
  const rects = cur.lines.map((l) => l.rect).filter(isValidRect);
  const bbox = unionRects(rects);
  if (text.length < 2 || !bbox || PAGE_NUMBER_RE.test(text)) return null;
  const chars = cur.lines.reduce((s, l) => s + l.chars, 0) || 1;
  const fontSize = cur.lines.reduce((s, l) => s + l.fontSize * l.chars, 0) / chars;
  return {
    chunkId: chunkId(pageNumber, index),
    page: pageNumber,
    type: cur.kind,
    text,
    rects,
    bbox,
    fontSize,
    column: cur.lines[0].column,
  };
}

/**
 * Group consecutive multi-cell rows (`rowKey`) that represent tabular grids rather than 2-column prose.
 * Returns { tableBlocks: Array<{ y, rows, rects, bbox, fontSize }>, usedLineSet: Set }.
 */
function extractTableGroups(lines, page, bodySize) {
  const byRow = new Map();
  for (const l of lines) {
    if (!l.rowKey || l.isVertical) continue;
    if (!byRow.has(l.rowKey)) byRow.set(l.rowKey, []);
    byRow.get(l.rowKey).push(l);
  }

  const multiRows = [...byRow.values()]
    .map((cells) => {
      const sorted = [...cells].sort((a, b) => a.rect.x - b.rect.x);
      const rect = unionRects(sorted.map((c) => c.rect));
      return { cells: sorted, rect, centerY: rect ? rect.y + rect.h / 2 : 0 };
    })
    .filter((r) => r.cells.length >= 2 && r.rect)
    .sort((a, b) => a.centerY - b.centerY);

  const isTabularRow = (r) => {
    if (r.cells.length >= 3) return true;
    // Two columns: only classify as table if cells are narrow/short (not wide 2-column running prose)
    const maxW = Math.max(...r.cells.map((c) => c.rect.w));
    const maxChars = Math.max(...r.cells.map((c) => c.text.length));
    return maxW < 0.34 && maxChars <= 42;
  };

  const candidateRows = multiRows.filter(isTabularRow);
  const runs = [];
  let cur = [];
  for (const r of candidateRows) {
    const prev = cur.at(-1);
    if (prev) {
      const dyPts = (r.centerY - prev.centerY) * page.height;
      const sameSpan = horizontalOverlap(prev.rect, r.rect) >= 0.35;
      if (dyPts <= Math.max(bodySize, 10) * 3.8 && sameSpan) {
        cur.push(r);
        continue;
      }
    }
    if (cur.length >= 2) runs.push(cur);
    cur = [r];
  }
  if (cur.length >= 2) runs.push(cur);

  // Confirm column alignment across >= 2 rows so stray short captions don't trigger false positives
  const tableGroups = [];
  const usedLines = new Set();
  for (const run of runs) {
    const colXs = run.flatMap((r) => r.cells.map((c) => c.rect.x));
    const alignedClusters = [];
    for (const x of [...colXs].sort((a, b) => a - b)) {
      const hit = alignedClusters.find((cl) => Math.abs(cl.mean - x) < 0.045);
      if (hit) {
        hit.xs.push(x);
        hit.mean = hit.xs.reduce((s, v) => s + v, 0) / hit.xs.length;
      } else {
        alignedClusters.push({ xs: [x], mean: x });
      }
    }
    if (alignedClusters.length < 2) continue;

    // Require at least 2 distinct columns that appear in multiple rows
    const reusableCols = alignedClusters.filter((cl) => cl.xs.length >= 2);
    if (reusableCols.length < 2) continue;

    reusableCols.sort((a, b) => a.mean - b.mean);
    for (const r of run) {
      for (const c of r.cells) usedLines.add(c);
    }
    tableGroups.push({ run, colCenters: reusableCols.map((c) => c.mean) });
  }

  return { tableGroups, usedLines };
}

function formatTableChunks(group, pageNumber, startIdx) {
  const { run, colCenters } = group;
  const colCount = Math.max(colCenters.length, ...run.map((r) => r.cells.length));

  const formatRow = (row) => {
    const slots = new Array(colCount).fill('');
    for (const cell of row.cells) {
      let bestCol = 0;
      let bestDist = Infinity;
      for (let i = 0; i < colCenters.length; i++) {
        const d = Math.abs(cell.rect.x - colCenters[i]);
        if (d < bestDist) {
          bestDist = d;
          bestCol = i;
        }
      }
      const clean = cell.text.replace(/\|/g, '\\|').trim();
      slots[bestCol] = slots[bestCol] ? `${slots[bestCol]} ${clean}` : clean;
    }
    return `| ${slots.join(' | ')} |`;
  };

  const allRowTexts = run.map(formatRow);
  const headerLine = allRowTexts[0];
  const sepLine = `| ${new Array(colCount).fill('---').join(' | ')} |`;
  const dataRows = allRowTexts.slice(1);

  const chunks = [];
  let batchRows = [];
  let batchSourceRows = [];
  let charAcc = headerLine.length + sepLine.length + 2;

  const flushBatch = () => {
    if (!batchSourceRows.length) return;
    const rowsForRect = chunks.length === 0 ? [run[0], ...batchSourceRows] : batchSourceRows;
    const rects = rowsForRect.flatMap((r) => r.cells.map((c) => c.rect)).filter(isValidRect);
    const bbox = unionRects(rects);
    if (!bbox) return;
    const text = [headerLine, sepLine, ...batchRows].join('\n');
    const allCells = rowsForRect.flatMap((r) => r.cells);
    const chars = allCells.reduce((s, c) => s + c.chars, 0) || 1;
    const fontSize = allCells.reduce((s, c) => s + c.fontSize * c.chars, 0) / chars;
    chunks.push({
      chunkId: chunkId(pageNumber, startIdx + chunks.length),
      page: pageNumber,
      type: 'table',
      text,
      rects,
      bbox,
      fontSize,
      column: 0,
      _sortY: rowsForRect[0].centerY,
    });
    batchRows = [];
    batchSourceRows = [];
    charAcc = headerLine.length + sepLine.length + 2;
  };

  for (let i = 0; i < dataRows.length; i++) {
    const rowStr = dataRows[i];
    if (batchRows.length > 0 && charAcc + rowStr.length + 1 > C.MAX_CHUNK_CHARS) {
      flushBatch();
    }
    batchRows.push(rowStr);
    batchSourceRows.push(run[i + 1]);
    charAcc += rowStr.length + 1;
  }
  flushBatch();

  // Edge case: 1-row edge shouldn't happen since run.length >= 2, but safe fallback
  return chunks;
}

export function buildChunksForPage(page, orderedLines, bodySize, startOrder) {
  const lineOrder = new Map(orderedLines.map((l, idx) => [l, idx]));
  const { tableGroups, usedLines } = extractTableGroups(orderedLines, page, bodySize);
  const proseLines = orderedLines.filter((l) => !usedLines.has(l));

  const rawProseBlocks = [];
  let cur = null;
  let prev = null;
  const flush = () => {
    if (!cur) return;
    rawProseBlocks.push(cur);
    cur = null;
  };

  for (const line of proseLines) {
    const kind = lineKind(line, bodySize);
    if (cur && shouldBreak(prev, line, kind, cur, page)) flush();
    if (!cur) cur = { kind, lines: [line] };
    else cur.lines.push(line);
    prev = line;
  }
  flush();

  const combinedEntries = [
    ...rawProseBlocks.map((b) => ({
      kind: 'prose',
      block: b,
      orderIdx: lineOrder.get(b.lines[0]) ?? 0,
    })),
    ...tableGroups.map((g) => ({
      kind: 'table',
      group: g,
      orderIdx: Math.min(...g.run.flatMap((r) => r.cells.map((c) => lineOrder.get(c) ?? Infinity))),
    })),
  ].sort((a, b) => a.orderIdx - b.orderIdx);

  const chunks = [];
  for (const entry of combinedEntries) {
    if (entry.kind === 'table') {
      const tChunks = formatTableChunks(entry.group, page.number, chunks.length);
      for (const tc of tChunks) {
        delete tc._sortY;
        chunks.push(tc);
      }
    } else {
      const c = finishBlock(entry.block, page.number, chunks.length);
      if (c) chunks.push(c);
    }
  }

  chunks.forEach((c, i) => {
    c.order = startOrder + i;
  });
  return chunks;
}
