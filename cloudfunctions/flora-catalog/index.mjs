import { createFloraDal } from '../_shared/dal/factory.mjs';
import { createCatalogHandler } from './handler.mjs';

let cachedHandler = null;

/**
 * CloudBase 云函数默认入口（仅在运行时环境配置核验通过后初始化，未验证返回 CONFIG_UNVERIFIED）
 */
export async function main(event, context = {}) {
  if (!cachedHandler) {
    const dal = createFloraDal({
      driver: process.env.DB_DRIVER,
      docKind: process.env.DOC_KIND,
      dbClient: context.dbClient,
      pgPool: context.pgPool,
      objectStore: context.objectStore,
      publicOrigin: process.env.FLORA_PUBLIC_ORIGIN,
      envId: process.env.FLORA_ENV_ID,
    });
    cachedHandler = createCatalogHandler({
      catalogRepo: dal.catalogRepo,
      objectStore: dal.objectStore,
      cursorSecret: process.env.FLORA_CURSOR_SECRET,
    });
  }
  return cachedHandler(event, context);
}

export { createCatalogHandler };
