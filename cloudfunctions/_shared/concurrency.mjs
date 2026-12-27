/**
 * 有界并发执行器（零外部依赖，用于批量存储校验与文档写入）
 */
export async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number.isInteger(concurrency) ? concurrency : 1, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;
  let firstError;
  let failed = false;

  async function runWorker() {
    while (!failed) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= list.length) return;
      try {
        results[idx] = await worker(list[idx], idx);
      } catch (err) {
        if (!failed) firstError = err;
        failed = true;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (failed) throw firstError;
  return results;
}

export function storageConcurrency(value = process.env.FLORA_STORAGE_CONCURRENCY) {
  if (!/^-?\d+$/.test(value ?? '')) return 3;
  return Math.min(8, Math.max(1, Number(value)));
}
