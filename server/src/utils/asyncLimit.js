/**
 * Run async tasks over `items` with at most `limit` in flight, preserving result order.
 */
export async function mapLimit(items, limit, worker) {
  if (!items.length) return [];
  const concurrency = Math.max(1, Math.min(limit || 1, items.length));
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, runWorker));
  return results;
}
