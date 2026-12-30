import { config, storageDeps, resolveDatabaseDeps } from './base.mjs';
import { adapters } from './storage-publish.mjs';
import { createPostgresCatalogRepo } from '../dal/pg-publish.mjs';
import { createDocumentCatalogRepo } from '../dal/doc-publish.mjs';
import { createRuntimeVerifyAdminCaller } from './admin-auth.mjs';
import { wrapWritableDb } from './doc-write.mjs';
import { createFeedbackAdminDal } from '../dal/feedback-admin-dal.mjs';

// 仅发布入口可对反馈集合执行跨用户查询。事务仍走标准单文档适配器。
function wrap(rawDb, options) {
  const db = wrapWritableDb(rawDb, options);
  return {
    ...db,
    collection: name => name === 'user_feedback' ? rawDb.collection(name) : db.collection(name),
  };
}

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
    feedbackRepo: createFeedbackAdminDal({ ...db, clock }),
    catalogRepo,
    objectStore,
    envId: (env.FLORA_ENV_ID || '').trim(),
    verifyAdminCaller,
    clock,
  };
}
