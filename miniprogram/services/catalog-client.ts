import { CATALOG_ALGO_VERSION } from '../config/catalog-constants';
import { FEATURES } from '../config/features';
import { resolveCatalogObjectUrl } from '../config/media';
import { normalizeBouquetRecord } from '../types/bouquet';
import type { BouquetItem, BouquetSummary, Page } from '../types/bouquet';
import type { RecipientKey, VibeKey } from '../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../types/species';
import { sha256Text } from '../utils/sha256';
import { readStorage, removeStorage, STORAGE_KEYS, writeStorage } from '../utils/storage';
import { callFlora, ERROR_CODES, FloraApiError } from './request';

/**
 * 公开只读静态版本化快照客户端（cloudbase-arch-contract.md §2.1 & §5）
 *
 * - 支持静态指针（60s TTL）或回退 `flora-catalog::catalog.bootstrap`；
 * - 单飞刷新（single-flight），版本化本地缓存键含 envId / schema / version，与私有用户会话完全隔离；
 * - 不可变对象 `objects/<sha256>.json` 下载后、JSON.parse 前严格校验 SHA-256；
 * - 指针过期且无法校验时进入只读降级态（`degraded: true`）：保留通用浏览，自动停用正向养宠标签、养宠筛选、相关导出与私有写。
 */

export const SUPPORTED_CATALOG_SCHEMA = 1;
const SHA256_REGEX = /^[0-9a-f]{64}$/;
const OBJECT_JSON_KEY_REGEX = /^objects\/([0-9a-f]{64})\.json$/;
const MAX_MEM_OBJECTS = 24;
const MAX_STORED_VERSIONS = 2;
const STORAGE_CACHE_MAX_BYTES = 256 * 1024;
const FILE_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const FILE_CACHE_DIR_NAME = 'flora_cat_cache';

export interface CatalogBootstrapPointer {
  readonly empty: boolean;
  readonly unchanged?: boolean;
  readonly epoch: number;
  readonly version: string | null;
  readonly manifestKey: string | null;
  readonly manifestSha256: string | null;
  readonly firstKey: string | null;
  readonly minSchema: number;
  readonly expiresAt: string;
}

