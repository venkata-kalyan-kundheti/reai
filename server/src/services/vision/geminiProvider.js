import { env, getVisionApiKeys, getArrowApiKeys } from '../../config/env.js';
import { generateStream, PRIORITY } from '../llm/geminiProvider.js';
import { classifyError } from '../llm/errors.js';
import { boxToRect } from './regions.js';

const REGION_ITEM = {
  type: 'OBJECT',
  properties: {
    id: { type: 'STRING' },
    parent_id: { type: 'STRING' },
    figure: { type: 'STRING' },
    label: { type: 'STRING' },
    role: { type: 'STRING' },
    description: { type: 'STRING' },
    seq: { type: 'INTEGER' },
    next: { type: 'ARRAY', items: { type: 'STRING' } },
    confidence: { type: 'STRING' },
    is_complex: { type: 'BOOLEAN' },
    shape_type: { type: 'STRING' },
    box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
  },
  required: ['label', 'box_2d'],
};

const SCHEMA = {
  type: 'OBJECT',
  properties: { regions: { type: 'ARRAY', items: REGION_ITEM } },
  required: ['regions'],
};

const IMAGE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    text_blocks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING' },
          role: { type: 'STRING' },
          box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
        },
        required: ['text', 'box_2d'],
      },
    },
    regions: { type: 'ARRAY', items: REGION_ITEM },
  },
  required: ['text_blocks', 'regions'],
};

const PART_RULES = `For every meaningful part of every figure/diagram/table return one region:
- id: short unique local ID for this part (e.g. "c1", "n1", "n2", "e1"). Use unique IDs even when multiple boxes share the same label.
- parent_id: the "id" of the outer container, swimlane, stage, or diagram region that encloses this part (empty if top-level).
- figure: short name of the overall diagram or figure (e.g. "Order Workflow", "CPU Architecture").
- label: exact text on or name of that part (e.g. "Register File", "ALU", "Validate Input", "Decision", "MUX").
- role: one of node, unit, edge, bus, label, control_signal, stage, container, diagram, table, legend, series, cell, region.
- description: clear concise sentence on what this part is, its inputs/outputs, and what it does.
- seq: the execution/flow step number if the figure shows a sequence or flow (1 = first step -> 2 -> 3 ...), otherwise 0.
- next: array of target "id"s (preferred) or exact labels of the parts this component sends data/control/workflow flow TO (empty if none).
- confidence: "low" if small, blurry, crowded, or uncertain, otherwise "high".
- is_complex: true ONLY on containers, stages, swimlanes, or diagrams that pack many internal sub-components or fine unreadable text needing a zoomed crop.
- shape_type: one of "rect", "diamond", "circle", "oval", "hexagon", "parallelogram", "cylinder", "trapezoid", "triangle", "arrow", "irregular". Match the drawn shape of this component so the renderer highlights its true geometry.
- box_2d: [ymin, xmin, ymax, xmax], integers from 0 to 1000, where (0,0) is top-left corner, y is vertical, x is horizontal.

CRITICAL DETECTION RULES:
1. DETECT EVERY COMPONENT & SUBREGION: Do not stop at outer swimlanes, phases, or stages. Detect the outer container/stage/diagram (with is_complex=true if dense) AND ALSO detect EVERY individual box, decision diamond, pill, database cylinder, icon, sub-unit, multiplexer (MUX), register, ALU, and control unit INSIDE it!
2. DETECT EVERY FLOW & EDGE: Detect connecting arrows, data paths, decision branches ("Yes"/"No"), feedback loops, forwarding paths, and labeled control signals as "edge" / "bus" / "control_signal" with shape_type="arrow".
3. PRECISE BOUNDING & WHOLE COMPONENTS:
   - Each box_2d must tightly frame the VISIBLE DRAWN BORDER of the component, not the whitespace around it.
   - NEVER SPLIT MULTI-PART COMPONENTS: When a single component combines an icon + label, colored header + white body, or shape + attached title/caption below it (with no separate arrow connecting them), output ONE unified box_2d enclosing the ENTIRE component from top of icon/header to bottom of label/body. Never emit just the icon or just the header bar separately.
   - For diamonds, ovals, hexagons, triangles/wedges, and ALU shapes: tightly enclose the full drawn outline from tip to tip.
   - For arrows/wires: frame the ENTIRE arrow path from tail to arrowhead (including bend points and edge label).
   - When two components share a border, stop each box at the shared line without spilling into the neighbor.
4. AVOID IMPROPER OR REDUNDANT COMPONENTS:
   - Do NOT emit blank whitespace patches, decorative dividers/dots, tiny stray symbols, duplicate overlapping boxes for the same component, or sub-labels already captured as a box's label unless they sit on separate wires/signals.
Return up to 120 regions so no real component or arrow is omitted.`;

