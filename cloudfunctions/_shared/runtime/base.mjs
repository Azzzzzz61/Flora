import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { assertSafePgPoolConfig, RECOMMENDED_PG_POOL_MAX } from '../dal/pg-config.mjs';
import { SAFE_LOGICAL_BUCKET_REGEX } from '../validation-core.mjs';
const pgPoolCache = new Map();
const tcbAppCache = new Map();
function parseBoundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务运行参数不合法', 'CONFIG_UNVERIFIED:int_param');
  }
  return n;
}

/**
 * 解析并校验 PostgreSQL 连接池配置（默认 TLS 校验证书、max <= 2、连接/语句超时）
 */
export function buildPgPoolOptions({ role = 'default', env = process.env } = {}) {
  const roleUpper = String(role || 'default').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const max = parseBoundedInt(env.PGPOOL_MAX, RECOMMENDED_PG_POOL_MAX, 1, RECOMMENDED_PG_POOL_MAX);
  assertSafePgPoolConfig({ max });

  const connectionTimeoutMillis = parseBoundedInt(env.PG_CONNECT_TIMEOUT_MS, 5000, 500, 30000);
  const idleTimeoutMillis = parseBoundedInt(env.PG_IDLE_TIMEOUT_MS, 30000, 1000, 120000);
  const statementTimeout = parseBoundedInt(env.PG_STATEMENT_TIMEOUT_MS, 15000, 1000, 60000);

  const connectionString = (env[`FLORA_${roleUpper}_DATABASE_URL`] || env.DATABASE_URL || '').trim();
  const host = (env[`FLORA_${roleUpper}_PGHOST`] || env.PGHOST || '').trim();
  const port = parseBoundedInt(env[`FLORA_${roleUpper}_PGPORT`] || env.PGPORT, 5432, 1, 65535);
  const database = (env[`FLORA_${roleUpper}_PGDATABASE`] || env.PGDATABASE || '').trim();
  const user = (env[`FLORA_${roleUpper}_PGUSER`] || env.PGUSER || '').trim();
  const password = env[`FLORA_${roleUpper}_PGPASSWORD`] ?? env.PGPASSWORD ?? '';

  if (!connectionString && (!host || !database || !user || !password)) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库连接配置未就绪', 'CONFIG_UNVERIFIED:pg_env');
  }

  // 默认严格校验证书；仅允许通过显式 PGSSLMODE=disable 关闭（用于离线/本地隔离探针）
  const sslMode = String(env.PGSSLMODE || 'verify-full').trim().toLowerCase();
  let ssl;
  if (sslMode === 'disable') {
    ssl = false;
  } else {
    ssl = {
      rejectUnauthorized: true,
      ...(env.PGSSLROOTCERT ? { ca: env.PGSSLROOTCERT } : {}),
    };
  }

  const base = {
    max,
    ssl,
    connectionTimeoutMillis,
    idleTimeoutMillis,
    statement_timeout: statementTimeout,
    query_timeout: statementTimeout,
    allowExitOnIdle: true,
  };

  if (connectionString) {
    return { ...base, connectionString };
  }
  return { ...base, host, port, database, user, password };
}

export async function getOrCreatePgPool({ role, env, pgPool, pgModuleLoader }) {
  if (pgPool) {
    assertSafePgPoolConfig({ max: pgPool.max ?? RECOMMENDED_PG_POOL_MAX });
    return pgPool;
  }
  const opts = buildPgPoolOptions({ role, env });

  const cacheKey = crypto.createHash('sha256').update(JSON.stringify([role, opts])).digest('hex');
  if (!pgPoolCache.has(cacheKey)) {
    const pending = openPool(opts, pgModuleLoader).catch(error => {
      pgPoolCache.delete(cacheKey);
      throw error;
    });
    pgPoolCache.set(cacheKey, pending);
  }
  return pgPoolCache.get(cacheKey);
}

