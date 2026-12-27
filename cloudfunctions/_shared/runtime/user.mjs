import { config, storageDeps, resolveDatabaseDeps } from './base.mjs';
import { adapters } from './storage-user.mjs';
import { createPostgresUserRepo } from '../dal/pg-user.mjs';
import { createDocumentUserRepo } from '../dal/doc-user.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { wrapRealDocumentDbClient as wrap } from './doc-user.mjs';
export async function bootstrapUserRuntime(context = {}, env = process.env, loaders = {}) {
  const clock = context.clock || (() => Date.now());
  const { appId, envId, cosBucket: privateBucket, privateStagingBucketPrefix: privateStagingPrefix } = config(env, true);
  const allowDevtoolsChannel = env.FLORA_ALLOW_DEVTOOLS_CHANNEL === 'true';
  const db = await resolveDatabaseDeps({ wrap, role: 'user', context, env, ...loaders });
  const userRepo = db.driver === 'postgres'
    ? createPostgresUserRepo({ pgPool: db.pgPool, clock })
    : createDocumentUserRepo({ dbClient: db.dbClient, appId, docKind: db.docKind, clock });
  const objectStore = await storageDeps(context, env, db, loaders, adapters);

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
  const allowCustomAvatar = env.FLORA_ALLOW_CUSTOM_AVATAR === 'true' && objectStore.boundedAvatarIO === true &&
    typeof loaders.reencodeAvatar === 'function' && typeof loaders.reviewAvatar === 'function';
  return {
    driver: db.driver,
    userRepo,
    objectStore,
    rateLimiter,
    requireRateLimiter: true,
    allowCustomAvatar, reencodeAvatar: loaders.reencodeAvatar, reviewAvatar: loaders.reviewAvatar,
    expectedAppId: appId,
    envId,
    privateBucket,
    privateStagingPrefix,
    allowDevtoolsChannel,
    clock,
  };
}
