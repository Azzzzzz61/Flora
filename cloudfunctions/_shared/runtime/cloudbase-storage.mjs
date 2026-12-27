import { mapWithConcurrency } from '../concurrency.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  OBJECT_KEY_REGEX,
  SAFE_LOGICAL_BUCKET_REGEX,
  isValidCloudAvatarFileId,
  isValidCloudAvatarStagingFileId,
  sha256Hex,
} from '../validation.mjs';

/**
 * CloudBase 2.0 四逻辑桶 ObjectStore 运行时实现（public / staging / private / private-staging）
 *
 * 严格遵循 Phase C G2 & G5 与 cloudbase-arch-contract.md §3.2 / §3.3 / §4：
 * - 显式隔离 4 个逻辑桶前缀（默认 public / staging / private / private-staging），
 *   允许通过环境变量覆盖但强制校验 SAFE_LOGICAL_BUCKET_REGEX；
 * - 严格拒绝 ../、%2f、%5c、\、NUL、控制字符等越界路径；
 * - verifyStaging 必须回读 staging 真实字节并重算 SHA-256 与长度（绝不信 ETag）；
 * - 支持注入 storageClient 做 100% 离线单测，也支持真实环境挂载 cos-nodejs-sdk-v5 或 @cloudbase/node-sdk。
 */

const UNSAFE_PATH_PATTERN = /\.\.|%2f|%5c|%2e|%00|\\|[\u0000-\u001F\u007F]/i;
const PLAN_CONCURRENCY = 16;

const CONTENT_TYPE_BY_EXT = Object.freeze({
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
});

function inferContentType(key) {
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

function assertSafeObjectKey(key) {
  if (typeof key !== 'string' || UNSAFE_PATH_PATTERN.test(key) || !OBJECT_KEY_REGEX.test(key)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键格式不合法', 'invalid_object_key');
  }
}

function assertSafeStoragePath(storagePath) {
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

function toBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
  throw new FloraError(ERROR_CODES.BAD_REQUEST, '存储对象字节内容不合法', 'invalid_object_bytes');
}

function isNotFoundStorageError(err) {
  if (!err || typeof err !== 'object') return false;
  const status = Number(err.statusCode ?? err.status ?? 0);
  const code = String(err.code ?? err.errCode ?? '').toUpperCase();
  const msg = String(err.message ?? err.errMsg ?? '').toLowerCase();
  if (status === 404) return true;
  if (code === 'NOSUCHKEY' || code === 'STORAGE_FILE_NONEXIST' || code === 'FILE_NOT_EXIST' || code === 'NOT_FOUND') {
    return true;
  }
  if (msg.includes('not exist') || msg.includes('nosuchkey') || msg.includes('404')) return true;
  return false;
}

/**
 * 将 cos-nodejs-sdk-v5 客户端适配为统一底层 storageClient
 */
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
          contentType: res?.headers?.['content-type'] || inferContentType(storagePath),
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
          contentType: res?.headers?.['content-type'] || inferContentType(storagePath),
        };
      } catch (err) {
        if (isNotFoundStorageError(err)) return null;
        throw err;
      }
    },
    async putObject(storagePath, bytes, { contentType, cacheControl } = {}) {
      assertSafeStoragePath(storagePath);
      const buf = toBuffer(bytes);
      await invokeCos('putObject', {
        Bucket: bucket,
        Region: region,
        Key: storagePath,
        Body: buf,
        ContentLength: buf.length,
        ContentType: contentType || inferContentType(storagePath),
        ...(cacheControl ? { CacheControl: cacheControl } : {}),
      });
    },
    async copyObject(srcPath, dstPath, { contentType, cacheControl } = {}) {
      assertSafeStoragePath(srcPath);
      assertSafeStoragePath(dstPath);
      const encodedSrc = srcPath.split('/').map(encodeURIComponent).join('/');
      await invokeCos('putObjectCopy', {
        Bucket: bucket,
        Region: region,
        Key: dstPath,
        CopySource: `${bucket}.cos.${region}.myqcloud.com/${encodedSrc}`,
        MetadataDirective: 'Replaced',
        ContentType: contentType || inferContentType(dstPath),
        ...(cacheControl ? { CacheControl: cacheControl } : {}),
      });
    },
    async deleteObject(storagePath) {
      assertSafeStoragePath(storagePath);
      try {
        await invokeCos('deleteObject', { Bucket: bucket, Region: region, Key: storagePath });
        return true;
      } catch (err) {
        if (isNotFoundStorageError(err)) return false;
        throw err;
      }
    },
  };
}

/**
 * 将 @cloudbase/node-sdk app 实例适配为统一底层 storageClient
 */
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
    async putObject(storagePath, bytes) {
      assertSafeStoragePath(storagePath);
      await tcbApp.uploadFile({
        cloudPath: storagePath,
        fileContent: toBuffer(bytes),
      });
    },
    async copyObject(srcPath, dstPath) {
      const src = await this.getObject(srcPath);
      if (!src) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '暂存对象不存在', 'staging_missing');
      }
      await this.putObject(dstPath, src.bytes);
    },
    async deleteObject(storagePath) {
      const fileID = fileIdOf(storagePath);
      try {
        await tcbApp.deleteFile({ fileList: [fileID] });
        return true;
      } catch (err) {
        if (isNotFoundStorageError(err)) return false;
        throw err;
      }
    },
  };
}

/**
 * 构建 CloudBase 2.0 ObjectStore 实例
 */
