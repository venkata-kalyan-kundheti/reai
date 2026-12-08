import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { detectFileType, readImageSize } from './fileType.js';

const fx = (n) => fs.readFileSync(path.resolve(import.meta.dirname, '../../test/fixtures', n));

describe('detectFileType', () => {
  it('recognises by content, not by name', () => {
    expect(detectFileType(fx('figure.pdf'))).toBe('pdf');
    expect(detectFileType(fx('exif6.jpg'))).toBe('jpeg');
    expect(detectFileType(Buffer.from('89504e470d0a1a0a0000000d49484452' + '00000010000000200806000000', 'hex'))).toBe('png');
    expect(detectFileType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]))).toBe('webp');
    expect(detectFileType(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]))).toBe('gif');
  });
  it('names formats we reject so the error can be helpful', () => {
    expect(detectFileType(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(20)]))).toBe('heic');
    expect(detectFileType(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypavif'), Buffer.alloc(20)]))).toBe('avif');
    expect(detectFileType(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
  });
  it('returns null for unknown or too-short input', () => {
    expect(detectFileType(Buffer.from('hello world, definitely not an image'))).toBeNull();
    expect(detectFileType(Buffer.from([1, 2, 3]))).toBeNull();
    expect(detectFileType(null)).toBeNull();
  });
});

describe('readImageSize (header only)', () => {
  it('reads PNG / JPEG / GIF dimensions', () => {
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from([0, 0, 1, 0x90, 0, 0, 0, 0xc8]), Buffer.alloc(10)]);
    expect(readImageSize(png)).toEqual({ width: 400, height: 200 });
    expect(readImageSize(fx('exif6.jpg'))).toEqual({ width: 400, height: 200 }); // stored size; EXIF rotation handled by the decoder
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([120, 0, 80, 0]), Buffer.alloc(10)]);
    expect(readImageSize(gif)).toEqual({ width: 120, height: 80 });
  });
  it('returns null on garbage or corrupt marker lengths instead of throwing or hanging', () => {
    expect(readImageSize(Buffer.alloc(40), 'png')).toEqual({ width: 0, height: 0 });
    expect(readImageSize(Buffer.alloc(5), 'jpeg')).toBeNull();
    // Corrupt JPEG with APP0 segment length < 2
    const badJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(readImageSize(badJpeg, 'jpeg')).toBeNull();
  });
});