const IMAGE_SYSTEM = `You are analyzing an image document: a screenshot, slide, technical diagram, CPU/hardware architecture, flowchart, workflow, circuit, table, or chart.
Identify what the overall image is and extract all its components with high accuracy.
Return JSON with two lists:

text_blocks - all standalone titles, headers, bullet points, captions, or notes that are outside diagram boxes:
- text: the exact text.
- role: heading, paragraph, list_item, or caption.
- box_2d: [ymin, xmin, ymax, xmax] on a 0-1000 grid.

regions - EVERY part of the diagram or figure:
${PART_RULES}

Rules: Text inside a diagram box belongs to that box's region label/description, not text_blocks. Detect all parts thoroughly. If the image has no readable text and no diagram, return empty lists.`;

const SYSTEM = `You analyse ONE page image from a PDF document and locate ALL embedded images, diagrams, flowcharts, architecture drawings, charts, graphs, plots, tables, screenshots, photos, and illustrations.
${PART_RULES}
Rules:
- Only return parts of embedded images, figures, charts, diagrams, or tables — never ordinary paragraphs of body text outside figures.
- For multi-part diagrams, charts, or UI screenshots: return the outer figure/diagram container AND every internal component, box, label, axis/legend/series, and connecting arrow.
- For standalone photos, illustrations, or simple images without sub-boxes: return the full image region with a descriptive label and detailed description of what the image shows and means in context.
- If the page has no figure or embedded image, return {"regions": []}.`;

function formatSpatialHints(textChunks = [], textHints = []) {
  if (Array.isArray(textChunks) && textChunks.length) {
    const lines = textChunks
      .map((c) => {
        const snippet = String(c.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        if (!snippet) return null;
        if (c.bbox) {
          const b = c.bbox;
          const box = [
            Math.round(b.y * 1000),
            Math.round(b.x * 1000),
            Math.round((b.y + b.h) * 1000),
            Math.round((b.x + b.w) * 1000),
          ];
          return `[${box.join(',')}] ${snippet}`;
        }
        return snippet;
      })
      .filter(Boolean);
    if (lines.length) {
      return `Text found on this page with [ymin,xmin,ymax,xmax] 0-1000 positions (use both text and coordinates to anchor diagram boxes):\n${lines.join('\n').slice(0, 2400)}`;
    }
  }
  return textHints.length
    ? `Text found on this page (use it to read labels exactly):\n${textHints.join('\n').slice(0, 2000)}`
    : 'No text layer information is available for this page.';
}

/** Extract complete objects from a truncated array slice like `"regions":[{...},{...` */
function extractCompleteObjects(raw, arrayKey) {
  const keyMatch = new RegExp(`"${arrayKey}"\\s*:\\s*\\[`).exec(raw);
  if (!keyMatch) return [];
  const items = [];
  let i = keyMatch.index + keyMatch[0].length;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let objStart = -1;

  for (; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === ']' && depth === 0) break;
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && objStart >= 0) {
        try {
          items.push(JSON.parse(raw.slice(objStart, i + 1)));
        } catch {
          // ignore partial/invalid object
        }
        objStart = -1;
      }
    }
  }
  return items;
}

function parseJsonWithRecovery(text, arrayKeys, throwOnEmpty = false) {
  const cleaned = text.replace(/^```json\s*|```$/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const recovered = {};
    let total = 0;
    for (const k of arrayKeys) {
      const arr = extractCompleteObjects(cleaned, k);
      recovered[k] = arr;
      total += arr.length;
    }
    if (total > 0 || !throwOnEmpty) return recovered;
    throw classifyError(Object.assign(new Error('Vision model returned invalid JSON'), { status: 502 }));
  }
}

function getVisionKeyPoolOpts() {
  const primaryVisionKeys = getVisionApiKeys({ includeSpillover: false });
  const allVisionKeys = getVisionApiKeys({ includeSpillover: true });
  return {
    apiKey: env.VISION_API_KEY || env.LLM_API_KEY,
    apiKeys: allVisionKeys.length ? allVisionKeys : undefined,
    primaryKeyCount: primaryVisionKeys.length || undefined,
  };
}

