import { writableStorageV2 } from './storage-v2-write.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { sha256Hex, isValidCloudAvatarFileId, isValidCloudAvatarStagingFileId, MAX_AVATAR_BYTES } from '../validation.mjs';
import { logicalBuckets, assertSafeStoragePath, toBuffer, inferContentType } from './storage-catalog.mjs';
import { writableCos, unavailable } from './storage-write.mjs';
const UNSAFE_PATH_PATTERN = /\.\.|%2f|%5c|%2e|%00|\\|[\u0000-\u001F\u007F]/i;

export function privateStore(config) {
  const { storageClient, envId, cosBucket } = config;
  const { private: privPrefix, privateStaging: privStgPrefix } = logicalBuckets(config);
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
  return {
    boundedAvatarIO: typeof storageClient?.getBoundedObject === 'function' &&
      typeof storageClient.createObject === 'function' && typeof storageClient.deleteObject === 'function',
    async putPrivateObject(fileId, rawBytes, meta = {}) {
      const storagePath = parsePrivateFileId(fileId);
      const buf = toBuffer(rawBytes);
      if (!storageClient.createObject || !meta.frozen || !storagePath.startsWith(privPrefix + '/')) unavailable();
      await storageClient.createObject(storagePath, buf, {
        contentType: meta.contentType || inferContentType(storagePath),
        cacheControl: 'private, max-age=0, no-cache',
      });
      return { fileId, bytes: buf.length };
    },

    async getPrivateObject(fileId, limit = MAX_AVATAR_BYTES) {
      const storagePath = parsePrivateFileId(fileId);
      if (!storageClient.getBoundedObject || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_AVATAR_BYTES) unavailable();
      const entry = await storageClient.getBoundedObject(storagePath, limit);
      if (entry?.bytes?.length > limit) throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件过大');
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

// No SDK fallback to an unbounded download. An audited adapter must supply owner + bounded streaming.
export const adapters = { v2: writableStorageV2, cos: writableCos, tcb: () => ({ getObject: unavailable }), store: privateStore };
