import { ERROR_CODES, FloraError } from '../errors.mjs';
import { adapters as read, assertSafeStoragePath, toBuffer, inferContentType } from './storage-catalog.mjs';

export function writableCos({ cosClient, bucket, region }) {
  function invokeCos(method, params) {
    return new Promise((resolve, reject) => {
      cosClient[method](params, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
  }

  const base = { Bucket: bucket, Region: region };
  return {
    ...read.cos({ cosClient, bucket, region }),
    async createObject(path, bytes, meta) {
      return this.putObject(path, bytes, { ...meta, createOnly: true });
    },
    async putObject(storagePath, bytes, { contentType, cacheControl, createOnly } = {}) {
      assertSafeStoragePath(storagePath);
      const buf = toBuffer(bytes);
      await invokeCos('putObject', {
        Bucket: bucket,
        Region: region,
        Key: storagePath,
        Body: buf,
        ...(createOnly ? { Headers: { 'x-cos-forbid-overwrite': 'true' } } : {}),
        ContentLength: buf.length,
        ContentType: contentType || inferContentType(storagePath),
        ...(cacheControl ? { CacheControl: cacheControl } : {}),
      });
    },
    async deleteObject(Key) {
      assertSafeStoragePath(Key);
      await invokeCos('deleteObject', { ...base, Key });
      return true;
    },
  };
}

export function unavailable() {
  throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '存储通道不支持安全条件写');
}
