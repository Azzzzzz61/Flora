import { writableStorageV2 } from './storage-v2-write.mjs';
import { mapWithConcurrency, storageConcurrency } from '../concurrency.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { sha256Hex } from '../validation-core.mjs';
import { adapters as read, assertSafeObjectKey, inferContentType, toBuffer } from './storage-catalog.mjs';
import { writableCos, unavailable } from './storage-write.mjs';


export function publishStore(config) {
  const store = read.store(config);
  const concurrency = storageConcurrency(config.storageConcurrency);
  const { storageClient } = config;
  const { public: pubPrefix, staging: stgPrefix } = store.logicalBuckets;
  function publicStoragePath(key) {
    assertSafeObjectKey(key);
    return `${pubPrefix}/${key}`;
  }

  function stagingStoragePath(key) {
    assertSafeObjectKey(key);
    return `${stgPrefix}/${key}`;
  }
  async function headPublic(key) {
    const p = publicStoragePath(key);
    if (typeof storageClient.headObject === 'function') {
      return storageClient.headObject(p);
    }
    const obj = await storageClient.getObject(p);
    return obj ? { exists: true, contentLength: obj.bytes.length, contentType: obj.contentType } : { exists: false };
  }

  return {
    ...store,
    storageConcurrency: concurrency,
    forBatch() {
      return storageClient.forBatch ? publishStore({ ...config, storageClient: storageClient.forBatch() }) : this;
    },
    async plan(objects = []) {
      const missing = [];
      const existing = [];
      for (const obj of objects) {
        assertSafeObjectKey(obj.key);
      }
      await mapWithConcurrency(objects, concurrency, async (obj) => {
        const head = await headPublic(obj.key);
        if (head && head.exists) {
          const size = head.contentLength ?? head.size;
          if (typeof size === 'number' && typeof obj.bytes === 'number' && size !== obj.bytes) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '远端对象内容长度冲突', 'object_hash_collision');
          }
          existing.push(obj.key);
        } else {
          // A retry after an interrupted batch can reuse a verified staging object
          // without granting overwrite or read permissions to the upload client.
          const staged = await this.verifyStaging(obj.key, obj.sha256, obj.bytes);
          if (staged.ok && staged.contentType === obj.contentType) {
            existing.push(obj.key);
            return;
          }
          if (staged.reason !== 'missing') throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '暂存对象冲突');
          missing.push({
            key: obj.key,
            sha256: obj.sha256,
            bytes: obj.bytes,
            contentType: obj.contentType,
          });
        }
      });
      return { missing, existing };
    },

    async putStaging(key, rawBytes, { sha256: expectedSha, contentType } = {}) {
      const stgPath = stagingStoragePath(key);
      const buf = toBuffer(rawBytes);
      const actualSha = sha256Hex(buf);
      if (expectedSha && actualSha !== expectedSha) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '上传对象摘要校验失败', 'staging_sha_mismatch');
      }
      if (!storageClient.createObject) unavailable();
      if (actualSha !== key.slice(8, 72)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '暂存对象键不匹配');
      await storageClient.createObject(stgPath, buf, {
        contentType: contentType || inferContentType(key),
        cacheControl: 'no-store',
      });
      return { key, sha256: actualSha, bytes: buf.length };
    },

    async verifyStaging(key, expectedSha256, expectedBytes) {
      const stgPath = stagingStoragePath(key);
      const entry = await storageClient.getObject(stgPath, expectedBytes);
      if (!entry || !entry.bytes) {
        return { ok: false, reason: 'missing' };
      }
      const buf = toBuffer(entry.bytes);
      // 严禁信任 ETag：必须对回读的真实字节重算 SHA-256 与字节长度
      const recomputed = sha256Hex(buf);
      if (recomputed !== expectedSha256) {
        return { ok: false, reason: 'sha256_mismatch' };
      }
      if (typeof expectedBytes === 'number' && buf.length !== expectedBytes) {
        return { ok: false, reason: 'size_mismatch' };
      }
      return {
        ok: true,
        sha256: recomputed,
        bytes: buf.length,
        contentType: entry.contentType, data: buf,
      };
    },

    async deleteStaging(key) {
      if (!storageClient.deleteObject) unavailable();
      await storageClient.deleteObject(stagingStoragePath(key));
    },

    async promoteToPublic(key, expected, { knownMissing = false, sourceBytes, deferCleanup = false } = {}) {
      const pubPath = publicStoragePath(key);
      const stgPath = stagingStoragePath(key);
      const type = inferContentType(key);
      const digest = key.slice(8, 72);
      if (!storageClient.putObjectIfAbsent && !storageClient.createObject) unavailable();
      const existing = knownMissing ? null : await this.getPublic(key);
      let promoted = false;
      if (!existing) {
        const source = sourceBytes
          ? { data: sourceBytes, ok: sha256Hex(sourceBytes) === digest && sourceBytes.length === expected?.bytes, contentType: type }
          : await this.verifyStaging(key, digest, expected?.bytes);
        if (!source.ok || source.contentType !== type) throw new FloraError(ERROR_CODES.BAD_REQUEST, '暂存内容已改变');
        // V2 /copy inherits staging's no-store. Publish the exact bytes just verified.
        const meta = { contentType: type, cacheControl: 'public, max-age=31536000, immutable' };
        if (storageClient.putObjectIfAbsent) {
          promoted = (await storageClient.putObjectIfAbsent(pubPath, source.data, meta)).created;
        } else {
          try {
            await storageClient.createObject(pubPath, source.data, meta);
            promoted = true;
          } catch (error) {
            if (![409, 412].includes(error?.statusCode)) throw error;
          }
        }
      }
      const result = existing || await this.getPublic(key, expected?.bytes);
      if (!result || result.sha256 !== digest || result.contentType !== type || (expected && result.bytes.length !== expected.bytes)) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '公开对象冲突');
      }
      if (!deferCleanup) await storageClient.deleteObject?.(stgPath).catch(() => {});
      return { key, promoted, entry: result };
    },
  };
}
export const adapters = { v2: writableStorageV2, cos: writableCos, tcb: unavailable, store: publishStore };
