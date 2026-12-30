import {
  FORM_DIRECTORY_META,
  FORM_LABEL_MAP,
  FORM_TABS,
  RECIPE_PREF_OPTIONS,
  SEASON_MONTHS,
  SUB_FILTER_TABS,
} from '../config/catalog-constants';
import { bouquetFormOf, matchesBouquetForm, normalizeBouquetForm, normalizeBouquetRecord } from '../types/bouquet';
import { FEATURES } from '../config/features';
import type {
  BouquetForm,
  BouquetFormDirectoryItem,
  BouquetFormFilter,
  BouquetItem,
  BouquetListQuery,
  BouquetRecipeCard,
  BouquetSubFilter,
  BouquetSummary,
  Page,
  RecipePrefTag,
} from '../types/bouquet';
import { canonicalJson, sha256Text } from '../utils/sha256';
import {
  bootstrapCatalog,
  clampLimit,
  decodeLocalCursor,
  fetchCatalogObjectByKey,
  fetchVerifiedCatalogObject,
  getBouquetsIndex,
  getCatalogCacheGeneration,
  getCatalogDetailObject,
  getCatalogManifest,
  getFirstShelfPage,
  getSimilarIndex,
  getSpeciesBouquetIndex,
  getSpeciesIndex,
  hasBouquetsIndexInMemory,
  invalidateCatalogVersion,
  isCatalogDegraded,
  localPage,
  MAX_PAGE_LIMIT,
} from './catalog-client';
import { MOCK_DATA } from './mock-data';
import { getRecSessionId as getSid, isPersonalizationEnabled as isRecOn, loadRecEngine, type RecBouquetPageOptions } from './rec-bridge';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from './request';
export type { RecBouquetPageOptions };
import { createShelfCore } from './shelf-core';

export type { ShelfRankOptions } from './shelf-core';

const {
  deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets, isPlantPoolBouquet,
  normalizeBouquetQuery, isDefaultShelfQuery, filterBouquets, queryAndRankBouquetsLocal,
} = createShelfCore(
  { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord },
  { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS },
);
export { normalizeBouquetForm, deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets };
export { filterBouquets, normalizeBouquetQuery };

export function formatBouquetFormSpec(
  form: Parameters<typeof normalizeBouquetForm>[0], wrappingStyle?: string, sizeSpec = '',
): string {
  const label = FORM_LABEL_MAP[normalizeBouquetForm(form, wrappingStyle)];
  const parts = sizeSpec.split(/\s*[·•｜|]\s*/).map(part => part.trim()).filter(Boolean);
  const prefixes = /^(桌面花艺|桌花瓶插|桌花|瓶插|手提花篮|花篮|抱抱桶|花桶|礼桶|礼盒|精致花盒|蛋糕花盒|鲜花花盒|花盒|迷你束|迷你花束|小花束|手捧花束|手捧花|手捧)$/;
  while (parts.length && (parts[0] === label || prefixes.test(parts[0]))) parts.shift();
  return [label, ...parts].join(' · ');
}

export function getFormTabs(): readonly { readonly id: BouquetFormFilter; readonly label: string }[] {
  return FORM_TABS;
}

export function getSubFilterTabs(): readonly { readonly id: BouquetSubFilter; readonly label: string }[] {
  return SUB_FILTER_TABS;
}

export function getFormDirectory(): readonly BouquetFormDirectoryItem[] {
  if (FEATURES.USE_MOCK_DATA) {
    return MOCK_DATA.formDirectory;
  }
  return (Object.keys(FORM_DIRECTORY_META) as BouquetForm[]).map((id) => ({
    id,
    name: FORM_DIRECTORY_META[id].name,
    subtitle: FORM_DIRECTORY_META[id].subtitle,
    imageKey: '',
  }));
}

export function getRecipePrefOptions(): readonly RecipePrefTag[] {
  return RECIPE_PREF_OPTIONS;
}

type AnyBouquet = BouquetSummary | BouquetItem;

