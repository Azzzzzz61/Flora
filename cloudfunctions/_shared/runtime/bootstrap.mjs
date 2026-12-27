import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { MAX_SAVED_BOUQUETS } from '../validation.mjs';
import { SUPPORTED_DOC_KINDS } from '../dal/interface.mjs';
import { createDocumentCatalogRepo, createDocumentUserRepo } from '../dal/document.mjs';
import {
  RECOMMENDED_PG_POOL_MAX,
  assertSafePgPoolConfig,
  createPostgresCatalogRepo,
  createPostgresUserRepo,
} from '../dal/postgres.mjs';
import {
  createCloudBaseObjectStore,
  createCosStorageClientAdapter,
  createTcbStorageClientAdapter,
} from './cloudbase-storage.mjs';

/**
 * Flora 云函数真实运行时装配器（cloudfunctions/_shared/runtime/bootstrap.mjs）
 *
 * 严格遵循 Phase C G2 与 cloudbase-arch-contract.md §1 / §4：
 * - 按 DB_DRIVER（postgres 或 document + DOC_KIND=pgdoc|classic）懒加载真实驱动；
 * - 仅包含无状态驱动与存储装配，绝不引入测试内存实现或跨职责领域服务，保持三函数物理隔离；
 * - 单例缓存仅持有无状态连接池与客户端，绝不缓存用户态或 OPENID；
 * - flora-user 缺失持久限流器时 fail-closed 返回 50301，绝不静默回退到内存 Map；
 * - flora-catalog-publish 严禁放行小程序客户端渠道或带 OPENID 的调用，并支持常时间比对二次防线。
 */

const pgPoolCache = new Map();
const tcbAppCache = new Map();
const CLIENT_FORBIDDEN_SOURCES = new Set(['wx_client', 'wx_miniprogram', 'wx_devtools', 'wx_http', 'http']);
const SERVER_ALLOWED_SOURCES = new Set(['wx_scf', 'scf', 'tcb_sdk', 'tcb_admin', 'tcb-iam-admin', 'cam_invoke', 'server']);
const DOC_PAGE_SIZE = 100;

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

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function constantTimeStringEqual(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string' || !expected || !provided) {
    return false;
  }
  return crypto.timingSafeEqual(sha256Buffer(expected), sha256Buffer(provided));
}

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

async function getOrCreatePgPool({ role, env, pgPool, pgModuleLoader }) {
  if (pgPool) {
    assertSafePgPoolConfig({ max: pgPool.max ?? RECOMMENDED_PG_POOL_MAX });
    return pgPool;
  }
  const opts = buildPgPoolOptions({ role, env });
  const cacheKey = `${role}|${opts.connectionString ? 'url' : `${opts.host}:${opts.port}/${opts.database}/${opts.user}`}|${opts.max}`;
  if (pgPoolCache.has(cacheKey)) {
    return pgPoolCache.get(cacheKey);
  }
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
  const pool = new PoolCtor(opts);
  pgPoolCache.set(cacheKey, pool);
  return pool;
}

/**
 * 将真实 @cloudbase/node-sdk 或 wx-server-sdk 的 database() 封装为 document.mjs 所需 dbClient：
 * - 统一捕获“文档不存在”异常并返回 { data: null }；
 * - 适配 SDK doc(id).set() 参数形态（wx-server-sdk 传 { data }，@cloudbase/node-sdk 传文档对象）；
 * - 实现 querySavedByOwner(owner) 的 100 条分页拉全（硬上限 200 条）。
 */
