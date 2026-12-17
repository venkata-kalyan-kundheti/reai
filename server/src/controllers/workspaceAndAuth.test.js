import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../config/env.js';

const store = {
  docs: [],
  gens: [],
  users: [],
};

vi.mock('../models/Document.js', () => ({
  Document: {
    find: (filter) => ({
      sort: () => ({
        limit: () => ({
          select: () => ({
            lean: async () =>
              store.docs.filter(
                (d) => d.ownerGuestId === filter.ownerGuestId && (!filter.expiresAt || d.expiresAt > filter.expiresAt.$gt)
              ),
          }),
        }),
      }),
    }),
    findOne: async (filter) =>
      store.docs.find((d) => d.ownerGuestId === filter.ownerGuestId && d.fileHash === filter.fileHash && d.status === filter.status) || null,
    create: async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc, async save() { return this; } };
      store.docs.push(created);
      return created;
    },
    findById: async (id) => store.docs.find((d) => String(d._id) === String(id)) || null,
    updateMany: async (filter, update) => {
      for (const d of store.docs) {
        if (d.ownerGuestId === filter.ownerGuestId) Object.assign(d, update.$set);
      }
    },
  },
}));

vi.mock('../models/Generation.js', () => ({
  Generation: {
    find: (filter) => ({
      sort: () => ({
        select: () => ({
          lean: async () => store.gens.filter((g) => g.ownerGuestId === filter.ownerGuestId),
        }),
      }),
    }),
    updateMany: async (filter, update) => {
      for (const g of store.gens) {
        if (g.ownerGuestId === filter.ownerGuestId) Object.assign(g, update.$set);
      }
    },
  },
}));

vi.mock('../models/User.js', () => ({
  User: {
    findOne: (filter) => {
      const found = store.users.find((u) => u.email === filter.email) || null;
      const chain = {
        select: () => ({ lean: async () => found }),
        then: (resolve, reject) => Promise.resolve(found).then(resolve, reject),
      };
      return chain;
    },
    create: async (doc) => {
      const user = { _id: new mongoose.Types.ObjectId(), ...doc };
      store.users.push(user);
      return user;
    },
  },
}));

vi.mock('../services/ingest/pipeline.js', () => ({ runPipeline: vi.fn() }));
vi.mock('../services/ingest/imagePipeline.js', () => ({ runImagePipeline: vi.fn() }));

const { listDocuments, getFile, createDocument } = await import('./documents.controller.js');
const { register, login, hashPassword, verifyPassword } = await import('./auth.controller.js');

describe('workspace library, file ownership, and optional account upgrade', () => {
  beforeEach(() => {
    store.docs = [];
    store.gens = [];
    store.users = [];
  });

  it('hashes and verifies passwords using scrypt', () => {
    const hash = hashPassword('supersecret123');
    expect(verifyPassword('supersecret123', hash)).toBe(true);
    expect(verifyPassword('wrongpass', hash)).toBe(false);
  });

  it('lists only non-expired documents belonging to the requesting guest/user', async () => {
    const future = new Date(Date.now() + 86400_000);
    const past = new Date(Date.now() - 86400_000);
    const d1 = new mongoose.Types.ObjectId();
    store.docs.push(
      { _id: d1, ownerGuestId: 'g1', originalName: 'mine.pdf', status: 'ready', expiresAt: future },
      { _id: new mongoose.Types.ObjectId(), ownerGuestId: 'g1', originalName: 'expired.pdf', status: 'ready', expiresAt: past },
      { _id: new mongoose.Types.ObjectId(), ownerGuestId: 'g2', originalName: 'other.pdf', status: 'ready', expiresAt: future }
    );
    store.gens.push({ _id: 'gen1', documentId: d1, ownerGuestId: 'g1', level: 'medium', goal: 'exam', status: 'done', segments: [{}] });

    let body = null;
    await listDocuments({ guestId: 'g1' }, { json: (v) => (body = v) });
    expect(body.documents).toHaveLength(1);
    expect(body.documents[0].originalName).toBe('mine.pdf');
    expect(body.documents[0].generationCount).toBe(1);
    expect(body.documents[0].latestGeneration.goal).toBe('exam');
  });

  it('rejects getFile when another guest requests a ready document', async () => {
    const id = new mongoose.Types.ObjectId();
    store.docs.push({ _id: id, ownerGuestId: 'owner-a', status: 'ready', storageKey: 'x/original.pdf' });

    await expect(
      getFile({ params: { id: String(id) }, guestId: 'attacker-b' }, {})
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('migrates guest documents when registering and logging in', async () => {
    const docId = new mongoose.Types.ObjectId();
    store.docs.push({ _id: docId, ownerGuestId: 'guest-xyz', originalName: 'notes.pdf', expiresAt: new Date() });

    const cookies = {};
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      cookie(name, val) { cookies[name] = val; },
      json(payload) { this.payload = payload; },
    };

    await register(
      { body: { email: 'student@example.com', password: 'password123', name: 'Alex' }, signedCookies: { reai_guest: 'guest-xyz' } },
      res
    );

    expect(res.statusCode).toBe(201);
    expect(res.payload.user.email).toBe('student@example.com');
    expect(cookies.reai_user).toMatch(/^u_[a-f0-9]{24}$/);
    expect(store.docs[0].ownerGuestId).toBe(cookies.reai_user);

    const loginRes = { cookie() {}, json(p) { this.payload = p; } };
    await login(
      { body: { email: 'student@example.com', password: 'password123' }, signedCookies: {} },
      loginRes
    );
    expect(loginRes.payload.user.name).toBe('Alex');
  });

  it('validates, hashes, and persists an uploaded PDF in createDocument', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reai-upload-test-'));
    env.STORAGE_DIR = tmpDir;
    const tempUpload = path.join(tmpDir, 'temp.upload');
    fs.copyFileSync(path.resolve(import.meta.dirname, '../../test/fixtures/figure.pdf'), tempUpload);

    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(p) { this.payload = p; },
    };

    try {
      await createDocument(
        {
          guestId: 'g-upload',
          file: { path: tempUpload, originalname: 'figure.pdf', size: fs.statSync(tempUpload).size },
        },
        res
      );
      expect(res.statusCode).toBe(202);
      expect(res.payload.document.fileHash).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(path.join(tmpDir, res.payload.document.storageKey))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
