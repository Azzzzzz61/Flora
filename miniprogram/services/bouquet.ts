import {
  FORM_DIRECTORY_META, FORM_LABEL_MAP, FORM_TABS, PRIMARY_FORM_TABS, RECIPE_PREF_OPTIONS,
  SEASON_MONTHS, SUB_FILTER_TABS, SUB_FORM_TABS_BY_PRIMARY, getVisibleSubFormTabs,
  matchesPrimaryAndSubForm, resolveBouquetTaxonomy, type SubFormTabItem, type TaxonomyInput,
} from '../config/catalog-constants';
import { bouquetFormOf, matchesBouquetForm, normalizeBouquetForm, normalizeBouquetRecord } from '../types/bouquet';
import { FEATURES } from '../config/features';
import type {
  BouquetForm, BouquetFormDirectoryItem, BouquetFormFilter, BouquetItem, BouquetListQuery,
  BouquetRecipeCard, BouquetSubFilter, BouquetSummary, Page, PrimaryBouquetFormFilter, RecipePrefTag,
} from '../types/bouquet';
import { canonicalJson, sha256Text } from '../utils/sha256';
import {
  bootstrapCatalog, clampLimit, decodeLocalCursor, fetchCatalogObjectByKey, fetchVerifiedCatalogObject,
  getBouquetsIndex, getCatalogCacheGeneration, getCatalogDetailObject, getCatalogManifest, getFirstShelfPage,
  getSimilarIndex, getSpeciesBouquetIndex, getSpeciesIndex, hasBouquetsIndexInMemory,
  invalidateCatalogVersion, isCatalogDegraded, localPage, MAX_PAGE_LIMIT,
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
  { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord, matchesPrimaryAndSubForm, resolveBouquetTaxonomy },
  { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS },
);
export {
  normalizeBouquetForm, deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets,
  filterBouquets, normalizeBouquetQuery, isDefaultShelfQuery, getVisibleSubFormTabs,
  matchesPrimaryAndSubForm, resolveBouquetTaxonomy,
};

const FORM_SPEC_PRE = /^(?:桌面花艺|桌花瓶插|桌花|瓶插(?:桌花)?|(?:手提|开业)花篮|开业花架|花篮|抱抱桶|[花礼]桶|礼盒(?:花盒)?|(?:精致|蛋糕|鲜花)花盒|鲜花蛋糕|花盒|小束|中束|大束|迷你花?束|小花束|大花束|(?:手捧|标准|巨型|小号|中号|大号|迷你小号|小中号|中小号|中大号|超大号|特大号)花束?|手捧花?)$/;
const FORM_SPEC_SIZE_PRE = /^(?:迷你小号|迷你号|小中号|中小号|中大号|超大号|特大号|小号|中号|大号|迷你)$/;

export function formatBouquetFormSpec(a: Parameters<typeof normalizeBouquetForm>[0] | TaxonomyInput, ws?: string, sz = ''): string {
  const obj: TaxonomyInput = typeof a === 'string' ? { form: normalizeBouquetForm(a, ws), wrappingStyle: ws, sizeSpec: sz } : a;
  const tax = resolveBouquetTaxonomy(obj);
  const label = tax.fullLabel;
  const parts = (typeof a === 'string' ? sz : a.sizeSpec || sz || '').split(/\s*[·•｜|]\s*/).map(p => p.trim()).filter(Boolean);
  while (parts.length && (parts[0] === label || FORM_SPEC_PRE.test(parts[0]) || (FORM_SPEC_SIZE_PRE.test(parts[0]) && (parts.length > 1 || tax.primaryForm === 'bouquet')))) {
    parts.shift();
  }
  return [label, ...parts].join(' · ');
}
export const getFormTabs = (): readonly { readonly id: BouquetFormFilter; readonly label: string }[] => FORM_TABS;
export const getPrimaryFormTabs = (): readonly { readonly id: PrimaryBouquetFormFilter; readonly label: string }[] => PRIMARY_FORM_TABS;
export async function listVisibleSubFormTabs(pf: PrimaryBouquetFormFilter): Promise<readonly SubFormTabItem[]> {
  if (!pf || pf === 'all' || !SUB_FORM_TABS_BY_PRIMARY[pf]?.length) return [];
  if (FEATURES.USE_MOCK_DATA) return getVisibleSubFormTabs(pf, MOCK_DATA.bouquets);
  const idx = await getBouquetsIndex().catch(() => null);
  return idx?.items ? getVisibleSubFormTabs(pf, idx.items) : [];
}
export const getSubFilterTabs = (): readonly { readonly id: BouquetSubFilter; readonly label: string }[] => SUB_FILTER_TABS;
export const getFormDirectory = (): readonly BouquetFormDirectoryItem[] => FEATURES.USE_MOCK_DATA
  ? MOCK_DATA.formDirectory
  : (Object.keys(FORM_DIRECTORY_META) as BouquetForm[]).map(id => ({ id, name: FORM_DIRECTORY_META[id].name, subtitle: FORM_DIRECTORY_META[id].subtitle, imageKey: '' }));
