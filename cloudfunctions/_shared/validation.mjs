import crypto from 'node:crypto';
import { CITY_OPTIONS, RECIPE_PREF_OPTIONS } from '../../workbench/shared/catalog-algo.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';

export const API_VERSION = 1;
export const MAX_USER_REQUEST_BYTES = 8 * 1024;
export const MAX_JSON_DEPTH = 5;
export const MAX_SAVED_BOUQUETS = 200;
export const MAX_BATCH_IDS = 30;
export const MAX_KEYWORD_LENGTH = 40;
export const MAX_KEYWORD_WORDS = 6;
export const UNDO_TTL_MS = 60 * 1000;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const AVATAR_TICKET_TTL_MS = 5 * 60 * 1000;
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_AVATAR_DIM = 2048;

export const SAFE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const OBJECT_KEY_REGEX = /^objects\/[0-9a-f]{64}\.(?:json|webp|jpg)$/;
export const SAFE_LOGICAL_BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export const AVATAR_STAGING_EXT_BY_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
});

export const PRESET_AVATAR_KEYS = Object.freeze([
  '',
  '/assets/brand/flora-icon.png',
  '/assets/brand/flora-icon-mono.png',
]);

const BANNED_CLIENT_KEYS = new Set([
  'userid',
  'openid',
  '_openid',
  'owner',
  'role',
  'admin',
  'savedat',
  '__proto__',
  'constructor',
  'prototype',
]);