export function wrapRealDocumentDbClient(rawDb, { sdkKind = 'tcb' } = {}) {
  if (!rawDb || typeof rawDb.collection !== 'function' || typeof rawDb.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '文档数据库客户端配置不完整', 'CONFIG_UNVERIFIED:raw_doc_db');
  }

  function stripIdForSet(doc) {
    if (!doc || typeof doc !== 'object') return {};
    const copy = { ...doc };
    delete copy._id;
    return copy;
  }

  function wrapCollection(rawCol) {
    return {
      doc(id) {
        const rawDoc = rawCol.doc(id);
        return {
          async get() {
            try {
              const res = await rawDoc.get();
              if (!res) return { data: null };
              const data = Array.isArray(res.data) ? (res.data[0] ?? null) : (res.data ?? null);
              return { data };
            } catch (err) {
              if (isDocNotFoundError(err)) return { data: null };
              throw err;
            }
          },
          async set(doc) {
            const payload = stripIdForSet(doc);
            if (sdkKind === 'wx') {
              return rawDoc.set({ data: payload });
            }
            return rawDoc.set(payload);
          },
          async remove() {
            try {
              return await rawDoc.remove();
            } catch (err) {
              if (isDocNotFoundError(err)) return { deleted: 0 };
              throw err;
            }
          },
        };
      },
    };
  }

  return {
    collection(name) {
      return wrapCollection(rawDb.collection(name));
    },
    async runTransaction(fn) {
      return rawDb.runTransaction(async (rawTx) => {
        const wrappedTx = {
          collection(name) {
            return wrapCollection(rawTx.collection(name));
          },
        };
        return fn(wrappedTx);
      });
    },
    async querySavedByOwner(owner) {
      if (typeof owner !== 'string' || !owner.trim()) {
        throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
      }
      const rawCol = rawDb.collection('saved_bouquets');
      const rows = [];
      const seen = new Set();
      for (let offset = 0; offset < MAX_SAVED_BOUQUETS; offset += DOC_PAGE_SIZE) {
        const pageSize = Math.min(DOC_PAGE_SIZE, MAX_SAVED_BOUQUETS - offset);
        let q = rawCol.where({ _openid: owner });
        if (typeof q.orderBy === 'function') {
          q = q.orderBy('savedAt', 'desc').orderBy('bouquetId', 'asc');
        }
        if (offset > 0 && typeof q.skip === 'function') {
          q = q.skip(offset);
        }
        if (typeof q.limit === 'function') {
          q = q.limit(pageSize);
        }
        const res = await q.get();
        const batch = Array.isArray(res?.data) ? res.data : [];
        for (const doc of batch) {
          if (!doc || doc._openid !== owner || seen.has(doc.bouquetId)) continue;
          seen.add(doc.bouquetId);
          rows.push(doc);
          if (rows.length >= MAX_SAVED_BOUQUETS) break;
        }
        if (batch.length < pageSize || rows.length >= MAX_SAVED_BOUQUETS) {
          break;
        }
      }
      rows.sort((a, b) => {
        if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        return a.bouquetId < b.bouquetId ? -1 : a.bouquetId > b.bouquetId ? 1 : 0;
      });
      return rows;
    },
  };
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

async function resolveObjectStore({ context = {}, env = process.env, tcbApp, cosModuleLoader, tcbModuleLoader } = {}) {
  if (context.objectStore) return context.objectStore;

  const envId = (env.FLORA_ENV_ID || '').trim();
  const cosBucket = (env.FLORA_COS_BUCKET || env.FLORA_PRIVATE_BUCKET || '').trim();
  const cosRegion = (env.FLORA_COS_REGION || 'ap-shanghai').trim();
  const publicOrigin = (env.FLORA_PUBLIC_ORIGIN || '').trim();
  const prefixes = {
    publicBucketPrefix: (env.FLORA_PUBLIC_PREFIX || 'public').trim(),
    stagingBucketPrefix: (env.FLORA_STAGING_PREFIX || 'staging').trim(),
    privateBucketPrefix: (env.FLORA_PRIVATE_PREFIX || 'private').trim(),
    privateStagingBucketPrefix: (env.FLORA_PRIVATE_STAGING_PREFIX || 'private-staging').trim(),
  };

  if (context.storageClient) {
    return createCloudBaseObjectStore({
      storageClient: context.storageClient,
      envId,
      cosBucket,
      publicOrigin,
      ...prefixes,
    });
  }

  // 优先使用显式注入或配置的 COS SDK（支持精确逻辑桶前缀与 headObject / copyObject）
  if (context.cosClient) {
    const adapter = createCosStorageClientAdapter({
      cosClient: context.cosClient,
      bucket: cosBucket,
      region: cosRegion,
    });
    return createCloudBaseObjectStore({
      storageClient: adapter,
      envId,
      cosBucket,
      publicOrigin,
      ...prefixes,
    });
  }

  const secretId = env.TENCENT_SECRET_ID || env.TENCENTCLOUD_SECRETID || '';
  const secretKey = env.TENCENT_SECRET_KEY || env.TENCENTCLOUD_SECRETKEY || '';
  const sessionToken = env.TENCENT_SESSION_TOKEN || env.TENCENTCLOUD_SESSIONTOKEN || '';
  if (cosBucket && secretId && secretKey) {
    try {
      const cosMod = typeof cosModuleLoader === 'function' ? await cosModuleLoader() : await import('cos-nodejs-sdk-v5');
      const COS = cosMod.default || cosMod;
      const cosClient = new COS({
        SecretId: secretId,
        SecretKey: secretKey,
        ...(sessionToken ? { SecurityToken: sessionToken } : {}),
      });
      const adapter = createCosStorageClientAdapter({
        cosClient,
        bucket: cosBucket,
        region: cosRegion,
      });
      return createCloudBaseObjectStore({
        storageClient: adapter,
        envId,
        cosBucket,
        publicOrigin,
        ...prefixes,
      });
    } catch {
      // 回落至 @cloudbase/node-sdk 存储通道
    }
  }

  const app = tcbApp || await getOrCreateTcbApp({ envId, env, tcbModuleLoader });
  const adapter = createTcbStorageClientAdapter({ tcbApp: app, envId, cosBucket });
  return createCloudBaseObjectStore({
    storageClient: adapter,
    envId,
    cosBucket,
    publicOrigin,
    ...prefixes,
  });
}

