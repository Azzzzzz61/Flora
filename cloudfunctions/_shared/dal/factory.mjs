import { assertVerifiedDriverConfig } from './interface.mjs';
import {
  createMemoryCatalogRepo,
  createMemoryObjectStore,
  createMemoryRateLimiter,
  createMemoryUserRepo,
} from './memory.mjs';
import { createDocumentCatalogRepo, createDocumentUserRepo } from './document.mjs';
import {
  assertSafePgPoolConfig,
  createPostgresCatalogRepo,
  createPostgresUserRepo,
} from './postgres.mjs';

/**
 * Composition Root：唯一允许根据配置选择数据库驱动的工厂。
 * 配置未核验时直接拒绝（CONFIG_UNVERIFIED），严禁自动建库、跨库回退或双写。
 */
export function createFloraDal(config = {}) {
  assertVerifiedDriverConfig(config);
  const clock = config.clock || (() => Date.now());
  const objectStore = config.objectStore || createMemoryObjectStore({
    publicOrigin: config.publicOrigin,
    envId: config.envId,
    privateBucket: config.privateBucket,
  });
  const rateLimiter = config.rateLimiter || createMemoryRateLimiter({ clock });

  if (config.driver === 'memory') {
    const catalogRepo = createMemoryCatalogRepo({ clock });
    const userRepo = createMemoryUserRepo({ catalogRepo, clock });
    return { driver: 'memory', catalogRepo, userRepo, objectStore, rateLimiter };
  }

  if (config.driver === 'document') {
    const docKind = config.docKind || 'classic';
    const catalogRepo = createDocumentCatalogRepo({ dbClient: config.dbClient, docKind, clock });
    const userRepo = createDocumentUserRepo({
      dbClient: config.dbClient,
      appId: config.appId,
      docKind,
      clock,
    });
    return { driver: 'document', docKind, catalogRepo, userRepo, objectStore, rateLimiter };
  }

  if (config.driver === 'postgres') {
    assertSafePgPoolConfig(config.pgPoolConfig || { max: config.pgPool?.max ?? 2 });
    const catalogRepo = createPostgresCatalogRepo({ pgPool: config.pgPool, clock });
    const userRepo = createPostgresUserRepo({ pgPool: config.pgPool, clock });
    return { driver: 'postgres', catalogRepo, userRepo, objectStore, rateLimiter };
  }

  throw new Error('Unreachable driver');
}
