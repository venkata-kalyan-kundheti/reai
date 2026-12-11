import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { getStorageRoot } from '../services/storage/localDisk.js';

function getTmpDir() {
  const root = getStorageRoot();
  const tmpDir = path.resolve(root, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

export const uploadSingle = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, getTmpDir()),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + '.upload'),
  }),
  limits: { fileSize: env.MAX_FILE_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    // Cheap first gate on the declared type; the real check reads the file's first bytes (controller).
    const name = file.originalname.toLowerCase();
    const ok =
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.ms-powerpoint' ||
      /^image\/(png|jpe?g|webp|gif|heic|heif|avif|svg\+xml)$/.test(file.mimetype) ||
      /\.(pdf|docx?|pptx?|png|jpe?g|webp|gif|heic|heif|avif|svg)$/.test(name);
    if (ok) return cb(null, true);
    cb(
      new HttpError(
        415,
        'UNSUPPORTED_TYPE',
        'Please upload a PDF, Office file (PPTX, DOCX), or an image (PNG, JPG, WebP, GIF).'
      )
    );
  },
}).single('file');
