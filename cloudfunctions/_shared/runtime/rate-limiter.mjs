import { ERROR_CODES, FloraError } from '../errors.mjs';
import { deterministicDocKey } from '../validation.mjs';

/**
 * 持久化限流器运行时实现（PostgreSQL `flora.rate_limits` / Document `rate_limits`）
 *
 * 严格遵循 Phase C G2 与 cloudbase-arch-contract.md §4：
 * - 按 owner + bucket + 固定时间窗口持久化计数，严禁在生产运行时静默回退到内存 Map；
 * - PostgreSQL 版本必须在事务内先 `SELECT set_config('flora.owner', $1, true)` 绑定 RLS，
 *   再执行原子 `INSERT ... ON CONFLICT ... DO UPDATE RETURNING hits`；
 * - 缺失持久限流器时 fail-closed 返回 50301 (`CONFIG_UNVERIFIED:rate_limiter`)。
 */

const ALLOWED_BUCKETS = new Set(['read', 'write', 'avatar']);
const RATE_LIMIT_COLLECTION = 'rate_limits';

function assertLimiterArgs(owner, bucket, limit, windowMs) {
  if (typeof owner !== 'string' || !owner.trim()) {
    throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'rate_limit_missing_owner');
  }
  if (!ALLOWED_BUCKETS.has(bucket)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的限流桶类型', `bad_bucket:${bucket}`);
  }
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowMs) || windowMs < 1000) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流配置参数非法', 'CONFIG_UNVERIFIED:rate_limit_args');
  }
}

function isDocNotFoundError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.errCode ?? err.code ?? '').toUpperCase();
  const msg = String(err.errMsg ?? err.message ?? '').toLowerCase();
  return (
    code === 'DOCUMENT_NOT_FOUND' ||
    code === 'DATABASE_DOCUMENT_NOT_FOUND' ||
    code === '-502005' ||
    msg.includes('does not exist') ||
    msg.includes('cannot find document') ||
    msg.includes('doc not found')
  );
}

/**
 * PostgreSQL 持久化限流器（基于 schema.sql 中的 flora.rate_limits + FORCE RLS）
 */
export function createPostgresRateLimiter({ pgPool, clock = () => Date.now() } = {}) {
  if (!pgPool || typeof pgPool.connect !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务配置未就绪', 'CONFIG_UNVERIFIED:pg_rate_limiter');
  }

  return {
    driver: 'postgres',
    async checkAndConsume(owner, bucket, limit, windowMs) {
      assertLimiterArgs(owner, bucket, limit, windowMs);
      const nowMs = clock();
      const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
      const windowStartIso = new Date(windowStartMs).toISOString();

      const client = await pgPool.connect();
      let hits;
      let discard;
      try {
        await client.query('BEGIN', []);
        await client.query("SELECT set_config('flora.owner', $1, true)", [owner]);
        const res = await client.query(
          `INSERT INTO flora.rate_limits (_openid, bucket, window_start, hits)
           VALUES ($1, $2, $3, 1)
           ON CONFLICT (_openid, bucket, window_start)
           DO UPDATE SET hits = flora.rate_limits.hits + 1
           RETURNING hits`,
          [owner, bucket, windowStartIso],
        );
        hits = res.rows?.[0]?.hits;
        if (res.rows?.length !== 1 || res.rowCount !== 1 || !Number.isSafeInteger(hits) || hits < 1) {
          throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流计数无效');
        }
        await client.query('COMMIT', []);
      } catch (err) {
        try {
          await client.query('ROLLBACK', []);
        } catch (rollbackErr) {
          discard = rollbackErr || new Error("Rollback failed");
        }
        if (err instanceof FloraError) throw err;
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务暂时不可用', 'pg_rate_limit_error');
      } finally {
        client.release(discard);
      }

      if (hits > limit) {
        throw new FloraError(ERROR_CODES.RATE_LIMITED, '操作过于频繁，请稍后再试', `rate_limit:${bucket}`);
      }
      return { hits, limit, remaining: Math.max(0, limit - hits) };
    },
  };
}

/**
 * Document / PG-Doc 持久化限流器（基于 rate_limits 集合 + runTransaction）
 */
export function createDocumentRateLimiter({ dbClient, clock = () => Date.now() } = {}) {
  if (!dbClient || typeof dbClient.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务配置未就绪', 'CONFIG_UNVERIFIED:doc_rate_limiter');
  }

  return {
    driver: 'document',
    async checkAndConsume(owner, bucket, limit, windowMs) {
      assertLimiterArgs(owner, bucket, limit, windowMs);
      const nowMs = clock();
      const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
      const windowStartIso = new Date(windowStartMs).toISOString();
      const docId = deterministicDocKey('rl', owner, bucket, windowStartIso);
      const keyParts = ['rl', owner, bucket, windowStartIso];

      let hits;
      try {
        hits = await dbClient.runTransaction(async (tx) => {
          const col = tx.collection(RATE_LIMIT_COLLECTION);
          let existing = null;
          try {
            const res = await col.doc(docId).get();
            existing = Array.isArray(res?.data) ? res.data[0] : res?.data;
          } catch (err) {
            if (!isDocNotFoundError(err)) throw err;
          }
          if (existing && (!Number.isSafeInteger(existing.hits) || existing.hits < 1 || existing._openid !== owner)) {
            throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流计数无效');
          }
          const nextHits = (existing?.hits ?? 0) + 1;
          if (!Number.isSafeInteger(nextHits)) throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE);
          await col.doc(docId).set({
            _id: docId,
            _keyParts: keyParts,
            _openid: owner,
            bucket,
            windowStart: windowStartIso,
            hits: nextHits,
            expiresAtMs: windowStartMs + windowMs * 2,
          });
          return nextHits;
        });
      } catch (err) {
        if (err instanceof FloraError) throw err;
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务暂时不可用', 'doc_rate_limit_error');
      }

      if (!Number.isSafeInteger(hits) || hits < 1) throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE);
      if (hits > limit) {
        throw new FloraError(ERROR_CODES.RATE_LIMITED, '操作过于频繁，请稍后再试', `rate_limit:${bucket}`);
      }
      return { hits, limit, remaining: Math.max(0, limit - hits) };
    },
  };
}

/**
 * 按真实数据库驱动创建持久化限流器；任何缺失配置均 fail-closed 返回 50301，绝不静默回退到内存 Map。
 */
export function createPersistentRateLimiter({ driver, pgPool, dbClient, clock = () => Date.now() } = {}) {
  if (driver === 'postgres') {
    return createPostgresRateLimiter({ pgPool, clock });
  }
  if (driver === 'document') {
    return createDocumentRateLimiter({ dbClient, clock });
  }
  throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务配置未就绪', 'CONFIG_UNVERIFIED:rate_limiter');
}
