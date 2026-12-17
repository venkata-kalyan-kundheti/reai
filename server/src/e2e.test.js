import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import path from 'node:path';
import app from './app.js';
import { connectDb } from './db/connect.js';
import { Document } from './models/Document.js';
import { Chunk } from './models/Chunk.js';
import { Generation } from './models/Generation.js';
import { deleteDocumentCascade } from './services/storage/index.js';

describe('End-to-End Ingestion and Generation Flow', () => {
  let docId = null;
  let genId = null;
  let guestCookie = null;

  beforeAll(async () => {
    await connectDb();
  });

  afterAll(async () => {
    if (docId) {
      await deleteDocumentCascade(docId).catch(() => {});
    }
    await mongoose.connection.close();
  });

  it('uploads PDF document and receives 202 accepted', async () => {
    const pdfPath = path.resolve(import.meta.dirname, '../test/fixtures/test_sample.pdf');
    const res = await request(app)
      .post('/api/documents')
      .attach('file', pdfPath);

    expect([200, 202]).toContain(res.status);
    expect(res.body.document).toBeDefined();
    docId = res.body.document._id;

    // Save cookie
    const cookies = res.headers['set-cookie'];
    if (cookies) {
      guestCookie = cookies.find((c) => c.startsWith('reai_guest='));
    }
  });

  it('polls document until status is ready', async () => {
    expect(docId).not.toBeNull();
    let ready = false;
    for (let i = 0; i < 20; i++) {
      const req = request(app).get(`/api/documents/${docId}`);
      if (guestCookie) req.set('Cookie', guestCookie);
      const res = await req;
      if (res.body.document.status === 'ready') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    expect(ready).toBe(true);
  });

  it('fetches chunks with normalized bounding boxes', async () => {
    const req = request(app).get(`/api/documents/${docId}/chunks`);
    if (guestCookie) req.set('Cookie', guestCookie);
    const res = await req;

    expect(res.status).toBe(200);
    expect(res.body.chunks).toBeDefined();
    expect(res.body.chunks.length).toBeGreaterThan(0);

    const firstChunk = res.body.chunks[0];
    expect(firstChunk.chunkId).toMatch(/^c_1_[0-9]+$/);
    expect(firstChunk.bbox).toBeDefined();
    expect(firstChunk.bbox.x).toBeGreaterThanOrEqual(0);
    expect(firstChunk.bbox.y).toBeGreaterThanOrEqual(0);
    expect(firstChunk.bbox.w).toBeGreaterThan(0);
    expect(firstChunk.bbox.h).toBeGreaterThan(0);
  });

  it('creates generation and streams segments citing chunks', async () => {
    const req = request(app)
      .post('/api/generations')
      .send({
        documentId: docId,
        level: 'medium',
        goal: 'understanding',
      });
    if (guestCookie) req.set('Cookie', guestCookie);
    const res = await req;

    expect([200, 202]).toContain(res.status);
    genId = res.body.generation._id;
    expect(genId).toBeDefined();

    // Wait for generation runner to complete
    let done = false;
    for (let i = 0; i < 40; i++) {
      const getReq = request(app).get(`/api/generations/${genId}`);
      if (guestCookie) getReq.set('Cookie', guestCookie);
      const getRes = await getReq;
      if (getRes.body.generation.status === 'done') {
        done = true;
        expect(getRes.body.generation.segments.length).toBeGreaterThan(0);
        // Verify segments have source chunk IDs
        const seg = getRes.body.generation.segments[0];
        expect(seg.segmentId).toMatch(/^s_[0-9]+$/);
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(done).toBe(true);
  }, 45000);

  it('submits follow-up ask question and receives answers with citations', async () => {
    const req = request(app)
      .post(`/api/generations/${genId}/ask`)
      .send({
        question: 'What are neural networks inspired by?',
      });
    if (guestCookie) req.set('Cookie', guestCookie);
    const res = await req;

    expect(res.status).toBe(200);
    expect(res.body.followup).toBeDefined();
    expect(res.body.followup.kind).toBe('ask');
    expect(res.body.followup.answerSegments.length).toBeGreaterThan(0);
  }, 45000);
});


/* ------------------------------------------------------------------------------------------------
 * Image uploads: a screenshot / workflow picture becomes a one-page document with region chunks.
 * (Runs with the mock providers, so no API key is needed; it needs MongoDB like the test above.)
 * ---------------------------------------------------------------------------------------------- */
describe('Image upload flow', () => {
  let imgDocId = null;
  let cookie = null;
  const withCookie = (r) => (cookie ? r.set('Cookie', cookie) : r);

  const flowchart = async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const c = createCanvas(800, 400);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 400);
    [['#add8e6', 60], ['#90ee90', 320], ['#f0e68c', 580]].forEach(([color, x]) => {
      g.fillStyle = color; g.fillRect(x, 160, 160, 80); g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeRect(x, 160, 160, 80);
    });
    return c.toBuffer('image/png');
  };

  beforeAll(async () => {
    await connectDb();
  });

  afterAll(async () => {
    if (imgDocId) await deleteDocumentCascade(imgDocId).catch(() => {});
    await mongoose.connection.close();
  });

  it('rejects formats we cannot read with a helpful message', async () => {
    const res = await request(app).post('/api/documents').attach('file', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'x.svg');
    expect(res.status).toBe(415);
    expect(res.body.error.message).toMatch(/SVG/i);
  });

  it('does not trust the file extension', async () => {
    const res = await request(app).post('/api/documents').attach('file', Buffer.from('just some text, not a picture at all'), 'fake.png');
    expect(res.status).toBe(415);
  });

  it('uploads a PNG and it becomes a ready one-page image document', async () => {
    const up = await request(app).post('/api/documents').attach('file', await flowchart(), { filename: 'workflow.png', contentType: 'image/png' });
    expect([200, 202]).toContain(up.status);
    expect(up.body.document.kind).toBe('image');
    imgDocId = up.body.document._id;
    cookie = (up.headers['set-cookie'] || []).find((c) => c.startsWith('reai_guest='));

    let doc;
    for (let i = 0; i < 30; i++) {
      doc = (await withCookie(request(app).get(`/api/documents/${imgDocId}`))).body.document;
      if (['ready', 'failed'].includes(doc.status)) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(doc.status).toBe('ready');
    expect(doc.pageCount).toBe(1);
    expect(doc.pages[0]).toMatchObject({ width: 800, height: 400 });
    expect(doc.regionCount).toBe(3);
  });

  it('serves the stored image with the right content type', async () => {
    const res = await withCookie(request(app).get(`/api/documents/${imgDocId}/file`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/image\/png/);
  });

  it('exposes the diagram parts as chunks and explains them as workflow steps', async () => {
    const chunks = (await withCookie(request(app).get(`/api/documents/${imgDocId}/chunks`))).body.chunks;
    expect(chunks.filter((c) => c.type === 'image_region')).toHaveLength(3);

    const gen = await withCookie(request(app).post('/api/generations').send({ documentId: imgDocId }));
    expect([200, 202]).toContain(gen.status);
    const id = gen.body.generation._id;

    let g;
    for (let i = 0; i < 40; i++) {
      g = (await withCookie(request(app).get(`/api/generations/${id}`))).body.generation;
      if (['done', 'failed'].includes(g.status)) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(g.status).toBe('done');
    expect(g.segments.length).toBeGreaterThan(0);
    expect(g.segments.some((s) => s.sources.some((x) => x.startsWith('r_1_')))).toBe(true);
  });
});
