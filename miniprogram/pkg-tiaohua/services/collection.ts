import type { FloraAppOption } from '../../app';
import { COLLECTION_CHANNELS, normalizeCollectionChannel, SEASON_MONTHS } from '../../config/catalog-constants';
import { FEATURES, type SeasonKey } from '../../config/features';
import { getSeasonMeta, SEASON_ORDER } from '../../config/seasons';
import { rankBouquetsForShelf, toBouquetSummary } from '../../services/bouquet';
import { bootstrapCatalog, getBouquetsIndex, getSpeciesIndex, isCatalogDegraded } from '../../services/catalog-client';
import { MOCK_DATA } from '../../services/mock-data';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord } from '../../types/bouquet';
import type { BouquetItem, BouquetSummary } from '../../types/bouquet';
import type { CollectionPage, CollectionQuery, CollectionSubTabKey } from '../../types/collection';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import { resolveBouquetColorFamily } from './scene-picker';

type Bouquet = BouquetSummary | BouquetItem;
type Species = SpeciesSummary | FlowerSpecies;
type SpeciesMap = ReadonlyMap<string, Species>;
const PAGE_SIZE = 12;
const FESTIVE_STYLES = new Set([
  'acrylic-case', 'organza-lace', 'hatbox-bucket', 'blindbox-wing', 'christmas-knit', 'faux-fur',
]);

// 旧样本没有主花索引，仅由明确标为主花的分卡还原。摘要缺失时绝不借用全束花材。
function withMainSpecies(b: Bouquet): Bouquet {
  if (b.mainSpeciesIds || !('stems' in b)) return b;
  const ids = b.stems.filter(s => s.role === 'main').map(s => s.speciesId).filter((id): id is string => !!id);
  return { ...b, mainSpeciesIds: [...new Set(ids)].sort() };
}

// 同等防疲劳条件下，让主题最明确的款式优先，组内保留原索引顺序。
function leadWith(list: readonly Bouquet[], preferred: (b: Bouquet) => boolean): Bouquet[] {
  const front: Bouquet[] = [];
  const rest: Bouquet[] = [];
  for (const b of list) (preferred(b) ? front : rest).push(b);
  return front.concat(rest);
}

function seasonalBouquets(pool: readonly Bouquet[], species: SpeciesMap, season: SeasonKey): Bouquet[] {
  const spotlight = getSeasonMeta(season).spotlightSpeciesIds;
  const months = SEASON_MONTHS[season];
  const featured = leadWith(
    pool.filter(b => b.mainSpeciesIds?.some(id => spotlight.includes(id))),
    b => {
      const ids = b.mainSpeciesIds;
      if (ids?.length !== 1) return false;
      const peak = species.get(ids[0])?.peakMonths;
      return !!peak && months.every(month => peak.includes(month));
    },
  );
  // 补选阈值固定为一屏，不能随分页参数改变候选集。
  if (featured.length >= PAGE_SIZE) return featured;
  const selected = new Set(featured);
  return featured.concat(pool.filter(b => !selected.has(b) && b.mainSpeciesIds?.some(id => {
    const peak = species.get(id)?.peakMonths;
    return peak && peak.length <= 6 && peak.some(month => months.includes(month));
  })));
}

