import { config, storageDeps, resolveDatabaseDeps } from './base.mjs';
import { adapters } from './storage-catalog.mjs';
import { createPgReader } from '../dal/pg-reader.mjs';
import { createDocReader } from '../dal/doc-read.mjs';
export async function bootstrapCatalogRuntime(context = {}, env = process.env, loaders = {}) {
  config(env);
  const clock = context.clock || (() => Date.now());
  const db = await resolveDatabaseDeps({ role: 'catalog', context, env, ...loaders });
  const catalogRepo = db.driver === 'postgres'
    ? createPgReader({ pgPool: db.pgPool, clock })
    : createDocReader({ dbClient: db.dbClient, docKind: db.docKind, clock });
  const objectStore = await storageDeps(context, env, db, loaders, adapters);

  return {
    driver: db.driver,
    catalogRepo,
    objectStore,
    cursorSecret: (env.FLORA_CURSOR_SECRET || '').trim() || undefined,
    clock,
  };
}