const MOCK_CATALOG_VERSION = 'mock-v1';
const DEFAULT_PAGE_LIMIT = 12;
const MAX_DETAIL_CACHE = 48;
const DETAIL_KEY_REGEX = /^objects\/[0-9a-f]{64}\.json$/;

let lastBouquetCacheGen = -1;
const detailCache = new Map<string, BouquetItem>();
const knownDetailKeyById = new Map<string, string>();
const knownSummaryById = new Map<string, BouquetSummary>();

function ensureBouquetCacheFresh(): void {
  const gen = getCatalogCacheGeneration();
  if (gen !== lastBouquetCacheGen) {
    lastBouquetCacheGen = gen;
    detailCache.clear();
    knownDetailKeyById.clear();
    knownSummaryById.clear();
  }
}

export function resetBouquetCacheForTest(): void {
  detailCache.clear();
  knownDetailKeyById.clear();
  knownSummaryById.clear();
  lastBouquetCacheGen = getCatalogCacheGeneration();
}

export function rememberBouquetSummaries(items: readonly AnyBouquet[]): void {
  if (!items.length) return;
  ensureBouquetCacheFresh();
  for (const item of items) {
    if (!item?.id) continue;
    const summary = toBouquetSummary(item);
    knownSummaryById.set(item.id, summary);
    if (item.detailKey && DETAIL_KEY_REGEX.test(item.detailKey)) {
      knownDetailKeyById.set(item.id, item.detailKey);
    }
  }
}

function setDetailCache(id: string, item: BouquetItem): void {
  ensureBouquetCacheFresh();
  if (detailCache.has(id)) detailCache.delete(id);
  detailCache.set(id, item);
  while (detailCache.size > MAX_DETAIL_CACHE) {
    const oldest = detailCache.keys().next().value;
    if (oldest !== undefined) detailCache.delete(oldest);
    else break;
  }
  knownSummaryById.set(id, toBouquetSummary(item));
  if (item.detailKey && DETAIL_KEY_REGEX.test(item.detailKey)) {
    knownDetailKeyById.set(id, item.detailKey);
  }
}

export function toBouquetSummary(item: AnyBouquet): BouquetSummary {
  const s = item as BouquetSummary;
  const o: Record<string, unknown> = {
    id: item.id, shortName: item.shortName, name: item.name, stemsSummary: item.stemsSummary,
    thumbImageKey: item.thumbImageKey || item.coverImageKey, coverImageKey: item.coverImageKey,
    form: bouquetFormOf(item), materialType: item.materialType, speciesIds: item.speciesIds,
    mainSpeciesIds: item.mainSpeciesIds, subFilters: item.subFilters, orb: item.orb,
    toneLabel: item.toneLabel, badgeText: item.badgeText, badgeTone: item.badgeTone,
    dailyLight: item.dailyLight, petSafe: item.petSafe, seasonMask: item.seasonMask,
    clusterKey: normalizeBouquetRecord(item).clusterKey, wrappingPalette: item.wrappingPalette,
    wrappingStyle: item.wrappingStyle, shelfTier: item.shelfTier, detailKey: item.detailKey,
  };
  for (const k of ['shopBucket', 'editorialBoost', 'editorialStartDate', 'editorialEndDate'] as const) if (s[k]) o[k] = s[k];
  return o as unknown as BouquetSummary;
}

/**
 * 统一分页读取花束摘要（默认 12 上限 30，游标绑定版本与筛选摘要，40903 清空重拉）。
 * - Cloud 首屏默认列表直取静态 `firstKey`（0 数据库读取、0 详情读取）；
 * - 非默认查询优先使用静态版本化索引，不可用时回退 `flora-catalog::catalog.page`。
 */
export async function listBouquetPage(
  query: BouquetListQuery = {},
  cursor: string | null = null,
  limit = DEFAULT_PAGE_LIMIT,
): Promise<Page<BouquetSummary>> {
  const page = await loadBouquetPage(query, cursor, limit);
  const normalized = page.items.map(normalizeBouquetRecord);
  rememberBouquetSummaries(normalized);
  return { ...page, items: normalized };
}

