import { config, storageDeps, resolveDatabaseDeps } from './base.mjs';
import { adapters } from './storage-publish.mjs';
import { createPostgresCatalogRepo } from '../dal/pg-publish.mjs';
import { createDocumentCatalogRepo } from '../dal/doc-publish.mjs';
import { createRuntimeVerifyAdminCaller } from './admin-auth.mjs';
import { wrapWritableDb as wrap } from './doc-write.mjs';
export async function bootstrapPublishRuntime(context = {}, env = process.env, loaders = {}) {
  config(env);
  if (!context.objectStore && !context.storageClient && !env.CLOUDBASE_APIKEY?.trim() && env.FLORA_COS_VERSIONING !== 'disabled') {
    throw new Error('存储覆盖策略未确认');
  }
  const clock = context.clock || (() => Date.now());
  const db = await resolveDatabaseDeps({ wrap, role: 'publish', context, env, ...loaders });
  const catalogRepo = db.driver === 'postgres'
    ? createPostgresCatalogRepo({ pgPool: db.pgPool, clock })
    : createDocumentCatalogRepo({ dbClient: db.dbClient, docKind: db.docKind, clock });
  const objectStore = await storageDeps(context, env, db, loaders, adapters);
  const verifyAdminCaller = createRuntimeVerifyAdminCaller({ env, clock });

  return {
    driver: db.driver,
    catalogRepo,
    objectStore,
    envId: (env.FLORA_ENV_ID || '').trim(),
    verifyAdminCaller,
    clock,
  };
}
