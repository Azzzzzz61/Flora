import crypto from 'node:crypto';

/**
 * Flora CloudBase 统一错误码与响应信封
 * 严格遵循 cloudbase-arch-contract.md §1.2 与 §4 日志脱敏红线：
 * - message 固定中文，不回显底层驱动错误、明文参数、身份或凭据
 * - requestId 仅由服务端生成
 */

export const ERROR_CODES = Object.freeze({
  OK: 0,
  BAD_REQUEST: 40001,
  UNAUTHORIZED: 40101,
  FORBIDDEN: 40301,
  NOT_FOUND: 40401,
  VERSION_CONFLICT: 40901,
  IDEMPOTENCY_CONFLICT: 40902,
  SNAPSHOT_STALE: 40903,
  LIMIT_EXCEEDED: 42201,
  RATE_LIMITED: 42901,
  SERVICE_UNAVAILABLE: 50301,
});

export const FIXED_ERROR_MESSAGES = Object.freeze({
  [ERROR_CODES.OK]: '成功',
  [ERROR_CODES.BAD_REQUEST]: '请求参数不合法',
  [ERROR_CODES.UNAUTHORIZED]: '身份上下文缺失或无效',
  [ERROR_CODES.FORBIDDEN]: '无权执行此操作',
  [ERROR_CODES.NOT_FOUND]: '目标不存在或未公开',
  [ERROR_CODES.VERSION_CONFLICT]: '数据版本已更新，请刷新后重试',
  [ERROR_CODES.IDEMPOTENCY_CONFLICT]: '重复请求标识与内容不一致',
  [ERROR_CODES.SNAPSHOT_STALE]: '目录版本已切换，请从首页重新加载',
  [ERROR_CODES.LIMIT_EXCEEDED]: '已达到数量上限',
  [ERROR_CODES.RATE_LIMITED]: '操作过于频繁，请稍后再试',
  [ERROR_CODES.SERVICE_UNAVAILABLE]: '服务暂时不可用，请稍后重试',
});

export class FloraError extends Error {
  /**
   * @param {number} code
   * @param {string} [fixedMessage]
   * @param {string} [internalReason] 仅限内部诊断标识码，严禁输出到客户端响应
   */
  constructor(code, fixedMessage, internalReason = '') {
    const safeCode = Object.values(ERROR_CODES).includes(code)
      ? code
      : ERROR_CODES.SERVICE_UNAVAILABLE;
    const message = fixedMessage || FIXED_ERROR_MESSAGES[safeCode] || '服务暂时不可用';
    super(message);
    this.name = 'FloraError';
    this.code = safeCode;
    this.publicMessage = message;
    this.internalReason = internalReason;
  }
}

export function createRequestId() {
  return `req_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function okEnvelope(data, requestId = createRequestId()) {
  return {
    code: ERROR_CODES.OK,
    message: FIXED_ERROR_MESSAGES[ERROR_CODES.OK],
    requestId,
    data,
  };
}

export function errorEnvelope(error, requestId = createRequestId()) {
  if (error instanceof FloraError) {
    return {
      code: error.code,
      message: error.publicMessage,
      requestId,
      data: null,
    };
  }
  return {
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    message: FIXED_ERROR_MESSAGES[ERROR_CODES.SERVICE_UNAVAILABLE],
    requestId,
    data: null,
  };
}

/**
 * 脱敏结构化日志：仅允许记录 requestId、op、code、durationMs、count、version、epoch。
 * 绝不记录 OPENID、nickname、原事件、请求体、文件票据、签名 URL 或连接串。
 */
export function buildSafeLogEntry({ requestId, op, code, durationMs, count, version, epoch }) {
  const entry = {
    requestId: String(requestId || ''),
    op: typeof op === 'string' ? op.slice(0, 64) : 'unknown',
    code: Number.isInteger(code) ? code : ERROR_CODES.SERVICE_UNAVAILABLE,
    durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0,
  };
  if (Number.isInteger(count)) entry.count = count;
  if (typeof version === 'string' && /^[0-9a-f]{64}$/.test(version)) entry.version = version;
  if (Number.isInteger(epoch)) entry.epoch = epoch;
  return entry;
}
