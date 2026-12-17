import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWatchableSource, buildWatchSnapshot, collectGenuineChanges } from './dev.mjs';

describe('dev watcher ignores atime/attribute/storage noise and restarts on real code edits', () => {
  let rootDir;
  let srcDir;
  let envFile;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reai-dev-watch-'));
    srcDir = path.join(rootDir, 'src');
    envFile = path.join(rootDir, '.env');
    fs.mkdirSync(path.join(srcDir, 'services'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'storage'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(srcDir, 'services/helper.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(srcDir, 'services/helper.test.js'), 'test("x", () => {});\n');
    fs.writeFileSync(envFile, 'PORT=4000\n');
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('filters watchable source paths strictly to non-test runtime files', () => {
    expect(isWatchableSource('index.js')).toBe(true);
    expect(isWatchableSource('services/helper.js')).toBe(true);
    expect(isWatchableSource('services/helper.test.js')).toBe(false);
    expect(isWatchableSource('services/helper.spec.mjs')).toBe(false);
    expect(isWatchableSource('.hidden.js')).toBe(false);
    expect(isWatchableSource('notes.txt')).toBe(false);
  });

  it('ignores atime-only updates and storage uploads, then detects real mtime/size changes', () => {
    const helperPath = path.join(srcDir, 'services/helper.js');
    // Pin an exact whole-second mtime before snapshotting so advancing only atime has zero float drift.
    fs.utimesSync(helperPath, 1_700_000_000, 1_700_000_000);
    const snap = buildWatchSnapshot(srcDir, envFile);

    // Windows DisableLastAccess / OneDrive attribute touches change atime without altering mtime/size.
    fs.utimesSync(helperPath, 1_700_060_000, 1_700_000_000);
    expect(collectGenuineChanges(snap, srcDir, helperPath, envFile)).toEqual([]);

    // Uploads written under storage/ or test edits must never trigger a restart.
    const uploadPath = path.join(rootDir, 'storage/doc.pdf');
    fs.writeFileSync(uploadPath, 'pdf-bytes');
    expect(collectGenuineChanges(snap, srcDir, uploadPath, envFile)).toEqual([]);

    const testPath = path.join(srcDir, 'services/helper.test.js');
    fs.writeFileSync(testPath, 'test("y", () => {});\n');
    expect(collectGenuineChanges(snap, srcDir, testPath, envFile)).toEqual([]);

    // Real source edit updates size / mtime and must trigger a restart once.
    fs.writeFileSync(helperPath, 'export const a = 22;\n');
    expect(collectGenuineChanges(snap, srcDir, helperPath, envFile)).toEqual([path.resolve(helperPath)]);
    expect(collectGenuineChanges(snap, srcDir, helperPath, envFile)).toEqual([]);

    // Deleted and newly created source files are detected cleanly.
    const newFile = path.join(srcDir, 'services/added.js');
    fs.writeFileSync(newFile, 'export const b = 1;\n');
    expect(collectGenuineChanges(snap, srcDir, newFile, envFile)).toEqual([path.resolve(newFile)]);

    fs.unlinkSync(newFile);
    expect(collectGenuineChanges(snap, srcDir, newFile, envFile)).toEqual([path.resolve(newFile)]);

    // .env edits trigger restart, while null filename fallback scans cleanly.
    fs.writeFileSync(envFile, 'PORT=4001\n');
    expect(collectGenuineChanges(snap, srcDir, null, envFile)).toEqual([path.resolve(envFile)]);
  });
});
