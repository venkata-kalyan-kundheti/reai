import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.json']);
const TEST_FILE_RE = /\.(test|spec)\.(js|mjs|cjs)$/i;

/**
 * Decide whether a relative path inside the watched source tree is runtime server code.
 * Excludes test suites, hidden files, and non-code assets so edits to tests never restart dev.
 */
export function isWatchableSource(relPath) {
  if (!relPath) return false;
  const norm = relPath.replace(/\\/g, '/');
  if (norm.split('/').some((part) => part.startsWith('.'))) return false;
  if (TEST_FILE_RE.test(norm)) return false;
  return CODE_EXTS.has(path.extname(norm).toLowerCase());
}

function statSignature(filePath) {
  try {
    const st = fs.statSync(filePath, { bigint: true });
    return st.isFile() ? `${st.mtimeNs}:${st.size}` : null;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** Snapshot `{ mtimeMs:size }` for all watchable files under `srcDir` (plus optional `.env`). */
export function buildWatchSnapshot(srcDir, envFile = null) {
  const snapshot = new Map();
  if (fs.existsSync(srcDir)) {
    for (const entry of fs.readdirSync(srcDir, { recursive: true })) {
      const rel = String(entry);
      if (!isWatchableSource(rel)) continue;
      const full = path.resolve(srcDir, rel);
      const sig = statSignature(full);
      if (sig) snapshot.set(full, sig);
    }
  }
  if (envFile) {
    const sig = statSignature(envFile);
    if (sig) snapshot.set(path.resolve(envFile), sig);
  }
  return snapshot;
}

/**
 * Compare one changed path (or full tree if `candidatePath` is null) against `snapshot`.
 * Mutates `snapshot` to the latest signatures and returns the list of genuinely modified files.
 * Pure `atime` / OneDrive-attribute events leave `mtimeMs` and `size` unchanged and return `[]`.
 */
export function collectGenuineChanges(snapshot, srcDir, candidatePath = null, envFile = null) {
  const envResolved = envFile ? path.resolve(envFile) : null;
  const changed = [];

  if (candidatePath) {
    const full = path.resolve(candidatePath);
    const isEnv = envResolved && full === envResolved;
    const rel = path.relative(srcDir, full);
    const inSrc = !rel.startsWith('..') && !path.isAbsolute(rel);
    if (!isEnv && (!inSrc || !isWatchableSource(rel))) return changed;

    const prev = snapshot.get(full) ?? null;
    const next = statSignature(full);
    if (next !== prev) {
      if (next) snapshot.set(full, next);
      else snapshot.delete(full);
      changed.push(full);
    }
    return changed;
  }

  const latest = buildWatchSnapshot(srcDir, envFile);
  for (const [file, sig] of latest) {
    if (snapshot.get(file) !== sig) changed.push(file);
  }
  for (const file of snapshot.keys()) {
    if (!latest.has(file)) changed.push(file);
  }
  if (changed.length) {
    snapshot.clear();
    for (const [file, sig] of latest) snapshot.set(file, sig);
  }
  return changed;
}

function runDevServer() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const serverDir = path.resolve(__dirname, '..');
  const srcDir = path.join(serverDir, 'src');
  const envFile = path.join(serverDir, '.env');

  const snapshot = buildWatchSnapshot(srcDir, envFile);
  let child = null;
  let stopping = false;
  let shuttingDown = false;
  let restartPending = false;
  let debounceTimer = null;

  const spawnServer = () => {
    if (shuttingDown) return;
    restartPending = false;
    child = spawn(process.execPath, ['src/index.js'], {
      cwd: serverDir,
      stdio: 'inherit',
    });
    child.on('exit', (code, signal) => {
      child = null;
      if (shuttingDown) {
        process.exit(code ?? 0);
      }
      if (restartPending || stopping) {
        stopping = false;
        spawnServer();
        return;
      }
      console.log(
        code === 0
          ? `Server exited cleanly (${signal || code}). Waiting for source changes before restarting...`
          : `Server exited with code ${code ?? signal}. Waiting for source changes before restarting...`
      );
    });
  };

  const triggerRestart = (changedFiles) => {
    const firstRel = path.relative(serverDir, changedFiles[0]);
    console.log(`\n[dev] Source changed (${firstRel}); restarting server...`);
    if (!child) {
      spawnServer();
      return;
    }
    restartPending = true;
    if (!stopping) {
      stopping = true;
      const active = child;
      active.kill('SIGTERM');
      const forceKill = setTimeout(() => {
        if (child === active) active.kill('SIGKILL');
      }, 2000);
      forceKill.unref();
    }
  };

  const handleWatchEvent = (candidatePath) => {
    const changed = collectGenuineChanges(snapshot, srcDir, candidatePath, envFile);
    if (!changed.length) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => triggerRestart(changed), 200);
  };

  const srcWatcher = fs.watch(srcDir, { recursive: true }, (_eventType, fileName) => {
    handleWatchEvent(fileName ? path.join(srcDir, fileName) : null);
  });

  const rootWatcher = fs.watch(serverDir, { recursive: false }, (_eventType, fileName) => {
    if (fileName === '.env') handleWatchEvent(envFile);
  });

  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(debounceTimer);
    srcWatcher.close();
    rootWatcher.close();
    if (child) {
      child.kill(sig);
      const timer = setTimeout(() => process.exit(0), 2000);
      timer.unref();
    } else {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  spawnServer();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runDevServer();
}
