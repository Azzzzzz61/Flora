import {
  CATALOG_ALGO_VERSION,
  HUAJIAN_HOT_SPECIES_IDS,
  HUAJIAN_SEASON_TABS,
  SEASON_MONTHS,
  SPECIES_FILTER_OPTIONS,
  type HuajianSeasonTab,
  type SpeciesFilterOption,
} from '../config/catalog-constants';
import { FEATURES, type SeasonKey } from '../config/features';
import { getSeasonMeta } from '../config/seasons';
import type { Page } from '../types/bouquet';
import type {
  FlowerSpecies,
  HuajianCollection,
  SpeciesCategoryFilter,
  SpeciesFilterKey,
  SpeciesListQuery,
  SpeciesSeasonFilter,
  SpeciesSummary,
  StemSpec,
} from '../types/species';
import { canonicalJson, sha256Text } from '../utils/sha256';
import {
  bootstrapCatalog,
  getCatalogDetailObject,
  getSpeciesIndex,
  invalidateCatalogVersion,
  isCatalogDegraded,
} from './catalog-client';
import { getBouquetById } from './bouquet';
import { MOCK_DATA } from './mock-data';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from './request';

export { HUAJIAN_HOT_SPECIES_IDS, HUAJIAN_SEASON_TABS, type HuajianSeasonTab, type SpeciesFilterOption };

export function getSpeciesFilterOptions(): readonly SpeciesFilterOption[] {
  return SPECIES_FILTER_OPTIONS;
}

type AnySpecies = SpeciesSummary | FlowerSpecies;
const MOCK_SPECIES_VERSION = 'mock-v1';
const DEFAULT_SPECIES_LIMIT = 24;
const MAX_SPECIES_LIMIT = 30;
const GENUS_PATTERN = /^[A-Za-z][A-Za-z-]*$/;

export function extractSpeciesGenus(latin?: string | null): string {
  if (typeof latin !== 'string') return '';
  const scientific = latin.split(' · ')[0].trim();
  if (!scientific) return '';
  const firstWord = scientific.split(/\s+/)[0] || '';
  if (!GENUS_PATTERN.test(firstWord)) return '';
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1).toLowerCase();
}

export function toSpeciesSummary(sp: AnySpecies): SpeciesSummary {
  return {
    id: sp.id,
    category: sp.category,
    name: sp.name,
    latin: sp.latin,
    vibe: sp.vibe,
    shortMeta: sp.shortMeta,
    meaningShort: sp.meaningShort,
    thumbImageKey: sp.thumbImageKey || sp.imageKey,
    imageKey: sp.imageKey,
    orb: sp.orb,
    season: sp.season,
    peakMonths: sp.peakMonths,
    longLasting: sp.longLasting,
    vaseLife: sp.vaseLife,
    careDifficulty: sp.careDifficulty,
    scent: sp.scent,
    petSafe: sp.petSafe,
    petLabel: sp.petLabel,
    tags: sp.tags,
    genus: sp.genus || extractSpeciesGenus(sp.latin),
    bouquetCount: sp.bouquetCount,
    detailKey: sp.detailKey,
  };
}

export function isEvergreenSpecies(sp: Pick<SpeciesSummary, 'peakMonths' | 'season' | 'longLasting' | 'category'>): boolean {
  return sp.peakMonths.length >= 10
    || /四季|全年供应|常青/.test(sp.season)
    || (sp.longLasting === true && sp.category === 'cut-flower');
}

export function matchesSeasonMonths(sp: Pick<SpeciesSummary, 'peakMonths'>, season: SeasonKey): boolean {
  return sp.peakMonths.some((month) => SEASON_MONTHS[season].includes(month));
}

export function filterSpeciesBySeason<T extends Pick<SpeciesSummary, 'id' | 'peakMonths' | 'season' | 'longLasting' | 'category'>>(
  species: readonly T[],
  filter: SpeciesSeasonFilter,
): T[] {
  if (filter === 'all') return [...species];
  if (filter === 'hot') {
    return species
      .filter((sp) => HUAJIAN_HOT_SPECIES_IDS.includes(sp.id))
      .sort((a, b) => HUAJIAN_HOT_SPECIES_IDS.indexOf(a.id) - HUAJIAN_HOT_SPECIES_IDS.indexOf(b.id));
  }
  if (filter === 'evergreen') return species.filter(isEvergreenSpecies);
  return species.filter((sp) => matchesSeasonMonths(sp, filter));
}

function normalizeSpeciesQuery(query: SpeciesListQuery = {}) {
  return {
    category: query.category && query.category !== 'all' ? query.category : 'all',
    filter: query.filter && query.filter !== 'all' ? query.filter : 'all',
    season: query.season || FEATURES.DEFAULT_SEASON,
    seasonTab: query.seasonTab || '',
    keyword: typeof query.keyword === 'string' ? query.keyword.normalize('NFC').trim().slice(0, 40) : '',
  } as const;
}

