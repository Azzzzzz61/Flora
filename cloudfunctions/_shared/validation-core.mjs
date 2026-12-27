import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from './errors.mjs';

export const API_VERSION = 1;
export const MAX_USER_REQUEST_BYTES = 8 * 1024;
export const MAX_JSON_DEPTH = 5;
export const MAX_BATCH_IDS = 30;
export const MAX_KEYWORD_LENGTH = 40;
export const MAX_KEYWORD_WORDS = 6;
export const SAFE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const OBJECT_KEY_REGEX = /^objects\/[0-9a-f]{64}\.(?:json|webp|jpg)$/;
export const SAFE_LOGICAL_BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

const BANNED_CLIENT_KEYS = new Set([
  'userid',
  'userinfo',
  'appid',
  'unionid',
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
  allowWxUserInfo = false,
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
      // 微信网关注入的元数据仍计入总字节数。只在小程序信封根部校验并丢弃，绝不作为身份。
      if (allowWxUserInfo && depth === 0 && key === 'userInfo') {
        const info = node[key];
        if (!isPlainObject(info) || Reflect.ownKeys(info).length !== 2 ||
            !['appId', 'openId'].every(k => typeof Object.getOwnPropertyDescriptor(info, k)?.value === 'string')) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '微信请求附加字段格式错误', 'bad_wx_user_info');
        }
        continue;
      }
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
    miniProgram = false,
  } = options;
  assertSafePayload(rawEvent, { maxBytes, maxDepth, allowWxUserInfo: miniProgram });
  assertAllowedKeys(rawEvent, miniProgram ? [...allowedTopKeys, 'userInfo'] : allowedTopKeys, 'request');

  // 仅兼容小程序无版本号的只读启动探针，写操作和发布入口仍须显式指定版本。
  const bootstrap = miniProgram && ['catalog.bootstrap', 'user.bootstrap'].includes(rawEvent.op);
  const apiVersion = bootstrap && !Object.hasOwn(rawEvent, 'apiVersion') ? API_VERSION : rawEvent.apiVersion;
  if (apiVersion !== API_VERSION) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的接口协议版本', 'bad_api_version');
  }
  if (typeof rawEvent.op !== 'string' || !rawEvent.op.trim()) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '缺少操作类型', 'missing_op');
  }
  const input = rawEvent.input === undefined ? {} : rawEvent.input;
  if (rawEvent.expectedEpoch !== undefined && input?.expectedEpoch !== undefined &&
      input.expectedEpoch !== rawEvent.expectedEpoch) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '代际参数冲突');
  }
  if (!isPlainObject(input)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '请求参数必须为对象', 'bad_input');
  }
  return {
    apiVersion,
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

export function validateKeyword(value) {
  if (value === undefined || value === null || value === '') return '';
  const text = validateSafeText(value, { min: 0, max: MAX_KEYWORD_LENGTH, label: 'keyword' });
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  if (words.length > MAX_KEYWORD_WORDS) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '搜索关键词词数超出限制', 'too_many_words');
  }
  return text;
}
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
