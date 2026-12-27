import { bootstrapUserRuntime } from '../_shared/runtime/bootstrap.mjs';
import { createPersistentRateLimiter } from '../_shared/runtime/rate-limiter.mjs';
import { createUserHandler } from './handler.mjs';

let cachedHandler = null;

function hasInjectedDeps(context) {
  return Boolean(
    context &&
    (context.pgPool || context.dbClient || context.objectStore || context.storageClient || context.cosClient || context.rateLimiter || context.getWXContext || context.wxServerSdk),
  );
}

export async function main(event, context = {}) {
  if (hasInjectedDeps(context)) {
    const runtime = await bootstrapUserRuntime(context, process.env, { createPersistentRateLimiter });
    const handler = createUserHandler({
      userRepo: runtime.userRepo,
      objectStore: runtime.objectStore,
      rateLimiter: runtime.rateLimiter,
      requireRateLimiter: runtime.requireRateLimiter,
      getWXContext: runtime.getWXContext,
      expectedAppId: runtime.expectedAppId,
      envId: runtime.envId,
      privateBucket: runtime.privateBucket,
      privateStagingPrefix: runtime.privateStagingPrefix,
      allowDevtoolsChannel: runtime.allowDevtoolsChannel,
      clock: runtime.clock,
    });
    return handler(event, context);
  }
  if (!cachedHandler) {
    const runtime = await bootstrapUserRuntime(context, process.env, { createPersistentRateLimiter });
    cachedHandler = createUserHandler({
      userRepo: runtime.userRepo,
      objectStore: runtime.objectStore,
      rateLimiter: runtime.rateLimiter,
      requireRateLimiter: runtime.requireRateLimiter,
      getWXContext: runtime.getWXContext,
      expectedAppId: runtime.expectedAppId,
      envId: runtime.envId,
      privateBucket: runtime.privateBucket,
      privateStagingPrefix: runtime.privateStagingPrefix,
      allowDevtoolsChannel: runtime.allowDevtoolsChannel,
      clock: runtime.clock,
    });
  }
  return cachedHandler(event, context);
}

export { createUserHandler };
