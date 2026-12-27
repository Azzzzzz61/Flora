import { ERROR_CODES, FloraError } from '../errors.mjs';

/**
 * Flora CloudBase 双引擎 DAL 抽象契约
 *
 * 三组核心接口：
 * - CatalogRepo: head(), release(version), contains(version, kind, id), stage(batch), seal(version, meta), activate(expectedEpoch, version, meta), rollback(expectedEpoch, targetVersion), revoke(version)
 * - UserRepo: read(owner), page(owner, after, limit), getSaved(owner, bouquetId), mutate(owner, mutation)
 * - ObjectStore: plan(objects), putStaging(key, bytes, meta), verifyStaging(key, expectedSha256, expectedSize), promoteToPublic(key), hasPublic(key), getPublic(key), getPublicJson(key), resolve(key)
 * - RateLimiter: checkAndConsume(owner, bucket, limit, windowMs, nowMs)
 *
 * 所有适配器（memory / document[classic|pgdoc] / postgres）必须通过完全相同的离线契约测试套件。
 */

export const SUPPORTED_DRIVERS = Object.freeze(['memory', 'document', 'postgres']);
export const SUPPORTED_DOC_KINDS = Object.freeze(['classic', 'pgdoc']);

export function assertVerifiedDriverConfig(config = {}) {
  const driver = config.driver;
  if (!SUPPORTED_DRIVERS.includes(driver)) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:driver');
  }
  if (driver === 'document') {
    const docKind = config.docKind || 'classic';
    if (!SUPPORTED_DOC_KINDS.includes(docKind)) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:docKind');
    }
    if (!config.dbClient) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:dbClient');
    }
  }
  if (driver === 'postgres') {
    if (!config.pgPool) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
    }
  }
}

export function normalizeIsoNow(clock) {
  const nowMs = typeof clock === 'function' ? clock() : Date.now();
  return new Date(nowMs).toISOString();
}