async function loadBouquetPage(
  query: BouquetListQuery = {},
  cursor: string | null = null,
  limit = DEFAULT_PAGE_LIMIT,
): Promise<Page<BouquetSummary>> {
  const safeLimit = clampLimit(limit);
  const norm = normalizeBouquetQuery(query);
  const queryDigest = sha256Text(canonicalJson({ kind: 'bouquet', query: norm }));

  if (FEATURES.USE_MOCK_DATA) {
    const offset = cursor ? decodeLocalCursor(cursor, MOCK_CATALOG_VERSION, queryDigest, 'bouquet') : 0;
    const ranked = queryAndRankBouquetsLocal(MOCK_DATA.bouquets, norm, MOCK_DATA.species, true);
    const items = ranked.slice(offset, offset + safeLimit).map(toBouquetSummary);
    return mockDelay(localPage(MOCK_CATALOG_VERSION, queryDigest, offset, items, ranked.length));
  }

  if (isCatalogDegraded() && (norm.petSafeOnly || norm.king === 'pet')) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }

  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) {
    return { version: '', items: [], total: 0, nextCursor: null };
  }
  const version = ptr.version;

  // 若携带服务端签发游标（非 loc: 前缀），直接交由 flora-catalog::catalog.page 校验并分页
  if (cursor && !cursor.startsWith('loc:')) {
    try {
      return await callFlora<Page<BouquetSummary>>('flora-catalog', 'catalog.page', {
        version,
        kind: 'bouquet',
        query: norm,
        cursor,
        limit: safeLimit,
      });
    } catch (error) {
      if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
        invalidateCatalogVersion(version);
      }
      throw error;
    }
  }

  const offset = cursor ? decodeLocalCursor(cursor, version, queryDigest, 'bouquet') : 0;

  // 1. 默认首屏静态快路径（0 DB 读取、0 全库详情读取）
  if (isDefaultShelfQuery(norm) && safeLimit === DEFAULT_PAGE_LIMIT) {
    if (offset === 0) {
      try {
        const first = await getFirstShelfPage();
        if (first && first.version === version) {
          const items = first.page.items.map(toBouquetSummary);
          return localPage(version, queryDigest, offset, items, first.page.total);
        }
      } catch {
        // 回退至 manifest 或云函数
      }
    } else {
      try {
        const loaded = await getCatalogManifest(ptr);
        const pageRef = loaded?.manifest.shelfPages.find((p) => p.offset === offset);
        if (loaded && pageRef) {
          const pageObj = await fetchVerifiedCatalogObject<{
            readonly total: number;
            readonly items: readonly BouquetSummary[];
          }>(version, pageRef.key, pageRef.sha256);
          const items = (pageObj.items || []).map(toBouquetSummary);
          return localPage(version, queryDigest, offset, items, pageObj.total);
        }
      } catch {
        // 回退至索引或云函数
      }
    }
  }

  // 2. 静态版本化索引按需查询（零详情读取、零数据库读取）
  try {
    const bIdx = await getBouquetsIndex(ptr);
    if (bIdx && bIdx.version === version) {
      const needSpecies = Boolean(norm.keyword || (norm.king === 'season' && bIdx.items.some((b) => b.seasonMask === undefined)));
      const sIdx = needSpecies ? await getSpeciesIndex(ptr) : null;
      const ranked = queryAndRankBouquetsLocal(bIdx.items, norm, sIdx?.items || [], false);
      const items = ranked.slice(offset, offset + safeLimit).map(toBouquetSummary);
      return localPage(version, queryDigest, offset, items, ranked.length);
    }
  } catch {
    // 静态对象不可达时回退云函数
  }

  // 3. 回退 flora-catalog::catalog.page（若首页遇 40903 自动清缓存并重试一次）
  try {
    return await callFlora<Page<BouquetSummary>>(
      'flora-catalog',
      'catalog.page',
      { version, kind: 'bouquet', query: norm, limit: safeLimit },
      { dedupeKey: `bpage:${version}:${queryDigest}:${safeLimit}` },
    );
  } catch (error) {
    if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
      invalidateCatalogVersion(version);
      if (!cursor) {
        const fresh = await bootstrapCatalog({ force: true });
        if (fresh.empty || !fresh.version) {
          return { version: '', items: [], total: 0, nextCursor: null };
        }
        return callFlora<Page<BouquetSummary>>('flora-catalog', 'catalog.page', {
          version: fresh.version,
          kind: 'bouquet',
          query: norm,
          limit: safeLimit,
        });
      }
    }
    throw error;
  }
}