export interface CatalogShelfPageRef {
  readonly offset: number;
  readonly key: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface CatalogManifest {
  readonly schemaVersion: number;
  readonly algorithmVersion: number;
  readonly mediaSpecVersion?: string;
  readonly petDigest: string;
  readonly counts: {
    readonly species: number;
    readonly bouquets: number;
    readonly freshBouquets?: number;
    readonly driedBouquets?: number;
    readonly petSafeBouquets?: number;
  };
  readonly firstKey: string;
  readonly firstSha256: string;
  readonly shelfPages: readonly CatalogShelfPageRef[];
  readonly indexes: {
    readonly bouquetsKey: string;
    readonly bouquetsSha256: string;
    readonly bouquetsBytes?: number;
    readonly speciesKey: string;
    readonly speciesSha256: string;
    readonly speciesBytes?: number;
    readonly similarKey: string;
    readonly similarSha256: string;
    readonly speciesBouquetKey: string;
    readonly speciesBouquetSha256: string;
    readonly sceneConfigKey: string;
    readonly sceneConfigSha256: string;
  };
}

export interface CatalogShelfPageObject {
  readonly schemaVersion: number;
  readonly algorithmVersion: number;
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly items: readonly BouquetSummary[];
}

export interface CatalogSpeciesBouquetIndex {
  readonly speciesToBouquetIds: Readonly<Record<string, readonly string[]>>;
  readonly counts: Readonly<Record<string, number>>;
}

export interface CatalogSceneConfig {
  readonly recipientAffinity: Readonly<Partial<Record<RecipientKey, readonly string[]>>>;
  readonly vibeAffinity: Readonly<Partial<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>>;
  readonly defaultOrder: readonly string[];
}

export interface CatalogHealthState {
  readonly degraded: boolean;
  readonly reason: string;
  readonly epoch: number;
  readonly version: string | null;
  readonly expiresAt: string | null;
}

interface StoredPointerEntry {
  readonly envId: string;
  readonly schema: number;
  readonly pointer: CatalogBootstrapPointer;
  readonly storedAt: number;
  readonly trackedVersions: readonly string[];
}

let activePointer: CatalogBootstrapPointer | null = null;
let degradedState = false;
let degradedReason = '';
let catalogCacheGeneration = 0;
let inflightBootstrap: Promise<CatalogBootstrapPointer> | null = null;
const inflightObjects = new Map<string, Promise<unknown>>();
const memObjectCache = new Map<string, unknown>();

export function getCatalogCacheGeneration(): number {
  return catalogCacheGeneration;
}

export function resetCatalogClientForTest(): void {
  activePointer = null;
  degradedState = false;
  degradedReason = '';
  catalogCacheGeneration += 1;
  inflightBootstrap = null;
  inflightObjects.clear();
  memObjectCache.clear();
}

interface CatalogFileCacheEnv {
  readonly fs: WechatMiniprogram.FileSystemManager;
  readonly dir: string;
}

function getCatalogFileCacheEnv(): CatalogFileCacheEnv | null {
  if (typeof wx === 'undefined' || typeof wx.getFileSystemManager !== 'function') return null;
  const userDataPath = typeof wx.env?.USER_DATA_PATH === 'string' ? wx.env.USER_DATA_PATH.trim() : '';
  if (!userDataPath) return null;
  try {
    const fs = wx.getFileSystemManager();
    if (
      !fs ||
      typeof fs.readFile !== 'function' ||
      typeof fs.writeFile !== 'function' ||
      typeof fs.readdir !== 'function' ||
      typeof fs.unlink !== 'function'
    ) {
      return null;
    }
    return { fs, dir: `${userDataPath.replace(/\/+$/, '')}/${FILE_CACHE_DIR_NAME}` };
  } catch {
    return null;
  }
}

function sanitizeCachePrefix(slot?: string): string {
  const clean = typeof slot === 'string' ? slot.replace(/[^a-z0-9_-]/gi, '') : '';
  return clean || 'obj';
}

function fileCachePath(dir: string, slot: string, sha256: string): string {
  return `${dir}/${sanitizeCachePrefix(slot)}_${sha256}.json`;
}

function readCatalogFileCache(slot: string, sha256: string): Promise<string> {
  const env = getCatalogFileCacheEnv();
  if (!env) return Promise.resolve('');
  const filePath = fileCachePath(env.dir, slot, sha256);
  return new Promise<string>((resolve) => {
    env.fs.readFile({
      filePath,
      encoding: 'utf8',
      success: (res) => resolve(typeof res.data === 'string' ? res.data : ''),
      fail: () => resolve(''),
    });
  });
}

function unlinkCatalogFileQuietly(fs: WechatMiniprogram.FileSystemManager, filePath: string): Promise<void> {
  return new Promise<void>((resolve) => {
    fs.unlink({
      filePath,
      success: () => resolve(),
      fail: () => resolve(),
    });
  });
}

function ensureCatalogFileCacheDir(env: CatalogFileCacheEnv): Promise<void> {
  if (typeof env.fs.mkdir !== 'function') return Promise.resolve();
  return new Promise<void>((resolve) => {
    env.fs.mkdir({
      dirPath: env.dir,
      recursive: true,
      success: () => resolve(),
      fail: () => resolve(),
    });
  });
}

function pruneOldCatalogFiles(env: CatalogFileCacheEnv, prefix: string, keepName: string): Promise<void> {
  if (prefix === 'obj') return Promise.resolve();
  const matchPrefix = `${prefix}_`;
  return new Promise<void>((resolve) => {
    env.fs.readdir({
      dirPath: env.dir,
      success: (res) => {
        const files = Array.isArray(res.files) ? res.files : [];
        const stale = files.filter(
          (name) => name.startsWith(matchPrefix) && name.endsWith('.json') && name !== keepName,
        );
        if (!stale.length) {
          resolve();
          return;
        }
        Promise.all(stale.map((name) => unlinkCatalogFileQuietly(env.fs, `${env.dir}/${name}`))).then(
          () => resolve(),
          () => resolve(),
        );
      },
      fail: () => resolve(),
    });
  });
}

async function writeCatalogFileCache(slot: string, sha256: string, rawText: string): Promise<void> {
  const env = getCatalogFileCacheEnv();
  if (!env) return;
  const prefix = sanitizeCachePrefix(slot);
  const fileName = `${prefix}_${sha256}.json`;
  const filePath = `${env.dir}/${fileName}`;
  await ensureCatalogFileCacheDir(env);
  const written = await new Promise<boolean>((resolve) => {
    env.fs.writeFile({
      filePath,
      data: rawText,
      encoding: 'utf8',
      success: () => resolve(true),
      fail: () => resolve(false),
    });
  });
  if (written) {
    await pruneOldCatalogFiles(env, prefix, fileName);
  }
}

export async function hasCatalogFileCache(): Promise<boolean> {
  const env = getCatalogFileCacheEnv();
  if (!env) return false;
  return new Promise<boolean>((resolve) => {
    env.fs.readdir({
      dirPath: env.dir,
      success: (res) => {
        const files = Array.isArray(res.files) ? res.files : [];
        resolve(files.some((name) => name.endsWith('.json')));
      },
      fail: () => resolve(false),
    });
  });
}

export async function clearCatalogFileCache(): Promise<void> {
  const env = getCatalogFileCacheEnv();
  if (!env) return;
  const files = await new Promise<string[]>((resolve) => {
    env.fs.readdir({
      dirPath: env.dir,
      success: (res) => resolve(Array.isArray(res.files) ? res.files : []),
      fail: () => resolve([]),
    });
  });
  const targets = files.filter((name) => name.endsWith('.json'));
  if (!targets.length) return;
  await Promise.all(targets.map((name) => unlinkCatalogFileQuietly(env.fs, `${env.dir}/${name}`)));
}

export function isCatalogDegraded(): boolean {
  return !FEATURES.USE_MOCK_DATA && degradedState;
}

export function getCatalogHealth(): CatalogHealthState {
  return {
    degraded: isCatalogDegraded(),
    reason: isCatalogDegraded() ? degradedReason : '',
    epoch: activePointer?.epoch ?? 0,
    version: activePointer?.version ?? null,
    expiresAt: activePointer?.expiresAt ?? null,
  };
}

function pointerStorageKey(): string {
  const env = FEATURES.CLOUDBASE_ENV_ID.trim() || 'default';
  return `${STORAGE_KEYS.CATALOG_POINTER_PREFIX}${env}_s${SUPPORTED_CATALOG_SCHEMA}`;
}

function objectStorageKey(version: string, objectKey: string): string {
  const env = FEATURES.CLOUDBASE_ENV_ID.trim() || 'default';
  const match = OBJECT_JSON_KEY_REGEX.exec(objectKey);
  const hash = match ? match[1] : sha256Text(objectKey);
  return `${STORAGE_KEYS.CATALOG_OBJECT_PREFIX}${env}_s${SUPPORTED_CATALOG_SCHEMA}_${version.slice(0, 12)}_${hash.slice(0, 16)}`;
}

function isPointerExpired(ptr: CatalogBootstrapPointer, nowMs = Date.now()): boolean {
  const exp = Date.parse(ptr.expiresAt);
  if (!Number.isFinite(exp)) return true;
  return nowMs >= exp;
}

function validatePointer(raw: unknown): CatalogBootstrapPointer {
  if (!raw || typeof raw !== 'object') {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录指针格式无效');
  }
  const p = raw as Record<string, unknown>;
  const epoch = typeof p.epoch === 'number' && Number.isInteger(p.epoch) && p.epoch >= 0 ? p.epoch : -1;
  const minSchema = typeof p.minSchema === 'number' && Number.isInteger(p.minSchema) ? p.minSchema : 0;
  const expiresAt = typeof p.expiresAt === 'string' ? p.expiresAt : '';
  if (epoch < 0 || minSchema < 1 || !expiresAt || !Number.isFinite(Date.parse(expiresAt))) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录指针字段不完整');
  }
  if (minSchema > SUPPORTED_CATALOG_SCHEMA) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '请升级小程序版本以查看最新图鉴');
  }
  const empty = Boolean(p.empty) || p.version === null;
  if (empty) {
    return {
      empty: true,
      unchanged: Boolean(p.unchanged),
      epoch,
      version: null,
      manifestKey: null,
      manifestSha256: null,
      firstKey: null,
      minSchema,
      expiresAt,
    };
  }
  const version = typeof p.version === 'string' ? p.version : '';
  const manifestKey = typeof p.manifestKey === 'string' ? p.manifestKey : '';
  const manifestSha256 = typeof p.manifestSha256 === 'string' ? p.manifestSha256 : '';
  const firstKey = typeof p.firstKey === 'string' ? p.firstKey : '';
  if (
    !SHA256_REGEX.test(version) ||
    manifestSha256 !== version ||
    !OBJECT_JSON_KEY_REGEX.test(manifestKey) ||
    !OBJECT_JSON_KEY_REGEX.test(firstKey)
  ) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录版本签名校验失败');
  }
  return {
    empty: false,
    unchanged: Boolean(p.unchanged),
    epoch,
    version,
    manifestKey,
    manifestSha256,
    firstKey,
    minSchema,
    expiresAt,
  };
}