async function resolveDatabaseDeps({ role, context = {}, env = process.env, pgModuleLoader, tcbModuleLoader }) {
  const driver = (env.DB_DRIVER || '').trim();
  if (driver === 'postgres') {
    const pgPool = await getOrCreatePgPool({ role, env, pgPool: context.pgPool, pgModuleLoader });
    return { driver: 'postgres', pgPool, dbClient: null, tcbApp: null };
  }
  if (driver === 'document') {
    const docKind = (env.DOC_KIND || 'classic').trim();
    if (!SUPPORTED_DOC_KINDS.includes(docKind)) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '文档库模式配置不合法', 'CONFIG_UNVERIFIED:docKind');
    }
    if (context.dbClient) {
      return { driver: 'document', docKind, pgPool: null, dbClient: context.dbClient, tcbApp: null };
    }
    const envId = (env.FLORA_ENV_ID || '').trim();
    const app = await getOrCreateTcbApp({ envId, env, tcbModuleLoader });
    const dbClient = wrapRealDocumentDbClient(app.database(), { sdkKind: 'tcb' });
    return { driver: 'document', docKind, pgPool: null, dbClient, tcbApp: app };
  }
  throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '数据库驱动配置未就绪', 'CONFIG_UNVERIFIED:driver');
}

/**
 * 为 flora-user 构造真实 getWXContext 解析器：
 * - 优先使用运行时逐请求安全上下文（runtimeContext.wxContext / requestWxContext）；
 * - 其次使用 wx-server-sdk cloud.getWXContext()；
 * - 若同时存在逐请求 requestOpenId，则强制交叉核验 requestOpenId === openId（不符立拒 40101）。
 */
export function createRuntimeWXContextResolver({ wxServerSdk = null, envId = '' } = {}) {
  let initialized = false;

  return function resolveWXContext(runtimeContext = {}) {
    const perReq = runtimeContext?.requestWxContext || runtimeContext?.wxContext || null;
    let ctx = null;
    if (perReq && typeof perReq === 'object') {
      ctx = perReq;
    } else if (wxServerSdk && typeof wxServerSdk.getWXContext === 'function') {
      if (!initialized && typeof wxServerSdk.init === 'function') {
        wxServerSdk.init({ env: envId || wxServerSdk.DYNAMIC_CURRENT_ENV });
        initialized = true;
      }
      ctx = wxServerSdk.getWXContext();
    }

    if (!ctx || typeof ctx !== 'object') {
      throw new FloraError(ERROR_CODES.UNAUTHORIZED, '平台身份上下文不可用', 'missing_runtime_wx_context');
    }

    const openId = typeof ctx.OPENID === 'string' ? ctx.OPENID.trim() : '';
    const reqOpenId = typeof runtimeContext?.requestOpenId === 'string'
      ? runtimeContext.requestOpenId.trim()
      : (typeof perReq?.OPENID === 'string' ? perReq.OPENID.trim() : '');

    if (reqOpenId && openId && reqOpenId !== openId) {
      throw new FloraError(ERROR_CODES.UNAUTHORIZED, '请求身份隔离校验失败', 'cross_request_identity_mismatch');
    }
    return ctx;
  };
}