/**
 * @returns {Promise<Array>} raw regions (see regions.js#normalizeRegions)
 */
export async function extractRegions({ imageBuffer, mimeType = 'image/jpeg', page, textHints = [], textChunks = [], cropContext = null, signal, onNotice }) {
  const hint = formatSpatialHints(textChunks, textHints);
  const cropNote = cropContext
    ? ` You are inspecting a HIGH-RESOLUTION ZOOMED CROP of "${cropContext.label || 'complex diagram'}"${cropContext.figure ? ` (figure: ${cropContext.figure})` : ''}. Extract EVERY small block, decision node, label, icon, and connecting arrow visible inside this crop.`
    : '';

  const stream = generateStream({
    system: SYSTEM,
    prompt: `Page ${page}.${cropNote} ${hint}\n\nReturn the JSON now.`,
    model: env.VISION_MODEL || env.LLM_MODEL,
    ...getVisionKeyPoolOpts(),
    parts: [{ inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
    extraTokens: 1800,
    maxOutputTokens: 16384,
    responseSchema: SCHEMA,
    thinkingBudget: env.VISION_THINKING_BUDGET, // spatial accuracy suffers when reasoning is switched off
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    priority: PRIORITY.BACKGROUND,
    signal,
    onNotice,
  });

  let text = '';
  for await (const part of stream) text += part;
  const parsed = parseJsonWithRecovery(text, ['regions'], true);
  return Array.isArray(parsed.regions) ? parsed.regions : [];
}

const BLOCK_TYPES = { heading: 'heading', caption: 'caption', list_item: 'list_item', paragraph: 'paragraph' };

/**
 * Read a whole uploaded image (or zoomed crop): its text AND its diagram parts, in one call.
 * @returns {Promise<{ textBlocks: Array<{text,type,rect}>, regions: Array }>}  rects are normalized {x,y,w,h}
 */
export async function analyzeImage({ imageBuffer, mimeType = 'image/jpeg', signal, onNotice, tile, cropContext }) {
  let where = '';
  if (cropContext) {
    where = ` This is a HIGH-RESOLUTION ZOOMED CROP of "${cropContext.label || 'complex region'}"${cropContext.figure ? ` from "${cropContext.figure}"` : ''}. Detect EVERY small node, decision diamond, icon, label, sub-container, and connecting arrow inside this crop with exact coordinates.`;
  } else if (tile && tile.count > 1) {
    where = ` This is slice ${tile.index + 1} of ${tile.count} of a larger diagram; slices overlap slightly. Extract every component and arrow inside this tile.`;
  }

  const stream = generateStream({
    system: IMAGE_SYSTEM,
    prompt: `Read this image.${where} Return the JSON now.`,
    model: env.VISION_MODEL || env.LLM_MODEL,
    ...getVisionKeyPoolOpts(),
    parts: [{ inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
    extraTokens: 1800,
    maxOutputTokens: 16384,
    responseSchema: IMAGE_SCHEMA,
    thinkingBudget: env.VISION_THINKING_BUDGET,
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    priority: PRIORITY.GENERATION, // the user is waiting for this one
    signal,
    onNotice,
  });

  let text = '';
  for await (const part of stream) text += part;
  const parsed = parseJsonWithRecovery(text, ['regions', 'text_blocks'], true);

  const textBlocks = (Array.isArray(parsed.text_blocks) ? parsed.text_blocks : [])
    .map((b) => ({ text: String(b.text || '').replace(/\s+/g, ' ').trim(), type: BLOCK_TYPES[b.role] || 'paragraph', rect: boxToRect(b.box_2d) }))
    .filter((b) => b.text && b.rect);

  const regions = (Array.isArray(parsed.regions) ? parsed.regions : []).map((r) => ({ ...r, rect: boxToRect(r.box_2d) })).filter((r) => r.rect);
  return { textBlocks, regions };
}

const ARROW_SCHEMA = {
  type: 'OBJECT',
  properties: {
    edges: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          from_id: { type: 'INTEGER' },
          to_id: { type: 'INTEGER' },
          label: { type: 'STRING' },
          role: { type: 'STRING' },
          description: { type: 'STRING' },
          bidirectional: { type: 'BOOLEAN' },
          path_points: {
            type: 'ARRAY',
            items: { type: 'ARRAY', items: { type: 'INTEGER' } },
          },
          box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
        },
        required: ['from_id', 'to_id', 'path_points'],
      },
    },
    node_corrections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'INTEGER' },
          shape_type: { type: 'STRING' },
          box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
        },
        required: ['index', 'shape_type'],
      },
    },
  },
  required: ['edges'],
};

