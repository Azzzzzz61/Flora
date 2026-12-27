import { ensureCloudInit, FEATURES, getWxCloud } from '../config/features';

/**
 * Flora CloudBase 统一云函数传输封装与错误码契约（cloudbase-arch-contract.md §1.2 & §5）
 *
 * - 严格类型 `callFlora<T>(fnName, op, input, opts?)` 包装 `wx.cloud.callFunction`；
 * - 固定信封 `{ apiVersion: 1, op, input, mutationId?, expectedRev? }`，绝不附带旧 Bearer Token 或身份字段；
 * - 仅对网络超时 / 42901 / 50301 做至多 2 次退避重试，写操作重试保持原 `mutationId`；
 * - 合并同键并发只读请求（single-flight）。
 */

export const ERROR_CODES = {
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
  NETWORK_ERROR: 50001,
  STORAGE_ERROR: 50002,
  CONFIG_UNVERIFIED: 50003,
} as const;

export type FloraFunctionName = 'flora-catalog' | 'flora-user';

export interface ApiEnvelope<T> {
  readonly code: number;
  readonly message: string;
  readonly requestId: string;
  readonly data: T | null;
}

export class FloraApiError extends Error {
  readonly code: number;
  readonly requestId?: string;

  constructor(code: number, message: string, requestId?: string) {
    super(message);
    this.name = 'FloraApiError';
    this.code = code;
    this.requestId = requestId;
  }
}

export interface CallFloraOptions<T = unknown> {
  readonly isMutation?: boolean;
  readonly mutationId?: string;
  readonly expectedRev?: number;
  readonly timeoutMs?: number;
  readonly dedupeKey?: string;
  readonly maxRetries?: number;
  readonly validate?: (data: unknown) => T;
}

const MAX_DEFAULT_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 10000;
const inflightReads = new Map<string, Promise<unknown>>();

export function resetRequestInflightForTest(): void {
  inflightReads.clear();
}

export function mockDelay<T>(payload: T): Promise<T> {
  if (FEATURES.MOCK_LATENCY_MS <= 0) {
    return Promise.resolve(payload);
  }
  return new Promise((resolve) => {
    setTimeout(() => resolve(payload), FEATURES.MOCK_LATENCY_MS);
  });
}

export function generateUuidV4(): string {
  const bytes = new Uint8Array(16);
  const g = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }) : undefined;
  if (g?.crypto && typeof g.crypto.getRandomValues === 'function') {
    g.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof FloraApiError) {
    return (
      err.code === ERROR_CODES.RATE_LIMITED ||
      err.code === ERROR_CODES.SERVICE_UNAVAILABLE ||
      err.code === ERROR_CODES.NETWORK_ERROR
    );
  }
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidEnvelope(raw: unknown): raw is ApiEnvelope<unknown> {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Record<string, unknown>;
  return (
    typeof rec.code === 'number' &&
    Number.isInteger(rec.code) &&
    typeof rec.message === 'string' &&
    typeof rec.requestId === 'string' &&
    'data' in rec
  );
}

function invokeCloudFunctionOnce(
  fnName: FloraFunctionName,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const cloud = getWxCloud();
  if (!cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new FloraApiError(ERROR_CODES.CONFIG_UNVERIFIED, '云函数通道不可用'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new FloraApiError(ERROR_CODES.NETWORK_ERROR, '请求超时，请稍后重试'));
    }, timeoutMs);

    cloud.callFunction({
      name: fnName,
      data: payload,
      success(res) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve((res as { result?: unknown })?.result);
      },
      fail(err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const msg = err && typeof err === 'object' && 'errMsg' in err ? String(err.errMsg) : '';
        reject(new FloraApiError(ERROR_CODES.NETWORK_ERROR, /timeout/i.test(msg) ? '请求超时，请稍后重试' : '网络连接失败，请稍后重试'));
      },
    });
  });
}

export function callFlora<T>(
  fnName: FloraFunctionName,
  op: string,
  input: Record<string, unknown> = {},
  opts: CallFloraOptions<T> = {},
): Promise<T> {
  if (FEATURES.USE_MOCK_DATA) {
    return Promise.reject(new FloraApiError(ERROR_CODES.FORBIDDEN, '离线模式下禁止调用云函数'));
  }
  const init = ensureCloudInit();
  if (!init.ok) {
    return Promise.reject(new FloraApiError(ERROR_CODES.CONFIG_UNVERIFIED, init.error || '云服务配置未就绪'));
  }

  const isMutation = Boolean(opts.isMutation);
  const dedupeKey = !isMutation && opts.dedupeKey ? `${fnName}:${op}:${opts.dedupeKey}` : '';
  if (dedupeKey && inflightReads.has(dedupeKey)) {
    return inflightReads.get(dedupeKey) as Promise<T>;
  }

  const mutationId = isMutation ? (opts.mutationId || generateUuidV4()) : undefined;
  const payload: Record<string, unknown> = {
    apiVersion: 1,
    op,
    input,
  };
  if (mutationId !== undefined) payload.mutationId = mutationId;
  if (opts.expectedRev !== undefined) payload.expectedRev = opts.expectedRev;

  const maxRetries = Math.max(0, Math.min(MAX_DEFAULT_RETRIES, opts.maxRetries ?? MAX_DEFAULT_RETRIES));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseBackoffMs = FEATURES.MOCK_LATENCY_MS === 0 ? 5 : 220;

  const exec = (async (): Promise<T> => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const raw = await invokeCloudFunctionOnce(fnName, payload, timeoutMs);
        if (!isValidEnvelope(raw)) {
          throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务响应格式异常，请稍后重试');
        }
        if (raw.code !== ERROR_CODES.OK) {
          throw new FloraApiError(raw.code, raw.message || '服务暂时不可用，请稍后重试', raw.requestId);
        }
        if (opts.validate) {
          return opts.validate(raw.data);
        }
        return raw.data as T;
      } catch (error) {
        lastError = error;
        if (attempt < maxRetries && isRetryableError(error)) {
          await sleep(baseBackoffMs * (attempt + 1));
          continue;
        }
        throw error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务暂时不可用，请稍后重试');
  })();

  if (dedupeKey) {
    inflightReads.set(dedupeKey, exec);
    return exec.then(
      (value) => {
        if (inflightReads.get(dedupeKey) === exec) inflightReads.delete(dedupeKey);
        return value;
      },
      (err) => {
        if (inflightReads.get(dedupeKey) === exec) inflightReads.delete(dedupeKey);
        throw err;
      },
    );
  }
  return exec;
}
