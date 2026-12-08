import { describe, it, expect, beforeEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { env } from '../../config/env.js';
import { resolveStoragePath } from './localDisk.js';

describe('localDisk resolveStoragePath', () => {
  beforeEach(() => {
    env.STORAGE_DIR = path.join(os.tmpdir(), 'reai-storage-test');
  });

  it('resolves valid relative keys inside STORAGE_DIR', () => {
    const resolved = resolveStoragePath('doc123/original.pdf');
    expect(resolved).toBe(path.resolve(env.STORAGE_DIR, 'doc123/original.pdf'));
  });

  it('rejects path traversal keys outside storage root', () => {
    expect(() => resolveStoragePath('../etc/passwd')).toThrow(/Invalid storage key/i);
    expect(() => resolveStoragePath('../../secret.txt')).toThrow(/Invalid storage key/i);
    expect(() => resolveStoragePath(path.resolve(os.tmpdir(), 'outside.pdf'))).toThrow(/Invalid storage key/i);
  });
});
