import React from 'react';
import katex from 'katex';

function renderLatexHtml(expr, displayMode = false) {
  try {
    return katex.renderToString(String(expr || '').trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return null;
  }
}

function renderInlineTokens(str, keyPrefix = 'in') {
  const tokens = String(str || '').split(
    /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\\\([^)]+?\\\)|(?<!\\)\$[^$\n]+?(?<!\\)\$)/g
  );

  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    if (!tok) return null;

    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={key} style={{ color: '#ffffff', fontWeight: 600 }}>
          {renderInlineTokens(tok.slice(2, -2), key)}
        </strong>
      );
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2 && !tok.startsWith('**')) {
      return (
        <em key={key} style={{ color: '#e2e8f0' }}>
          {tok.slice(1, -1)}
        </em>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={key} className="segment-inline-code">
          {tok.slice(1, -1)}
        </code>
      );
    }
    if ((tok.startsWith('$') && tok.endsWith('$') && tok.length > 2) || (tok.startsWith('\\(') && tok.endsWith('\\)'))) {
      const expr = tok.startsWith('$') ? tok.slice(1, -1) : tok.slice(2, -2);
      // Avoid mis-parsing plain currency like "$10 and $20"
      if (tok.startsWith('$') && /^\d[\d,.\s]*$/.test(expr.trim())) {
        return tok;
      }
      const html = renderLatexHtml(expr, false);
      if (html) {
        return (
          <span
            key={key}
            className="segment-math-inline"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
    }
    return tok.replace(/\\\$/g, '$');
  });
}

function renderInlineWithLead(text, boldLeadPrefix = false, keyPrefix = 'p') {
  const str = String(text || '');
  if (boldLeadPrefix && !str.startsWith('**')) {
    const colonIdx = str.indexOf(': ');
    if (colonIdx > 1 && colonIdx <= 48 && !str.slice(0, colonIdx).includes('.') && !str.slice(0, colonIdx).includes('$')) {
      return (
        <>
          <strong style={{ color: '#ffffff', fontWeight: 600 }}>{str.slice(0, colonIdx + 1)}</strong>{' '}
          {renderInlineTokens(str.slice(colonIdx + 2), keyPrefix)}
        </>
      );
    }
  }
  return renderInlineTokens(str, keyPrefix);
}

function parseMarkdownTable(lines) {
  if (lines.length < 2) return null;
  const splitRow = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.replace(/\\\|/g, '|').trim());

  const headers = splitRow(lines[0]);
  const sep = splitRow(lines[1]);
  if (headers.length < 1 || sep.length < headers.length) return null;
  if (!sep.every((c) => /^:?-{2,}:?$/.test(c))) return null;

  const rows = lines.slice(2).map(splitRow);
  return { headers, rows };
}

function splitBlocks(rawText) {
  const str = String(rawText || '');
  // Extract fenced code blocks and display math blocks ($$...$$ or \[...\]) first
  const segments = str.split(/(```[\w-]*\n[\s\S]*?```|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\])/g);
  const blocks = [];

  for (const part of segments) {
    if (!part) continue;
    if (part.startsWith('```') && part.endsWith('```')) {
      const firstNl = part.indexOf('\n');
      const lang = firstNl > 3 ? part.slice(3, firstNl).trim() : '';
      const code = firstNl >= 0 ? part.slice(firstNl + 1, -3) : part.slice(3, -3);
      blocks.push({ kind: 'code', lang, code: code.replace(/\n$/, '') });
      continue;
    }
    if ((part.startsWith('$$') && part.endsWith('$$')) || (part.startsWith('\\[') && part.endsWith('\\]'))) {
      const expr = part.slice(2, -2);
      blocks.push({ kind: 'math', expr });
      continue;
    }

    // Group Markdown tables inside plain text slices
    const lines = part.split('\n');
    let idx = 0;
    let textBuf = [];
    const flushText = () => {
      const joined = textBuf.join('\n').trim();
      if (joined) blocks.push({ kind: 'text', text: joined });
      textBuf = [];
    };

    while (idx < lines.length) {
      if (
        idx + 1 < lines.length &&
        lines[idx].trim().includes('|') &&
        /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(lines[idx + 1])
      ) {
        flushText();
        const tableLines = [lines[idx], lines[idx + 1]];
        idx += 2;
        while (idx < lines.length && lines[idx].trim().includes('|')) {
          tableLines.push(lines[idx]);
          idx++;
        }
        const parsed = parseMarkdownTable(tableLines);
        if (parsed) blocks.push({ kind: 'table', ...parsed });
        else blocks.push({ kind: 'text', text: tableLines.join('\n') });
        continue;
      }
      textBuf.push(lines[idx]);
      idx++;
    }
    flushText();
  }
  return blocks;
}

/**
 * Render rich explanation text with inline/display KaTeX math, fenced code blocks,
 * Markdown tables, bold/italic, and inline code while preserving optional badges inline on the final text line.
 */
export function renderRichSegmentContent(text, { boldLeadPrefix = false, trailingBadges = null } = {}) {
  const blocks = splitBlocks(text);
  if (!blocks.length) return trailingBadges;

  // Fast path: single inline text block (no newlines/tables/code/display-math) stays pure inline span
  if (blocks.length === 1 && blocks[0].kind === 'text' && !blocks[0].text.includes('\n')) {
    return (
      <>
        {renderInlineWithLead(blocks[0].text, boldLeadPrefix, 's0')}
        {trailingBadges}
      </>
    );
  }

  return (
    <>
      {blocks.map((blk, bi) => {
        const isLast = bi === blocks.length - 1;
        if (blk.kind === 'code') {
          return (
            <React.Fragment key={`b-${bi}`}>
              <pre className="segment-code-block">
                {blk.lang && <div className="segment-code-lang">{blk.lang}</div>}
                <code>{blk.code}</code>
              </pre>
              {isLast && trailingBadges}
            </React.Fragment>
          );
        }
        if (blk.kind === 'math') {
          const html = renderLatexHtml(blk.expr, true);
          return (
            <React.Fragment key={`b-${bi}`}>
              {html ? (
                <div className="segment-math-block" dangerouslySetInnerHTML={{ __html: html }} />
              ) : (
                <pre className="segment-code-block"><code>{blk.expr}</code></pre>
              )}
              {isLast && trailingBadges}
            </React.Fragment>
          );
        }
        if (blk.kind === 'table') {
          return (
            <React.Fragment key={`b-${bi}`}>
              <div className="segment-table-wrap">
                <table className="segment-table">
                  <thead>
                    <tr>
                      {blk.headers.map((h, hi) => (
                        <th key={hi}>{renderInlineTokens(h, `th-${bi}-${hi}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {blk.rows.map((row, ri) => (
                      <tr key={ri}>
                        {blk.headers.map((_, ci) => (
                          <td key={ci}>{renderInlineTokens(row[ci] || '', `td-${bi}-${ri}-${ci}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {isLast && trailingBadges}
            </React.Fragment>
          );
        }

        const subLines = blk.text.split('\n');
        return (
          <React.Fragment key={`b-${bi}`}>
            {subLines.map((line, li) => {
              const isVeryLast = isLast && li === subLines.length - 1;
              return (
                <React.Fragment key={`l-${bi}-${li}`}>
                  {li > 0 && <br />}
                  {renderInlineWithLead(line, bi === 0 && li === 0 && boldLeadPrefix, `t-${bi}-${li}`)}
                  {isVeryLast && trailingBadges}
                </React.Fragment>
              );
            })}
          </React.Fragment>
        );
      })}
    </>
  );
}
