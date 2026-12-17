import { request, getApiBase } from './http.js';

export async function uploadDocument(file) {
  const formData = new FormData();
  formData.append('file', file);
  return request('/api/documents', {
    method: 'POST',
    body: formData,
  });
}

export async function fetchDocuments() {
  return request('/api/documents');
}

export async function fetchDocument(documentId) {
  return request(`/api/documents/${documentId}`);
}

export async function fetchChunks(documentId) {
  return request(`/api/documents/${documentId}/chunks`);
}

export function getDocumentPdfUrl(documentId) {
  return `${getApiBase()}/api/documents/${documentId}/file`;
}

function waitAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readHttpErrorMessage(res) {
  let msg = `HTTP ${res.status}`;
  try {
    const json = await res.json();
    msg = json?.error?.message || msg;
  } catch {
    // non-json error body
  }
  return msg;
}

/**
 * Download a stored PDF or image, retrying brief network/gateway interruptions
 * while respecting caller cancellation via AbortSignal.
 */
export async function fetchDocumentFile(documentId, { signal, retries = 3, retryDelayMs = 600 } = {}) {
  const url = getDocumentPdfUrl(documentId);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'include', signal });
      if (res.ok) return res;

      const transient = res.status === 502 || res.status === 503 || res.status === 504;
      if (transient && attempt < retries) {
        await waitAbortable(retryDelayMs * (attempt + 1), signal);
        continue;
      }
      throw Object.assign(new Error(await readHttpErrorMessage(res)), { status: res.status });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      const isNetworkErr = !err?.status && (err?.name === 'TypeError' || /fetch|network/i.test(err?.message || ''));
      if (isNetworkErr && attempt < retries) {
        await waitAbortable(retryDelayMs * (attempt + 1), signal);
        continue;
      }
      throw err;
    }
  }
}

export async function deleteDocument(documentId) {
  return request(`/api/documents/${documentId}`, {
    method: 'DELETE',
  });
}