function loadCachedPointer(): StoredPointerEntry | null {
  const stored = readStorage<StoredPointerEntry | null>(pointerStorageKey(), null);
  if (!stored || stored.envId !== FEATURES.CLOUDBASE_ENV_ID.trim() || stored.schema !== SUPPORTED_CATALOG_SCHEMA) {
    return null;
  }
  try {
    return { ...stored, pointer: validatePointer(stored.pointer) };
  } catch {
    return null;
  }
}

function persistPointer(pointer: CatalogBootstrapPointer): void {
  const existing = loadCachedPointer();
  const versions = [...(existing?.trackedVersions || [])];
  if (pointer.version && !versions.includes(pointer.version)) {
    versions.push(pointer.version);
  }
  while (versions.length > MAX_STORED_VERSIONS) {
    versions.shift();
  }
  writeStorage<StoredPointerEntry>(pointerStorageKey(), {
    envId: FEATURES.CLOUDBASE_ENV_ID.trim(),
    schema: SUPPORTED_CATALOG_SCHEMA,
    pointer,
    storedAt: Date.now(),
    trackedVersions: versions,
  });
}

function fetchStaticRawText(url: string, timeoutMs = 8000): Promise<string> {
  if (!url) {
    return Promise.reject(new FloraApiError(ERROR_CODES.BAD_REQUEST, '静态目录地址无效'));
  }
  return new Promise<string>((resolve, reject) => {
    wx.request({
      url,
      method: 'GET',
      dataType: '其他',
      responseType: 'text',
      timeout: timeoutMs,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const text = typeof res.data === 'string'
            ? res.data
            : res.data instanceof ArrayBuffer
              ? new Uint8Array(res.data).reduce((acc, b) => acc + String.fromCharCode(b), '')
              : JSON.stringify(res.data);
          resolve(text);
          return;
        }
        reject(new FloraApiError(
          res.statusCode === 429 ? ERROR_CODES.RATE_LIMITED : ERROR_CODES.SERVICE_UNAVAILABLE,
          '目录资源暂不可用',
        ));
      },
      fail() {
        reject(new FloraApiError(ERROR_CODES.NETWORK_ERROR, '网络连接失败，请稍后重试'));
      },
    });
  });
}

