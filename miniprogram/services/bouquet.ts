import { MOCK_SPECIES } from '../mock/species';
import { FEATURES } from '../config/features';
import {
  BOUQUET_FORM_DIRECTORY,
  FORM_TABS,
  MOCK_BOUQUETS,
  RECIPE_PREF_OPTIONS,
  SUB_FILTER_TABS,
} from '../mock/bouquets';
import type {
  BouquetFormDirectoryItem,
  BouquetFormFilter,
  BouquetItem,
  BouquetListQuery,
  BouquetRecipeCard,
  BouquetSubFilter,
  RecipePrefTag,
} from '../types/bouquet';
import { apiRequest, mockDelay } from './request';

export function getFormTabs(): readonly { readonly id: BouquetFormFilter; readonly label: string }[] {
  return FORM_TABS;
}

export function getSubFilterTabs(): readonly { readonly id: BouquetSubFilter; readonly label: string }[] {
  return SUB_FILTER_TABS;
}

export function getFormDirectory(): readonly BouquetFormDirectoryItem[] {
  return BOUQUET_FORM_DIRECTORY;
}

export function getRecipePrefOptions(): readonly RecipePrefTag[] {
  return RECIPE_PREF_OPTIONS;
}

const isPlantPoolBouquet = (b: BouquetItem): boolean => b.materialType !== 'artificial';

export async function listBouquets(query: BouquetListQuery = {}): Promise<BouquetItem[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    const items = await apiRequest<BouquetItem[]>({
      path: '/v1/bouquets',
      data: {
        form: query.form || 'all',
        sub: query.sub || 'all',
        speciesId: query.speciesId || '',
        q: query.keyword || '',
      },
    });
    return items.filter(isPlantPoolBouquet);
  }

  let list = MOCK_BOUQUETS.filter(isPlantPoolBouquet);
  if (query.form && query.form !== 'all') {
    list = list.filter((b) => b.form === query.form);
  }
  if (query.sub && query.sub !== 'all') {
    const sub = query.sub;
    list = list.filter((b) => b.subFilters.includes(sub));
  }
  if (query.speciesId) {
    const spId = query.speciesId;
    list = list.filter((b) => b.speciesIds.includes(spId));
  }
  if (query.keyword?.trim()) {
    const words = query.keyword.trim().toLowerCase().split(/\s+/);
    list = list.filter(b => {
      const form = FORM_TABS.find(item => item.id === b.form)?.label;
      const directory = BOUQUET_FORM_DIRECTORY.find(item => item.id === b.form);
      const uses = SUB_FILTER_TABS.filter(item => item.id !== 'all' && b.subFilters.includes(item.id));
      const species = MOCK_SPECIES.filter(s => b.speciesIds.includes(s.id));
      const searchable = [
        b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText,
        form, directory?.name, directory?.subtitle, ...uses.map(item => item.label),
        ...species.map(s => s.name), ...Object.values(b.recipeSummary),
        b.badgeText.includes('长辈') ? '送妈妈 母亲节' : '',
        b.form === 'mini' ? '小花束 迷你花束' : '',
      ].join(' ').toLowerCase();
      return words.every(word => searchable.includes(word));
    });
  }
  return mockDelay(list);
}

export async function getBouquetById(id: string): Promise<BouquetItem | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<BouquetItem | null>({ path: `/v1/bouquets/${encodeURIComponent(id)}` });
  }
  const found = MOCK_BOUQUETS.find((b) => b.id === id) || null;
  return mockDelay(found);
}

