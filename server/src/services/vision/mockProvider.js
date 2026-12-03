/**
 * Dev/test stand-in for the vision model (no API key needed).
 *
 * Heuristic, for demos only: short text labels and "Title Case Pairs" found on a page are treated as
 * diagram nodes and numbered left-to-right. The real provider looks at the rendered page image instead.
 */
const PAIR = /[A-Z][a-z]+(?: [A-Z][a-z]+)+/g;

function candidates(c) {
  if (c.type === 'heading' || c.type === 'caption') return [];
  // a single short label ("Ship Order")
  if (c.text.length <= 40 && c.bbox.w < 0.35) return [{ label: c.text, from: 0, to: c.text.length, chunk: c }];
  // several labels merged into one text line ("Validate Input Check Stock Charge Payment")
  if (c.bbox.h < 0.04 && c.text.length <= 120) {
    const found = [];
    const words = c.text.match(/[A-Z][a-z]+ [A-Z][a-z]+/g) || [];
    let cursor = 0;
    for (const w of words) {
      const i = c.text.indexOf(w, cursor);
      if (i < 0) continue;
      found.push({ label: w, from: i, to: i + w.length, chunk: c });
      cursor = i + w.length;
    }
    return found.length >= 2 ? found : [];
  }
  return [];
}

export async function extractRegions({ page, textChunks = [] }) {
  const nodes = textChunks.filter((c) => c.page === page).flatMap(candidates);
  if (nodes.length < 2) return [];

  const pad = 0.012;
  const regions = nodes.map((n) => {
    const b = n.chunk.bbox;
    const len = n.chunk.text.length;
    const x0 = b.x + (b.w * n.from) / len;
    const x1 = b.x + (b.w * n.to) / len;
    const x = Math.max(0, x0 - pad);
    const y = Math.max(0, b.y - pad);
    return {
      figure: 'Figure',
      label: n.label,
      role: 'node',
      description: '',
      rect: { x, y, w: Math.min(1 - x, x1 - x0 + pad * 2), h: Math.min(1 - y, b.h + pad * 2) },
    };
  });

  regions.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  return regions.slice(0, 12).map((r, i) => ({ ...r, seq: i + 1, description: `Step ${i + 1} of the diagram` }));
}

/* ------------------------------------------------------------------ whole images (uploads) */

/**
 * Demo reader for uploaded images: finds large filled shapes (flowchart boxes, cards) by pixel colour and
 * numbers them left-to-right, top-to-bottom. It cannot read text - set VISION_PROVIDER=gemini for that.
 */
export async function analyzeImage({ imageBuffer }) {
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const img = await loadImage(imageBuffer);
  const W = Math.min(400, img.width);
  const H = Math.max(1, Math.round((img.height * W) / img.width));
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);

  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    mask[i] = r < 235 || g < 235 || b < 235 ? 1 : 0;
  }

  // One erosion pass removes thin lines (arrows, outlines) so touching boxes separate into their own blobs.
  const eroded = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (mask[i] && mask[i - 1] && mask[i + 1] && mask[i - W] && mask[i + W] && mask[i - W - 1] && mask[i - W + 1] && mask[i + W - 1] && mask[i + W + 1]) eroded[i] = 1;
    }
  }
  mask.set(eroded);

  const seen = new Uint8Array(W * H);
  const blobs = [];
  for (let start = 0; start < W * H; start++) {
    if (!mask[start] || seen[start]) continue;
    let minX = W, minY = H, maxX = 0, maxY = 0, count = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % W;
      const y = (p - x) / W;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (mask[q] && !seen[q]) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    minX = Math.max(0, minX - 1); minY = Math.max(0, minY - 1); maxX = Math.min(W - 1, maxX + 1); maxY = Math.min(H - 1, maxY + 1); // undo the erosion
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const area = bw * bh;
    if (area >= W * H * 0.005 && count / area >= 0.5 && area <= W * H * 0.8) blobs.push({ minX, minY, maxX, maxY });
  }

  blobs.sort((a, b) => Math.round(a.minY / 20) - Math.round(b.minY / 20) || a.minX - b.minX);
  const regions = blobs.slice(0, 20).map((b, i) => ({
    figure: 'Diagram',
    label: `Part ${i + 1}`,
    role: 'node',
    description: 'Shape found by the demo reader (set VISION_PROVIDER=gemini to read its text)',
    seq: i + 1,
    confidence: 'low',
    rect: { x: b.minX / W, y: b.minY / H, w: (b.maxX - b.minX + 1) / W, h: (b.maxY - b.minY + 1) / H },
  }));

  const textBlocks = regions.length
    ? []
    : [{ text: 'Demo mode: this image could not be read because no vision provider is configured.', type: 'paragraph', rect: { x: 0.05, y: 0.05, w: 0.9, h: 0.1 } }];
  return { textBlocks, regions };
}

export async function analyzeArrows() {
  return { edges: [], nodeCorrections: [] };
}
