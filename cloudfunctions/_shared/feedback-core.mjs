import { ERROR_CODES, FloraError } from './errors.mjs';
import { assertAllowedKeys, assertNonNegativeInt, sha256Hex, validateSafeText } from './validation-core.mjs';

export const FEEDBACK_CATEGORIES = Object.freeze(['feature', 'flower', 'bug', 'other']);
export const FEEDBACK_STATUSES = Object.freeze(['unread', 'read', 'archived']);
const META_FIELDS = ['appVersion', 'envVersion', 'sdkVersion', 'wechatVersion', 'platform', 'brand', 'model', 'system'];

function choice(value, allowed) {
  if (!allowed.includes(value)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '反馈分类或状态不合法');
  return value;
}

function text(value, label, max, min = 0) {
  // trim 会移除首尾换行和制表符，先拒绝原始控制字符。
  if (typeof value === 'string' && /[\p{Cc}\p{Bidi_Control}]/u.test(value)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '文本包含非法控制字符');
  }
  return validateSafeText(value, { label, min, max, required: true });
}

export function validateFeedbackSubmitInput(payload) {
  assertAllowedKeys(payload, ['category', 'content', 'contact', 'clientMeta']);
  const { category = 'other', contact = '', clientMeta = {} } = payload;
  assertAllowedKeys(clientMeta, [...META_FIELDS, 'recEnabled'], 'clientMeta');
  const meta = {};
  for (const key of META_FIELDS) {
    if (Object.hasOwn(clientMeta, key)) meta[key] = text(clientMeta[key], key, 48);
  }
  if (Object.hasOwn(clientMeta, 'recEnabled')) {
    if (typeof clientMeta.recEnabled !== 'boolean') throw new FloraError(ERROR_CODES.BAD_REQUEST);
    meta.recEnabled = clientMeta.recEnabled;
  }
  return {
    category: choice(category, FEEDBACK_CATEGORIES),
    content: text(payload.content, 'content', 500, 1),
    contact: text(contact, 'contact', 64),
    clientMeta: meta,
  };
}

export function validateFeedbackAdminListInput(payload = {}) {
  assertAllowedKeys(payload, ['status', 'category', 'limit', 'offset']);
  const { status = 'all', category = 'all', limit = 50, offset = 0 } = payload;
  if (!assertNonNegativeInt(limit, 'limit', 100)) throw new FloraError(ERROR_CODES.BAD_REQUEST);
  return {
    status: choice(status, ['all', ...FEEDBACK_STATUSES]),
    category: choice(category, ['all', ...FEEDBACK_CATEGORIES]),
    limit, offset: assertNonNegativeInt(offset, 'offset'),
  };
}

export function validateFeedbackAdminUpdateInput(payload) {
  assertAllowedKeys(payload, ['id', 'status', 'devNote']);
  const id = text(payload.id, 'id', 128, 1);
  const patch = {};
  if (Object.hasOwn(payload, 'status')) patch.status = choice(payload.status, FEEDBACK_STATUSES);
  if (Object.hasOwn(payload, 'devNote')) patch.devNote = text(payload.devNote, 'devNote', 200);
  if (!Object.keys(patch).length) throw new FloraError(ERROR_CODES.BAD_REQUEST, '请提供状态或备注');
  return { id, ...patch };
}

export function buildFeedbackSenderTag(envId, openid) {
  return 'u_' + sha256Hex(String(envId || 'flora') + ':fb:' + String(openid || '')).slice(0, 8);
}

export function isMissingFeedbackCollection(error) {
  if ([401, 403].includes(Number(error?.statusCode ?? error?.status ?? error?.response?.status))) return false;
  const code = String(error?.code ?? error?.errCode ?? '');
  const message = String(error?.message || error?.errMsg || '');
  return ['-502005', 'DATABASE_COLLECTION_NOT_EXIST'].includes(code) ||
    /DATABASE_COLLECTION_NOT_EXIST|(?:collection|user_feedback)\b.*does not exist|^does not exist$/i.test(message);
}