async function fetchBootstrapRemote(knownEpoch?: number): Promise<CatalogBootstrapPointer> {
  if (FEATURES.CLOUDBASE_STATIC_FAST_PATH) {
    const staticUrl = resolveCatalogObjectUrl(FEATURES.CLOUDBASE_BOOTSTRAP_PATH);
    if (staticUrl) {
      try {
        const raw = await fetchStaticRawText(staticUrl, 5000);
        return validatePointer(JSON.parse(raw));
      } catch {
        // 静态指针失败回退至 flora-catalog::catalog.bootstrap
      }
    }
  }
  const input = knownEpoch !== undefined ? { knownEpoch } : {};
  const data = await callFlora<unknown>('flora-catalog', 'catalog.bootstrap', input, {
    dedupeKey: `bootstrap:${knownEpoch ?? 'init'}`,
  });
  return validatePointer(data);
}

/**
 * 获取当前已验证的目录指针（支持 60s TTL 缓存、单飞刷新、过期断网只读降级）。
 */
export async function bootstrapCatalog(opts: { readonly force?: boolean } = {}): Promise<CatalogBootstrapPointer> {
  if (FEATURES.USE_MOCK_DATA) {
    throw new FloraApiError(ERROR_CODES.FORBIDDEN, '离线模式下不调用云端目录指针');
  }

  const cached = activePointer || loadCachedPointer()?.pointer || null;
  if (!opts.force && cached && !isPointerExpired(cached)) {
    activePointer = cached;
    degradedState = false;
    degradedReason = '';
    return cached;
  }

  if (inflightBootstrap) {
    return inflightBootstrap;
  }

  const task = (async (): Promise<CatalogBootstrapPointer> => {
    try {
      const remote = await fetchBootstrapRemote(cached?.epoch);
      if (remote.unchanged && cached && cached.version === remote.version) {
        const refreshed: CatalogBootstrapPointer = { ...cached, expiresAt: remote.expiresAt };
        activePointer = refreshed;
        degradedState = false;
        degradedReason = '';
        persistPointer(refreshed);
        return refreshed;
      }
      if (cached?.version && remote.version && cached.version !== remote.version) {
        memObjectCache.clear();
        catalogCacheGeneration += 1;
      }
      activePointer = remote;
      degradedState = false;
      degradedReason = '';
      persistPointer(remote);
      return remote;
    } catch (error) {
      if (cached && cached.version) {
        // 指针过期且无法联网校验：进入只读通用浏览降级态，停用正向养宠标签/筛选/导出与私有写
        activePointer = cached;
        degradedState = true;
        degradedReason = '网络异常，目录待更新（已暂停养宠安全标识与收藏写入）';
        return cached;
      }
      throw error;
    }
  })();

  inflightBootstrap = task;
  try {
    return await task;
  } finally {
    if (inflightBootstrap === task) {
      inflightBootstrap = null;
    }
  }
}