function matchesFestival(b: Bouquet, species: SpeciesMap, tab: CollectionSubTabKey): boolean {
  if (b.dailyLight) return false;
  const names = b.mainSpeciesIds?.map(id => species.get(id)?.name).join(' ') || '';
  const rose = /玫瑰|月季/.test(names);
  const maternal = /康乃馨|芍药|蝴蝶兰/.test(names);
  const winter = /冬青|松枝|冷杉|诺贝松|雪松/.test(names)
    || b.wrappingStyle === 'christmas-knit' || b.wrappingStyle === 'faux-fur';
  const giftForm = b.form === 'hand-basket' || b.form === 'hug-bucket' || b.form === 'gift-box';
  const badge = b.badgeText;
  const festive = giftForm || FESTIVE_STYLES.has(b.wrappingStyle || '') || rose || maternal || winter
    || /礼|节庆|限定|告白|表白|求婚|浪漫|纪念|生日|母亲|妈妈|长辈|感恩|圣诞|冬日/.test(badge);
  if (!festive || tab === 'all') return festive;

  const color = resolveBouquetColorFamily(b, species);
  switch (tab) {
    case 'romance':
      return rose || /告白|表白|求婚|浪漫/.test(badge)
        || (b.wrappingStyle === 'organza-lace' && (color === 'pink' || color === 'crimson'));
    case 'mothers':
      return maternal || /母亲|妈妈|长辈|感恩/.test(badge)
        || (giftForm && ['pink', 'peach', 'cream'].includes(color));
    case 'birthday':
      return giftForm || color === 'peach' || /生日|纪念|明亮|元气/.test(badge);
    case 'winter-fest':
      return winter || /圣诞|冬日/.test(badge) || b.wrappingPalette === 'crimson-red' || color === 'crimson';
    default:
      return false;
  }
}

function festivalFocus(b: Bouquet, tab: CollectionSubTabKey): boolean {
  switch (tab) {
    case 'romance': return /红玫|粉玫|告白|求婚/.test(b.shortName + b.badgeText);
    case 'mothers': return /康乃馨|芍药|蝶兰/.test(b.shortName);
    case 'birthday': return /生日|蛋糕|纪念/.test(b.shortName + b.badgeText);
    case 'winter-fest': return b.wrappingStyle === 'christmas-knit' || /圣诞|冬青|松枝/.test(b.shortName);
    default: return b.form === 'hug-bucket' || b.form === 'gift-box';
  }
}

function matchesCool(b: Bouquet, species: SpeciesMap, tab: CollectionSubTabKey): boolean {
  const palette = b.wrappingPalette;
  const color = b.mainSpeciesIds?.length ? resolveBouquetColorFamily(b, species) : '';
  if (b.wrappingStyle === 'organza-lace' && (palette === 'blush-pink' || color === 'pink')) return false;
  const black = palette === 'dark-black' || /黑纸|黑系|曜石|黑金|酷黑|暗黑/.test(b.badgeText);
  const blue = palette === 'pastel-blue' || palette === 'lavender' || color === 'cool';
  const red = palette === 'crimson-red' || color === 'crimson';
  const minimal = palette === 'bare-stem' || palette === 'kraft-oat' || b.wrappingStyle === 'french-minimal';
  switch (tab) {
    case 'obsidian': return black;
    case 'blue-violet': return blue;
    case 'crimson': return red;
    case 'minimal': return minimal;
    case 'all': return black || blue || red || minimal || color === 'green';
    default: return false;
  }
}

function rankCollection(bouquets: readonly Bouquet[], speciesList: readonly Species[], query: CollectionQuery) {
  const pool = bouquets.filter(b => b.materialType !== 'artificial').map(b => withMainSpecies(normalizeBouquetRecord(b)));
  const tab = query.subTab ?? 'all';
  const species: SpeciesMap = new Map(speciesList.map(s => [s.id, s]));
  let list: Bouquet[];
  switch (normalizeCollectionChannel(query.channel)) {
    case 'daily':
      list = pool.filter(b => b.dailyLight === true && (tab === 'all'
        || (tab === 'long' && b.subFilters.includes('long'))
        || ((tab === 'mini-bouquet' || tab === 'table-vase') && b.form === tab)));
      if (tab === 'all') list = leadWith(list, b => b.form === 'mini-bouquet');
      break;
    case 'festival':
      list = leadWith(pool.filter(b => matchesFestival(b, species, tab)), b => festivalFocus(b, tab));
      break;
    case 'season': {
      const season = SEASON_ORDER.find(key => key === tab) ?? query.season ?? FEATURES.DEFAULT_SEASON;
      list = seasonalBouquets(pool, species, season);
      break;
    }
    case 'cool':
      list = pool.filter(b => matchesCool(b, species, tab));
      if (tab === 'all') {
        list = leadWith(list, b => /黑纸|黑纱|暗红|酒红|冰蓝|宝蓝|雾蓝|曜黑/.test(b.shortName));
        list = leadWith(list, b => b.wrappingPalette === 'dark-black');
      }
      break;
    case 'pet':
      list = pool.filter(b => b.petSafe === true && (tab === 'all' || tab === b.form));
      if (tab === 'all') list = leadWith(list, b => matchesBouquetForm(b, 'bouquet'));
      break;
  }
  return rankBouquetsForShelf(list, { strictClusterCap: true });
}

