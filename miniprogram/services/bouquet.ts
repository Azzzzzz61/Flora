import {
  CATALOG_ALGO_VERSION,
  FORM_DIRECTORY_META,
  FORM_LABEL_MAP,
  FORM_TABS,
  RECIPE_PREF_OPTIONS,
  SEASON_MONTHS,
  SUB_FILTER_TABS,
} from '../config/catalog-constants';
import { bouquetFormOf, matchesBouquetForm, normalizeBouquetForm, normalizeBouquetRecord } from '../types/bouquet';
import { FEATURES, type SeasonKey } from '../config/features';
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
import type { SpeciesSummary } from '../types/species';
import { canonicalJson, sha256Text } from '../utils/sha256';
import {
  bootstrapCatalog,
  fetchVerifiedCatalogObject,
  getBouquetsIndex,
  getCatalogDetailObject,
  getCatalogManifest,
  getFirstShelfPage,
  getSimilarIndex,
  getSpeciesBouquetIndex,
  getSpeciesIndex,
  invalidateCatalogVersion,
  isCatalogDegraded,
} from './catalog-client';
import { MOCK_DATA } from './mock-data';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from './request';

export { normalizeBouquetForm };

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
const MAX_PAGE_LIMIT = 30;
const DEFAULT_WINDOW_SIZE = 4;
const FRONT_CLUSTER_CAP = 2;
const HOT_BADGE_PATTERN = /爆款|人气|热推|热选/;
const GIFT_BADGE_PATTERN = /礼|生日|送|闺蜜/;

const isPlantPoolBouquet = (b: AnyBouquet): boolean => b.materialType !== 'artificial';

export function toBouquetSummary(item: AnyBouquet): BouquetSummary {
  return {
    id: item.id,
    shortName: item.shortName,
    name: item.name,
    stemsSummary: item.stemsSummary,
    thumbImageKey: item.thumbImageKey || item.coverImageKey,
    coverImageKey: item.coverImageKey,
    form: bouquetFormOf(item),
    materialType: item.materialType,
    speciesIds: item.speciesIds,
    mainSpeciesIds: item.mainSpeciesIds,
    subFilters: item.subFilters,
    orb: item.orb,
    toneLabel: item.toneLabel,
    badgeText: item.badgeText,
    badgeTone: item.badgeTone,
    dailyLight: item.dailyLight,
    petSafe: item.petSafe,
    seasonMask: item.seasonMask,
    clusterKey: normalizeBouquetRecord(item).clusterKey,
    wrappingPalette: item.wrappingPalette,
    wrappingStyle: item.wrappingStyle,
    shelfTier: item.shelfTier,
    detailKey: item.detailKey,
  };
}

function extractMainSpeciesIds(item: AnyBouquet): string[] {
  if (Array.isArray(item.mainSpeciesIds) && item.mainSpeciesIds.length > 0) {
    const clean = new Set<string>();
    for (const rawId of item.mainSpeciesIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (id) clean.add(id);
    }
    if (clean.size > 0) return [...clean].sort();
  }
  const main = new Set<string>();
  const all = new Set<string>();
  if ('stems' in item && Array.isArray(item.stems)) {
    for (const stem of item.stems) {
      const id = typeof stem?.speciesId === 'string' ? stem.speciesId.trim() : '';
      if (!id) continue;
      all.add(id);
      if (stem.role === 'main') main.add(id);
    }
  }
  if (main.size > 0) return [...main].sort();
  if (all.size > 0) return [...all].sort();
  const fallback = new Set<string>();
  for (const rawId of item.speciesIds || []) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (id) fallback.add(id);
  }
  return [...fallback].sort();
}

export function deriveBouquetClusterKey(item: AnyBouquet): string {
  if (typeof item.clusterKey === 'string' && item.clusterKey.trim()) {
    return normalizeBouquetRecord(item).clusterKey?.trim() || '';
  }
  const mainIds = extractMainSpeciesIds(item);
  return `${bouquetFormOf(item)}::${mainIds.join('+')}`;
}

export interface ShelfRankOptions {
  readonly strictClusterCap?: boolean;
  readonly windowSize?: number;
}

interface RankEntry<T extends AnyBouquet> {
  readonly item: T;
  readonly origIndex: number;
  readonly clusterKey: string;
  readonly wrappingPalette: string;
  readonly wrappingStyle: string;
  readonly toneLabel: string;
  readonly isPrimary: boolean;
}

