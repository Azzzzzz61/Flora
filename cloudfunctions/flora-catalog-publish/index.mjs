import { bootstrapPublishRuntime } from '../_shared/runtime/bootstrap.mjs';
import { createPublishHandler } from './handler.mjs';

let cachedHandler = null;

function hasInjectedDeps(context) {
  return Boolean(
    context &&
    (context.pgPool || context.dbClient || context.objectStore || context.storageClient || context.cosClient || context.verifyAdminCaller),
  );
}

export async function main(event, context = {}) {
  if (hasInjectedDeps(context)) {
    const runtime = await bootstrapPublishRuntime(context, process.env);
    const handler = createPublishHandler({
      catalogRepo: runtime.catalogRepo,
      objectStore: runtime.objectStore,
      envId: runtime.envId,
      verifyAdminCaller: runtime.verifyAdminCaller,
    });
    return handler(event, context);
  }
  if (!cachedHandler) {
    const runtime = await bootstrapPublishRuntime(context, process.env);
    cachedHandler = createPublishHandler({
      catalogRepo: runtime.catalogRepo,
      objectStore: runtime.objectStore,
      envId: runtime.envId,
      verifyAdminCaller: runtime.verifyAdminCaller,
    });
  }
  return cachedHandler(event, context);
}

export { createPublishHandler };