function setMemCache(cacheKey: string, value: unknown): void {
  if (memObjectCache.has(cacheKey)) {
    memObjectCache.delete(cacheKey);
  }
  memObjectCache.set(cacheKey, value);
  while (memObjectCache.size > MAX_MEM_OBJECTS) {
    const oldest = memObjectCache.keys().next().value;
    if (oldest !== undefined) memObjectCache.delete(oldest);
    else break;
  }
}

/**
 * 拉取并验证不可变内容寻址 JSON 对象（objects/<sha256>.json）。
 * 严格在 JSON.parse 之前校验原始内容 SHA-256 摘要，并按 objectKey 合并并发请求。
 */
export async function fetchVerifiedCatalogObject<T>(
  version: string,
  objectKey: string,
  expectedSha256?: string,
  cacheSlot?: string,
): Promise<T> {
  const match = OBJECT_JSON_KEY_REGEX.exec(objectKey);
  if (!match) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '目录对象路径不合法');
  }
  const targetSha = match[1];
  if (expectedSha256 && expectedSha256 !== targetSha) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录对象摘要不匹配');
  }

  const memKey = `${version}:${objectKey}`;
  if (memObjectCache.has(memKey)) {
    const hit = memObjectCache.get(memKey);
    memObjectCache.delete(memKey);
    memObjectCache.set(memKey, hit);
    return hit as T;
  }

  if (inflightObjects.has(memKey)) {
    return inflightObjects.get(memKey) as Promise<T>;
  }

  const slot = sanitizeCachePrefix(cacheSlot);
  const loader = (async (): Promise<T> => {
    const storageKey = objectStorageKey(version, objectKey);
    const cachedRaw = readStorage<string>(storageKey, '');
    if (typeof cachedRaw === 'string' && cachedRaw.length > 0) {
      try {
        if (sha256Text(cachedRaw) === targetSha) {
          const parsed = JSON.parse(cachedRaw) as T;
          setMemCache(memKey, parsed);
          return parsed;
        }
      } catch {
        // 损坏缓存静默移除并回源
      }
      removeStorage(storageKey);
    }

    // 大索引（256 KB ~ 4 MB）异步本地文件系统缓存：零主线程阻塞，读出后仍严格验哈希
    const cachedFileRaw = await readCatalogFileCache(slot, targetSha);
    if (cachedFileRaw.length > 0) {
      try {
        if (sha256Text(cachedFileRaw) === targetSha) {
          const parsed = JSON.parse(cachedFileRaw) as T;
          setMemCache(memKey, parsed);
          return parsed;
        }
      } catch {
        // 损坏文件静默清理并回源
      }
      const env = getCatalogFileCacheEnv();
      if (env) {
        void unlinkCatalogFileQuietly(env.fs, fileCachePath(env.dir, slot, targetSha));
      }
    }

    const url = resolveCatalogObjectUrl(objectKey);
    const rawText = await fetchStaticRawText(url);
    const actualSha = sha256Text(rawText);
    if (actualSha !== targetSha) {
      removeStorage(storageKey);
      throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录内容完整性校验失败，请重试');
    }
    const parsed = JSON.parse(rawText) as T;
    setMemCache(memKey, parsed);
    if (rawText.length <= STORAGE_CACHE_MAX_BYTES) {
      writeStorage(storageKey, rawText);
    } else if (rawText.length <= FILE_CACHE_MAX_BYTES) {
      void writeCatalogFileCache(slot, targetSha, rawText);
    }
    return parsed;
  })();

  inflightObjects.set(memKey, loader);
  try {
    return await loader;
  } finally {
    if (inflightObjects.get(memKey) === loader) {
      inflightObjects.delete(memKey);
    }
  }
}

