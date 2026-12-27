import { ERROR_CODES, FloraError } from '../errors.mjs';
export const RECOMMENDED_PG_POOL_MAX = 2;

export function assertSafePgPoolConfig(poolConfig = {}) {
  const max = poolConfig.max ?? RECOMMENDED_PG_POOL_MAX;
  if (!Number.isInteger(max) || max < 1 || max > RECOMMENDED_PG_POOL_MAX) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库连接池配置超出预算', 'CONFIG_UNVERIFIED:pg_pool_max');
  }
}