async function openPool(opts, pgModuleLoader) {
  let pgMod;
  try {
    pgMod = typeof pgModuleLoader === 'function' ? await pgModuleLoader() : await import('pg');
  } catch {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库驱动模块未安装', 'CONFIG_UNVERIFIED:pg_module');
  }
  const PoolCtor = pgMod.Pool || pgMod.default?.Pool;
  if (typeof PoolCtor !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库驱动异常', 'CONFIG_UNVERIFIED:pg_pool_ctor');
  }
  return new PoolCtor(opts);
}
async function getOrCreateTcbApp({ envId, env, tcbModuleLoader }) {
  if (!envId) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '缺少 CloudBase 环境标识', 'CONFIG_UNVERIFIED:envId');
  }
  const cacheKey = `${envId}|${env.TENCENT_SECRET_ID ? 'cam' : 'runtime'}`;
  if (tcbAppCache.has(cacheKey)) return tcbAppCache.get(cacheKey);
  let tcbMod;
  try {
    tcbMod = typeof tcbModuleLoader === 'function' ? await tcbModuleLoader() : await import('@cloudbase/node-sdk');
  } catch {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, 'CloudBase SDK 未安装', 'CONFIG_UNVERIFIED:tcb_module');
  }
  const sdk = tcbMod.default || tcbMod;
  const initOpts = { env: envId };
  if (env.TENCENT_SECRET_ID && env.TENCENT_SECRET_KEY) {
    initOpts.secretId = env.TENCENT_SECRET_ID;
    initOpts.secretKey = env.TENCENT_SECRET_KEY;
    if (env.TENCENT_SESSION_TOKEN) initOpts.sessionToken = env.TENCENT_SESSION_TOKEN;
  }
  const app = sdk.init(initOpts);
  tcbAppCache.set(cacheKey, app);
  return app;
}
export async function resolveDatabaseDeps({ wrap = db => db, role, context = {}, env = process.env, pgModuleLoader, tcbModuleLoader }) {
  const driver = (env.DB_DRIVER || '').trim();
  if (driver === 'postgres') {
    const pgPool = await getOrCreatePgPool({ role, env, pgPool: context.pgPool, pgModuleLoader });
    return { driver: 'postgres', pgPool, dbClient: null, tcbApp: null };
  }
  if (driver === 'document') {
    const docKind = (env.DOC_KIND || 'classic').trim();
    if (!['classic', 'pgdoc'].includes(docKind)) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '文档库模式配置不合法', 'CONFIG_UNVERIFIED:docKind');
    }
    if (context.dbClient) {
      return { driver: 'document', docKind, pgPool: null, dbClient: context.dbClient, tcbApp: null };
    }
    const envId = (env.FLORA_ENV_ID || '').trim();
    const app = await getOrCreateTcbApp({ envId, env, tcbModuleLoader });
    const dbClient = wrap(app.database(), { sdkKind: 'tcb' });
    return { driver: 'document', docKind, pgPool: null, dbClient, tcbApp: app };
  }
  throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库驱动配置未就绪', 'CONFIG_UNVERIFIED:driver');
}
export function resetRuntimeCachesForTest() {
  pgPoolCache.clear();
  tcbAppCache.clear();
}

export function config(env, requireApp = false) {
  const envId = env.FLORA_ENV_ID?.trim();
  const appId = env.FLORA_APP_ID?.trim();
  const cosBucket = (env.FLORA_COS_BUCKET ?? env.FLORA_PRIVATE_BUCKET)?.trim();
  const region = (env.FLORA_COS_REGION ?? 'ap-shanghai').trim();
  const prefixes = [env.FLORA_PUBLIC_PREFIX ?? 'public', env.FLORA_STAGING_PREFIX ?? 'staging',
    env.FLORA_PRIVATE_PREFIX ?? 'private', env.FLORA_PRIVATE_STAGING_PREFIX ?? 'private-staging'];
  if (!envId || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(envId) || !cosBucket || !SAFE_LOGICAL_BUCKET_REGEX.test(cosBucket) ||
      !/^[a-z]{2}-[a-z0-9-]+$/.test(region) || (requireApp && (!appId || !/^wx[0-9a-f]{16}$/.test(appId))) ||
      prefixes.some(p => !SAFE_LOGICAL_BUCKET_REGEX.test(p)) || new Set(prefixes).size !== 4 ||
      prefixes[2] !== 'private') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪');
  }
  const [publicBucketPrefix, stagingBucketPrefix, privateBucketPrefix, privateStagingBucketPrefix] = prefixes;
  return { envId, appId, cosBucket, region, publicOrigin: env.FLORA_PUBLIC_ORIGIN?.trim(),
    publicBucketPrefix, stagingBucketPrefix, privateBucketPrefix, privateStagingBucketPrefix };
}

export async function storageDeps(context, env, db, loaders, adapters) {
  const cfg = config(env);
  if (context.objectStore) return context.objectStore;
  let storageClient = context.storageClient;
  if (!storageClient) {
    const secretId = env.TENCENT_SECRET_ID || env.TENCENTCLOUD_SECRETID;
    const secretKey = env.TENCENT_SECRET_KEY || env.TENCENTCLOUD_SECRETKEY;
    const sessionToken = env.TENCENT_SESSION_TOKEN || env.TENCENTCLOUD_SESSIONTOKEN;
    if (context.cosClient || (secretId && secretKey)) {
      let cosClient = context.cosClient;
      if (!cosClient) {
        const mod = await (loaders.cosModuleLoader?.() ?? import('cos-nodejs-sdk-v5'));
        const COS = mod.default || mod;
        cosClient = new COS({ SecretId: secretId, SecretKey: secretKey, ...(sessionToken ? { SecurityToken: sessionToken } : {}) });
      }
      storageClient = adapters.cos({ cosClient, bucket: cfg.cosBucket, region: cfg.region });
    } else {
      const tcbApp = db.tcbApp || await getOrCreateTcbApp({ envId: cfg.envId, env, ...loaders });
      storageClient = adapters.tcb({ tcbApp, ...cfg });
    }
  }
  return adapters.store({ ...cfg, storageClient });
}
