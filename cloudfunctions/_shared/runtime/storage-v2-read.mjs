import { retryHttp, transientConnection } from './http-retry.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { SAFE_LOGICAL_BUCKET_REGEX } from '../validation-core.mjs';

export const MAX_BYTES = 5_000_000;
export function storageFailure() {
  throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '存储请求失败');
}

function objectRoute(path, method) {
  if (typeof path !== 'string' || /[\\%\u0000-\u001f\u007f]/.test(path)) storageFailure();
  const [bucket, ...parts] = path.split('/');
  if (!SAFE_LOGICAL_BUCKET_REGEX.test(bucket) || !parts.length ||
      parts.some(s => !s || s === '.' || s === '..')) storageFailure();
  // On reads, /public is a download prefix and would consume the bucket name.
  const prefix = method === 'GET' || method === 'HEAD' ? '/authenticated' : '';
  return `${prefix}/${encodeURIComponent(bucket)}/${parts.map(encodeURIComponent).join('/')}`;
}

export function storageRequest({ envId, apiKey, internal = false, fetchImpl = globalThis.fetch, budget, ...retry }) {
  if (typeof envId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(envId) ||
      typeof apiKey !== 'string' || !apiKey.trim() || /\s/.test(apiKey)) storageFailure();
  const base = `https://${envId}.${internal ? 'api-vpc' : 'api'}.tcloudbasegateway.com/v1/storages/object`;
  return async (path, method, headers, body, consume, maxRead = 0) => {
    const route = objectRoute(path, method);
    try {
      const policy = budget ? { ...retry, replayTimeout: false, beforeRetry(ms) {
        // 单次管理请求共用退避额度，避免每个对象分别等满六次。
        budget.bytes -= maxRead + (body?.length ?? 0);
        if (--budget.retries < 0 || budget.bytes < 0 || Date.now() + ms >= budget.deadline) storageFailure();
      } } : retry;
      return await retryHttp(() => fetchImpl(base + route, {
        method, headers: { ...headers, Authorization: `Bearer ${apiKey}` }, body,
        redirect: 'manual', signal: budget?.signal ?? AbortSignal.timeout(30000),
      }), policy, async res => {
        if (res.redirected || (res.status >= 300 && res.status < 400)) {
          await res.body?.cancel();
          storageFailure();
        }
        return consume ? consume(res) : res;
      });
    } catch { storageFailure(); }
  };
}

export async function boundedBytes(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) storageFailure();
  const chunks = [];
  let total = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit) storageFailure();
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > limit) storageFailure();
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (transientConnection(error)) throw error;
    storageFailure();
  } finally {
    reader.releaseLock();
  }
}

export function readStorageV2(options) {
  const request = storageRequest(options);
  return {
    async headObject(path) {
      const { status, headers } = await request(path, 'HEAD');
      if (status === 400 || status === 404) return { exists: false };
      if (status !== 200) storageFailure();
      const length = headers.get('content-length');
      const size = length === null ? undefined : Number(length);
      return { exists: true, size, contentType: headers.get('content-type'), etag: headers.get('etag') };
    },
    async getObject(path, maxBytes = MAX_BYTES) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) storageFailure();
      return request(path, 'GET', undefined, undefined, async res => {
        if (res.status !== 200) {
          await res.body?.cancel();
          if (res.status === 404) return null;
          storageFailure();
        }
        return { bytes: await boundedBytes(res, maxBytes), contentType: res.headers.get('content-type') };
      }, maxBytes);
    },
  };
}