export const getRecipePrefOptions = (): readonly RecipePrefTag[] => RECIPE_PREF_OPTIONS;

type AnyBouquet = BouquetSummary | BouquetItem;
const MOCK_VER = 'mock-v1', DEFAULT_LIMIT = 12, MAX_DETAIL_CACHE = 48, DETAIL_KEY_RE = /^objects\/[0-9a-f]{64}\.json$/;
let lastGen = -1;
const detailCache = new Map<string, BouquetItem>();
const knownDetailKey = new Map<string, string>();
const knownSummary = new Map<string, BouquetSummary>();

function ensureFresh(): void {
  const g = getCatalogCacheGeneration();
  if (g !== lastGen) { lastGen = g; detailCache.clear(); knownDetailKey.clear(); knownSummary.clear(); }
}
export function resetBouquetCacheForTest(): void {
  detailCache.clear(); knownDetailKey.clear(); knownSummary.clear(); lastGen = getCatalogCacheGeneration();
}
export function rememberBouquetSummaries(items: readonly AnyBouquet[]): void {
  if (!items.length) return;
  ensureFresh();
  for (const item of items) {
    if (!item?.id) continue;
    knownSummary.set(item.id, toBouquetSummary(item));
    if (item.detailKey && DETAIL_KEY_RE.test(item.detailKey)) knownDetailKey.set(item.id, item.detailKey);
  }
}
function setDetailCache(id: string, item: BouquetItem): void {
  ensureFresh();
  if (detailCache.has(id)) detailCache.delete(id);
  detailCache.set(id, item);
  while (detailCache.size > MAX_DETAIL_CACHE) {
    const oldest = detailCache.keys().next().value;
    if (oldest !== undefined) detailCache.delete(oldest); else break;
  }
  knownSummary.set(id, toBouquetSummary(item));
  if (item.detailKey && DETAIL_KEY_RE.test(item.detailKey)) knownDetailKey.set(id, item.detailKey);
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
  for (const k of ['sizeTier', 'subForm', 'shopBucket', 'editorialBoost', 'editorialStartDate', 'editorialEndDate'] as const) if (s[k]) o[k] = s[k];
  return o as unknown as BouquetSummary;
}

export async function listBouquetPage(query: BouquetListQuery = {}, cursor: string | null = null, limit = DEFAULT_LIMIT): Promise<Page<BouquetSummary>> {
  const page = await loadBouquetPage(query, cursor, limit);
  const normalized = page.items.map(normalizeBouquetRecord);
  rememberBouquetSummaries(normalized);
  return { ...page, items: normalized };
}

