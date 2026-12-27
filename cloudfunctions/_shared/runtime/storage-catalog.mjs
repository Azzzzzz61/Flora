import { readStorageV2 } from './storage-v2-read.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { OBJECT_KEY_REGEX, SAFE_LOGICAL_BUCKET_REGEX, sha256Hex } from '../validation-core.mjs';
const UNSAFE_PATH_PATTERN = /\.\.|%2f|%5c|%2e|%00|\\|[\u0000-\u001F\u007F]/i;
const CONTENT_TYPE_BY_EXT = Object.freeze({
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
});

export function inferContentType(key) {
  const lower = String(key || '').toLowerCase();
  for (const [ext, mime] of Object.entries(CONTENT_TYPE_BY_EXT)) {
    if (lower.endsWith(ext)) return mime;
  }
  return 'application/octet-stream';
}

function assertLogicalBucketName(name, label) {
  if (typeof name !== 'string' || !SAFE_LOGICAL_BUCKET_REGEX.test(name)) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '存储逻辑桶配置不合法', `CONFIG_UNVERIFIED:${label}`);
  }
  return name;
}

export function assertSafeObjectKey(key) {
  if (typeof key !== 'string' || UNSAFE_PATH_PATTERN.test(key) || !OBJECT_KEY_REGEX.test(key)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键格式不合法', 'invalid_object_key');
  }
}

export function assertSafeStoragePath(storagePath) {
  if (
    typeof storagePath !== 'string' ||
    !storagePath ||
    storagePath.startsWith('/') ||
    UNSAFE_PATH_PATTERN.test(storagePath)
  ) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '存储路径格式不合法', 'invalid_storage_path');
  }
  const segs = storagePath.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '存储路径包含非法片段', 'invalid_storage_segment');
  }
}

export function toBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
  throw new FloraError(ERROR_CODES.BAD_REQUEST, '存储对象字节内容不合法', 'invalid_object_bytes');
}