function collectionPage(
  ranked: readonly Bouquet[], query: CollectionQuery, catalog: readonly Bouquet[] = [],
): CollectionPage {
  let subTabs = COLLECTION_CHANNELS.find(c => c.key === query.channel)?.subTabs ?? [];
  if (query.channel === 'pet') {
    const available = new Set<CollectionSubTabKey>(['all']);
    for (const b of catalog) {
      if (b.materialType !== 'artificial' && b.petSafe === true) available.add(bouquetFormOf(b));
    }
    subTabs = subTabs.filter(tab => available.has(tab.key));
  }
  const offset = Number.isFinite(query.offset) ? Math.max(0, Math.floor(query.offset ?? 0)) : 0;
  const limit = Number.isFinite(query.limit) ? Math.max(1, Math.floor(query.limit ?? PAGE_SIZE)) : PAGE_SIZE;
  const items = ranked.slice(offset, offset + limit).map(toBouquetSummary);
  return { subTabs, items, totalMatched: ranked.length, hasMore: offset + items.length < ranked.length, offset, limit };
}

export function queryCollectionBouquets(
  bouquets: readonly Bouquet[],
  speciesList: readonly Species[],
  query: CollectionQuery,
): CollectionPage {
  return collectionPage(rankCollection(bouquets, speciesList, query), query, bouquets);
}

function assertPetAvailable(query: CollectionQuery): void {
  if (query.channel === 'pet' && isCatalogDegraded()) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }
}

// 只复用最近一次不可变索引的完整排序，续页无需重复打散。切版或换筛选即失效。
let lastShelf: {
  bouquets: readonly BouquetSummary[];
  species: readonly SpeciesSummary[];
  key: string;
  ranked: readonly Bouquet[];
} | undefined;

export async function listCollectionBouquetPage(query: CollectionQuery): Promise<CollectionPage> {
  if (query.channel === 'season' && !query.season && typeof getApp === 'function') {
    query = { ...query, season: getApp<FloraAppOption>().globalData.season };
  }
  assertPetAvailable(query);
  if (FEATURES.USE_MOCK_DATA) {
    return queryCollectionBouquets(MOCK_DATA.bouquets, MOCK_DATA.species, query);
  }

  const ptr = await bootstrapCatalog();
  assertPetAvailable(query);
  if (ptr.empty || !ptr.version) return collectionPage([], query);
  const [bouquets, species] = await Promise.all([getBouquetsIndex(ptr), getSpeciesIndex(ptr)]);
  assertPetAvailable(query);
  if (!bouquets || !species || bouquets.version !== ptr.version || species.version !== ptr.version) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '专题目录暂不可用，请稍后重试');
  }
  const key = [ptr.version, query.channel, query.subTab, query.season].join('|');
  if (!lastShelf || lastShelf.bouquets !== bouquets.items || lastShelf.species !== species.items || lastShelf.key !== key) {
    lastShelf = {
      bouquets: bouquets.items, species: species.items, key,
      ranked: rankCollection(bouquets.items, species.items, query),
    };
  }
  return collectionPage(lastShelf.ranked, query, bouquets.items);
}
