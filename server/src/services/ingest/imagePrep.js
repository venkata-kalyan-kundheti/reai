import { loadCanvas } from './figures.js';
import { detectFileType, readImageSize } from '../../utils/fileType.js';
import { HttpError } from '../../utils/httpError.js';

export const MAX_SIDE = 2000; // longest side after normalisation for viewer display
export const MAX_VISION_SIDE = 4400; // keep high-resolution copy in memory for zoomed sub-region crops
export const MAX_PIXELS = 50_000_000; // refuse to decode anything bigger (decompression bomb guard)
export const MIN_SIDE = 32;
const PNG_TO_JPEG_BYTES = 4 * 1024 * 1024;

/** Cheap, header-only validation of an uploaded image. Throws HttpError. */
export function validateImageHeader(buf) {
  const type = detectFileType(buf);
  const size = readImageSize(buf, type);
  if (!size || !size.width || !size.height) {
    throw new HttpError(422, 'BAD_IMAGE', 'This image could not be read. Try saving it again as PNG or JPG.');
  }
  if (size.width * size.height > MAX_PIXELS) {
    throw new HttpError(413, 'IMAGE_TOO_LARGE', 'This image has too many pixels. Please upload a smaller version (under about 50 megapixels).');
  }
  if (Math.min(size.width, size.height) < MIN_SIDE) {
    throw new HttpError(422, 'IMAGE_TOO_SMALL', 'This image is too small to read. Please upload a larger one.');
  }
  return { type, ...size };
}

/**
 * Decode -> apply EXIF rotation (the decoder does it) -> flatten transparency onto white ->
 * downscale to MAX_SIDE -> re-encode. The returned image is THE image the user sees and that the
 * vision model sees, so every normalized box refers to the same pixels everywhere.
 */
export async function normalizeImage(buf, { maxSide = MAX_SIDE, pngLimitBytes = PNG_TO_JPEG_BYTES } = {}) {
  const canvasMod = await loadCanvas();
  if (!canvasMod) {
    throw new HttpError(501, 'IMAGES_UNAVAILABLE', 'Image support needs @napi-rs/canvas on the server (run npm install).');
  }

  const sourceType = detectFileType(buf);
  let img;
  try {
    img = await canvasMod.loadImage(buf); // animated GIF/WebP: first frame
  } catch {
    throw new HttpError(422, 'BAD_IMAGE', 'This image is damaged or in an unsupported variant.');
  }

  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = canvasMod.createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  // Screenshots / diagrams stay lossless PNG (sharp text); photos stay JPEG. Huge PNGs fall back to JPEG.
  let buffer;
  let mimeType;
  let ext;
  if (sourceType === 'jpeg') {
    buffer = canvas.toBuffer('image/jpeg', 90);
    mimeType = 'image/jpeg';
    ext = 'jpg';
  } else {
    buffer = canvas.toBuffer('image/png');
    mimeType = 'image/png';
    ext = 'png';
    if (buffer.length > pngLimitBytes) {
      buffer = canvas.toBuffer('image/jpeg', 90);
      mimeType = 'image/jpeg';
      ext = 'jpg';
    }
  }
  return { buffer, mimeType, ext, width, height, originalWidth: img.width, originalHeight: img.height };
}

/**
 * Decode and normalize up to `MAX_VISION_SIDE` in memory so Stage 2 crops and pixel refinement
 * operate on native crisp diagram pixels even when the display copy is capped at `MAX_SIDE`.
 */
export async function prepareHighResForVision(buf, { maxSide = MAX_VISION_SIDE } = {}) {
  return normalizeImage(buf, { maxSide, pngLimitBytes: 16 * 1024 * 1024 });
}