function querySpeciesLocal<T extends AnySpecies>(
  speciesList: readonly T[],
  norm: ReturnType<typeof normalizeSpeciesQuery>,
): T[] {
  let list = [...speciesList];
  if (norm.category !== 'all') {
    list = list.filter((sp) => sp.category === norm.category);
  }
  if (norm.seasonTab && norm.seasonTab !== 'all') {
    list = filterSpeciesBySeason(list, norm.seasonTab as SpeciesSeasonFilter);
  }
  if (norm.filter !== 'all') {
    const spotlight = getSeasonMeta(norm.season).spotlightSpeciesIds;
    list = list.filter((sp) => {
      switch (norm.filter) {
        case 'seasonal':
          return sp.category === 'cut-flower'
            ? spotlight.includes(sp.id)
            : matchesSeasonMonths(sp, norm.season);
        case 'longLasting':
          return Boolean(sp.longLasting);
        case 'petSafe':
          return sp.petSafe === true;
        default:
          return sp.tags.includes(norm.filter as 'romantic' | 'elder' | 'minimal');
      }
    });
  }
  if (norm.keyword) {
    const query = norm.keyword.toLowerCase();
    const pets = /养宠|猫|狗|宠物/.test(query);
    const foliage = /绿枝|叶材|水养/.test(query);
    const term = pets || foliage ? query.replace(/养宠|猫|狗|宠物|友好|安全|绿枝|叶材|水养|\s/g, '') : query;
    list = list.filter((sp) => {
      if (pets && !sp.petSafe) return false;
      if (foliage && sp.category !== 'foliage') return false;
      if (!term) return true;
      const fullMeaning = 'meaning' in sp ? sp.meaning : '';
      const fullStory = 'story' in sp ? sp.story : '';
      const zodiac = 'zodiac' in sp ? sp.zodiac || '' : '';
      const birthMonth = 'birthMonth' in sp ? sp.birthMonth || '' : '';
      const giftFor = 'giftFor' in sp && Array.isArray(sp.giftFor) ? sp.giftFor : [];
      return (
        sp.vibe.includes(term) ||
        Boolean(sp.shortMeta?.includes(term)) ||
        sp.latin.toLowerCase().includes(query) ||
        sp.name.includes(term) ||
        term.includes(sp.name) ||
        sp.meaningShort.includes(term) ||
        fullMeaning.includes(term) ||
        fullStory.includes(term) ||
        zodiac.includes(term) ||
        birthMonth.includes(term) ||
        giftFor.some((g) => g.includes(term) || term.includes(g)) ||
        (sp.tags.includes('elder') && ['送长辈', '送妈妈', '母亲节'].includes(term))
      );
    });
  }
  return list;
}

function encodeLocalCursor(version: string, queryDigest: string, offset: number): string {
  return `loc:${version}:${queryDigest}:${CATALOG_ALGO_VERSION}:${offset}`;
}

function decodeLocalCursor(cursor: string, version: string, queryDigest: string): number {
  const parts = cursor.split(':');
  if (parts.length !== 5 || parts[0] !== 'loc') {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法');
  }
  const [, ver, digest, algo, rawOffset] = parts;
  if (ver !== version) {
    throw new FloraApiError(ERROR_CODES.SNAPSHOT_STALE, '目录版本已切换，请从首页重新加载');
  }
  if (digest !== queryDigest || Number(algo) !== CATALOG_ALGO_VERSION) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '筛选条件已变化，请重新加载');
  }
  const offset = Number(rawOffset);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '分页偏移不合法');
  }
  return offset;
}

