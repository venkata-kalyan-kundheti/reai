import fsPromises from 'node:fs/promises';
import { Document } from '../../models/Document.js';
import { Chunk } from '../../models/Chunk.js';
import { HttpError } from '../../utils/httpError.js';
import { logger } from '../../utils/logger.js';
import { resolveStoragePath, saveBuffer } from '../storage/index.js';
import { convertToPdf } from './convertToPdf.js';
import { extractText } from './extractText.js';
import { buildLines, medianFontSize, buildChunksForPage } from './buildChunks.js';
import { detectFurniture } from './detectFurniture.js';
import { orderLines } from './detectColumns.js';
import { runVisionPass } from './visionPass.js';
import { MIN_TEXT_CHARS, MIN_TEXT_PAGE_RATIO } from './constants.js';
import { env, getVisionApiKeys } from '../../config/env.js';
import { loadCanvas, openForRender, renderPageJpeg } from './figures.js';
import { analyzeWholeImage } from './imagePipeline.js';
import { getVisionProvider } from '../vision/index.js';
import { normalizeRegions, regionToChunk } from '../vision/regions.js';
import { refineAnalysis } from '../vision/refine.js';
import { chunkId } from '../../utils/ids.js';
import { mapLimit } from '../../utils/asyncLimit.js';
import { indexDocumentEmbeddings } from '../llm/embeddings.js';

const noText = () =>
  new HttpError(422, 'NO_TEXT_LAYER', 'This PDF has no selectable text. Scanned files are not supported yet.');

