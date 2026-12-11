import fsPromises from 'node:fs/promises';
import path from 'node:path';

/**
 * Identify an upload by its first bytes (never trust the extension or the browser's MIME type).
 * Also reads image width/height straight from the header, so a "decompression bomb"
 * (tiny file, gigantic pixel count) is rejected BEFORE anything decodes it.
 */

export function detectFileType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  // Office Open XML (ZIP container: DOCX, PPTX, XLSX)
  if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06)) {
    return 'zip';
  }
  // Legacy binary Office OLE2 Compound Document (.doc, .ppt)
  if (
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  ) {
    return 'ole2';
  }
  // formats we recognise only to give a helpful error
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('latin1');
    if (/^(heic|heix|hevc|hevx|mif1|msf1|heim|heis)/.test(brand)) return 'heic';
    if (/^(avif|avis)/.test(brand)) return 'avif';
  }
  const head = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
  return null;
}

/**
 * Distinguish DOCX vs PPTX inside an uploaded ZIP/OLE2 Office container by reading
 * internal OOXML entry names in the ZIP headers/central directory (never trusting extension alone).
 */
export async function detectContainerFileType(filePath, headBuf, originalName = '') {
  const base = detectFileType(headBuf);
  if (base !== 'zip' && base !== 'ole2') return base;

  if (base === 'zip') {
    const stat = await fsPromises.stat(filePath);
    const tailLen = Math.min(stat.size, 256 * 1024);
    const tailBuf = Buffer.alloc(tailLen);
    const fh = await fsPromises.open(filePath, 'r');
    try {
      await fh.read(tailBuf, 0, tailLen, Math.max(0, stat.size - tailLen));
    } finally {
      await fh.close();
    }
    const scan = Buffer.concat([headBuf || Buffer.alloc(0), tailBuf]).toString('latin1');
    if (scan.includes('word/document.xml') || scan.includes('word/')) return 'docx';
    if (scan.includes('ppt/presentation.xml') || scan.includes('ppt/slides/')) return 'pptx';
    if (scan.includes('xl/workbook.xml') || scan.includes('xl/')) return 'xlsx';
    return null;
  }

  // OLE2 binary format: check internal stream markers + extension hint
  const ext = path.extname(String(originalName || '')).toLowerCase();
  const stat = await fsPromises.stat(filePath);
  const readLen = Math.min(stat.size, 256 * 1024);
  const sample = Buffer.alloc(readLen);
  const fh = await fsPromises.open(filePath, 'r');
  try {
    await fh.read(sample, 0, readLen, 0);
  } finally {
    await fh.close();
  }
  const utf16 = sample.toString('utf16le');
  if (utf16.includes('WordDocument') || ext === '.doc') return 'doc';
  if (utf16.includes('PowerPoint Document') || ext === '.ppt') return 'ppt';
  return null;
}

export const IMAGE_TYPES = new Set(['png', 'jpeg', 'webp', 'gif']);
export const OFFICE_TYPES = new Set(['docx', 'pptx', 'doc', 'ppt']);

export const UNSUPPORTED_HELP = {
  heic: 'HEIC photos are not supported. Export or screenshot it as JPG or PNG and upload that.',
  avif: 'AVIF images are not supported. Please upload a PNG, JPG or WebP.',
  svg: 'SVG files are not supported. Export it as PNG or PDF and upload that.',
  xlsx: 'Excel spreadsheets (.xlsx) are not supported yet. Export it as PDF and upload that.',
};

/** @returns {{ width: number, height: number } | null} */
export function readImageSize(buf, type = detectFileType(buf)) {
  try {
    if (type === 'png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (type === 'gif') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (type === 'jpeg') return jpegSize(buf);
    if (type === 'webp') return webpSize(buf);
  } catch {
    /* fall through */
  }
  return null;
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS (scan data has no SOF after it)
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    // SOF0-SOF15 except DHT(c4), JPG(c8), DAC(cc)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function webpSize(buf) {
  const chunk = buf.subarray(12, 16).toString('latin1');
  if (chunk === 'VP8X') {
    return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ') {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const b = buf.readUInt32LE(21);
    return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
  }
  return null;
}
