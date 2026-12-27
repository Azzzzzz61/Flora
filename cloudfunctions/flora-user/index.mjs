import { createFloraDal } from '../_shared/dal/factory.mjs';
import { createUserHandler } from './handler.mjs';

let cachedHandler = null;

export async function main(event, context = {}) {
  if (!cachedHandler) {
    const dal = createFloraDal({
      driver: process.env.DB_DRIVER,
      docKind: process.env.DOC_KIND,
      dbClient: context.dbClient,
      pgPool: context.pgPool,
      objectStore: context.objectStore,
      rateLimiter: context.rateLimiter,
      appId: process.env.FLORA_APP_ID || 'wx4b648e2f9b410591',
      envId: process.env.FLORA_ENV_ID,
      privateBucket: process.env.FLORA_PRIVATE_BUCKET,
    });
    cachedHandler = createUserHandler({
      userRepo: dal.userRepo,
      objectStore: dal.objectStore,
      rateLimiter: dal.rateLimiter,
      getWXContext: context.getWXContext,
      expectedAppId: process.env.FLORA_APP_ID || 'wx4b648e2f9b410591',
      envId: process.env.FLORA_ENV_ID,
      privateBucket: process.env.FLORA_PRIVATE_BUCKET,
    });
  }
  return cachedHandler(event, context);
}

export { createUserHandler };