/** 统一分页读取单花摘要（默认 24 上限 30，版本化游标与 40903 校验） */
export async function listSpeciesPage(
  query: SpeciesListQuery = {},
  cursor: string | null = null,
  limit = DEFAULT_SPECIES_LIMIT,
): Promise<Page<SpeciesSummary>> {
  const safeLimit = Math.max(1, Math.min(MAX_SPECIES_LIMIT, Math.floor(limit)));
  const norm = normalizeSpeciesQuery(query);
  const queryDigest = sha256Text(canonicalJson({ kind: 'species', query: norm }));

  if (FEATURES.USE_MOCK_DATA) {
    const offset = cursor ? decodeLocalCursor(cursor, MOCK_SPECIES_VERSION, queryDigest) : 0;
    const filtered = querySpeciesLocal(MOCK_DATA.species, norm);
    const items = filtered.slice(offset, offset + safeLimit).map(toSpeciesSummary);
    const nextOffset = offset + items.length;
    const nextCursor = nextOffset < filtered.length
      ? encodeLocalCursor(MOCK_SPECIES_VERSION, queryDigest, nextOffset)
      : null;
    return mockDelay({ version: MOCK_SPECIES_VERSION, items, total: filtered.length, nextCursor });
  }

  if (isCatalogDegraded() && norm.filter === 'petSafe') {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }

  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) {
    return { version: '', items: [], total: 0, nextCursor: null };
  }
  const version = ptr.version;

  if (cursor && !cursor.startsWith('loc:')) {
    try {
      return await callFlora<Page<SpeciesSummary>>('flora-catalog', 'catalog.page', {
        version,
        kind: 'species',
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

  try {
    const idx = await getSpeciesIndex(ptr);
    if (idx && idx.version === version) {
      const filtered = querySpeciesLocal(idx.items, norm);
      const items = filtered.slice(offset, offset + safeLimit).map(toSpeciesSummary);
      const nextOffset = offset + items.length;
      const nextCursor = nextOffset < filtered.length
        ? encodeLocalCursor(version, queryDigest, nextOffset)
        : null;
      return { version, items, total: filtered.length, nextCursor };
    }
  } catch {
    // 回退至云函数
  }

  try {
    return await callFlora<Page<SpeciesSummary>>(
      'flora-catalog',
      'catalog.page',
      { version, kind: 'species', query: norm, limit: safeLimit },
      { dedupeKey: `spage:${version}:${queryDigest}:${safeLimit}` },
    );
  } catch (error) {
    if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
      invalidateCatalogVersion(version);
    }
    throw error;
  }
}

/** 按 ID 批量获取单花摘要（最多 30 条一批，零全库详情下载） */
export async function getSpeciesSummaries(
  ids: readonly string[],
): Promise<ReadonlyMap<string, SpeciesSummary>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
  const result = new Map<string, SpeciesSummary>();
  if (unique.length === 0) return result;

  if (FEATURES.USE_MOCK_DATA) {
    const byId = new Map(MOCK_DATA.species.map((s) => [s.id, toSpeciesSummary(s)]));
    for (const id of unique) {
      const found = byId.get(id);
      if (found) result.set(id, found);
    }
    return mockDelay(result);
  }

  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return result;

  try {
    const idx = await getSpeciesIndex(ptr);
    if (idx && idx.version === ptr.version) {
      const byId = new Map(idx.items.map((s) => [s.id, toSpeciesSummary(s)]));
      for (const id of unique) {
        const found = byId.get(id);
        if (found) result.set(id, found);
      }
      return result;
    }
  } catch {
    // 回退 batch
  }

  for (let i = 0; i < unique.length; i += MAX_SPECIES_LIMIT) {
    const chunk = unique.slice(i, i + MAX_SPECIES_LIMIT);
    const res = await callFlora<{
      readonly items: readonly { readonly id: string; readonly status: string; readonly item: SpeciesSummary | null }[];
    }>('flora-catalog', 'catalog.batch', { version: ptr.version, kind: 'species', ids: chunk });
    for (const entry of res.items || []) {
      if (entry.status === 'available' && entry.item) {
        result.set(entry.id, toSpeciesSummary(entry.item));
      }
    }
  }
  return result;
}

/** 同属轻量切换索引：仅依赖 SpeciesSummary，绝不拉取全库详情 */
export async function listCultivarSiblingsBySpeciesId(speciesId: string): Promise<SpeciesSummary[]> {
  if (!speciesId) return [];
  let pool: readonly SpeciesSummary[];
  if (FEATURES.USE_MOCK_DATA) {
    pool = MOCK_DATA.species.map(toSpeciesSummary);
  } else {
    const idx = await getSpeciesIndex();
    pool = idx ? idx.items.map(toSpeciesSummary) : [];
  }
  const target = pool.find((item) => item.id === speciesId);
  if (!target) return [];
  const genus = (target.genus || extractSpeciesGenus(target.latin)).toLowerCase();
  if (!genus) return [];
  const siblings = pool.filter((item) => (item.genus || extractSpeciesGenus(item.latin)).toLowerCase() === genus);
  return siblings.length >= 2 ? siblings : [];
}

export async function listSpecies(
  filter: SpeciesFilterKey = 'all',
  season: SeasonKey = FEATURES.DEFAULT_SEASON,
  category: SpeciesCategoryFilter = 'all',
): Promise<FlowerSpecies[]> {
  if (FEATURES.USE_MOCK_DATA) {
    const norm = normalizeSpeciesQuery({ filter, season, category });
    return mockDelay(
      querySpeciesLocal(MOCK_DATA.species, norm).map((sp) => ({
        ...sp,
        thumbImageKey: sp.thumbImageKey || sp.imageKey,
      })),
    );
  }
  const idx = await getSpeciesIndex();
  const norm = normalizeSpeciesQuery({ filter, season, category });
  const filtered = querySpeciesLocal(idx?.items || [], norm);
  return filtered.map((s) => ({
    ...s,
    meaning: s.meaningShort,
    story: '',
    giftFor: [],
    careSteps: [],
    buyingTips: [],
    rescueTips: [],
    vaseStyling: '',
    alternatives: [],
    relatedBouquetIds: [],
  }));
}

export async function listHuajianCollections(season: SeasonKey): Promise<readonly HuajianCollection[]> {
  const meta = getSeasonMeta(season);
  if (FEATURES.USE_MOCK_DATA) {
    return mockDelay(
      MOCK_DATA.huajianCollections.map((item) =>
        item.filter === 'seasonal'
          ? { ...item, previewSpeciesIds: meta.spotlightSpeciesIds.slice(0, 2), subtitle: meta.shortLabel + '日鲜花与绿枝' }
          : item,
      ),
    );
  }
  const idx = await getSpeciesIndex();
  const all = idx?.items || [];
  const existing = new Set(all.map((s) => s.id));
  const pickExisting = (candidates: readonly string[]) => candidates.filter((id) => existing.has(id)).slice(0, 2);
  const petCount = all.filter((s) => s.petSafe).length;
  return [
    {
      id: 'pets',
      title: '猫狗友好花单',
      subtitle: `${petCount} 种切花与绿枝`,
      badge: '养宠安心',
      category: 'all',
      filter: 'petSafe',
      tone: 'mint',
      previewSpeciesIds: pickExisting(all.filter((s) => s.petSafe).map((s) => s.id)),
    },
    {
      id: 'branches',
      title: '懒人瓶插绿枝',
      subtitle: '耐放观叶绿枝',
      badge: '水养常青',
      category: 'foliage',
      filter: 'longLasting',
      tone: 'sage',
      previewSpeciesIds: pickExisting(all.filter((s) => s.category === 'foliage').map((s) => s.id)),
    },
    {
      id: 'season',
      title: '当季正美花单',
      subtitle: meta.shortLabel + '日鲜花与绿枝',
      badge: '当季限定',
      category: 'all',
      filter: 'seasonal',
      tone: 'blush',
      previewSpeciesIds: pickExisting(meta.spotlightSpeciesIds),
    },
  ];
}

export async function getSeasonalSpecies(
  season: SeasonKey = FEATURES.DEFAULT_SEASON,
): Promise<FlowerSpecies[]> {
  const flowers = await listSpecies('seasonal', season, 'cut-flower');
  const ids = getSeasonMeta(season).spotlightSpeciesIds;
  return flowers.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

export async function getSpeciesById(id: string): Promise<FlowerSpecies | null> {
  if (!id) return null;
  if (FEATURES.USE_MOCK_DATA) {
    const found = MOCK_DATA.species.find((sp) => sp.id === id) || null;
    return mockDelay(found ? { ...found, thumbImageKey: found.thumbImageKey || found.imageKey } : null);
  }
  let knownDetailKey: string | undefined;
  try {
    const idx = await getSpeciesIndex();
    knownDetailKey = idx?.items.find((s) => s.id === id)?.detailKey;
  } catch {
    // 回退云函数
  }
  return getCatalogDetailObject<FlowerSpecies>('species', id, knownDetailKey);
}

/** 按束读取单材分卡（Cloud 模式必带 bouquetId 或从已取花束详情中查找） */
export async function getStemSpecById(stemId: string, bouquetId?: string): Promise<StemSpec | null> {
  if (!stemId) return null;
  if (FEATURES.USE_MOCK_DATA) {
    if (bouquetId) {
      const target = MOCK_DATA.bouquets.find((b) => b.id === bouquetId);
      const hit = target?.stems.find((s) => s.id === stemId) || null;
      return mockDelay(hit);
    }
    for (const bouquet of MOCK_DATA.bouquets) {
      const found = bouquet.stems.find((s) => s.id === stemId);
      if (found) return mockDelay(found);
    }
    return mockDelay(null);
  }
  if (!bouquetId) return null;
  const bouquet = await getBouquetById(bouquetId);
  const fromDetail = bouquet?.stems.find((s) => s.id === stemId);
  if (fromDetail) return fromDetail;
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return null;
  try {
    const res = await callFlora<{ readonly item: StemSpec }>('flora-catalog', 'catalog.detail', {
      version: ptr.version,
      kind: 'stem',
      id: stemId,
      bouquetId,
    });
    return res.item || null;
  } catch (error) {
    if (error instanceof FloraApiError && error.code === ERROR_CODES.NOT_FOUND) return null;
    throw error;
  }
}
