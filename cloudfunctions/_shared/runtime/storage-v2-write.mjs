import { ERROR_CODES, FloraError } from '../errors.mjs';
import { boundedBytes, objectTarget, readStorageV2, storageFailure, storageRequest } from './storage-v2-read.mjs';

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
    getBoundedObject: read.getObject,
    async putObjectIfAbsent(path, bytes, { contentType, cacheControl }) {
      return creationResult(await request(objectTarget(path).route, 'POST', {
        'Content-Type': contentType, 'Cache-Control': cacheControl,
      }, bytes));
    },
    async createObject(path, bytes, meta) {
      const { created } = await this.putObjectIfAbsent(path, bytes, meta);
      // A private avatar must never silently adopt another object's bytes.
      if (!created) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '存储对象已存在');
    },
    async copyObjectIfAbsent(source, destination) {
      const from = objectTarget(source);
      const to = objectTarget(destination);
      return creationResult(await request('/copy', 'POST', { 'Content-Type': 'application/json' }, JSON.stringify({
        bucketId: from.bucket, sourceKey: from.key, destinationBucket: to.bucket, destinationKey: to.key,
      })));
    },
    async deleteObject(path) {
      const res = await request(objectTarget(path).route, 'DELETE');
      await res.body?.cancel();
      if (res.status !== 200 && res.status !== 404) storageFailure();
      return true;
    },
  };
}
