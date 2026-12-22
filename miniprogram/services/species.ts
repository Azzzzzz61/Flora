import { FEATURES, type SeasonKey } from '../config/features';
import { getSeasonMeta } from '../config/seasons';
import { HUAJIAN_COLLECTIONS, MOCK_SPECIES, SPECIES_FILTER_OPTIONS, type SpeciesFilterOption } from '../mock/species';
import { MOCK_BOUQUETS } from '../mock/bouquets';
import type {
  FlowerSpecies,
  HuajianCollection,
  SpeciesCategoryFilter,
  SpeciesFilterKey,
  SpeciesSeasonFilter,
  StemSpec,
} from '../types/species';
import { apiRequest, mockDelay } from './request';

export function getSpeciesFilterOptions(): readonly SpeciesFilterOption[] {
  return SPECIES_FILTER_OPTIONS;
}

const seasonMonths: Record<SeasonKey, readonly number[]> = {
  spring: [3, 4, 5], summer: [6, 7, 8], autumn: [9, 10, 11], winter: [12, 1, 2],
};

export interface HuajianSeasonTab {
  readonly key: SpeciesSeasonFilter;
  readonly label: string;
}

/** 花鉴首页顶部「时令花历」7 项分类（顺序即横滑展示顺序） */
export const HUAJIAN_SEASON_TABS: readonly HuajianSeasonTab[] = [
  { key: 'all', label: '全部' },
  { key: 'hot', label: '热门' },
  { key: 'spring', label: '春花' },
  { key: 'summer', label: '夏花' },
  { key: 'autumn', label: '秋韵' },
  { key: 'winter', label: '冬枝' },
  { key: 'evergreen', label: '四季常有' },
];

/** 花鉴「热门」固定精选：站内人气最高、最常买最常查的经典花材与绿枝（不随季节皮肤变化）。 */
export const HUAJIAN_HOT_SPECIES_IDS: readonly string[] = [
  'rose', 'peony', 'tulip', 'ranunculus', 'pieris',
  'eucalyptus', 'spiraea', 'hydrangea', 'sunflower', 'lisianthus',
];

/** 全年稳定供应 / 超长待机的常青花材，用于「四季常有」分类。 */
export function isEvergreenSpecies(sp: FlowerSpecies): boolean {
  return sp.peakMonths.length >= 10
    || /四季|全年供应|常青/.test(sp.season)
    || (sp.longLasting === true && sp.category === 'cut-flower');
}

export function matchesSeasonMonths(sp: FlowerSpecies, season: SeasonKey): boolean {
  return sp.peakMonths.some(month => seasonMonths[season].includes(month));
}

/**
 * 花鉴「时令花历」纯筛选函数：
 * - all：全部花材；
 * - hot：固定经典热门精选 8–10 种，不受当前四季流雾主题影响；
 * - spring / summer / autumn / winter：按 peakMonths 与季节月份真实相交；
 * - evergreen：全年稳定供应或常青花材。
 */
export function filterSpeciesBySeason(
  species: readonly FlowerSpecies[],
  filter: SpeciesSeasonFilter
): FlowerSpecies[] {
  if (filter === 'all') return [...species];
  if (filter === 'hot') {
    return species
      .filter(sp => HUAJIAN_HOT_SPECIES_IDS.includes(sp.id))
      .sort((a, b) => HUAJIAN_HOT_SPECIES_IDS.indexOf(a.id) - HUAJIAN_HOT_SPECIES_IDS.indexOf(b.id));
  }
  if (filter === 'evergreen') return species.filter(isEvergreenSpecies);
  return species.filter(sp => matchesSeasonMonths(sp, filter));
}

export async function listSpecies(
  filter: SpeciesFilterKey = 'all',
  season: SeasonKey = FEATURES.DEFAULT_SEASON,
  category: SpeciesCategoryFilter = 'all'
): Promise<FlowerSpecies[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FlowerSpecies[]>({ path: '/v1/species', data: { filter, season, category } });
  }

  const spotlight = getSeasonMeta(season).spotlightSpeciesIds;
  return mockDelay(MOCK_SPECIES.filter(sp => {
    if (category !== 'all' && sp.category !== category) return false;
    switch (filter) {
      case 'all': return true;
      case 'seasonal': return sp.category === 'cut-flower'
        ? spotlight.includes(sp.id)
        : matchesSeasonMonths(sp, season);
      case 'longLasting': return !!sp.longLasting;
      case 'petSafe': return sp.petSafe;
      default: return sp.tags.includes(filter);
    }
  }));
}

export async function listHuajianCollections(season: SeasonKey): Promise<readonly HuajianCollection[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<HuajianCollection[]>({ path: '/v1/species/collections', data: { season } });
  }
  const meta = getSeasonMeta(season);
  return mockDelay(HUAJIAN_COLLECTIONS.map(item => item.filter === 'seasonal'
    ? { ...item, previewSpeciesIds: meta.spotlightSpeciesIds.slice(0, 2), subtitle: meta.shortLabel + '日鲜花与绿枝' }
    : item));
}

export async function getSeasonalSpecies(
  season: SeasonKey = FEATURES.DEFAULT_SEASON
): Promise<FlowerSpecies[]> {
  const flowers = await listSpecies('seasonal', season, 'cut-flower');
  const ids = getSeasonMeta(season).spotlightSpeciesIds;
  return flowers.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

export async function getSpeciesById(id: string): Promise<FlowerSpecies | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FlowerSpecies | null>({ path: `/v1/species/${encodeURIComponent(id)}` });
  }
  const found = MOCK_SPECIES.find((sp) => sp.id === id) || null;
  return mockDelay(found);
}

export async function getStemSpecById(stemId: string): Promise<StemSpec | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<StemSpec | null>({ path: `/v1/stems/${encodeURIComponent(stemId)}` });
  }
  for (const bouquet of MOCK_BOUQUETS) {
    const found = bouquet.stems.find((s) => s.id === stemId);
    if (found) return mockDelay(found);
  }
  return mockDelay(null);
}