export function createCloudBaseObjectStore({
  storageClient,
  envId,
  cosBucket,
  publicOrigin = '',
  publicBucketPrefix = 'public',
  stagingBucketPrefix = 'staging',
  privateBucketPrefix = 'private',
  privateStagingBucketPrefix = 'private-staging',
} = {}) {
  if (!storageClient || typeof storageClient.getObject !== 'function' || typeof storageClient.putObject !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '对象存储客户端未就绪', 'CONFIG_UNVERIFIED:storageClient');
  }

  const pubPrefix = assertLogicalBucketName(publicBucketPrefix, 'publicBucketPrefix');
  const stgPrefix = assertLogicalBucketName(stagingBucketPrefix, 'stagingBucketPrefix');
  const privPrefix = assertLogicalBucketName(privateBucketPrefix, 'privateBucketPrefix');
  const privStgPrefix = assertLogicalBucketName(privateStagingBucketPrefix, 'privateStagingBucketPrefix');

  if (new Set([pubPrefix, stgPrefix, privPrefix, privStgPrefix]).size !== 4) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '四逻辑桶前缀必须彼此隔离', 'CONFIG_UNVERIFIED:bucket_prefix_collision');
  }

  function publicStoragePath(key) {
    assertSafeObjectKey(key);
    return `${pubPrefix}/${key}`;
  }

  function stagingStoragePath(key) {
    assertSafeObjectKey(key);
    return `${stgPrefix}/${key}`;
  }

  function parsePrivateFileId(fileId) {
    if (typeof fileId !== 'string' || UNSAFE_PATH_PATTERN.test(fileId)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '私有对象路径不合法', 'invalid_private_fileid');
    }
    const isFinal = isValidCloudAvatarFileId(fileId, { envId, privateBucket: cosBucket });
    const isStaging = isValidCloudAvatarStagingFileId(fileId, {
      envId,
      privateBucket: cosBucket,
      stagingBucketPrefix: privStgPrefix,
    });
    if (!isFinal && !isStaging) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '私有头像路径不在授权逻辑桶内', 'private_fileid_out_of_scope');
    }
    const relPath = fileId.replace(/^cloud:\/\/[^/]+\//, '');
    assertSafeStoragePath(relPath);
    if (isFinal && !relPath.startsWith(`${privPrefix}/avatars/`)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '正式头像路径前缀不匹配', 'private_prefix_mismatch');
    }
    return relPath;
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
    logicalBuckets: Object.freeze({
      public: pubPrefix,
      staging: stgPrefix,
      private: privPrefix,
      privateStaging: privStgPrefix,
    }),

    async plan(objects = []) {
      const missing = [];
      const existing = [];
      for (const obj of objects) {
        assertSafeObjectKey(obj.key);
      }
      await mapWithConcurrency(objects, PLAN_CONCURRENCY, async (obj) => {
        const head = await headPublic(obj.key);
        if (head && head.exists) {
          if (typeof head.contentLength === 'number' && typeof obj.bytes === 'number' && head.contentLength !== obj.bytes) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '远端对象内容长度冲突', 'object_hash_collision');
          }
          existing.push(obj.key);
        } else {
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
      await storageClient.putObject(stgPath, buf, {
        contentType: contentType || inferContentType(key),
        cacheControl: 'no-store',
      });
      return { key, sha256: actualSha, bytes: buf.length };
    },

    async verifyStaging(key, expectedSha256, expectedBytes) {
      const stgPath = stagingStoragePath(key);
      const entry = await storageClient.getObject(stgPath);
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
        contentType: entry.contentType || inferContentType(key),
      };
    },

    async promoteToPublic(key) {
      const pubPath = publicStoragePath(key);
      const stgPath = stagingStoragePath(key);
      const head = await headPublic(key);
      if (head && head.exists) {
        return { key, promoted: false };
      }
      const contentType = inferContentType(key);
      const cacheControl = 'public, max-age=31536000, immutable';
      if (typeof storageClient.copyObject === 'function') {
        await storageClient.copyObject(stgPath, pubPath, { contentType, cacheControl });
      } else {
        const entry = await storageClient.getObject(stgPath);
        if (!entry || !entry.bytes) {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '暂存对象不存在', 'staging_missing');
        }
        await storageClient.putObject(pubPath, toBuffer(entry.bytes), { contentType, cacheControl });
      }
      if (typeof storageClient.deleteObject === 'function') {
        await storageClient.deleteObject(stgPath).catch(() => {});
      }
      return { key, promoted: true };
    },

    async hasPublic(key) {
      const head = await headPublic(key);
      return Boolean(head && head.exists);
    },

    async getPublic(key) {
      const pubPath = publicStoragePath(key);
      const entry = await storageClient.getObject(pubPath);
      if (!entry || !entry.bytes) return null;
      const buf = toBuffer(entry.bytes);
      return {
        bytes: buf,
        sha256: sha256Hex(buf),
        contentType: entry.contentType || inferContentType(key),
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

    async putPrivateObject(fileId, rawBytes, meta = {}) {
      const storagePath = parsePrivateFileId(fileId);
      const buf = toBuffer(rawBytes);
      await storageClient.putObject(storagePath, buf, {
        contentType: meta.contentType || inferContentType(storagePath),
        cacheControl: 'private, max-age=0, no-cache',
      });
      return { fileId, bytes: buf.length };
    },

    async getPrivateObject(fileId) {
      const storagePath = parsePrivateFileId(fileId);
      const entry = await storageClient.getObject(storagePath);
      if (!entry || !entry.bytes) return null;
      const buf = toBuffer(entry.bytes);
      return {
        bytes: buf,
        sha256: sha256Hex(buf),
        owner: entry.owner || '',
        contentType: entry.contentType || inferContentType(storagePath),
        width: entry.width || 0,
        height: entry.height || 0,
      };
    },

    async deletePrivateObject(fileId) {
      const storagePath = parsePrivateFileId(fileId);
      if (typeof storageClient.deleteObject !== 'function') return false;
      return Boolean(await storageClient.deleteObject(storagePath));
    },
  };
}