/**
 * 为 flora-catalog-publish 构造真实 verifyAdminCaller：
 * - 严禁放行任何来自小程序客户端渠道（wx_client / wx_miniprogram / wx_devtools / wx_http）或携带客户端 OPENID 的调用；
 * - 必须要求服务端 / CAM 平台认证上下文；
 * - 支持可选的常时间比对 FLORA_PUBLISH_ADMIN_SECRET 二次防线（绝不信任 event 中任何字段）。
 */
export function createRuntimeVerifyAdminCaller({ env = process.env, wxContextReader = null } = {}) {
  const configuredSecret = typeof env.FLORA_PUBLISH_ADMIN_SECRET === 'string'
    ? env.FLORA_PUBLISH_ADMIN_SECRET.trim()
    : '';

  return function verifyAdminCaller(runtimeContext = {}) {
    if (!runtimeContext || typeof runtimeContext !== 'object') return false;

    // 1. 严禁放行携带客户端 OPENID 或小程序客户端渠道的调用
    const wxCtx = typeof wxContextReader === 'function' ? wxContextReader(runtimeContext) : null;
    const candidateOpenIds = [
      runtimeContext.OPENID,
      runtimeContext.openId,
      runtimeContext.requestOpenId,
      runtimeContext.wxContext?.OPENID,
      runtimeContext.tcbContext?.WX_OPENID,
      wxCtx?.OPENID,
      env.WX_OPENID,
      env.TENCENTCLOUD_MINIPROGRAM_OPENID,
    ];
    if (candidateOpenIds.some((v) => typeof v === 'string' && v.trim().length > 0)) {
      return false;
    }

    const rawSources = [
      runtimeContext.source,
      runtimeContext.SOURCE,
      runtimeContext.wxContext?.SOURCE,
      runtimeContext.tcbContext?.TCB_SOURCE,
      runtimeContext.tcbContext?.WX_SOURCE,
      wxCtx?.SOURCE,
      env.WX_SOURCE,
      env.TCB_SOURCE,
    ].filter((v) => typeof v === 'string' && v.trim().length > 0);

    for (const rawSrc of rawSources) {
      const tokens = rawSrc.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
      if (tokens.some((t) => CLIENT_FORBIDDEN_SOURCES.has(t))) {
        return false;
      }
    }

    // 2. 必须具备服务端 / CAM 平台认证上下文
    let platformVerified = false;
    const iam = runtimeContext.iamAuth;
    if (
      iam &&
      typeof iam === 'object' &&
      iam.verifiedByPlatform === true &&
      iam.channel === 'tcb-iam-admin' &&
      typeof iam.principal === 'string' &&
      iam.principal.trim().length > 0
    ) {
      platformVerified = true;
    } else {
      const hasServerRuntimeMeta = Boolean(
        (typeof runtimeContext.request_id === 'string' && runtimeContext.request_id.trim()) ||
        (typeof runtimeContext.function_name === 'string' && runtimeContext.function_name.trim()) ||
        (runtimeContext.tcbContext && typeof runtimeContext.tcbContext === 'object'),
      );
      const allSourceTokens = rawSources.flatMap((s) => s.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean));
      const hasVerifiedServerSource = allSourceTokens.length > 0 && allSourceTokens.every((t) => SERVER_ALLOWED_SOURCES.has(t));
      if (hasServerRuntimeMeta && hasVerifiedServerSource) {
        platformVerified = true;
      }
    }

    if (!platformVerified) {
      return false;
    }

    // 3. 可选二次防线：若服务端配置了 FLORA_PUBLISH_ADMIN_SECRET，必须通过常时间比对校验（仅从运行时上下文读取，绝不信 event）
    if (configuredSecret) {
      const providedSecret =
        runtimeContext.adminSecret ||
        runtimeContext.clientContext?.adminSecret ||
        runtimeContext.tcbContext?.adminSecret ||
        runtimeContext.headers?.['x-flora-admin-secret'] ||
        '';
      if (!constantTimeStringEqual(configuredSecret, providedSecret)) {
        return false;
      }
    }

    return true;
  };
}

/**
 * 装配 flora-catalog（公开只读目录）运行时依赖
 */
