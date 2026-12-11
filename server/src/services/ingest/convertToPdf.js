import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { env } from '../../config/env.js';
import { HttpError } from '../../utils/httpError.js';
import { logger } from '../../utils/logger.js';

const execFileAsync = promisify(execFile);
let testConverter = null;

/** Test hook: inject `(inputPath, outDir) => pdfBufferOrPath`. */
export function _setConverterForTests(fn) {
  testConverter = fn;
}

const WINDOWS_SOFFICE_CANDIDATES = [
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
];

function resolveSofficeBin() {
  const configured = env.SOFFICE_PATH || 'soffice';
  if (configured !== 'soffice') return configured;
  if (process.platform === 'win32') {
    for (const cand of WINDOWS_SOFFICE_CANDIDATES) {
      if (fs.existsSync(cand)) return cand;
    }
  }
  return configured;
}

/**
 * Convert an Office file (PPTX, DOCX, PPT, DOC) into a PDF buffer via headless LibreOffice.
 * Uses a private temporary UserInstallation directory so parallel uploads never deadlock on LibreOffice's lock.
 */
export async function convertToPdf(filePath) {
  if (filePath.toLowerCase().endsWith('.pdf')) {
    return { pdfPath: filePath, cleanup: async () => {} };
  }

  const tmpRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'reai-office-'));
  const outDir = path.join(tmpRoot, 'out');
  const profileDir = path.join(tmpRoot, 'profile');
  await fsPromises.mkdir(outDir, { recursive: true });
  await fsPromises.mkdir(profileDir, { recursive: true });

  const cleanup = () => fsPromises.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});

  try {
    const baseName = path.basename(filePath, path.extname(filePath));
    const expectedPdf = path.join(outDir, `${baseName}.pdf`);

    if (testConverter) {
      const result = await testConverter(filePath, outDir, expectedPdf);
      if (Buffer.isBuffer(result)) {
        await fsPromises.writeFile(expectedPdf, result);
      }
      return { pdfPath: expectedPdf, cleanup };
    }

    const bin = resolveSofficeBin();
    const userInstallUrl = pathToFileURL(profileDir).href;

    await execFileAsync(
      bin,
      [
        '--headless',
        '--norestore',
        '--nodefault',
        '--nolockcheck',
        `-env:UserInstallation=${userInstallUrl}`,
        '--convert-to',
        'pdf',
        '--outdir',
        outDir,
        filePath,
      ],
      { timeout: 90_000, windowsHide: true }
    );

    let pdfPath = expectedPdf;
    if (!fs.existsSync(pdfPath)) {
      const produced = (await fsPromises.readdir(outDir)).find((f) => f.toLowerCase().endsWith('.pdf'));
      if (!produced) {
        throw new HttpError(422, 'OFFICE_CONVERT_FAILED', 'LibreOffice could not convert this Office file to PDF.');
      }
      pdfPath = path.join(outDir, produced);
    }

    return { pdfPath, cleanup };
  } catch (err) {
    await cleanup();
    if (err instanceof HttpError) throw err;
    if (err?.code === 'ENOENT') {
      throw new HttpError(
        501,
        'OFFICE_CONVERSION_UNAVAILABLE',
        'Converting PPTX/DOCX requires LibreOffice (soffice) installed on the server, or export the file as PDF first.'
      );
    }
    logger.error({ err, filePath }, 'LibreOffice conversion failed');
    throw new HttpError(422, 'OFFICE_CONVERT_FAILED', 'Could not convert this Office file to PDF. Try exporting as PDF first.');
  }
}
