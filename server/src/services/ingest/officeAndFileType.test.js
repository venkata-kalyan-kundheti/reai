import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectContainerFileType, OFFICE_TYPES, UNSUPPORTED_HELP } from '../../utils/fileType.js';
import { convertToPdf, _setConverterForTests } from './convertToPdf.js';

describe('Office format detection and conversion', () => {
  afterEach(() => {
    _setConverterForTests(null);
  });

  it('distinguishes DOCX and PPTX by internal OOXML entries and flags XLSX', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reai-ftype-'));
    try {
      const makeZipStub = (entryName) =>
        Buffer.concat([
          Buffer.from([0x50, 0x4b, 0x03, 0x04]),
          Buffer.alloc(26),
          Buffer.from(entryName, 'latin1'),
        ]);

      const docxPath = path.join(tmpDir, 'spec.bin'); // misleading extension!
      await fs.writeFile(docxPath, makeZipStub('word/document.xml'));
      expect(await detectContainerFileType(docxPath, await fs.readFile(docxPath), 'spec.bin')).toBe('docx');

      const pptxPath = path.join(tmpDir, 'deck.bin');
      await fs.writeFile(pptxPath, makeZipStub('ppt/presentation.xml'));
      expect(await detectContainerFileType(pptxPath, await fs.readFile(pptxPath), 'deck.bin')).toBe('pptx');

      const xlsxPath = path.join(tmpDir, 'sheet.xlsx');
      await fs.writeFile(xlsxPath, makeZipStub('xl/workbook.xml'));
      const xType = await detectContainerFileType(xlsxPath, await fs.readFile(xlsxPath), 'sheet.xlsx');
      expect(xType).toBe('xlsx');
      expect(OFFICE_TYPES.has(xType)).toBe(false);
      expect(UNSUPPORTED_HELP[xType]).toMatch(/Excel/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('converts an Office file to PDF using convertToPdf and cleans up temporary directory', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reai-conv-'));
    const input = path.join(tmpDir, 'slides.pptx');
    await fs.writeFile(input, Buffer.from('fake-pptx'));

    _setConverterForTests(async (src, _outDir, expectedPdf) => {
      expect(src).toBe(input);
      return Buffer.from('%PDF-1.4\n%mock-converted\n');
    });

    const res = await convertToPdf(input);
    const outBytes = await fs.readFile(res.pdfPath);
    expect(outBytes.toString('latin1')).toContain('%PDF-1.4');

    const parentTmp = path.dirname(path.dirname(res.pdfPath));
    await res.cleanup();
    await expect(fs.stat(parentTmp)).rejects.toThrow();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
});