export async function bootstrapCatalogRuntime(context = {}, env = process.env, loaders = {}) {
  const clock = context.clock || (() => Date.now());
  const db = await resolveDatabaseDeps({ role: 'catalog', context, env, ...loaders });
  const catalogRepo = db.driver === 'postgres'
    ? createPostgresCatalogRepo({ pgPool: db.pgPool, clock })
    : createDocumentCatalogRepo({ dbClient: db.dbClient, docKind: db.docKind, clock });
  const objectStore = await resolveObjectStore({ context, env, tcbApp: db.tcbApp, ...loaders });

  return {
    driver: db.driver,
    catalogRepo,
    objectStore,
    cursorSecret: (env.FLORA_CURSOR_SECRET || '').trim() || undefined,
    clock,
  };
}

/**
 * 装配 flora-catalog-publish（受控发布管理）运行时依赖
 */
export async function bootstrapPublishRuntime(context = {}, env = process.env, loaders = {}) {
  const clock = context.clock || (() => Date.now());
  const db = await resolveDatabaseDeps({ role: 'publish', context, env, ...loaders });
  const catalogRepo = db.driver === 'postgres'
    ? createPostgresCatalogRepo({ pgPool: db.pgPool, clock })
    : createDocumentCatalogRepo({ dbClient: db.dbClient, docKind: db.docKind, clock });
  const objectStore = await resolveObjectStore({ context, env, tcbApp: db.tcbApp, ...loaders });
  const verifyAdminCaller = typeof context.verifyAdminCaller === 'function'
    ? context.verifyAdminCaller
    : createRuntimeVerifyAdminCaller({ env });

  return {
    driver: db.driver,
    catalogRepo,
    objectStore,
    envId: (env.FLORA_ENV_ID || '').trim(),
    verifyAdminCaller,
    clock,
  };
}

/**
 * 装配 flora-user（私有用户资料/收藏/头像）运行时依赖
 * 注意：未显式注入测试替身时，必须构造持久化限流器，缺失立即 50301 fail-closed。
 */
export async function bootstrapUserRuntime(context = {}, env = process.env, loaders = {}) {
  const clock = context.clock || (() => Date.now());
  const appId = (env.FLORA_APP_ID || 'wx4b648e2f9b410591').trim();
  const envId = (env.FLORA_ENV_ID || '').trim();
  const privateBucket = (env.FLORA_COS_BUCKET || env.FLORA_PRIVATE_BUCKET || '').trim();
  const privateStagingPrefix = (env.FLORA_PRIVATE_STAGING_PREFIX || 'private-staging').trim();
  const allowDevtoolsChannel = String(env.FLORA_ALLOW_DEVTOOLS_CHANNEL || 'true').trim().toLowerCase() !== 'false';

  const db = await resolveDatabaseDeps({ role: 'user', context, env, ...loaders });
  const userRepo = db.driver === 'postgres'
    ? createPostgresUserRepo({ pgPool: db.pgPool, clock })
    : createDocumentUserRepo({ dbClient: db.dbClient, appId, docKind: db.docKind, clock });
  const objectStore = await resolveObjectStore({ context, env, tcbApp: db.tcbApp, ...loaders });

  let rateLimiter = context.rateLimiter || null;
  if (!rateLimiter) {
    const rateLimiterFactory = loaders.createPersistentRateLimiter;
    if (typeof rateLimiterFactory !== 'function') {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务配置未就绪', 'CONFIG_UNVERIFIED:rate_limiter');
    }
    rateLimiter = rateLimiterFactory({
      driver: db.driver,
      pgPool: db.pgPool,
      dbClient: db.dbClient,
      clock,
    });
  }
  if (!rateLimiter || typeof rateLimiter.checkAndConsume !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '限流服务配置未就绪', 'CONFIG_UNVERIFIED:rate_limiter');
  }

  let getWXContext = context.getWXContext;
  if (typeof getWXContext !== 'function') {
    let wxServerSdk = context.wxServerSdk || null;
    if (!wxServerSdk) {
      try {
        const mod = typeof loaders.wxServerSdkLoader === 'function'
          ? await loaders.wxServerSdkLoader()
          : await import('wx-server-sdk');
        wxServerSdk = mod.default || mod;
      } catch {
        wxServerSdk = null;
      }
    }
    getWXContext = createRuntimeWXContextResolver({ wxServerSdk, envId });
  }

  return {
    driver: db.driver,
    userRepo,
    objectStore,
    rateLimiter,
    requireRateLimiter: true,
    getWXContext,
    expectedAppId: appId,
    envId,
    privateBucket,
    privateStagingPrefix,
    allowDevtoolsChannel,
    clock,
  };
}

export function resetRuntimeCachesForTest() {
  pgPoolCache.clear();
  tcbAppCache.clear();
}