function spreadEntriesWithWindow<T extends AnyBouquet>(
  entries: readonly RankEntry<T>[],
  strictClusterCap: boolean,
  windowSize: number,
  initialPlaced: readonly RankEntry<T>[] = [],
): RankEntry<T>[] {
  if (entries.length <= 1) return [...entries];
  const remaining = [...entries];
  const placed: RankEntry<T>[] = [];
  const recentBuffer: RankEntry<T>[] = initialPlaced.slice(-windowSize);

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    const recent = recentBuffer.slice(-windowSize);

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let penalty = 0;
      for (let j = 0; j < recent.length; j += 1) {
        const prev = recent[j];
        const dist = recent.length - j;
        let pairPenalty = 0;
        if (cand.clusterKey && cand.clusterKey === prev.clusterKey) {
          pairPenalty += 100;
        }
        const samePalette = Boolean(cand.wrappingPalette && cand.wrappingPalette === prev.wrappingPalette);
        const sameStyle = Boolean(cand.wrappingStyle && cand.wrappingStyle === prev.wrappingStyle);
        const sameTone = Boolean(cand.toneLabel && cand.toneLabel === prev.toneLabel);
        if (samePalette && sameStyle) {
          pairPenalty += 45;
        } else if (samePalette || sameTone) {
          pairPenalty += 20;
        }
        if (strictClusterCap && bouquetFormOf(cand.item) === bouquetFormOf(prev.item)) {
          pairPenalty += 15;
        }
        if (pairPenalty > 0) {
          const recencyWeight = 1 + (windowSize - dist) * 0.05;
          penalty += pairPenalty * recencyWeight;
        }
      }
      const primaryBonus = strictClusterCap && cand.isPrimary ? 5 : 0;
      const score = -penalty + primaryBonus;
      if (score > bestScore || (score === bestScore && cand.origIndex < remaining[bestIdx].origIndex)) {
        bestScore = score;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    placed.push(chosen);
    recentBuffer.push(chosen);
  }
  return placed;
}

/** 挑花货架三因子防疲劳打散排序（纯函数、确定性输出，与共享算法逐 ID 对齐） */
export function rankBouquetsForShelf<T extends AnyBouquet>(
  items: readonly T[],
  options: ShelfRankOptions = {},
): T[] {
  const pool = items.filter(isPlantPoolBouquet);
  if (pool.length <= 1) return [...pool];
  const strictClusterCap = Boolean(options.strictClusterCap);
  const windowSize = Math.max(1, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE));

  const entries: RankEntry<T>[] = pool.map((item, origIndex) => ({
    item,
    origIndex,
    clusterKey: deriveBouquetClusterKey(item),
    wrappingPalette: typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '',
    wrappingStyle: typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '',
    toneLabel: typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '',
    isPrimary: item.shelfTier === 'primary',
  }));

  if (!strictClusterCap) {
    return spreadEntriesWithWindow(entries, false, windowSize).map((e) => e.item);
  }

  const prioritized = [...entries].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.origIndex - b.origIndex;
  });
  const frontPool: RankEntry<T>[] = [];
  const overflowPool: RankEntry<T>[] = [];
  const clusterCounts = new Map<string, number>();

  for (const entry of prioritized) {
    const count = clusterCounts.get(entry.clusterKey) ?? 0;
    if (count < FRONT_CLUSTER_CAP) {
      frontPool.push(entry);
      clusterCounts.set(entry.clusterKey, count + 1);
    } else {
      overflowPool.push(entry);
    }
  }

  const rankedFront = spreadEntriesWithWindow(frontPool, true, windowSize);
  const rankedOverflow = spreadEntriesWithWindow(overflowPool, false, windowSize, rankedFront);
  return [...rankedFront, ...rankedOverflow].map((e) => e.item);
}

function overlapCount(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let count = 0;
  for (const id of a) {
    if (setB.has(id)) count += 1;
  }
  return count;
}

