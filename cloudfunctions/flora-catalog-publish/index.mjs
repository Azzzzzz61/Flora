import { createFloraDal } from '../_shared/dal/factory.mjs';
import { createPublishHandler } from './handler.mjs';

let cachedHandler = null;

export async function main(event, context = {}) {
  if (!cachedHandler) {
    const dal = createFloraDal({
      driver: process.env.DB_DRIVER,
      docKind: process.env.DOC_KIND,
      dbClient: context.dbClient,
      pgPool: context.pgPool,
      objectStore: context.objectStore,
      envId: process.env.FLORA_ENV_ID,
    });
    cachedHandler = createPublishHandler({
      catalogRepo: dal.catalogRepo,
      objectStore: dal.objectStore,
      envId: process.env.FLORA_ENV_ID,
    });
  }
  return cachedHandler(event, context);
}

export { createPublishHandler };
