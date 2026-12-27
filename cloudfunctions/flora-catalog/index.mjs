import { bootstrapCatalogRuntime } from '../_shared/runtime/bootstrap.mjs';
import { createCatalogHandler } from './handler.mjs';

let cachedHandler = null;

function hasInjectedDeps(context) {
  return Boolean(context && (context.pgPool || context.dbClient || context.objectStore || context.storageClient || context.cosClient));
}

/**
 * CloudBase 公开只读目录云函数默认入口（未核验配置 fail-closed 返回 50301）
 */
export async function main(event, context = {}) {
  if (hasInjectedDeps(context)) {
    const runtime = await bootstrapCatalogRuntime(context, process.env);
    const handler = createCatalogHandler({
      catalogRepo: runtime.catalogRepo,
      objectStore: runtime.objectStore,
      cursorSecret: runtime.cursorSecret,
      clock: runtime.clock,
    });
    return handler(event, context);
  }
  if (!cachedHandler) {
    const runtime = await bootstrapCatalogRuntime(context, process.env);
    cachedHandler = createCatalogHandler({
      catalogRepo: runtime.catalogRepo,
      objectStore: runtime.objectStore,
      cursorSecret: runtime.cursorSecret,
      clock: runtime.clock,
    });
  }
  return cachedHandler(event, context);
}

export { createCatalogHandler };
