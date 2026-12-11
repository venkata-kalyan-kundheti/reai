import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { Document } from '../models/Document.js';
import { Chunk } from '../models/Chunk.js';
import { Generation } from '../models/Generation.js';
import { HttpError } from '../utils/httpError.js';
import { sha256File } from '../utils/hash.js';
import { env } from '../config/env.js';
import { saveUpload, resolveStoragePath, deleteDocumentFiles, deleteDocumentCascade } from '../services/storage/index.js';
import { runPipeline } from '../services/ingest/pipeline.js';
import { runImagePipeline } from '../services/ingest/imagePipeline.js';
import { validateImageHeader } from '../services/ingest/imagePrep.js';
import { detectContainerFileType, IMAGE_TYPES, OFFICE_TYPES, UNSUPPORTED_HELP } from '../utils/fileType.js';

export async function listDocuments(req, res) {
  const docs = await Document.find({
    ownerGuestId: req.guestId,
    expiresAt: { $gt: new Date() },
  })
    .sort({ updatedAt: -1 })
    .limit(50)
    .select('_id originalName kind sourceFormat mimeType sizeBytes status pageCount totalChars regionCount visionStatus errorCode errorMessage createdAt updatedAt expiresAt')
    .lean();

  const docIds = docs.map((d) => d._id);
  const genMap = new Map();
  if (docIds.length) {
    const gens = await Generation.find({
      documentId: { $in: docIds },
      ownerGuestId: req.guestId,
    })
      .sort({ updatedAt: -1 })
      .select('documentId level goal status segments updatedAt')
      .lean();
    for (const g of gens) {
      const k = String(g.documentId);
      if (!genMap.has(k)) {
        genMap.set(k, {
          count: 1,
          latest: {
            level: g.level,
            goal: g.goal,
            status: g.status,
            segmentCount: g.segments?.length || 0,
            updatedAt: g.updatedAt,
          },
        });
      } else {
        genMap.get(k).count++;
      }
    }
  }

  const documents = docs.map((d) => {
    const meta = genMap.get(String(d._id));
    return {
      ...d,
      generationCount: meta?.count || 0,
      latestGeneration: meta?.latest || null,
    };
  });

  res.json({ documents });
}

export async function createDocument(req, res) {
  if (!req.file) {
    throw new HttpError(400, 'NO_FILE', 'No file uploaded');
  }

  const tempPath = req.file.path;
  let newDoc = null;

  try {
    // Identify the file by its content, never by its name or the browser-supplied type.
    const handle = await fsPromises.open(tempPath, 'r');
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    await handle.close();
    const fileType = await detectContainerFileType(tempPath, head.subarray(0, bytesRead), req.file.originalname);

    const isImage = IMAGE_TYPES.has(fileType);
    const isOffice = OFFICE_TYPES.has(fileType);
    if (fileType !== 'pdf' && !isImage && !isOffice) {
      await fsPromises.unlink(tempPath).catch(() => {});
      throw new HttpError(
        415,
        UNSUPPORTED_HELP[fileType] ? 'UNSUPPORTED_IMAGE' : 'UNSUPPORTED_TYPE',
        UNSUPPORTED_HELP[fileType] || 'This file is not a valid PDF, Office file (PPTX/DOCX), or image (PNG, JPG, WebP, GIF).'
      );
    }

    let imageInfo = null;
    if (isImage) {
      try {
        imageInfo = validateImageHeader(await fsPromises.readFile(tempPath));
      } catch (err) {
        await fsPromises.unlink(tempPath).catch(() => {});
        throw err;
      }
    }

    const fileHash = await sha256File(tempPath);
    const existing = await Document.findOne({
      ownerGuestId: req.guestId,
      fileHash,
      status: 'ready',
      visionStatus: { $ne: 'failed' },
      expiresAt: { $gt: new Date() },
    });

    if (existing) {
      await fsPromises.unlink(tempPath).catch(() => {});
      return res.status(200).json({ document: existing, reused: true });
    }

    const ttlDays = req.userId ? 365 : env.GUEST_TTL_DAYS;
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    const originalName = path.basename(req.file.originalname).slice(0, 200);

    const initialMime = isImage
      ? `image/${fileType === 'jpeg' ? 'jpeg' : fileType}`
      : isOffice
      ? req.file.mimetype || 'application/octet-stream'
      : 'application/pdf';

    newDoc = await Document.create({
      ownerGuestId: req.guestId,
      originalName,
      kind: isImage ? 'image' : 'pdf',
      sourceFormat: fileType,
      mimeType: initialMime,
      sizeBytes: req.file.size,
      storageKey: 'pending',
      fileHash,
      status: 'uploaded',
      expiresAt,
    });

    const storedName = isImage ? `original.${imageInfo.type}` : isOffice ? `original.${fileType}` : 'original.pdf';
    const storageKey = await saveUpload(tempPath, newDoc._id, storedName);
    newDoc.storageKey = storageKey;
    await newDoc.save();

    setImmediate(() => {
      (isImage ? runImagePipeline : runPipeline)(newDoc._id);
    });

    return res.status(202).json({ document: newDoc, reused: false });
  } catch (err) {
    await fsPromises.unlink(tempPath).catch(() => {});
    if (newDoc) {
      await deleteDocumentFiles(newDoc._id).catch(() => {});
      await Document.deleteOne({ _id: newDoc._id }).catch(() => {});
    }
    throw err;
  }
}

export async function getDocument(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const document = await Document.findOne({ _id: id, ownerGuestId: req.guestId }).lean();
  if (!document) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  res.json({ document });
}

export async function getChunks(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const document = await Document.findOne({ _id: id, ownerGuestId: req.guestId });
  if (!document) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  if (document.status !== 'ready') {
    throw new HttpError(409, 'DOCUMENT_NOT_READY', 'Document is still processing');
  }

  const chunks = await Chunk.find({ documentId: id }).sort({ order: 1 }).lean();
  res.json({ chunks });
}

export async function getFile(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const document = await Document.findById(id);
  if (!document) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  if (document.ownerGuestId !== req.guestId) {
    throw new HttpError(403, 'FORBIDDEN', 'Access denied to this document');
  }

  const filePath = resolveStoragePath(document.storageKey);
  if (!fs.existsSync(filePath)) {
    throw new HttpError(404, 'FILE_NOT_FOUND', 'Document file is missing from storage');
  }

  res.setHeader('Content-Type', document.mimeType || 'application/pdf');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${encodeURIComponent(document.originalName)}"`
  );
  res.sendFile(filePath, { dotfiles: 'allow' }, (err) => {
    if (err && !res.headersSent) {
      res.status(err.statusCode || 500).json({
        error: { code: 'FILE_STREAM_ERROR', message: 'Could not read document file' },
      });
    }
  });
}

export async function deleteDocument(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  const document = await Document.findOne({ _id: id, ownerGuestId: req.guestId });
  if (!document) {
    throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  }

  await deleteDocumentCascade(document._id);
  res.json({ ok: true });
}