/**
 * 已知不可变内容寻址对象键（objects/<sha256>.json）时直接拉取并验哈希，
 * 复用统一内存/本地缓存与公开清单源站白名单校验，无需强制先拉 manifest 与全量索引。
 */
export async function fetchCatalogObjectByKey<T>(objectKey: string): Promise<T> {
  if (!OBJECT_JSON_KEY_REGEX.test(objectKey)) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '目录对象路径不合法');
  }
  const safeUrl = resolveCatalogObjectUrl(objectKey);
  if (!safeUrl) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '静态目录地址无效');
  }
  const version = activePointer?.version || loadCachedPointer()?.pointer.version || 'direct';
  return fetchVerifiedCatalogObject<T>(version, objectKey);
}

export function invalidateCatalogVersion(staleVersion?: string): void {
  if (!staleVersion || activePointer?.version === staleVersion) {
    activePointer = null;
  }
  memObjectCache.clear();
  catalogCacheGeneration += 1;
  removeStorage(pointerStorageKey());
}

export async function getCatalogManifest(pointer?: CatalogBootstrapPointer): Promise<{
  readonly pointer: CatalogBootstrapPointer;
  readonly manifest: CatalogManifest;
} | null> {
  const ptr = pointer || (await bootstrapCatalog());
  if (ptr.empty || !ptr.version || !ptr.manifestKey) return null;
  const manifest = await fetchVerifiedCatalogObject<CatalogManifest>(
    ptr.version,
    ptr.manifestKey,
    ptr.manifestSha256 || ptr.version,
  );
  return { pointer: ptr, manifest };
}

/** 首屏 12 张静态页快路径：仅取 bootstrap.firstKey，零详情读取、零数据库读取 */
export async function getFirstShelfPage(): Promise<{
  readonly version: string;
  readonly page: CatalogShelfPageObject;
} | null> {
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version || !ptr.firstKey) return null;
  const page = await fetchVerifiedCatalogObject<CatalogShelfPageObject>(ptr.version, ptr.firstKey);
  return { version: ptr.version, page };
}

// 在对象哈希校验之后投影旧索引，不改动原始快照，续页仍复用同一数组。
const formViews = new WeakMap<readonly BouquetSummary[], readonly BouquetSummary[]>();

export const hasBouquetsIndexInMemory = (p = activePointer) => !!(p?.version && p.manifestKey && memObjectCache.has(`${p.version}:${(memObjectCache.get(`${p.version}:${p.manifestKey}`) as CatalogManifest)?.indexes?.bouquetsKey}`));

export async function getBouquetsIndex(pointer?: CatalogBootstrapPointer): Promise<{
  readonly version: string;
  readonly items: readonly BouquetSummary[];
} | null> {
  const loaded = await getCatalogManifest(pointer);
  if (!loaded || !loaded.pointer.version) return null;
  const idx = await fetchVerifiedCatalogObject<{ readonly items: readonly BouquetSummary[] }>(
    loaded.pointer.version,
    loaded.manifest.indexes.bouquetsKey,
    loaded.manifest.indexes.bouquetsSha256,
    'bouquets',
  );
  const raw = idx.items || [];
  let items = formViews.get(raw);
  if (!items) {
    items = raw.map(normalizeBouquetRecord);
    formViews.set(raw, items);
  }
  return { version: loaded.pointer.version, items };
}

export async function getSpeciesIndex(pointer?: CatalogBootstrapPointer): Promise<{
  readonly version: string;
  readonly items: readonly SpeciesSummary[];
} | null> {
  const loaded = await getCatalogManifest(pointer);
  if (!loaded || !loaded.pointer.version) return null;
  const idx = await fetchVerifiedCatalogObject<{ readonly items: readonly SpeciesSummary[] }>(
    loaded.pointer.version,
    loaded.manifest.indexes.speciesKey,
    loaded.manifest.indexes.speciesSha256,
    'species',
  );
  return { version: loaded.pointer.version, items: idx.items || [] };
}