const ARROW_SYSTEM = `You are a diagram connectivity and arrow-tracing specialist inspecting an ANNOTATED workflow/architecture diagram.
Numbered yellow badges [0], [1], [2], ... have been placed on every detected component box.

YOUR JOB:
1. TRACE EVERY VISIBLE ARROW / CONNECTOR: Find every visible arrow, line, data bus, branch ("Yes"/"No"/error path), or feedback loop connecting the numbered components. Even unlabeled arrows MUST be captured, ONLY if a real drawn line/arrow connects them — NEVER invent or extrapolate arrows across empty space!
2. IDENTIFY DIRECTION ACCURATELY:
   - from_id: integer index of the component where the arrow TAIL originates (-1 if external).
   - to_id: integer index of the component where the ARROWHEAD points (-1 if external).
   - bidirectional: true only if arrowheads exist on BOTH ends.
3. TRACE EXACT PATH WAYPOINTS AROUND BOXES (path_points):
   - Return ordered [y, x] integer coordinates (0-1000 grid) strictly following the drawn ink of the arrow shaft from the border of from_id around every intermediate component through all 90-degree elbow bends or curves directly to the arrowhead tip touching to_id.
   - NEVER draw a straight 2-point diagonal shortcut across unrelated boxes when the arrow physically bends around them! Use 2 points ONLY for genuinely straight unobstructed arrows; use 3-8 points along every elbow/bend for L/Z/U-paths and curved feedback loops.
4. VERIFY COMPONENT HIGHLIGHT SHAPES & COMPLETE BOUNDS (node_corrections):
   - Look under each numbered badge. If any component is a diamond, oval/circle, hexagon, parallelogram, cylinder, trapezoid, or triangle, report its exact shape_type.
   - If any node's dashed cyan outline visually clips off part of a multi-part card (such as its icon, title banner, or bottom caption), ALSO return corrected full [ymin, xmin, ymax, xmax] in box_2d.

Rules: Be exhaustive with real visible edges, zero hallucinations, never cut across intermediate components, and cite exact component index numbers visible on the badges.`;

/**
 * Dedicated pass (using ARROW_API_KEY when configured) that reads an annotated diagram and returns
 * directed arrows, traced polyline waypoints, and shape-type corrections for highlighting.
 */
export async function analyzeArrows({ imageBuffer, mimeType = 'image/png', nodes = [], signal, onNotice }) {
  if (!nodes.length) return { edges: [], nodeCorrections: [] };

  const nodeManifest = nodes
    .slice(0, 140)
    .map((n, i) => {
      const b = [
        Math.round(n.rect.y * 1000),
        Math.round(n.rect.x * 1000),
        Math.round((n.rect.y + n.rect.h) * 1000),
        Math.round((n.rect.x + n.rect.w) * 1000),
      ];
      return `[${i}] "${String(n.label || '').slice(0, 60)}" (${n.role || 'node'}, ${n.shapeType || 'rect'}) [${b.join(',')}]`;
    })
    .join('\n');

  const arrowKeys = getArrowApiKeys();
  const stream = generateStream({
    system: ARROW_SYSTEM,
    prompt: `Annotated component index map:\n${nodeManifest}\n\nTrace EVERY arrow, connection, and shape correction now. Return JSON only.`,
    model: env.ARROW_MODEL || env.VISION_MODEL || env.LLM_MODEL,
    apiKey: arrowKeys[0] || env.VISION_API_KEY || env.LLM_API_KEY,
    apiKeys: arrowKeys.length ? arrowKeys : undefined,
    primaryKeyCount: arrowKeys.length || undefined,
    parts: [{ inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
    extraTokens: 1800,
    maxOutputTokens: 16384,
    responseSchema: ARROW_SCHEMA,
    thinkingBudget: env.VISION_THINKING_BUDGET,
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    priority: PRIORITY.GENERATION,
    signal,
    onNotice,
  });

  let text = '';
  for await (const part of stream) text += part;
  const parsed = parseJsonWithRecovery(text, ['edges', 'node_corrections'], false);
  return {
    edges: Array.isArray(parsed?.edges) ? parsed.edges : [],
    nodeCorrections: Array.isArray(parsed?.node_corrections) ? parsed.node_corrections : [],
  };
}
