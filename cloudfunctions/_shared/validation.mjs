export * from './validation-core.mjs';
import { SAFE_LOGICAL_BUCKET_REGEX } from './validation-core.mjs';
import { CITY_OPTIONS, RECIPE_PREF_OPTIONS } from '../../workbench/shared/catalog-algo.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';
export const MAX_SAVED_BOUQUETS = 200;
export const UNDO_TTL_MS = 60 * 1000;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const AVATAR_TICKET_TTL_MS = 5 * 60 * 1000;
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_AVATAR_DIM = 2048;

export const AVATAR_STAGING_EXT_BY_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
});

export const PRESET_AVATAR_KEYS = Object.freeze([
  '',
  '/assets/brand/flora-icon.png',
  '/assets/brand/flora-icon-mono.png',
]);

export function validateCity(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '城市字段类型错误', 'bad_city_type');
  }
  const normalized = value.normalize('NFC').trim();
  if (normalized === '') return '';
  if (!CITY_OPTIONS.includes(normalized)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的城市选项', 'invalid_city');
  }
  return normalized;
}

export function validateRecipePrefs(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '配方偏好必须为数组', 'bad_prefs_type');
  }
  if (value.length > RECIPE_PREF_OPTIONS.length) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '配方偏好数量超限', 'prefs_too_many');
  }
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string' || !RECIPE_PREF_OPTIONS.includes(item)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '包含不支持的配方偏好项', 'invalid_pref');
    }
    if (seen.has(item)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '配方偏好存在重复项', 'duplicate_pref');
    }
    seen.add(item);
    result.push(item);
  }
  return result;
}


/**
 * 验证云端头像 fileID（仅允许预设或当前环境私有头像桶规范路径）
 */
export function isValidCloudAvatarFileId(fileId, { envId, privateBucket } = {}) {
  if (typeof fileId !== 'string' || !fileId.startsWith('cloud://')) return false;
  if (fileId.includes('..') || fileId.includes('\\') || fileId.includes('\0') || fileId.includes('%')) {
    return false;
  }
  const match = /^cloud:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\/private\/avatars\/([a-f0-9]{32})\/([a-f0-9]{32})\.jpg$/.exec(fileId);
  if (!match) return false;
  const [, fidEnv, fidBucket] = match;
  if (envId && fidEnv !== envId) return false;
  if (privateBucket && fidBucket !== privateBucket) return false;
  return true;
}

/**
 * 验证云端头像暂存 fileID（独立逻辑桶 private-staging/avatars-staging/<ownerHash>/<ticketId>.(jpg|png)）
 */
export function isValidCloudAvatarStagingFileId(
  fileId,
  { envId, privateBucket, stagingBucketPrefix = 'private-staging' } = {},
) {
  if (typeof fileId !== 'string' || !fileId.startsWith('cloud://')) return false;
  if (fileId.includes('..') || fileId.includes('\\') || fileId.includes('\0') || fileId.includes('%')) {
    return false;
  }
  if (!SAFE_LOGICAL_BUCKET_REGEX.test(stagingBucketPrefix)) return false;
  const match = /^cloud:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\/([a-z0-9-]+)\/avatars-staging\/([a-f0-9]{32})\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(jpg|png)$/.exec(fileId);
  if (!match) return false;
  const [, fidEnv, fidBucket, logicalPrefix] = match;
  if (logicalPrefix !== stagingBucketPrefix) return false;
  if (envId && fidEnv !== envId) return false;
  if (privateBucket && fidBucket !== privateBucket) return false;
  return true;
}

/**
 * 校验客户端或服务端签发的头像键（拒绝任意 URL、wxfile、SVG、路径穿越）
 */
export function validateAvatarKeyForProfile(avatarKey, { envId, privateBucket } = {}) {
  if (avatarKey === undefined || avatarKey === null || avatarKey === '') return '';
  if (typeof avatarKey !== 'string') {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像字段类型错误', 'bad_avatar_type');
  }
  if (PRESET_AVATAR_KEYS.includes(avatarKey)) return avatarKey;
  if (isValidCloudAvatarFileId(avatarKey, { envId, privateBucket })) return avatarKey;
  throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像路径不合法或未通过审核', 'invalid_avatar_key');
}
