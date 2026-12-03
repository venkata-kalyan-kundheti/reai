/**
 * See what the vision model drew, and what the pixel refinement changed.
 *
 *   npm run vision:debug -- "C:\path\to\diagram.png"
 *   npm run vision:debug -- "C:\path\to\file.pdf" --page 3
 *   npm run vision:debug -- "C:\path\to\diagram.png" --no-refine
 *
 * Uses the provider from server/.env (VISION_PROVIDER=gemini for the real model).
 * Writes server/debug/<name>.png (RED dashed = raw model box, GREEN = corrected box) and a .json report.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { env } from '../src/config/env.js';
import { detectFileType, IMAGE_TYPES } from '../src/utils/fileType.js';
import { normalizeImage, prepareHighResForVision, MAX_SIDE } from '../src/services/ingest/imagePrep.js';
import { analyzeWholeImage } from '../src/services/ingest/imagePipeline.js';
import { refineAnalysis, refineItems } from '../src/services/vision/refine.js';
import { enrichWithArrowPass } from '../src/services/vision/arrows.js';
import { getVisionProvider } from '../src/services/vision/index.js';
import { normalizeRegions, snapRegionsToText, iou } from '../src/services/vision/regions.js';
import { extractText } from '../src/services/ingest/extractText.js';
import { buildLines, medianFontSize, buildChunksForPage } from '../src/services/ingest/buildChunks.js';
import { orderLines } from '../src/services/ingest/detectColumns.js';
import { openForRender, findFigurePages, renderPageJpeg } from '../src/services/ingest/figures.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const flag = (name) => args.includes(`--${name}`);
const pageArg = args.includes('--page') ? Number(args[args.indexOf('--page') + 1]) : null;
if (!file || !fs.existsSync(file)) {
  console.error('Usage: npm run vision:debug -- <image-or-pdf> [--page N] [--no-refine]');
  process.exit(1);
}

const outDir = path.resolve(import.meta.dirname, '../debug');
fs.mkdirSync(outDir, { recursive: true });
const base = path.basename(file).replace(/\.[^.]+$/, '');
const provider = getVisionProvider();
console.log(`provider: ${env.VISION_PROVIDER}  model: ${env.VISION_MODEL || env.LLM_MODEL || '(default)'}  refine: ${!flag('no-refine')}`);

async function draw(buffer, items, outPath) {
  const img = await loadImage(buffer);
  const c = createCanvas(img.width, img.height);
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.font = `${Math.max(12, Math.round(img.width / 90))}px sans-serif`;
  items.forEach((it, i) => {
    const px = (r) => [r.x * img.width, r.y * img.height, r.w * img.width, r.h * img.height];
    g.lineWidth = 2;
    g.setLineDash([6, 4]);
    g.strokeStyle = '#e11d48';
    g.strokeRect(...px(it.raw));
    g.setLineDash([]);
    g.strokeStyle = '#16a34a';
    g.lineWidth = 3;
    if (it.pathType === 'polyline' && it.polygon?.length >= 2) {
      g.beginPath();
      g.moveTo(it.polygon[0].x * img.width, it.polygon[0].y * img.height);
      for (let k = 1; k < it.polygon.length; k++) g.lineTo(it.polygon[k].x * img.width, it.polygon[k].y * img.height);
      g.stroke();
    } else if (it.pathType === 'polygon' && it.polygon?.length >= 3) {
      g.beginPath();
      g.moveTo(it.polygon[0].x * img.width, it.polygon[0].y * img.height);
      for (let k = 1; k < it.polygon.length; k++) g.lineTo(it.polygon[k].x * img.width, it.polygon[k].y * img.height);
      g.closePath();
      g.stroke();
    } else {
      g.strokeRect(...px(it.refined));
    }
    g.fillStyle = '#16a34a';
    g.fillText(`${i + 1}`, it.refined.x * img.width + 3, it.refined.y * img.height + 14);
  });
  fs.writeFileSync(outPath, c.toBuffer('image/png'));
}

function report(name, items) {
  const rows = items.map((it, i) => ({
    n: i + 1,
    label: it.label.slice(0, 40),
    role: it.role,
    moved: it.refinedKind || '-',
    overlapRawVsRefined: Number(iou(it.raw, it.refined).toFixed(2)),
  }));
  console.table(rows);
  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify({ file, provider: env.VISION_PROVIDER, items: rows }, null, 2));
}

const buf = fs.readFileSync(file);
const type = detectFileType(buf);

if (IMAGE_TYPES.has(type)) {
  const image = await normalizeImage(buf);
  const highRes = Math.max(image.originalWidth, image.originalHeight) > MAX_SIDE
    ? await prepareHighResForVision(buf)
    : image;
  const analysis = await analyzeWholeImage({
    provider,
    buffer: image.buffer,
    cropBuffer: highRes.buffer,
    mimeType: image.mimeType,
    width: image.width,
    height: image.height,
    cropWidth: highRes.width,
    cropHeight: highRes.height,
  });
  const refined = flag('no-refine') ? analysis : await refineAnalysis(highRes.buffer, analysis);
  const arrowRegions = await enrichWithArrowPass({ provider, imageBuffer: highRes.buffer, regions: refined.regions });
  const all = [
    ...analysis.textBlocks.map((b, i) => ({ label: b.text, role: 'text', raw: b.rect, refined: refined.textBlocks[i].rect, refinedKind: refined.textBlocks[i].refined })),
    ...arrowRegions.map((r) => ({
      label: r.label,
      role: r.role || 'region',
      raw: r.rect,
      refined: r.rect,
      polygon: r.polygon,
      pathType: r.pathType,
      refinedKind: r.refined || (r.fromTempId ? 'arrow-pass' : undefined),
    })),
  ];
  await draw(image.buffer, all, path.join(outDir, `${base}.png`));
  report(base, all);
  console.log(`wrote ${path.join(outDir, `${base}.png`)}`);
} else if (type === 'pdf') {
  const pdf = await openForRender(file);
  const pages = pageArg ? [{ page: pageArg }] : await findFigurePages(pdf, env.MAX_VISION_PAGES);
  const textPages = await extractText(file);
  const lines = textPages.flatMap((p) => buildLines(p));
  const body = medianFontSize(lines);
  const textChunks = [];
  for (const p of textPages) textChunks.push(...buildChunksForPage(p, orderLines(buildLines(p)), body, textChunks.length));
  console.log(`figure pages: ${pages.map((p) => p.page).join(', ') || '(none found)'}`);

  for (const fp of pages) {
    const image = await renderPageJpeg(pdf, fp.page, { scale: env.VISION_RENDER_SCALE });
    const pageChunks = textChunks.filter((c) => c.page === fp.page);
    const raw = await provider.extractRegions({ imageBuffer: image.buffer, mimeType: image.mimeType, page: fp.page, textHints: pageChunks.map((c) => c.text.slice(0, 160)), textChunks: pageChunks });
    const modelRegions = normalizeRegions(raw, fp.page);
    const snapped = snapRegionsToText(modelRegions, pageChunks);
    const refined = flag('no-refine') ? snapped : await refineItems(image.buffer, snapped.map((r) => ({ rect: r.rect, role: r.role, shapeType: r.shapeType })));
    const all = modelRegions.map((r, i) => ({
      label: r.label,
      role: r.role,
      raw: r.rect,
      refined: refined[i].rect,
      polygon: refined[i].polygon,
      pathType: refined[i].pathType,
      refinedKind: refined[i].refined || (snapped[i].snapped ? 'text-snap' : undefined),
    }));
    await draw(image.buffer, all, path.join(outDir, `${base}-p${fp.page}.png`));
    console.log(`\npage ${fp.page}`);
    report(`${base}-p${fp.page}`, all);
    console.log(`wrote ${path.join(outDir, `${base}-p${fp.page}.png`)}`);
  }
  await pdf.destroy();
} else {
  console.error(`Unsupported file type: ${type || 'unknown'}`);
  process.exit(1);
}