/** 详情页「相似花束」纯召回（与共享算法逐 ID 对齐） */
export function pickSimilarBouquets<T extends AnyBouquet>(
  bouquetId: string,
  catalog: readonly T[],
  limit = 4,
): T[] {
  const maxItems = Math.max(0, Math.floor(limit));
  if (!bouquetId || maxItems === 0) return [];
  const target = catalog.find((item) => item.id === bouquetId && isPlantPoolBouquet(item));
  if (!target) return [];

  const targetCluster = deriveBouquetClusterKey(target);
  const targetMain = extractMainSpeciesIds(target);
  const targetSpecies = target.speciesIds || [];
  const targetPalette = typeof target.wrappingPalette === 'string' ? target.wrappingPalette.trim() : '';
  const targetStyle = typeof target.wrappingStyle === 'string' ? target.wrappingStyle.trim() : '';
  const targetTone = typeof target.toneLabel === 'string' ? target.toneLabel.trim() : '';

  interface ScoredCandidate {
    readonly item: T;
    readonly origIndex: number;
    readonly tier: number;
    readonly score: number;
    readonly wrapSig: string;
  }

  const scored: ScoredCandidate[] = [];
  for (let i = 0; i < catalog.length; i += 1) {
    const item = catalog[i];
    if (!item || item.id === target.id || !isPlantPoolBouquet(item)) continue;
    const candCluster = deriveBouquetClusterKey(item);
    const candMain = extractMainSpeciesIds(item);
    const candPalette = typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '';
    const candStyle = typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '';
    const candTone = typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '';
    const wrapSig = `${candPalette}|${candStyle}`;

    const paletteDiff = Boolean((targetPalette || candPalette) && candPalette !== targetPalette);
    const styleDiff = Boolean((targetStyle || candStyle) && candStyle !== targetStyle);
    const mainOverlap = overlapCount(candMain, targetMain);
    const allOverlap = overlapCount(item.speciesIds || [], targetSpecies);
    const sameForm = bouquetFormOf(item) === bouquetFormOf(target);
    const sameTone = Boolean(targetTone && candTone && candTone === targetTone);

    let tier = 3;
    let score = 0;
    if (candCluster === targetCluster) {
      tier = 1;
      const diffBonus = (paletteDiff ? 20 : 0) + (styleDiff ? 10 : 0);
      score = 300 + diffBonus + (item.shelfTier === 'primary' ? 2 : 0);
    } else if (sameForm && (mainOverlap > 0 || allOverlap > 0)) {
      tier = 2;
      score = 200 + mainOverlap * 15 + allOverlap * 5 + (paletteDiff ? 4 : 0);
    } else {
      tier = 3;
      score = (sameTone ? 120 : 0) + allOverlap * 20 + (sameForm ? 30 : 0) + (paletteDiff ? 4 : 0);
    }
    scored.push({ item, origIndex: i, tier, score, wrapSig });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.origIndex - b.origIndex));

  const selected: T[] = [];
  const deferred: ScoredCandidate[] = [];
  const seenTier1Wraps = new Set<string>();
  for (const cand of scored) {
    if (selected.length >= maxItems) break;
    if (cand.tier === 1 && cand.wrapSig !== '|') {
      if (seenTier1Wraps.has(cand.wrapSig)) {
        deferred.push(cand);
        continue;
      }
      seenTier1Wraps.add(cand.wrapSig);
    }
    selected.push(cand.item);
  }
  for (const cand of deferred) {
    if (selected.length >= maxItems) break;
    selected.push(cand.item);
  }
  return selected;
}

function normalizeBouquetQuery(query: BouquetListQuery = {}) {
  return {
    form: query.form && query.form !== 'all' ? query.form : 'all',
    sub: query.sub && query.sub !== 'all' ? query.sub : 'all',
    king: query.king && query.king !== 'all' ? query.king : '',
    season: query.season || '',
    speciesId: typeof query.speciesId === 'string' ? query.speciesId.trim() : '',
    petSafeOnly: Boolean(query.petSafeOnly),
    keyword: typeof query.keyword === 'string' ? query.keyword.normalize('NFC').trim().slice(0, 40) : '',
  } as const;
}

function isDefaultShelfQuery(norm: ReturnType<typeof normalizeBouquetQuery>): boolean {
  return (
    norm.form === 'all' &&
    norm.sub === 'all' &&
    !norm.king &&
    !norm.speciesId &&
    !norm.petSafeOnly &&
    !norm.keyword
  );
}

