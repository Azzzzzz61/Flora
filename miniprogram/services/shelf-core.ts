import type { SeasonKey } from '../config/features';
import type { BouquetItem, BouquetListQuery, BouquetSubFilter, BouquetSummary } from '../types/bouquet';
import type { SpeciesSummary } from '../types/species';

type AnyBouquet = BouquetSummary | BouquetItem;
type SpeciesList = readonly Pick<SpeciesSummary, 'id' | 'name' | 'peakMonths'>[];

export function splitPetQuery(text: string) {
  const requirePetSafe = /猫狗|养宠|宠物|猫|狗/.test(text);
  return { requirePetSafe, text: requirePetSafe ? text.replace(/猫狗|养宠|宠物|猫|狗|友好|安全/g, ' ').trim() : text };
}

export interface ShelfRankOptions {
  readonly strictClusterCap?: boolean;
  readonly windowSize?: number;
}

// 仅类型依赖。微信与 Node 入口分别传入形态和词表，核心不加载平台服务。
export function createShelfCore(
  { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord }: Pick<typeof import('../types/bouquet'),
    'bouquetFormOf' | 'matchesBouquetForm' | 'normalizeBouquetRecord'>,
  { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS }: Pick<typeof import('../config/catalog-constants'),
    'FORM_LABEL_MAP' | 'FORM_DIRECTORY_META' | 'SUB_FILTER_TABS' | 'SEASON_MONTHS'>,
) {
  const DEFAULT_WINDOW_SIZE = 4;
  const FRONT_CLUSTER_CAP = 2;
  const HOT_BADGE_PATTERN = /爆款|人气|热推|热选/;
  const GIFT_BADGE_PATTERN = /礼|生日|送|闺蜜/;

  const isPlantPoolBouquet = (b: AnyBouquet): boolean => Boolean(b && typeof b === 'object' && b.materialType !== 'artificial');

  function extractMainSpeciesIds(item: AnyBouquet): string[] {
    if (Array.isArray(item?.mainSpeciesIds) && item.mainSpeciesIds.length > 0) {
      const clean = new Set<string>();
      for (const rawId of item.mainSpeciesIds) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (id) clean.add(id);
      }
      if (clean.size > 0) return [...clean].sort();
    }
    const main = new Set<string>();
    const all = new Set<string>();
    if (item && 'stems' in item && Array.isArray(item.stems)) {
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
    for (const rawId of item?.speciesIds || []) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (id) fallback.add(id);
    }
    return [...fallback].sort();
  }

  function deriveBouquetClusterKey(item: AnyBouquet): string {
    if (typeof item?.clusterKey === 'string' && item.clusterKey.trim()) {
      return normalizeBouquetRecord(item).clusterKey?.trim() || '';
    }
    const mainIds = extractMainSpeciesIds(item);
    return `${item ? bouquetFormOf(item) : ''}::${mainIds.join('+')}`;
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
  function rankBouquetsForShelf<T extends AnyBouquet>(
    items: readonly T[],
    options: ShelfRankOptions = {},
  ): T[] {
    if (!Array.isArray(items)) return [];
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
  function pickSimilarBouquets<T extends AnyBouquet>(
    bouquetId: string,
    catalog: readonly T[],
    limit = 4,
  ): T[] {
    const maxItems = Math.max(0, Math.floor(limit));
    if (!bouquetId || maxItems === 0 || !Array.isArray(catalog)) return [];
    const target = catalog.find((item) => item && item.id === bouquetId && isPlantPoolBouquet(item));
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
      petSafeOnly: Boolean(query.petSafeOnly) || splitPetQuery(query.keyword || '').requirePetSafe,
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

  function filterBouquets<T extends AnyBouquet>(
    catalog: readonly T[],
    norm: ReturnType<typeof normalizeBouquetQuery>,
    speciesList: SpeciesList,
    mockKingCompat: boolean,
  ): T[] {
    const speciesById = new Map(speciesList.map((sp) => [sp.id, sp]));
    let list = catalog.filter(isPlantPoolBouquet);

    if (norm.form !== 'all') {
      list = list.filter((b) => matchesBouquetForm(b, norm.form));
    }
    if (norm.sub !== 'all') {
      list = list.filter((b) => Array.isArray(b.subFilters) && b.subFilters.includes(norm.sub as Exclude<BouquetSubFilter, 'all'>));
    }
    if (norm.king === 'hot' && mockKingCompat) {
      list = list.filter((b) => HOT_BADGE_PATTERN.test(b.badgeText));
    } else if (norm.king === 'gift') {
      list = list.filter((b) =>
        Array.isArray(b.subFilters) && b.subFilters.includes('gift') || (mockKingCompat && GIFT_BADGE_PATTERN.test(b.badgeText)),
      );
    } else if (norm.king === 'daily') {
      list = list.filter((b) => b.dailyLight === true);
    } else if (norm.king === 'pet') {
      list = list.filter((b) => b.petSafe === true);
    } else if (norm.king === 'season' && norm.season) {
      const seasonKey = norm.season as SeasonKey;
      const seasonBit = (['spring', 'summer', 'autumn', 'winter'] as const).indexOf(seasonKey);
      const months = SEASON_MONTHS[seasonKey];
      if (seasonBit >= 0) list = list.filter((b) => {
        if (!mockKingCompat && typeof b.seasonMask === 'number') {
          return Boolean(b.seasonMask & (1 << seasonBit));
        }
        return Array.isArray(b.speciesIds) && b.speciesIds.some((id) => {
          const sp = speciesById.get(id);
          return Array.isArray(sp?.peakMonths) && sp.peakMonths.some((m) => months.includes(m));
        });
      });
    }
    if (norm.petSafeOnly) {
      list = list.filter((b) => b.petSafe === true);
    }
    if (norm.speciesId) {
      list = list.filter((b) => Array.isArray(b.speciesIds) && b.speciesIds.includes(norm.speciesId));
    }
    if (norm.keyword) {
      const words = splitPetQuery(norm.keyword).text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      list = list.filter((b) => {
        const formLabel = FORM_LABEL_MAP[bouquetFormOf(b)] || '';
        const dir = FORM_DIRECTORY_META[bouquetFormOf(b)];
        const uses = SUB_FILTER_TABS.filter((item) => item.id !== 'all' && Array.isArray(b.subFilters) && b.subFilters.includes(item.id));
        const speciesNames = (b.speciesIds || []).map((id) => speciesById.get(id)?.name || '').filter(Boolean);
        const recipeValues = 'recipeSummary' in b && b.recipeSummary ? Object.values(b.recipeSummary) : [];
        const searchable = [
          b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText,
          formLabel, dir?.name, dir?.subtitle, ...uses.map((u) => u.label),
          ...speciesNames, ...recipeValues,
          String(b.badgeText || '').includes('长辈') ? '送妈妈 母亲节' : '',
          dir?.aliases,
          b.petSafe === true ? '猫狗友好 养宠友好 养宠安全 宠物安全 宠物友好' : '',
        ].join(' ').toLowerCase();
        return words.every((word) => searchable.includes(word));
      });
    }

    return list;
  }

  function queryAndRankBouquetsLocal<T extends AnyBouquet>(
    catalog: readonly T[], norm: ReturnType<typeof normalizeBouquetQuery>, speciesList: SpeciesList, mockKingCompat = false,
  ): T[] {
    return rankBouquetsForShelf(filterBouquets(catalog, norm, speciesList, mockKingCompat), {
      strictClusterCap: isDefaultShelfQuery(norm),
    });
  }

  return {
    isPlantPoolBouquet, extractMainSpeciesIds, deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets,
    normalizeBouquetQuery, isDefaultShelfQuery, filterBouquets, queryAndRankBouquetsLocal,
  };
}
