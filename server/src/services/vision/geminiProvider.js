import { env } from '../../config/env.js';
import { generateStream, PRIORITY } from '../llm/geminiProvider.js';
import { classifyError } from '../llm/errors.js';
import { boxToRect } from './regions.js';

const REGION_ITEM = {
  type: 'OBJECT',
  properties: {
    figure: { type: 'STRING' },
    label: { type: 'STRING' },
    role: { type: 'STRING' },
    description: { type: 'STRING' },
    seq: { type: 'INTEGER' },
    next: { type: 'ARRAY', items: { type: 'STRING' } },
    confidence: { type: 'STRING' },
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

const PART_RULES = `For every meaningful part of every figure/diagram return one region:
- figure: short name of the overall diagram or figure (e.g. "CPU Architecture", "Fetch Phase").
- label: exact text on or name of that part (e.g. "Register File", "ALU", "Hazard Detection Unit", "PC", "Data Memory", "MUX", "Sign Extend", "Forwarding Unit").
- role: one of node, unit, edge, bus, label, control_signal, stage, container, legend, series, cell, region.
- description: clear concise sentence on what this part is and what it does (e.g. "Performs arithmetic and logic operations", "Multiplexer selecting between PC+4 and branch target").
- seq: the execution/flow step number if the figure shows a sequence or flow (1 = first step, e.g. Fetch/PC -> 2 = Decode -> 3 = Execute -> ...), otherwise 0.
- next: the exact labels of the parts or units that this part sends data or control lines TO (empty if none).
- confidence: "low" if blurry or uncertain, otherwise "high".
- shape_type: one of "rect", "trapezoid", "triangle", "diamond", "circle", "oval", "arrow", "irregular". Describes the drawn shape of this component so the renderer can highlight it accurately.
- box_2d: [ymin, xmin, ymax, xmax], integers from 0 to 1000, where (0,0) is top-left corner, y is vertical, x is horizontal.

CRITICAL DETECTION RULES:
1. DETECT EVERY COMPONENT: Do not stop at outer sections or stages. If there are outer containers or stages (e.g. "ID Instruction Decode", "EX Execute"), detect the stage container AND ALSO detect EVERY individual functional block, sub-unit, multiplexer (MUX), register, ALU, logic block, memory element, and control unit INSIDE it!
2. DETECT FLOW & SIGNALS: Detect key connecting buses, data paths, forwarding paths, feedback loops, and labeled control signals.
3. PRECISE BOUNDING:
   - Each box_2d must tightly frame the VISIBLE DRAWN BORDER of the component, not the imagined conceptual area.
   - For labeled components (boxes with text inside): the box should match the drawn rectangle/shape outline exactly.
   - For MUX wedges/triangles: frame the actual triangular shape from apex to base.
   - For ALU V-shapes: frame from the top inputs to the bottom output point.
   - For arrows/wires: frame the ENTIRE arrow from tail to head, including any labels attached to it.
   - NEVER extend a box to include whitespace or neighboring components.
   - When two components share a border, each box stops at the shared line — do NOT let them overlap.
Return at most 60 regions so all parts are covered.`;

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

const SYSTEM = `You analyse ONE page image from a document and locate its diagrams, flowcharts, architecture drawings, charts and tables.
${PART_RULES}
Rules: only return parts of figures, never ordinary paragraphs of body text. If the page has no figure, return {"regions": []}.`;

/**
 * @returns {Promise<Array>} raw regions (see regions.js#normalizeRegions)
 */
export async function extractRegions({ imageBuffer, mimeType = 'image/jpeg', page, textHints = [], signal, onNotice }) {
  const hint = textHints.length
    ? `Text found on this page (use it to read labels exactly):\n${textHints.join('\n').slice(0, 1800)}`
    : 'No text layer information is available for this page.';

  const stream = generateStream({
    system: SYSTEM,
    prompt: `Page ${page}. ${hint}\n\nReturn the JSON now.`,
    model: env.VISION_MODEL || env.LLM_MODEL,
    apiKey: env.VISION_API_KEY || env.LLM_API_KEY,
    parts: [{ inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
    extraTokens: 1500, // an image costs roughly this much input
    maxOutputTokens: 8192,
    responseSchema: SCHEMA,
    thinkingBudget: env.VISION_THINKING_BUDGET, // spatial accuracy suffers when reasoning is switched off
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    priority: PRIORITY.BACKGROUND,
    signal,
    onNotice,
  });

  let text = '';
  for await (const part of stream) text += part;

  try {
    const parsed = JSON.parse(text.replace(/^```json\s*|```$/g, '').trim());
    return Array.isArray(parsed.regions) ? parsed.regions : [];
  } catch (err) {
    throw classifyError(Object.assign(new Error('Vision model returned invalid JSON'), { status: 502 }));
  }
}


function parseJson(text) {
  try {
    return JSON.parse(text.replace(/^```json\s*|```$/g, '').trim());
  } catch {
    throw classifyError(Object.assign(new Error('Vision model returned invalid JSON'), { status: 502 }));
  }
}

const BLOCK_TYPES = { heading: 'heading', caption: 'caption', list_item: 'list_item', paragraph: 'paragraph' };

/**
 * Read a whole uploaded image: its text AND its diagram parts, in one call.
 * @returns {Promise<{ textBlocks: Array<{text,type,rect}>, regions: Array }>}  rects are normalized {x,y,w,h}
 */
export async function analyzeImage({ imageBuffer, mimeType = 'image/jpeg', signal, onNotice, tile }) {
  const where = tile && tile.count > 1 ? ` This is slice ${tile.index + 1} of ${tile.count} of a longer image; slices overlap a little.` : '';
  const stream = generateStream({
    system: IMAGE_SYSTEM,
    prompt: `Read this image.${where} Return the JSON now.`,
    model: env.VISION_MODEL || env.LLM_MODEL,
    apiKey: env.VISION_API_KEY || env.LLM_API_KEY,
    parts: [{ inlineData: { mimeType, data: imageBuffer.toString('base64') } }],
    extraTokens: 1500,
    maxOutputTokens: 12000,
    responseSchema: IMAGE_SCHEMA,
    thinkingBudget: env.VISION_THINKING_BUDGET,
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    priority: PRIORITY.GENERATION, // the user is waiting for this one
    signal,
    onNotice,
  });

  let text = '';
  for await (const part of stream) text += part;
  const parsed = parseJson(text);

  const textBlocks = (Array.isArray(parsed.text_blocks) ? parsed.text_blocks : [])
    .map((b) => ({ text: String(b.text || '').replace(/\s+/g, ' ').trim(), type: BLOCK_TYPES[b.role] || 'paragraph', rect: boxToRect(b.box_2d) }))
    .filter((b) => b.text && b.rect);

  const regions = (Array.isArray(parsed.regions) ? parsed.regions : []).map((r) => ({ ...r, rect: boxToRect(r.box_2d) })).filter((r) => r.rect);
  return { textBlocks, regions };
}