export const prefetchRecAssets = async () => { await (await loadRecEngine())?.prefetch().catch(() => {}); };
export async function listRecommendedBouquetPage(q: BouquetListQuery = {}, c: string | null = null, l = 12, o: RecBouquetPageOptions = {}): Promise<Page<BouquetSummary>> {
  const s = clampLimit(l), n = normalizeBouquetQuery(q);
  if (!FEATURES.USE_MOCK_DATA && !c && s === 12 && o.preferFastFirstPage !== false && isDefaultShelfQuery(n) && !hasBouquetsIndexInMemory()) {
    const p = await listBouquetPage(q, null, 12);
    return p.version ? localPage(p.version, sha256Text(canonicalJson({ kind: 'rec', query: n, sessionId: o.sessionId ?? getSid(), p: (o.personalized ?? isRecOn()) ? 1 : 0 })), 0, p.items, p.total) : p;
  }
  return (await loadRecEngine())?.page(q, c, s, o) ?? listBouquetPage(q, null, s);
}

/** 按 ID 批量获取花束摘要（自动去重并按 30 条分批，绝不逐条查详情） */
export async function getBouquetSummaries(
  ids: readonly string[],
): Promise<ReadonlyMap<string, BouquetSummary>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
  const result = new Map<string, BouquetSummary>();
  if (unique.length === 0) return result;

  if (FEATURES.USE_MOCK_DATA) {
    const byId = new Map(MOCK_DATA.bouquets.filter(isPlantPoolBouquet).map((b) => [b.id, toBouquetSummary(b)]));
    for (const id of unique) {
      const found = byId.get(id);
      if (found) result.set(id, found);
    }
    return mockDelay(result);
  }

  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return result;

  try {
    const idx = await getBouquetsIndex(ptr);
    if (idx && idx.version === ptr.version) {
      rememberBouquetSummaries(idx.items);
      const byId = new Map(idx.items.map((b) => [b.id, toBouquetSummary(b)]));
      for (const id of unique) {
        const found = byId.get(id);
        if (found) result.set(id, found);
      }
      return result;
    }
  } catch {
    // 回退至云函数 batch
  }

  for (let i = 0; i < unique.length; i += MAX_PAGE_LIMIT) {
    const chunk = unique.slice(i, i + MAX_PAGE_LIMIT);
    const res = await callFlora<{
      readonly version: string;
      readonly items: readonly { readonly id: string; readonly status: string; readonly item: BouquetSummary | null }[];
    }>('flora-catalog', 'catalog.batch', { version: ptr.version, kind: 'bouquet', ids: chunk });
    for (const entry of res.items || []) {
      if (entry.status === 'available' && entry.item) {
        const summary = toBouquetSummary(entry.item);
        result.set(entry.id, summary);
      }
    }
  }
  rememberBouquetSummaries([...result.values()]);
  return result;
}