function queryAndRankBouquetsLocal<T extends AnyBouquet>(
  catalog: readonly T[],
  norm: ReturnType<typeof normalizeBouquetQuery>,
  speciesList: readonly Pick<SpeciesSummary, 'id' | 'name' | 'peakMonths'>[],
  mockKingCompat: boolean,
): T[] {
  const speciesById = new Map(speciesList.map((sp) => [sp.id, sp]));
  let list = catalog.filter(isPlantPoolBouquet);

  if (norm.form !== 'all') {
    list = list.filter((b) => matchesBouquetForm(b, norm.form));
  }
  if (norm.sub !== 'all') {
    list = list.filter((b) => b.subFilters.includes(norm.sub as Exclude<BouquetSubFilter, 'all'>));
  }
  if (norm.king === 'hot' && mockKingCompat) {
    list = list.filter((b) => HOT_BADGE_PATTERN.test(b.badgeText));
  } else if (norm.king === 'gift') {
    list = list.filter((b) =>
      b.subFilters.includes('gift') || (mockKingCompat && GIFT_BADGE_PATTERN.test(b.badgeText)),
    );
  } else if (norm.king === 'daily') {
    list = list.filter((b) => b.dailyLight === true);
  } else if (norm.king === 'pet') {
    list = list.filter((b) => b.petSafe === true);
  } else if (norm.king === 'season' && norm.season) {
    const seasonKey = norm.season as SeasonKey;
    const seasonBit = (['spring', 'summer', 'autumn', 'winter'] as const).indexOf(seasonKey);
    const months = SEASON_MONTHS[seasonKey];
    list = list.filter((b) => {
      if (!mockKingCompat && typeof b.seasonMask === 'number' && seasonBit >= 0) {
        return Boolean(b.seasonMask & (1 << seasonBit));
      }
      return b.speciesIds.some((id) => {
        const sp = speciesById.get(id);
        return !!sp && sp.peakMonths.some((m) => months.includes(m));
      });
    });
  }
  if (norm.petSafeOnly) {
    list = list.filter((b) => b.petSafe === true);
  }
  if (norm.speciesId) {
    list = list.filter((b) => b.speciesIds.includes(norm.speciesId));
  }
  if (norm.keyword) {
    const words = norm.keyword.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    list = list.filter((b) => {
      const formLabel = FORM_LABEL_MAP[bouquetFormOf(b)] || '';
      const dir = FORM_DIRECTORY_META[bouquetFormOf(b)];
      const uses = SUB_FILTER_TABS.filter((item) => item.id !== 'all' && b.subFilters.includes(item.id));
      const speciesNames = b.speciesIds.map((id) => speciesById.get(id)?.name || '').filter(Boolean);
      const recipeValues = 'recipeSummary' in b && b.recipeSummary ? Object.values(b.recipeSummary) : [];
      const searchable = [
        b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText,
        formLabel, dir?.name, dir?.subtitle, ...uses.map((u) => u.label),
        ...speciesNames, ...recipeValues,
        b.badgeText.includes('长辈') ? '送妈妈 母亲节' : '',
        dir?.aliases,
      ].join(' ').toLowerCase();
      return words.every((word) => searchable.includes(word));
    });
  }

  const strictClusterCap = isDefaultShelfQuery(norm);
  return rankBouquetsForShelf(list, { strictClusterCap });
}

interface LocalCursorPayload {
  readonly version: string;
  readonly queryDigest: string;
  readonly algoVersion: number;
  readonly offset: number;
}

function encodeLocalCursor(payload: LocalCursorPayload): string {
  return `loc:${payload.version}:${payload.queryDigest}:${payload.algoVersion}:${payload.offset}`;
}