function isNotFoundStorageError(err) {
  if (!err || typeof err !== 'object') return false;
  const status = Number(err.statusCode ?? err.status ?? 0);
  const code = String(err.code ?? err.errCode ?? '').toUpperCase();

  if (status === 404) return true;
  if (code === 'NOSUCHKEY' || code === 'STORAGE_FILE_NONEXIST' || code === 'FILE_NOT_EXIST' || code === 'NOT_FOUND') {
    return true;
  }
  return false;
}
export function createCosStorageClientAdapter({ cosClient, bucket, region }) {
  if (!cosClient || !bucket || !region) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, 'COS 存储客户端配置不完整', 'CONFIG_UNVERIFIED:cos_client');
  }

  function invokeCos(method, params) {
    return new Promise((resolve, reject) => {
      cosClient[method](params, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
  }

  return {
    async headObject(storagePath) {
      assertSafeStoragePath(storagePath);
      try {
        const res = await invokeCos('headObject', { Bucket: bucket, Region: region, Key: storagePath });
        const lenHeader = res?.headers?.['content-length'] ?? res?.headers?.['Content-Length'];
        const contentLength = lenHeader !== undefined ? Number(lenHeader) : undefined;
        return {
          exists: true,
          contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
          contentType: res?.headers?.['content-type'] || '',
        };
      } catch (err) {
        if (isNotFoundStorageError(err)) return { exists: false };
        throw err;
      }
    },
    async getObject(storagePath) {
      assertSafeStoragePath(storagePath);
      try {
        const res = await invokeCos('getObject', { Bucket: bucket, Region: region, Key: storagePath });
        const bytes = toBuffer(res?.Body ?? Buffer.alloc(0));
        return {
          bytes,
          contentType: res?.headers?.['content-type'] || '',
        };
      } catch (err) {
        if (isNotFoundStorageError(err)) return null;
        throw err;
      }
    },
  };
}
export function createTcbStorageClientAdapter({ tcbApp, envId, cosBucket }) {
  if (!tcbApp || !envId || !cosBucket) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, 'CloudBase 存储客户端配置不完整', 'CONFIG_UNVERIFIED:tcb_storage');
  }

  function fileIdOf(storagePath) {
    assertSafeStoragePath(storagePath);
    return `cloud://${envId}.${cosBucket}/${storagePath}`;
  }

  return {
    async headObject(storagePath) {
      const fileID = fileIdOf(storagePath);
      if (typeof tcbApp.getTempFileURL === 'function') {
        try {
          const res = await tcbApp.getTempFileURL({ fileList: [fileID] });
          const item = Array.isArray(res?.fileList) ? res.fileList[0] : null;
          if (!item || item.code === 'STORAGE_FILE_NONEXIST' || item.status !== 0 && !item.tempFileURL) {
            return { exists: false };
          }
          return { exists: Boolean(item.tempFileURL), contentType: inferContentType(storagePath) };
        } catch (err) {
          if (isNotFoundStorageError(err)) return { exists: false };
          throw err;
        }
      }
      const obj = await this.getObject(storagePath);
      return obj ? { exists: true, contentLength: obj.bytes.length, contentType: obj.contentType } : { exists: false };
    },
    async getObject(storagePath) {
      const fileID = fileIdOf(storagePath);
      try {
        const res = await tcbApp.downloadFile({ fileID });
        if (!res || !res.fileContent) return null;
        return {
          bytes: toBuffer(res.fileContent),
          contentType: inferContentType(storagePath),
        };
      } catch (err) {
        if (isNotFoundStorageError(err)) return null;
        throw err;
      }
    },
  };
}
export function logicalBuckets({
  publicBucketPrefix = 'public',
  stagingBucketPrefix = 'staging',
  privateBucketPrefix = 'private',
  privateStagingBucketPrefix = 'private-staging',
} = {}) {
  const pubPrefix = assertLogicalBucketName(publicBucketPrefix, 'publicBucketPrefix');
  const stgPrefix = assertLogicalBucketName(stagingBucketPrefix, 'stagingBucketPrefix');
  const privPrefix = assertLogicalBucketName(privateBucketPrefix, 'privateBucketPrefix');
  const privStgPrefix = assertLogicalBucketName(privateStagingBucketPrefix, 'privateStagingBucketPrefix');

  if (new Set([pubPrefix, stgPrefix, privPrefix, privStgPrefix]).size !== 4) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '四逻辑桶前缀必须彼此隔离', 'CONFIG_UNVERIFIED:bucket_prefix_collision');
  }

  return Object.freeze({ public: pubPrefix, staging: stgPrefix, private: privPrefix, privateStaging: privStgPrefix });
}

export function readStore(config = {}) {
  const { storageClient, envId, cosBucket, publicOrigin = '' } = config;
  const buckets = logicalBuckets(config);
  const pubPrefix = buckets.public;
  if (!storageClient || typeof storageClient.getObject !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '对象存储客户端未就绪', 'CONFIG_UNVERIFIED:storageClient');
  }

  function publicStoragePath(key) {
    assertSafeObjectKey(key);
    return `${pubPrefix}/${key}`;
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
    driver: 'cloudbase-storage',
    envId,
    cosBucket,
    logicalBuckets: buckets,
    async hasPublic(key) {
      const head = await headPublic(key);
      return Boolean(head && head.exists);
    },

    async getPublic(key, limit) {
      const pubPath = publicStoragePath(key);
      const entry = await storageClient.getObject(pubPath, limit);
      if (!entry || !entry.bytes) return null;
      const buf = toBuffer(entry.bytes);
      return {
        bytes: buf,
        sha256: sha256Hex(buf),
        contentType: entry.contentType,
      };
    },

    async getPublicJson(key) {
      const entry = await this.getPublic(key);
      if (!entry) return null;
      return JSON.parse(entry.bytes.toString('utf8'));
    },

    resolve(key) {
      assertSafeObjectKey(key);
      const origin = String(publicOrigin || '').trim().replace(/\/+$/, '');
      if (!origin) return `${pubPrefix}/${key}`;
      if (origin.endsWith(`/${pubPrefix}`)) {
        return `${origin}/${key}`;
      }
      return `${origin}/${pubPrefix}/${key}`;
    },

  };
}
export const adapters = { v2: readStorageV2, cos: createCosStorageClientAdapter, tcb: createTcbStorageClientAdapter, store: readStore };