/** 仅供 Mock 或明确需要全量摘要时使用；严禁拿第一页冒充完整列表 */
export async function listBouquets(query: BouquetListQuery = {}): Promise<BouquetItem[]> {
  if (FEATURES.USE_MOCK_DATA) {
    const norm = normalizeBouquetQuery(query);
    // 旧全量接口保持原始次序，不应用分页货架的专题排序。
    const list = filterBouquets(MOCK_DATA.bouquets, { ...norm, king: '' }, MOCK_DATA.species, true);
    return mockDelay(list.map((b) => ({ ...b, thumbImageKey: b.thumbImageKey || b.coverImageKey })));
  }

  // Cloud 模式：全量翻页取摘要并转换为最小兼容视图，绝不批量拉详情
  const all: BouquetSummary[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await listBouquetPage(query, cursor, MAX_PAGE_LIMIT);
    all.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return all.map((s) => ({
    ...s,
    sizeSpec: '',
    vaseLife: '',
    recipeSummary: { main: '', secondary: '', foliage: '' },
    stems: [],
  }));
}

// 只投影客户端使用的详情字段，历史快照的扩展字段不进入页面数据。
function toBouquetDetail(item: BouquetItem): BouquetItem {
  const { sizeSpec, vaseLife, recipeSummary, stems, plushiePlacement } = item;
  return { ...toBouquetSummary(item), sizeSpec, vaseLife, recipeSummary, stems, plushiePlacement };
}

export async function getBouquetById(
  id: string,
  options?: { readonly detailKey?: string },
): Promise<BouquetItem | null> {
  if (!id) return null;
  if (FEATURES.USE_MOCK_DATA) {
    const found = MOCK_DATA.bouquets.find((b) => b.id === id) || null;
    return mockDelay(found ? toBouquetDetail(found) : null);
  }
  ensureBouquetCacheFresh();
  // 1. 内存详情缓存命中：0ms 直出
  if (detailCache.has(id)) {
    const cached = detailCache.get(id)!;
    detailCache.delete(id);
    detailCache.set(id, cached);
    return cached;
  }
  // 2. 已知 detailKey 快路径：直拉单束详情 JSON，彻底跳过 1.40 MB bouquetsIndex
  const directKey = (options?.detailKey && DETAIL_KEY_REGEX.test(options.detailKey))
    ? options.detailKey
    : knownDetailKeyById.get(id);
  if (directKey) {
    try {
      const direct = await fetchCatalogObjectByKey<BouquetItem>(directKey);
      if (direct && direct.id === id) {
        const normalized = toBouquetDetail({ ...direct, detailKey: direct.detailKey || directKey });
        setDetailCache(id, normalized);
        return normalized;
      }
    } catch {
      // 快路径失败回退至索引/云函数兜底
    }
  }
  // 3. 冷启直达无已知 detailKey 兜底：查全量索引或云函数 catalog.detail
  let knownDetailKey: string | undefined;
  try {
    const idx = await getBouquetsIndex();
    if (idx?.items) rememberBouquetSummaries(idx.items);
    knownDetailKey = idx?.items.find((b) => b.id === id)?.detailKey;
  } catch {
    // 直接走 catalog.detail
  }
  const item = await getCatalogDetailObject<BouquetItem>('bouquet', id, knownDetailKey);
  if (!item) return null;
  const normalized = toBouquetDetail({ ...item, detailKey: item.detailKey || knownDetailKey });
  setDetailCache(id, normalized);
  return normalized;
}

function cleanSummaryText(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export async function getRecipeCardByBouquetId(
  bouquetId: string,
  overrides?: {
    readonly selectedPrefs?: readonly RecipePrefTag[];
    readonly customNote?: string;
    readonly budget?: string;
    readonly pickupTime?: string;
  },
): Promise<BouquetRecipeCard | null> {
  const bouquet = await getBouquetById(bouquetId);
  if (!bouquet) return null;
  const form = bouquetFormOf(bouquet);
  return {
    bouquetId: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    form,
    materialType: bouquet.materialType,
    wrappingStyle: bouquet.wrappingStyle,
    sizeSpec: formatBouquetFormSpec(form, bouquet.wrappingStyle, bouquet.sizeSpec),
    coverImageKey: bouquet.coverImageKey,
    orb: bouquet.orb,
    recipeSummary: {
      main: cleanSummaryText(bouquet.recipeSummary.main),
      secondary: cleanSummaryText(bouquet.recipeSummary.secondary),
      foliage: cleanSummaryText(bouquet.recipeSummary.foliage),
    },
    vaseLife: bouquet.vaseLife,
    selectedPrefs: overrides?.selectedPrefs ?? ['允许当日同色系微调'],
    customNote: overrides?.customNote ?? '',
    budget: overrides?.budget ?? '',
    pickupTime: overrides?.pickupTime ?? '',
  };
}

export async function listSimilarBouquets(bouquetId: string, limit = 4): Promise<BouquetSummary[]> {
  if (FEATURES.USE_MOCK_DATA) {
    return mockDelay(pickSimilarBouquets(bouquetId, MOCK_DATA.bouquets, limit).map(toBouquetSummary));
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return [];
  const safeLimit = Math.max(1, Math.min(12, Math.floor(limit)));
  try {
    const similar = await getSimilarIndex(ptr);
    if (similar && similar.version === ptr.version) {
      const ids = (similar.map[bouquetId] || []).filter((id) => id !== bouquetId).slice(0, safeLimit);
      if (ids.length === 0) return [];
      const map = await getBouquetSummaries(ids);
      return ids.map((id) => map.get(id)).filter((x): x is BouquetSummary => Boolean(x));
    }
  } catch {
    // 回退至云函数
  }
  const res = await callFlora<{ readonly version: string; readonly items: readonly BouquetSummary[] }>(
    'flora-catalog',
    'catalog.similar',
    { version: ptr.version, bouquetId, limit: safeLimit },
    { dedupeKey: `similar:${ptr.version}:${bouquetId}:${safeLimit}` },
  );
  const items = (res.items || []).map(toBouquetSummary);
  rememberBouquetSummaries(items);
  return items;
}

export async function listBouquetsBySpecies(speciesId: string, limit = 30): Promise<BouquetSummary[]> {
  if (!speciesId) return [];
  if (FEATURES.USE_MOCK_DATA) {
    const list = MOCK_DATA.bouquets
      .filter((b) => isPlantPoolBouquet(b) && b.speciesIds.includes(speciesId))
      .slice(0, limit)
      .map(toBouquetSummary);
    return mockDelay(list);
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return [];
  const safeLimit = clampLimit(limit);
  try {
    const idx = await getSpeciesBouquetIndex(ptr);
    if (idx && idx.version === ptr.version) {
      const ids = (idx.index.speciesToBouquetIds[speciesId] || []).slice(0, safeLimit);
      if (ids.length === 0) return [];
      const map = await getBouquetSummaries(ids);
      return ids.map((id) => map.get(id)).filter((x): x is BouquetSummary => Boolean(x));
    }
  } catch {
    // 回退至云函数
  }
  const res = await callFlora<{ readonly version: string; readonly items: readonly BouquetSummary[] }>(
    'flora-catalog',
    'catalog.bySpecies',
    { version: ptr.version, speciesId, limit: safeLimit },
    { dedupeKey: `bySpecies:${ptr.version}:${speciesId}:${safeLimit}` },
  );
  const items = (res.items || []).map(toBouquetSummary);
  rememberBouquetSummaries(items);
  return items;
}

export async function countBouquetsBySpecies(speciesId: string): Promise<number> {
  if (!speciesId) return 0;
  if (FEATURES.USE_MOCK_DATA) {
    const list = await listBouquets({ speciesId });
    return list.length;
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return 0;
  try {
    const idx = await getSpeciesBouquetIndex(ptr);
    if (idx && idx.version === ptr.version) {
      return idx.index.counts[speciesId] ?? 0;
    }
  } catch {
    // 回退至云函数
  }
  const res = await callFlora<{ readonly total: number }>(
    'flora-catalog',
    'catalog.bySpecies',
    { version: ptr.version, speciesId, limit: 1 },
    { dedupeKey: `bySpeciesCount:${ptr.version}:${speciesId}` },
  );
  return res.total ?? 0;
}