function decodeLocalCursor(cursor: string, expectedVersion: string, expectedDigest: string): number {
  if (!cursor.startsWith('loc:')) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法');
  }
  const parts = cursor.split(':');
  if (parts.length !== 5) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法');
  }
  const [, ver, digest, algo, rawOffset] = parts;
  if (ver !== expectedVersion) {
    throw new FloraApiError(ERROR_CODES.SNAPSHOT_STALE, '目录版本已切换，请从首页重新加载');
  }
  if (digest !== expectedDigest || Number(algo) !== CATALOG_ALGO_VERSION) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '筛选条件已变化，请从第一页重新加载');
  }
  const offset = Number(rawOffset);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页偏移不合法');
  }
  return offset;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_LIMIT;
  return Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(limit)));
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
  return { ...page, items: page.items.map(normalizeBouquetRecord) };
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
    const offset = cursor ? decodeLocalCursor(cursor, MOCK_CATALOG_VERSION, queryDigest) : 0;
    const ranked = queryAndRankBouquetsLocal(MOCK_DATA.bouquets, norm, MOCK_DATA.species, true);
    const items = ranked.slice(offset, offset + safeLimit).map(toBouquetSummary);
    const nextOffset = offset + items.length;
    const nextCursor = nextOffset < ranked.length
      ? encodeLocalCursor({
          version: MOCK_CATALOG_VERSION,
          queryDigest,
          algoVersion: CATALOG_ALGO_VERSION,
          offset: nextOffset,
        })
      : null;
    return mockDelay({ version: MOCK_CATALOG_VERSION, items, total: ranked.length, nextCursor });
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

  const offset = cursor ? decodeLocalCursor(cursor, version, queryDigest) : 0;

  // 1. 默认首屏静态快路径（0 DB 读取、0 全库详情读取）
  if (isDefaultShelfQuery(norm) && safeLimit === DEFAULT_PAGE_LIMIT) {
    if (offset === 0) {
      try {
        const first = await getFirstShelfPage();
        if (first && first.version === version) {
          const items = first.page.items.map(toBouquetSummary);
          const nextOffset = items.length;
          const nextCursor = nextOffset < first.page.total
            ? encodeLocalCursor({ version, queryDigest, algoVersion: CATALOG_ALGO_VERSION, offset: nextOffset })
            : null;
          return { version, items, total: first.page.total, nextCursor };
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
          const nextOffset = offset + items.length;
          const nextCursor = nextOffset < pageObj.total
            ? encodeLocalCursor({ version, queryDigest, algoVersion: CATALOG_ALGO_VERSION, offset: nextOffset })
            : null;
          return { version, items, total: pageObj.total, nextCursor };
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
      const nextOffset = offset + items.length;
      const nextCursor = nextOffset < ranked.length
        ? encodeLocalCursor({ version, queryDigest, algoVersion: CATALOG_ALGO_VERSION, offset: nextOffset })
        : null;
      return { version, items, total: ranked.length, nextCursor };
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
        result.set(entry.id, toBouquetSummary(entry.item));
      }
    }
  }
  return result;
}

/** 仅供 Mock 或明确需要全量摘要时使用；严禁拿第一页冒充完整列表 */
export async function listBouquets(query: BouquetListQuery = {}): Promise<BouquetItem[]> {
  if (FEATURES.USE_MOCK_DATA) {
    const norm = normalizeBouquetQuery(query);
    let list = MOCK_DATA.bouquets.filter(isPlantPoolBouquet);
    if (norm.form !== 'all') list = list.filter((b) => matchesBouquetForm(b, norm.form));
    if (norm.sub !== 'all') list = list.filter((b) => b.subFilters.includes(norm.sub as Exclude<BouquetSubFilter, 'all'>));
    if (norm.speciesId) list = list.filter((b) => b.speciesIds.includes(norm.speciesId));
    if (norm.petSafeOnly) list = list.filter((b) => b.petSafe === true);
    if (norm.keyword) {
      const words = norm.keyword.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      list = list.filter((b) => {
        const formLabel = FORM_LABEL_MAP[bouquetFormOf(b)] || '';
        const dir = FORM_DIRECTORY_META[bouquetFormOf(b)];
        const uses = SUB_FILTER_TABS.filter((item) => item.id !== 'all' && b.subFilters.includes(item.id));
        const speciesNames = MOCK_DATA.species.filter((s) => b.speciesIds.includes(s.id)).map((s) => s.name);
        const searchable = [
          b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText,
          formLabel, dir?.name, dir?.subtitle, ...uses.map((u) => u.label),
          ...speciesNames, ...Object.values(b.recipeSummary),
          b.badgeText.includes('长辈') ? '送妈妈 母亲节' : '',
          dir?.aliases,
        ].join(' ').toLowerCase();
        return words.every((w) => searchable.includes(w));
      });
    }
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

export async function getBouquetById(id: string): Promise<BouquetItem | null> {
  if (!id) return null;
  if (FEATURES.USE_MOCK_DATA) {
    const found = MOCK_DATA.bouquets.find((b) => b.id === id) || null;
    return mockDelay(found ? toBouquetDetail(found) : null);
  }
  let knownDetailKey: string | undefined;
  try {
    const idx = await getBouquetsIndex();
    knownDetailKey = idx?.items.find((b) => b.id === id)?.detailKey;
  } catch {
    // 直接走 catalog.detail
  }
  const item = await getCatalogDetailObject<BouquetItem>('bouquet', id, knownDetailKey);
  return item ? toBouquetDetail(item) : null;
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
  return (res.items || []).map(toBouquetSummary);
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
  return (res.items || []).map(toBouquetSummary);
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
