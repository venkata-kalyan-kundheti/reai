import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../../config/env.js';

const store = { doc: null, chunks: [] };
const fakeVision = { calls: 0, regionsForPage: null };

vi.mock('../../models/Document.js', () => ({
  Document: {
    findById: async () => store.doc,
    updateOne: async (_f, u) => {
      for (const [k, v] of Object.entries(u)) {
        if (k.includes('.')) {
          const [a, b] = k.split('.');
          store.doc[a] = store.doc[a] || {};
          store.doc[a][b] = v;
        } else {
          store.doc[k] = v;
        }
      }
    },
  },
}));

vi.mock('../../models/Chunk.js', async (importOriginal) => ({
  ...(await importOriginal()),
  Chunk: {
    find: () => ({
      select: () => ({
        lean: async () => store.chunks.filter((c) => c.type !== 'image_region'),
      }),
    }),
    deleteMany: async () => {
      store.chunks = store.chunks.filter((c) => c.type !== 'image_region');
    },
    insertMany: async (arr) => {
      store.chunks.push(...arr);
    },
  },
}));

vi.mock('../vision/index.js', () => ({
  getVisionProvider: () => ({
    extractRegions: async (args) => {
      fakeVision.calls++;
      return fakeVision.regionsForPage(args);
    },
  }),
}));

const { runVisionPass } = await import('./visionPass.js');

function buildTwoPagePdfWithEmbeddedImage() {
  const W = 200;
  const H = 120;
  const rgb = Buffer.alloc(W * H * 3, 255);
  for (let y = 20; y < 100; y++) {
    for (let x = 20; x < 90; x++) {
      const i = (y * W + x) * 3;
      rgb[i] = 40; rgb[i + 1] = 120; rgb[i + 2] = 220;
    }
    for (let x = 110; x < 180; x++) {
      const i = (y * W + x) * 3;
      rgb[i] = 40; rgb[i + 1] = 180; rgb[i + 2] = 90;
    }
  }
  const p1Cmd = 'BT /F1 12 Tf 72 750 Td (Page one prose) Tj ET\n';
  const p2Cmd = 'q\n300 0 0 180 100 400 cm\n/Im0 Do\nQ\n';
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 7 0 R >> >> /Contents 8 0 R >>\nendobj\n',
    `5 0 obj\n<< /Length ${p1Cmd.length} >>\nstream\n${p1Cmd}endstream\nendobj\n`,
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    Buffer.concat([
      Buffer.from(`7 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.length} >>\nstream\n`),
      rgb,
      Buffer.from('\nendstream\nendobj\n'),
    ]),
    `8 0 obj\n<< /Length ${p2Cmd.length} >>\nstream\n${p2Cmd}endstream\nendobj\n`,
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offs = [0];
  let pos = parts[0].length;
  for (const o of objs) {
    offs.push(pos);
    const b = Buffer.isBuffer(o) ? o : Buffer.from(o);
    parts.push(b);
    pos += b.length;
  }
  const xrefPos = pos;
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) xref += `${String(offs[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  return Buffer.concat(parts);
}

describe('runVisionPass on embedded-image PDFs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reai-vpass-'));

  beforeEach(() => {
    env.STORAGE_DIR = tmp;
    env.VISION_REFINE = true;
    env.VISION_DENSE_RETRY = true;
    fakeVision.calls = 0;
  });

  it('extracts image_region chunks while document is parsing, crops diagram containers, and orders after prior page text', async () => {
    const dir = path.join(tmp, 'pdfdoc1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original.pdf'), buildTwoPagePdfWithEmbeddedImage());

    store.doc = {
      _id: 'pdfdoc1',
      storageKey: 'pdfdoc1/original.pdf',
      status: 'parsing',
      visionStatus: 'pending',
      visionProgress: { done: 0, total: 0 },
    };
    store.chunks = [
      { chunkId: 'c_1_0', page: 1, order: 0, type: 'paragraph', text: 'Page one prose', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.04 } },
    ];

    fakeVision.regionsForPage = ({ page, cropContext }) => {
      expect(page).toBe(2);
      if (!cropContext) {
        return [
          { id: 'd1', label: 'Embedded Flowchart', role: 'diagram', figure: 'Flow', box_2d: [290, 150, 560, 700] },
        ];
      }
      return [
        { id: 'n1', label: 'Step A', role: 'node', seq: 1, box_2d: [150, 150, 850, 450], next: ['n2'] },
        { id: 'n2', label: 'Step B', role: 'node', seq: 2, box_2d: [150, 550, 850, 850] },
      ];
    };

    await runVisionPass('pdfdoc1');

    expect(store.doc.visionStatus).toBe('done');
    expect(store.doc.regionCount).toBe(3); // outer diagram + 2 cropped nodes
    expect(fakeVision.calls).toBe(2); // Stage 1 page + Stage 2 high-DPI diagram crop

    const regions = store.chunks.filter((c) => c.type === 'image_region');
    expect(regions).toHaveLength(3);
    expect(regions.every((r) => r.page === 2 && r.order > 0)).toBe(true); // strictly after page 1 order 0!
  }, 15000);
});
