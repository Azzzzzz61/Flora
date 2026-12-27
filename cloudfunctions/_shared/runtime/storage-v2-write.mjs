import { ERROR_CODES, FloraError } from '../errors.mjs';
import { MAX_BYTES, boundedBytes, readStorageV2, storageFailure, storageRequest } from './storage-v2-read.mjs';

const BATCH_TIMEOUT_MS = 100_000;
const BATCH_RETRIES = 6;

async function creationResult(response) {
  if (response.status === 409) {
    const bytes = await boundedBytes(response, 16_384);
    let error;
    try { error = JSON.parse(bytes.toString('utf8')); } catch { storageFailure(); }
    const code = error?.code ?? error?.error?.code ?? error?.error;
    if (code === 'STORAGE_KEY_ALREADY_EXISTS') return { created: false };
    storageFailure();
  }
  await response.body?.cancel();
  if (response.status !== 200) storageFailure();
  return { created: true };
}

export function writableStorageV2(options) {
  const request = storageRequest(options);
  const read = readStorageV2(options);
  return {
    ...read,
    forBatch() {
      // beforeRetry 只扣额外重传的字节。每次最多重读或重写一个完整对象。
      const budget = {
        retries: BATCH_RETRIES, bytes: BATCH_RETRIES * MAX_BYTES,
        deadline: Date.now() + BATCH_TIMEOUT_MS, signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      };
      return writableStorageV2({ ...options, budget });
    },
    getBoundedObject: read.getObject,
    async putObjectIfAbsent(path, bytes, { contentType, cacheControl }) {
      return request(path, 'POST', {
        'Content-Type': contentType, 'Cache-Control': cacheControl,
      }, bytes, creationResult);
    },
    async createObject(path, bytes, meta) {
      const { created } = await this.putObjectIfAbsent(path, bytes, meta);
      // A private avatar must never silently adopt another object's bytes.
      if (!created) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '存储对象已存在');
    },
    async deleteObject(path) {
      const res = await request(path, 'DELETE');
      await res.body?.cancel();
      if (res.status !== 200 && res.status !== 404) storageFailure();
      return true;
    },
  };
}