async function runScannedPdfOcr(doc, pages) {
  if (env.VISION_PROVIDER === 'mock' || pages.length > env.MAX_VISION_PAGES || !(await loadCanvas())) {
    return null;
  }

  const pdfPath = resolveStoragePath(doc.storageKey);
  const pdf = await openForRender(pdfPath);
  const provider = getVisionProvider();
  const poolSize = getVisionApiKeys({ includeSpillover: true }).length;
  const concurrency = Math.min(pages.length, Math.max(2, poolSize || 2));

  let renderChain = Promise.resolve();
  const renderExclusive = (pageNum) => {
    const next = renderChain.then(() => renderPageJpeg(pdf, pageNum, { scale: env.VISION_RENDER_SCALE }));
    renderChain = next.catch(() => {});
    return next;
  };

  try {
    await Document.updateOne(
      { _id: doc._id },
      { visionStatus: 'running', 'visionProgress.total': pages.length, 'visionProgress.done': 0 }
    );

    let done = 0;
    const perPage = await mapLimit(pages, concurrency, async (p) => {
      const image = await renderExclusive(p.number);
      const raw = await analyzeWholeImage({
        provider,
        buffer: image.buffer,
        mimeType: image.mimeType,
        width: image.width,
        height: image.height,
      });
      const refined = env.VISION_REFINE ? await refineAnalysis(image.buffer, raw) : raw;
      done++;
      await Document.updateOne({ _id: doc._id }, { 'visionProgress.done': done }).catch(() => {});
      return { page: p, ...refined };
    });

    const chunks = [];
    const pageInfo = [];
    let regionCount = 0;
    let orderCursor = 0;

    for (const res of perPage) {
      const pNum = res.page.number;
      const blocks = [...(res.textBlocks || [])].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      const pageTextChunks = blocks.map((b, i) => ({
        documentId: doc._id,
        chunkId: chunkId(pNum, i),
        page: pNum,
        order: orderCursor++,
        type: b.type || 'paragraph',
        text: b.text,
        rects: [b.rect],
        bbox: b.rect,
        fontSize: 10,
        column: 0,
      }));
      const lastOrder = orderCursor - 1;
      const regions = normalizeRegions(res.regions || [], pNum);
      const pageRegionChunks = regions.map((r, i) =>
        regionToChunk(r, { documentId: doc._id, page: pNum, order: lastOrder + (i + 1) / 1000 })
      );

      regionCount += pageRegionChunks.length;
      const pageCombined = [...pageTextChunks, ...pageRegionChunks];
      chunks.push(...pageCombined);
      pageInfo.push({
        number: pNum,
        width: res.page.width,
        height: res.page.height,
        rotation: res.page.rotation,
        charCount: pageCombined.reduce((s, c) => s + c.text.length, 0),
      });
    }

    if (!chunks.length) return null;
    return { chunks, pageInfo, regionCount };
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

export async function runPipeline(documentId) {
  try {
    const doc = await Document.findById(documentId);
    if (!doc) return;

    await Document.updateOne({ _id: doc._id }, { status: 'parsing' });

    let pdfPath = resolveStoragePath(doc.storageKey);
    if (!pdfPath.toLowerCase().endsWith('.pdf')) {
      const converted = await convertToPdf(pdfPath);
      try {
        const pdfBytes = await fsPromises.readFile(converted.pdfPath);
        const convertedKey = await saveBuffer(pdfBytes, doc._id, 'converted.pdf');
        await Document.updateOne({ _id: doc._id }, { storageKey: convertedKey, mimeType: 'application/pdf' });
        doc.storageKey = convertedKey;
        pdfPath = resolveStoragePath(convertedKey);
      } finally {
        await converted.cleanup();
      }
    }

    const pages = await extractText(pdfPath);
    const pagesLines = pages.map((p) => ({ number: p.number, page: p, lines: buildLines(p) }));
    const allLines = pagesLines.flatMap((pl) => pl.lines);
    const rawChars = allLines.reduce((s, l) => s + l.chars, 0);
    const pagesWithText = pagesLines.filter((pl) => pl.lines.length > 0).length;

    if (rawChars < MIN_TEXT_CHARS || pagesWithText < Math.ceil(pages.length * MIN_TEXT_PAGE_RATIO)) {
      const ocr = await runScannedPdfOcr(doc, pages);
      if (!ocr) throw noText();

      await Chunk.deleteMany({ documentId: doc._id });
      await Chunk.insertMany(ocr.chunks);
      await Document.updateOne(
        { _id: doc._id },
        {
          status: 'ready',
          pageCount: pages.length,
          pages: ocr.pageInfo,
          totalChars: ocr.pageInfo.reduce((s, p) => s + p.charCount, 0),
          visionStatus: 'done',
          'visionProgress.done': pages.length,
          'visionProgress.total': pages.length,
          regionCount: ocr.regionCount,
        }
      );
      setImmediate(() => {
        indexDocumentEmbeddings(doc._id).catch(() => {});
      });
      return;
    }

    detectFurniture(pagesLines);
    const bodySize = medianFontSize(allLines);
    const chunks = [];
    const pageInfo = [];

    for (const pl of pagesLines) {
      const kept = pl.lines.filter((l) => !l.isFurniture);
      const pageChunks = buildChunksForPage(pl.page, orderLines(kept), bodySize, chunks.length);
      chunks.push(...pageChunks);
      pageInfo.push({
        number: pl.page.number,
        width: pl.page.width,
        height: pl.page.height,
        rotation: pl.page.rotation,
        charCount: pageChunks.reduce((s, c) => s + c.text.length, 0),
      });
    }

    if (!chunks.length) throw noText();

    await Chunk.deleteMany({ documentId: doc._id });
    await Chunk.insertMany(chunks.map((c) => ({ ...c, documentId: doc._id })));

    await Document.updateOne(
      { _id: doc._id },
      {
        pageCount: pages.length,
        pages: pageInfo,
        totalChars: pageInfo.reduce((s, p) => s + p.charCount, 0),
        visionStatus: 'pending',
      }
    );

    // Analyze embedded images and diagrams before marking the PDF ready so the initial
    // explanation sees both text and image regions (just like image uploads).
    await runVisionPass(doc._id);

    await Document.updateOne({ _id: doc._id }, { status: 'ready' });
    setImmediate(() => {
      indexDocumentEmbeddings(doc._id).catch(() => {});
    });
  } catch (err) {
    const known = err instanceof HttpError;
    logger.error({ err, documentId: String(documentId) }, 'ingestion failed');
    await Document.updateOne(
      { _id: documentId },
      {
        status: 'failed',
        errorCode: known ? err.code : 'PARSE_FAILED',
        errorMessage: known ? err.message : 'Could not process this PDF',
      }
    ).catch(() => {});
  }
}