const BIDI_OR_CONTROL_REGEX = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const HTML_TAG_REGEX = /<\s*\/?\s*[a-zA-Z!/?][^>]*>/;
const SCRIPT_PROTOCOL_REGEX = /(?:javascript|vbscript|data)\s*:/i;

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 规范化确定性 JSON（键按 ASCII 排序，确保跨端 SHA-256 一致）
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    if (value[key] === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${pairs.join(',')}}`;
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * 确定性主键编码 K(part1, part2, ...)：定长分隔编码后 SHA-256 十六进制键
 */
export function deterministicDocKey(...parts) {
  const encoded = parts.map((p) => {
    const str = String(p ?? '');
    return `${Buffer.byteLength(str, 'utf8')}:${str}`;
  }).join('|');
  return sha256Hex(encoded);
}

/**
 * 深度/体量/原型污染/禁用身份字段/数据库操作符/非法数值防御检查
 */
export function assertSafePayload(payload, {
  maxBytes = MAX_USER_REQUEST_BYTES,
  maxDepth = MAX_JSON_DEPTH,
  allowAdminKey = false,
} = {}) {
  if (!isPlainObject(payload)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求体必须是 JSON 对象', 'not_plain_object');
  }

  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求体无法序列化', 'unserializable');
  }
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求体超出大小限制', 'payload_too_large');
  }

  function walkNode(node, depth) {
    if (depth > maxDepth) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求嵌套层级过深', 'max_depth_exceeded');
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含非法数值', 'non_finite_number');
      }
      return;
    }
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(node, i)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含稀疏数组', 'sparse_array');
        }
        walkNode(node[i], depth + 1);
      }
      return;
    }
    if (!isPlainObject(node)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含不支持的对象类型', 'invalid_object_type');
    }
    for (const key of Object.keys(node)) {
      const lower = key.toLowerCase();
      if (key.startsWith('$') || key.includes('.')) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含非法操作符键名', `banned_operator_${key}`);
      }
      if (BANNED_CLIENT_KEYS.has(lower) && !(allowAdminKey && lower === 'admin')) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含禁止传入的系统字段', `banned_key_${key}`);
      }
      walkNode(node[key], depth + 1);
    }
  }

  walkNode(payload, 0);
}

/**
 * 封闭白名单对象键检查（additionalProperties: false）
 */
export function assertAllowedKeys(obj, allowedKeys, label = 'input') {
  if (!isPlainObject(obj)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, `${label} 必须是对象`, 'not_object');
  }
  const allowSet = allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys);
  for (const key of Object.keys(obj)) {
    if (!allowSet.has(key)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求包含未定义的字段', `unknown_key:${label}.${key}`);
    }
  }
}

/**
 * 解析并校验标准请求信封 { apiVersion: 1, op, input, mutationId?, expectedRev?, expectedEpoch? }
 */
export function parseRequestEnvelope(rawEvent, options = {}) {
  const {
    allowedTopKeys = ['apiVersion', 'op', 'input', 'mutationId', 'expectedRev', 'expectedEpoch'],
    maxBytes = MAX_USER_REQUEST_BYTES,
    maxDepth = MAX_JSON_DEPTH,
  } = options;
  assertSafePayload(rawEvent, { maxBytes, maxDepth });
  assertAllowedKeys(rawEvent, allowedTopKeys, 'request');

  if (rawEvent.apiVersion !== API_VERSION) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的接口协议版本', 'bad_api_version');
  }
  if (typeof rawEvent.op !== 'string' || !rawEvent.op.trim()) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '缺少操作类型', 'missing_op');
  }
  const input = rawEvent.input === undefined ? {} : rawEvent.input;
  if (!isPlainObject(input)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求参数必须为对象', 'bad_input');
  }
  return {
    apiVersion: rawEvent.apiVersion,
    op: rawEvent.op.trim(),
    input,
    mutationId: rawEvent.mutationId,
    expectedRev: rawEvent.expectedRev,
    expectedEpoch: rawEvent.expectedEpoch,
  };
}

export function assertSafeId(value, label = 'id') {
  if (typeof value !== 'string' || !SAFE_ID_REGEX.test(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '标识符格式不合法', `invalid_id:${label}`);
  }
  return value;
}

export function assertSha256(value, label = 'hash') {
  if (typeof value !== 'string' || !SHA256_HEX_REGEX.test(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '摘要格式不合法', `invalid_sha256:${label}`);
  }
  return value;
}

export function assertUuid(value, label = 'mutationId') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '幂等请求标识格式不合法', `invalid_uuid:${label}`);
  }
  return value.toLowerCase();
}

export function assertNonNegativeInt(value, label = 'number', max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '数值参数不合法', `invalid_int:${label}`);
  }
  return value;
}

/**
 * 文本清洗与校验：NFC + trim + UTF-16 单元长度 + 拒绝孤立代理项/控制符/BiDi/HTML/脚本协议
 */
export function validateSafeText(value, { min = 0, max = 200, label = 'text', required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '缺少必填文本字段', `missing:${label}`);
    }
    return '';
  }
  if (typeof value !== 'string') {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本字段类型错误', `not_string:${label}`);
  }
  if (hasLoneSurrogate(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本包含非法编码字符', `lone_surrogate:${label}`);
  }
  const normalized = value.normalize('NFC').trim();
  if (normalized.length < min || normalized.length > max) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本长度不符合要求', `length:${label}`);
  }
  if (BIDI_OR_CONTROL_REGEX.test(normalized)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本包含非法控制字符', `control_char:${label}`);
  }
  if (HTML_TAG_REGEX.test(normalized) || SCRIPT_PROTOCOL_REGEX.test(normalized)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本包含不允许的标记或链接协议', `unsafe_markup:${label}`);
  }
  return normalized;
}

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

export function validateKeyword(value) {
  if (value === undefined || value === null || value === '') return '';
  const text = validateSafeText(value, { min: 0, max: MAX_KEYWORD_LENGTH, label: 'keyword' });
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  if (words.length > MAX_KEYWORD_WORDS) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '搜索关键词词数超出限制', 'too_many_words');
  }
  return text;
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

/**
 * 公开 DTO 封闭字段白名单（additionalProperties: false）
 */
export const PUBLIC_BOUQUET_SUMMARY_KEYS = Object.freeze([
  'id', 'shortName', 'name', 'stemsSummary', 'thumbImageKey', 'coverImageKey',
  'form', 'materialType', 'speciesIds', 'mainSpeciesIds', 'subFilters', 'orb',
  'toneLabel', 'badgeText', 'badgeTone', 'dailyLight', 'petSafe', 'seasonMask',
  'clusterKey', 'wrappingPalette', 'wrappingStyle', 'shelfTier', 'detailKey',
]);

export const PUBLIC_BOUQUET_DETAIL_KEYS = Object.freeze([
  ...PUBLIC_BOUQUET_SUMMARY_KEYS,
  'sizeSpec', 'vaseLife', 'recipeSummary', 'defaultGreeting', 'stems',
]);

export const PUBLIC_STEM_SPEC_KEYS = Object.freeze([
  'id', 'speciesId', 'stepIndex', 'role', 'roleLabel', 'isMain', 'name', 'latin',
  'thumbImageKey', 'imageKey', 'orb', 'season', 'vaseLife', 'careDifficulty', 'scent',
  'petSafe', 'petLabel', 'meaning', 'altText', 'alternatives', 'careSteps', 'relatedBouquetIds',
]);

export const PUBLIC_SPECIES_SUMMARY_KEYS = Object.freeze([
  'id', 'category', 'name', 'latin', 'vibe', 'shortMeta', 'meaningShort',
  'thumbImageKey', 'imageKey', 'orb', 'season', 'peakMonths', 'longLasting',
  'vaseLife', 'careDifficulty', 'scent', 'petSafe', 'petLabel', 'tags',
  'genus', 'bouquetCount', 'detailKey',
]);

export const PUBLIC_SPECIES_DETAIL_KEYS = Object.freeze([
  ...PUBLIC_SPECIES_SUMMARY_KEYS,
  'meaning', 'story', 'zodiac', 'birthMonth', 'giftFor', 'careSteps',
  'buyingTips', 'rescueTips', 'vaseStyling', 'alternatives', 'relatedBouquetIds',
]);