function cleanSummaryText(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export async function getRecipeCardByBouquetId(
  bouquetId: string,
  overrides?: {
    readonly selectedPrefs?: readonly RecipePrefTag[];
    readonly customNote?: string;
    readonly greeting?: string;
    readonly budget?: string;
    readonly pickupTime?: string;
  }
): Promise<BouquetRecipeCard | null> {
  const bouquet = await getBouquetById(bouquetId);
  if (!bouquet) {
    return null;
  }
  return {
    bouquetId: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    sizeSpec: bouquet.sizeSpec,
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
    greeting: overrides?.greeting ?? bouquet.defaultGreeting,
    budget: overrides?.budget ?? '',
    pickupTime: overrides?.pickupTime ?? '',
  };
}

export interface ShelfRankOptions {
  readonly strictClusterCap?: boolean;
  readonly windowSize?: number;
}

interface RankEntry {
  readonly item: BouquetItem;
  readonly origIndex: number;
  readonly clusterKey: string;
  readonly wrappingPalette: string;
  readonly wrappingStyle: string;
  readonly toneLabel: string;
  readonly isPrimary: boolean;
}

const DEFAULT_WINDOW_SIZE = 4;
const FRONT_CLUSTER_CAP = 2;

function extractMainSpeciesIds(item: BouquetItem): string[] {
  const main = new Set<string>();
  const all = new Set<string>();
  for (const stem of item.stems || []) {
    const id = typeof stem?.speciesId === 'string' ? stem.speciesId.trim() : '';
    if (!id) continue;
    all.add(id);
    if (stem.role === 'main') main.add(id);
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

export function deriveBouquetClusterKey(item: BouquetItem): string {
  if (typeof item.clusterKey === 'string' && item.clusterKey.trim()) {
    return item.clusterKey.trim();
  }
  const mainIds = extractMainSpeciesIds(item);
  return `${item.form}::${mainIds.join('+')}`;
}

function spreadEntriesWithWindow(
  entries: readonly RankEntry[],
  strictClusterCap: boolean,
  windowSize: number,
  initialPlaced: readonly RankEntry[] = [],
): RankEntry[] {
  if (entries.length <= 1) return [...entries];
  const remaining = [...entries];
  const placed: RankEntry[] = [];
  const recentBuffer: RankEntry[] = initialPlaced.slice(-windowSize);

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    const recent = recentBuffer.slice(-windowSize);

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let penalty = 0;
      for (let j = 0; j < recent.length; j += 1) {
        const prev = recent[j];
        const dist = recent.length - j; // 1 = immediately previous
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
        if (strictClusterCap && cand.item.form === prev.item.form) {
          pairPenalty += 15;
        }
        if (pairPenalty > 0) {
          const recencyWeight = 1 + (windowSize - dist) * 0.05;
          penalty += pairPenalty * recencyWeight;
        }
      }
      const primaryBonus = strictClusterCap && cand.isPrimary ? 5 : 0;
      const score = -penalty + primaryBonus;
      if (
        score > bestScore ||
        (score === bestScore && cand.origIndex < remaining[bestIdx].origIndex)
      ) {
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

/** 挑花货架三因子防疲劳打散排序（纯函数、确定性输出） */
export function rankBouquetsForShelf(
  items: readonly BouquetItem[],
  options: ShelfRankOptions = {},
): BouquetItem[] {
  const pool = items.filter(isPlantPoolBouquet);
  if (pool.length <= 1) return [...pool];
  const strictClusterCap = Boolean(options.strictClusterCap);
  const windowSize = Math.max(1, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE));

  const entries: RankEntry[] = pool.map((item, origIndex) => ({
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

  // Layer 2：同簇内 primary 优先，前排每簇最多保留 2 款，其余同簇变体下沉至队尾
  const prioritized = [...entries].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.origIndex - b.origIndex;
  });
  const frontPool: RankEntry[] = [];
  const overflowPool: RankEntry[] = [];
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

/** 详情页「相似花束」纯召回：同簇异包装 → 同形态主花交集 → 同色调互补，严格排除自身 */
export function pickSimilarBouquets(
  bouquetId: string,
  catalog: readonly BouquetItem[],
  limit = 4,
): BouquetItem[] {
  const maxItems = Math.max(0, Math.floor(limit));
  if (!bouquetId || maxItems === 0) return [];
  const target = catalog.find((item) => item.id === bouquetId);
  if (!target) return [];

  const targetCluster = deriveBouquetClusterKey(target);
  const targetMain = extractMainSpeciesIds(target);
  const targetSpecies = target.speciesIds || [];
  const targetPalette = typeof target.wrappingPalette === 'string' ? target.wrappingPalette.trim() : '';
  const targetStyle = typeof target.wrappingStyle === 'string' ? target.wrappingStyle.trim() : '';
  const targetTone = typeof target.toneLabel === 'string' ? target.toneLabel.trim() : '';

  interface ScoredCandidate {
    readonly item: BouquetItem;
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
    const sameForm = item.form === target.form;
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
      score =
        (sameTone ? 120 : 0) +
        allOverlap * 20 +
        (sameForm ? 30 : 0) +
        (paletteDiff ? 4 : 0);
    }

    scored.push({ item, origIndex: i, tier, score, wrapSig });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.origIndex - b.origIndex;
  });

  // 同簇变体优先展示不同包装组合，避免详情页底部连续重复同款包装
  const selected: BouquetItem[] = [];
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

export async function listSimilarBouquets(
  bouquetId: string,
  limit = 4,
): Promise<BouquetItem[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    const all = await listBouquets();
    return pickSimilarBouquets(bouquetId, all, limit);
  }
  return mockDelay(pickSimilarBouquets(bouquetId, MOCK_BOUQUETS, limit));
}

export async function countBouquetsBySpecies(speciesId: string): Promise<number> {
  const list = await listBouquets({ speciesId });
  return list.length;
}