async function loadBouquetPage(query: BouquetListQuery = {}, cursor: string | null = null, limit = DEFAULT_LIMIT): Promise<Page<BouquetSummary>> {
  const safeLimit = clampLimit(limit), norm = normalizeBouquetQuery(query);
  const queryDigest = sha256Text(canonicalJson({ kind: 'bouquet', query: norm }));
  if (FEATURES.USE_MOCK_DATA) {
    const offset = cursor ? decodeLocalCursor(cursor, MOCK_VER, queryDigest, 'bouquet') : 0;
    const ranked = queryAndRankBouquetsLocal(MOCK_DATA.bouquets, norm, MOCK_DATA.species, true);
    return mockDelay(localPage(MOCK_VER, queryDigest, offset, ranked.slice(offset, offset + safeLimit).map(toBouquetSummary), ranked.length));
  }
  if (isCatalogDegraded() && (norm.petSafeOnly || norm.king === 'pet')) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return { version: '', items: [], total: 0, nextCursor: null };
  const version = ptr.version;
  const cloudQuery = { form: norm.form, sub: norm.sub, king: norm.king, season: norm.season, speciesId: norm.speciesId, petSafeOnly: norm.petSafeOnly, keyword: norm.keyword };
  if (cursor && !cursor.startsWith('loc:')) {
    try {
      return await callFlora<Page<BouquetSummary>>('flora-catalog', 'catalog.page', { version, kind: 'bouquet', query: cloudQuery, cursor, limit: safeLimit });
    } catch (error) {
      if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) invalidateCatalogVersion(version);
      throw error;
    }
  }
  const offset = cursor ? decodeLocalCursor(cursor, version, queryDigest, 'bouquet') : 0;
  if (isDefaultShelfQuery(norm) && safeLimit === DEFAULT_LIMIT) {
    if (offset === 0) {
      try {
        const first = await getFirstShelfPage();
        if (first && first.version === version) return localPage(version, queryDigest, 0, first.page.items.map(toBouquetSummary), first.page.total);
      } catch { /* fallback */ }
    } else {
      try {
        const loaded = await getCatalogManifest(ptr);
        const ref = loaded?.manifest.shelfPages.find(p => p.offset === offset);
        if (loaded && ref) {
          const obj = await fetchVerifiedCatalogObject<{ readonly total: number; readonly items: readonly BouquetSummary[] }>(version, ref.key, ref.sha256);
          return localPage(version, queryDigest, offset, (obj.items || []).map(toBouquetSummary), obj.total);
        }
      } catch { /* fallback */ }
    }
  }
  try {
    const bIdx = await getBouquetsIndex(ptr);
    if (bIdx && bIdx.version === version) {
      const needSp = Boolean(norm.keyword || (norm.king === 'season' && bIdx.items.some(b => b.seasonMask === undefined)));
      const sIdx = needSp ? await getSpeciesIndex(ptr) : null;
      const ranked = queryAndRankBouquetsLocal(bIdx.items, norm, sIdx?.items || [], false);
      return localPage(version, queryDigest, offset, ranked.slice(offset, offset + safeLimit).map(toBouquetSummary), ranked.length);
    }
  } catch { /* fallback */ }
  try {
    return await callFlora<Page<BouquetSummary>>('flora-catalog', 'catalog.page', { version, kind: 'bouquet', query: cloudQuery, limit: safeLimit }, { dedupeKey: `bpage:${version}:${queryDigest}:${safeLimit}` });
  } catch (error) {
    if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
      invalidateCatalogVersion(version);
      if (!cursor) {
        const fresh = await bootstrapCatalog({ force: true });
        if (fresh.empty || !fresh.version) return { version: '', items: [], total: 0, nextCursor: null };
        return callFlora<Page<BouquetSummary>>('flora-catalog', 'catalog.page', { version: fresh.version, kind: 'bouquet', query: cloudQuery, limit: safeLimit });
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

export async function getBouquetSummaries(ids: readonly string[]): Promise<ReadonlyMap<string, BouquetSummary>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
  const result = new Map<string, BouquetSummary>();
  if (!unique.length) return result;
  if (FEATURES.USE_MOCK_DATA) {
    const byId = new Map(MOCK_DATA.bouquets.filter(isPlantPoolBouquet).map(b => [b.id, toBouquetSummary(b)]));
    for (const id of unique) { const f = byId.get(id); if (f) result.set(id, f); }
    return mockDelay(result);
  }
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return result;
  try {
    const idx = await getBouquetsIndex(ptr);
    if (idx && idx.version === ptr.version) {
      rememberBouquetSummaries(idx.items);
      const byId = new Map(idx.items.map(b => [b.id, toBouquetSummary(b)]));
      for (const id of unique) { const f = byId.get(id); if (f) result.set(id, f); }
      return result;
    }
  } catch { /* fallback */ }
  for (let i = 0; i < unique.length; i += MAX_PAGE_LIMIT) {
    const res = await callFlora<{ readonly version: string; readonly items: readonly { readonly id: string; readonly status: string; readonly item: BouquetSummary | null }[] }>('flora-catalog', 'catalog.batch', { version: ptr.version, kind: 'bouquet', ids: unique.slice(i, i + MAX_PAGE_LIMIT) });
    for (const e of res.items || []) if (e.status === 'available' && e.item) result.set(e.id, toBouquetSummary(e.item));
  }
  rememberBouquetSummaries([...result.values()]);
  return result;
}

export async function listBouquets(query: BouquetListQuery = {}): Promise<BouquetItem[]> {
  if (FEATURES.USE_MOCK_DATA) {
    const list = filterBouquets(MOCK_DATA.bouquets, { ...normalizeBouquetQuery(query), king: '' }, MOCK_DATA.species, true);
    return mockDelay(list.map(b => ({ ...b, thumbImageKey: b.thumbImageKey || b.coverImageKey })));
  }
  const all: BouquetSummary[] = [];
  let cursor: string | null = null;
  for (let g = 0; g < 100; g += 1) {
    const page = await listBouquetPage(query, cursor, MAX_PAGE_LIMIT);
    all.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return all.map(s => ({ ...s, sizeSpec: '', vaseLife: '', recipeSummary: { main: '', secondary: '', foliage: '' }, stems: [] }));
}

const toBouquetDetail = (item: BouquetItem): BouquetItem => {
  const { sizeSpec, vaseLife, recipeSummary, stems, plushiePlacement } = item;
  return { ...toBouquetSummary(item), sizeSpec, vaseLife, recipeSummary, stems, plushiePlacement };
};

export async function getBouquetById(id: string, options?: { readonly detailKey?: string }): Promise<BouquetItem | null> {
  if (!id) return null;
  if (FEATURES.USE_MOCK_DATA) {
    const found = MOCK_DATA.bouquets.find(b => b.id === id) || null;
    return mockDelay(found ? toBouquetDetail(found) : null);
  }
  ensureFresh();
  if (detailCache.has(id)) {
    const cached = detailCache.get(id)!;
    detailCache.delete(id); detailCache.set(id, cached);
    return cached;
  }
  const directKey = (options?.detailKey && DETAIL_KEY_RE.test(options.detailKey)) ? options.detailKey : knownDetailKey.get(id);
  if (directKey) {
    try {
      const direct = await fetchCatalogObjectByKey<BouquetItem>(directKey);
      if (direct && direct.id === id) {
        const normalized = toBouquetDetail({ ...direct, detailKey: direct.detailKey || directKey });
        setDetailCache(id, normalized);
        return normalized;
      }
    } catch { /* fallback */ }
  }
  let dk: string | undefined;
  try {
    const idx = await getBouquetsIndex();
    if (idx?.items) rememberBouquetSummaries(idx.items);
    dk = idx?.items.find(b => b.id === id)?.detailKey;
  } catch { /* fallback */ }
  const item = await getCatalogDetailObject<BouquetItem>('bouquet', id, dk);
  if (!item) return null;
  const normalized = toBouquetDetail({ ...item, detailKey: item.detailKey || dk });
  setDetailCache(id, normalized);
  return normalized;
}

const cleanText = (v?: string) => String(v || '').replace(/\s+/g, ' ').trim();

export async function getRecipeCardByBouquetId(
  bouquetId: string,
  overrides?: { readonly selectedPrefs?: readonly RecipePrefTag[]; readonly customNote?: string; readonly budget?: string; readonly pickupTime?: string },
): Promise<BouquetRecipeCard | null> {
  const bouquet = await getBouquetById(bouquetId);
  if (!bouquet) return null;
  const form = bouquetFormOf(bouquet);
  return {
    bouquetId: bouquet.id, shortName: bouquet.shortName, name: bouquet.name, form,
    materialType: bouquet.materialType, wrappingStyle: bouquet.wrappingStyle,
    sizeTier: bouquet.sizeTier, subForm: bouquet.subForm, sizeSpec: formatBouquetFormSpec(bouquet),
    coverImageKey: bouquet.coverImageKey, orb: bouquet.orb,
    recipeSummary: { main: cleanText(bouquet.recipeSummary.main), secondary: cleanText(bouquet.recipeSummary.secondary), foliage: cleanText(bouquet.recipeSummary.foliage) },
    vaseLife: bouquet.vaseLife, selectedPrefs: overrides?.selectedPrefs ?? ['允许当日同色系微调'],
    customNote: overrides?.customNote ?? '', budget: overrides?.budget ?? '', pickupTime: overrides?.pickupTime ?? '',
  };
}

export async function listSimilarBouquets(bouquetId: string, limit = 4): Promise<BouquetSummary[]> {
  if (FEATURES.USE_MOCK_DATA) return mockDelay(pickSimilarBouquets(bouquetId, MOCK_DATA.bouquets, limit).map(toBouquetSummary));
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return [];
  const safeLimit = Math.max(1, Math.min(12, Math.floor(limit)));
  try {
    const similar = await getSimilarIndex(ptr);
    if (similar && similar.version === ptr.version) {
      const ids = (similar.map[bouquetId] || []).filter(id => id !== bouquetId).slice(0, safeLimit);
      if (!ids.length) return [];
      const map = await getBouquetSummaries(ids);
      return ids.map(id => map.get(id)).filter((x): x is BouquetSummary => Boolean(x));
    }
  } catch { /* fallback */ }
  const res = await callFlora<{ readonly version: string; readonly items: readonly BouquetSummary[] }>('flora-catalog', 'catalog.similar', { version: ptr.version, bouquetId, limit: safeLimit }, { dedupeKey: `similar:${ptr.version}:${bouquetId}:${safeLimit}` });
  const items = (res.items || []).map(toBouquetSummary);
  rememberBouquetSummaries(items);
  return items;
}

export async function listBouquetsBySpecies(speciesId: string, limit = 30): Promise<BouquetSummary[]> {
  if (!speciesId) return [];
  if (FEATURES.USE_MOCK_DATA) return mockDelay(MOCK_DATA.bouquets.filter(b => isPlantPoolBouquet(b) && b.speciesIds.includes(speciesId)).slice(0, limit).map(toBouquetSummary));
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return [];
  const safeLimit = clampLimit(limit);
  try {
    const idx = await getSpeciesBouquetIndex(ptr);
    if (idx && idx.version === ptr.version) {
      const ids = (idx.index.speciesToBouquetIds[speciesId] || []).slice(0, safeLimit);
      if (!ids.length) return [];
      const map = await getBouquetSummaries(ids);
      return ids.map(id => map.get(id)).filter((x): x is BouquetSummary => Boolean(x));
    }
  } catch { /* fallback */ }
  const res = await callFlora<{ readonly version: string; readonly items: readonly BouquetSummary[] }>('flora-catalog', 'catalog.bySpecies', { version: ptr.version, speciesId, limit: safeLimit }, { dedupeKey: `bySpecies:${ptr.version}:${speciesId}:${safeLimit}` });
  const items = (res.items || []).map(toBouquetSummary);
  rememberBouquetSummaries(items);
  return items;
}

export async function countBouquetsBySpecies(speciesId: string): Promise<number> {
  if (!speciesId) return 0;
  if (FEATURES.USE_MOCK_DATA) return (await listBouquets({ speciesId })).length;
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return 0;
  try {
    const idx = await getSpeciesBouquetIndex(ptr);
    if (idx && idx.version === ptr.version) return idx.index.counts[speciesId] ?? 0;
  } catch { /* fallback */ }
  const res = await callFlora<{ readonly total: number }>('flora-catalog', 'catalog.bySpecies', { version: ptr.version, speciesId, limit: 1 }, { dedupeKey: `bySpeciesCount:${ptr.version}:${speciesId}` });
  return res.total ?? 0;
}
