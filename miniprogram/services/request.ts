import { FEATURES, type SeasonKey } from '../config/features';
import { readStorage, STORAGE_KEYS } from '../utils/storage';
import type { UserSession } from '../types/user';

/**
 * 统一网络请求封装与后端响应信封契约（docs/architecture.md §5.1）
 */

export interface ApiEnvelope<T> {
  readonly code: number;
  readonly message: string;
  readonly requestId: string;
  readonly data: T;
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

export interface RequestOptions {
  readonly path: string;
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly data?: Record<string, unknown>;
  readonly timeout?: number;
}

export function mockDelay<T>(payload: T): Promise<T> {
  if (FEATURES.MOCK_LATENCY_MS <= 0) {
    return Promise.resolve(payload);
  }
  return new Promise((resolve) => {
    setTimeout(() => resolve(payload), FEATURES.MOCK_LATENCY_MS);
  });
}

export function apiRequest<T>(options: RequestOptions): Promise<T> {
  const base = FEATURES.API_BASE_URL.replace(/\/+$/, '');
  const path = options.path.startsWith('/') ? options.path : `/${options.path}`;
  const session = readStorage<UserSession | null>(STORAGE_KEYS.SESSION, null);
  const season = readStorage<SeasonKey>(STORAGE_KEYS.SEASON, FEATURES.DEFAULT_SEASON);

  const header: Record<string, string> = {
    'content-type': 'application/json',
    'X-Flora-Season': season,
    'X-Client-Version': '1.0.0',
  };

  if (session?.accessToken) {
    header.Authorization = `Bearer ${session.accessToken}`;
  }

  return new Promise<T>((resolve, reject) => {
    wx.request({
      url: `${base}${path}`,
      method: options.method || 'GET',
      data: options.data,
      timeout: options.timeout || 12000,
      header,
      success(res) {
        const envelope = res.data as ApiEnvelope<T> | undefined;
        if (res.statusCode >= 200 && res.statusCode < 300 && envelope && envelope.code === 0) {
          resolve(envelope.data);
          return;
        }
        const errCode = envelope?.code ?? res.statusCode ?? 50000;
        const errMsg = envelope?.message || '服务暂时不可用，请稍后重试';
        reject(new FloraApiError(errCode, errMsg, envelope?.requestId));
      },
      fail(err) {
        reject(new FloraApiError(50001, err.errMsg || '网络连接失败，请检查网络后重试'));
      },
    });
  });
}