export async function getSimilarIndex(pointer?: CatalogBootstrapPointer): Promise<{
  readonly version: string;
  readonly map: Readonly<Record<string, readonly string[]>>;
} | null> {
  const loaded = await getCatalogManifest(pointer);
  if (!loaded || !loaded.pointer.version) return null;
  const map = await fetchVerifiedCatalogObject<Readonly<Record<string, readonly string[]>>>(
    loaded.pointer.version,
    loaded.manifest.indexes.similarKey,
    loaded.manifest.indexes.similarSha256,
    'similar',
  );
  return { version: loaded.pointer.version, map: map || {} };
}

export async function getSpeciesBouquetIndex(pointer?: CatalogBootstrapPointer): Promise<{
  readonly version: string;
  readonly index: CatalogSpeciesBouquetIndex;
} | null> {
  const loaded = await getCatalogManifest(pointer);
  if (!loaded || !loaded.pointer.version) return null;
  const index = await fetchVerifiedCatalogObject<CatalogSpeciesBouquetIndex>(
    loaded.pointer.version,
    loaded.manifest.indexes.speciesBouquetKey,
    loaded.manifest.indexes.speciesBouquetSha256,
  );
  return {
    version: loaded.pointer.version,
    index: index || { speciesToBouquetIds: {}, counts: {} },
  };
}

export async function getSceneConfig(pointer?: CatalogBootstrapPointer): Promise<{
  readonly version: string;
  readonly config: CatalogSceneConfig;
} | null> {
  const loaded = await getCatalogManifest(pointer);
  if (!loaded || !loaded.pointer.version) return null;
  const config = await fetchVerifiedCatalogObject<CatalogSceneConfig>(
    loaded.pointer.version,
    loaded.manifest.indexes.sceneConfigKey,
    loaded.manifest.indexes.sceneConfigSha256,
  );
  return {
    version: loaded.pointer.version,
    config: config || { recipientAffinity: {}, vibeAffinity: {}, defaultOrder: [] },
  };
}

export async function getCatalogDetailObject<T extends BouquetItem | FlowerSpecies>(
  kind: 'bouquet' | 'species',
  id: string,
  knownDetailKey?: string,
): Promise<T | null> {
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return null;
  if (knownDetailKey && OBJECT_JSON_KEY_REGEX.test(knownDetailKey)) {
    try {
      return await fetchVerifiedCatalogObject<T>(ptr.version, knownDetailKey);
    } catch {
      // 回退云函数按需取详情
    }
  }
  try {
    const res = await callFlora<{ readonly version: string; readonly item: T }>(
      'flora-catalog',
      'catalog.detail',
      { version: ptr.version, kind, id },
      { dedupeKey: `detail:${ptr.version}:${kind}:${id}` },
    );
    return res.item || null;
  } catch (error) {
    if (error instanceof FloraApiError && error.code === ERROR_CODES.NOT_FOUND) {
      return null;
    }
    if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
      invalidateCatalogVersion(ptr.version);
    }
    throw error;
  }
}

export const MAX_PAGE_LIMIT = 30;

export function clampLimit(limit: number): number {
  return Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(limit)));
}

export function localPage<T>(
  version: string, queryDigest: string, offset: number, items: readonly T[], total: number,
): Page<T> {
  const next = offset + items.length;
  const nextCursor = next < total ? `loc:${version}:${queryDigest}:${CATALOG_ALGO_VERSION}:${next}` : null;
  return { version, items, total, nextCursor };
}

export function decodeLocalCursor(
  cursor: string, version: string, queryDigest: string, kind: 'species' | 'bouquet',
): number {
  const parts = cursor.split(':');
  if (parts.length !== 5 || parts[0] !== 'loc') {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法');
  }
  const [, ver, digest, algo, rawOffset] = parts;
  if (ver !== version) {
    throw new FloraApiError(ERROR_CODES.SNAPSHOT_STALE, '目录版本已切换，请从首页重新加载');
  }
  if (digest !== queryDigest || Number(algo) !== CATALOG_ALGO_VERSION) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, kind === 'species' ? '筛选条件已变化，请重新加载' : '筛选条件已变化，请从第一页重新加载');
  }
  const offset = Number(rawOffset);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页偏移不合法');
  }
  return offset;
}
