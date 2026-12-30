import type { SeasonKey } from '../config/features';
import type { BouquetItem, BouquetListQuery, BouquetSubFilter, BouquetSummary } from '../types/bouquet';
import type { SpeciesSummary } from '../types/species';

type AnyBouquet = BouquetSummary | BouquetItem;
type SpeciesList = readonly Pick<SpeciesSummary, 'id' | 'name' | 'peakMonths'>[];

export function splitPetQuery(text: string) {
  const requirePetSafe = /猫狗|养宠|宠物|猫|狗/.test(text);
  return { requirePetSafe, text: requirePetSafe ? text.replace(/猫狗|养宠|宠物|猫|狗|友好|安全/g, ' ').trim() : text };
}

export interface ShelfRankOptions { readonly strictClusterCap?: boolean; readonly windowSize?: number }

export function createShelfCore(
  { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord, matchesPrimaryAndSubForm, resolveBouquetTaxonomy }: Pick<typeof import('../types/bouquet'),
    'bouquetFormOf' | 'matchesBouquetForm' | 'normalizeBouquetRecord'> & {
    matchesPrimaryAndSubForm?: (b: AnyBouquet, p?: string, s?: string) => boolean;
    resolveBouquetTaxonomy?: (b: AnyBouquet) => { primaryLabel: string; subLabel: string; fullLabel: string };
  },
  { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS }: Pick<typeof import('../config/catalog-constants'),
    'FORM_LABEL_MAP' | 'FORM_DIRECTORY_META' | 'SUB_FILTER_TABS' | 'SEASON_MONTHS'>,
) {
  const DEFAULT_WIN = 4, FRONT_CAP = 2, HOT_RE = /爆款|人气|热推|热选/, GIFT_RE = /礼|生日|送|闺蜜/;
  const isPlantPoolBouquet = (b: AnyBouquet): boolean => Boolean(b && typeof b === 'object' && b.materialType !== 'artificial');

  function extractMainSpeciesIds(item: AnyBouquet): string[] {
    if (Array.isArray(item?.mainSpeciesIds) && item.mainSpeciesIds.length) {
      const clean = new Set<string>();
      for (const raw of item.mainSpeciesIds) { const id = typeof raw === 'string' ? raw.trim() : ''; if (id) clean.add(id); }
      if (clean.size) return [...clean].sort();
    }
    const main = new Set<string>(), all = new Set<string>();
    if (item && 'stems' in item && Array.isArray(item.stems)) {
      for (const stem of item.stems) {
        const id = typeof stem?.speciesId === 'string' ? stem.speciesId.trim() : '';
        if (!id) continue;
        all.add(id);
        if (stem.role === 'main') main.add(id);
      }
    }
    if (main.size) return [...main].sort();
    if (all.size) return [...all].sort();
    const fb = new Set<string>();
    for (const raw of item?.speciesIds || []) { const id = typeof raw === 'string' ? raw.trim() : ''; if (id) fb.add(id); }
    return [...fb].sort();
  }

  function deriveBouquetClusterKey(item: AnyBouquet): string {
    if (typeof item?.clusterKey === 'string' && item.clusterKey.trim()) return normalizeBouquetRecord(item).clusterKey?.trim() || '';
    return `${item ? bouquetFormOf(item) : ''}::${extractMainSpeciesIds(item).join('+')}`;
  }

  interface RankEntry<T extends AnyBouquet> {
    readonly item: T; readonly origIndex: number; readonly clusterKey: string;
    readonly wrappingPalette: string; readonly wrappingStyle: string; readonly toneLabel: string; readonly isPrimary: boolean;
  }

  function spreadEntries<T extends AnyBouquet>(entries: readonly RankEntry<T>[], strict: boolean, win: number, init: readonly RankEntry<T>[] = []): RankEntry<T>[] {
    if (entries.length <= 1) return [...entries];
    const rem = [...entries], placed: RankEntry<T>[] = [], buf: RankEntry<T>[] = init.slice(-win);
    while (rem.length) {
      let bestIdx = 0, bestScore = -Infinity;
      const recent = buf.slice(-win);
      for (let i = 0; i < rem.length; i += 1) {
        const c = rem[i];
        let pen = 0;
        for (let j = 0; j < recent.length; j += 1) {
          const p = recent[j], dist = recent.length - j;
          let pair = 0;
          if (c.clusterKey && c.clusterKey === p.clusterKey) pair += 100;
          const sp = Boolean(c.wrappingPalette && c.wrappingPalette === p.wrappingPalette);
          const ss = Boolean(c.wrappingStyle && c.wrappingStyle === p.wrappingStyle);
          const st = Boolean(c.toneLabel && c.toneLabel === p.toneLabel);
          if (sp && ss) pair += 45; else if (sp || st) pair += 20;
          if (strict && bouquetFormOf(c.item) === bouquetFormOf(p.item)) pair += 15;
          if (pair > 0) pen += pair * (1 + (win - dist) * 0.05);
        }
        const score = -pen + (strict && c.isPrimary ? 5 : 0);
        if (score > bestScore || (score === bestScore && c.origIndex < rem[bestIdx].origIndex)) { bestScore = score; bestIdx = i; }
      }
      const [chosen] = rem.splice(bestIdx, 1);
      placed.push(chosen); buf.push(chosen);
    }
    return placed;
  }

  function rankBouquetsForShelf<T extends AnyBouquet>(items: readonly T[], options: ShelfRankOptions = {}): T[] {
    if (!Array.isArray(items)) return [];
    const pool = items.filter(isPlantPoolBouquet);
    if (pool.length <= 1) return [...pool];
    const strict = Boolean(options.strictClusterCap), win = Math.max(1, Math.floor(options.windowSize ?? DEFAULT_WIN));
    const entries: RankEntry<T>[] = pool.map((item, origIndex) => ({
      item, origIndex, clusterKey: deriveBouquetClusterKey(item),
      wrappingPalette: typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '',
      wrappingStyle: typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '',
      toneLabel: typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '',
      isPrimary: item.shelfTier === 'primary',
    }));
    if (!strict) return spreadEntries(entries, false, win).map(e => e.item);
    const prio = [...entries].sort((a, b) => a.isPrimary !== b.isPrimary ? (a.isPrimary ? -1 : 1) : a.origIndex - b.origIndex);
    const front: RankEntry<T>[] = [], over: RankEntry<T>[] = [], cc = new Map<string, number>();
    for (const e of prio) {
      const n = cc.get(e.clusterKey) ?? 0;
      if (n < FRONT_CAP) { front.push(e); cc.set(e.clusterKey, n + 1); } else over.push(e);
    }
    const rf = spreadEntries(front, true, win);
    return [...rf, ...spreadEntries(over, false, win, rf)].map(e => e.item);
  }

  function overlapCount(a: readonly string[], b: readonly string[]): number {
    if (!a.length || !b.length) return 0;
    const setB = new Set(b);
    let n = 0;
    for (const id of a) if (setB.has(id)) n += 1;
    return n;
  }

  function pickSimilarBouquets<T extends AnyBouquet>(bouquetId: string, catalog: readonly T[], limit = 4): T[] {
    const max = Math.max(0, Math.floor(limit));
    if (!bouquetId || !max || !Array.isArray(catalog)) return [];
    const target = catalog.find(i => i && i.id === bouquetId && isPlantPoolBouquet(i));
    if (!target) return [];
    const tCl = deriveBouquetClusterKey(target), tMain = extractMainSpeciesIds(target), tSp = target.speciesIds || [];
    const tPal = typeof target.wrappingPalette === 'string' ? target.wrappingPalette.trim() : '';
    const tSty = typeof target.wrappingStyle === 'string' ? target.wrappingStyle.trim() : '';
    const tTone = typeof target.toneLabel === 'string' ? target.toneLabel.trim() : '';
    type SC = { readonly item: T; readonly origIndex: number; readonly tier: number; readonly score: number; readonly wrapSig: string };
    const scored: SC[] = [];
    for (let i = 0; i < catalog.length; i += 1) {
      const item = catalog[i];
      if (!item || item.id === target.id || !isPlantPoolBouquet(item)) continue;
      const cCl = deriveBouquetClusterKey(item), cMain = extractMainSpeciesIds(item);
      const cPal = typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '';
      const cSty = typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '';
      const cTone = typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '';
      const pDiff = Boolean((tPal || cPal) && cPal !== tPal), sDiff = Boolean((tSty || cSty) && cSty !== tSty);
      const mOv = overlapCount(cMain, tMain), aOv = overlapCount(item.speciesIds || [], tSp);
      const sameF = bouquetFormOf(item) === bouquetFormOf(target), sameT = Boolean(tTone && cTone && cTone === tTone);
      let tier = 3, score = 0;
      if (cCl === tCl) { tier = 1; score = 300 + (pDiff ? 20 : 0) + (sDiff ? 10 : 0) + (item.shelfTier === 'primary' ? 2 : 0); }
      else if (sameF && (mOv > 0 || aOv > 0)) { tier = 2; score = 200 + mOv * 15 + aOv * 5 + (pDiff ? 4 : 0); }
      else score = (sameT ? 120 : 0) + aOv * 20 + (sameF ? 30 : 0) + (pDiff ? 4 : 0);
      scored.push({ item, origIndex: i, tier, score, wrapSig: `${cPal}|${cSty}` });
    }
    scored.sort((a, b) => b.score !== a.score ? b.score - a.score : a.origIndex - b.origIndex);
    const sel: T[] = [], def: SC[] = [], seen = new Set<string>();
    for (const c of scored) {
      if (sel.length >= max) break;
      if (c.tier === 1 && c.wrapSig !== '|') {
        if (seen.has(c.wrapSig)) { def.push(c); continue; }
        seen.add(c.wrapSig);
      }
      sel.push(c.item);
    }
    for (const c of def) { if (sel.length >= max) break; sel.push(c.item); }
    return sel;
  }

  function normalizeBouquetQuery(query: BouquetListQuery = {}) {
    const pf = query.primaryForm && query.primaryForm !== 'all' ? query.primaryForm : undefined;
    const sf = query.subForm && query.subForm !== 'all' ? query.subForm : undefined;
    return {
      form: query.form && query.form !== 'all' ? query.form : 'all',
      sub: query.sub && query.sub !== 'all' ? query.sub : 'all',
      king: query.king && query.king !== 'all' ? query.king : '',
      season: query.season || '',
      speciesId: typeof query.speciesId === 'string' ? query.speciesId.trim() : '',
      petSafeOnly: Boolean(query.petSafeOnly) || splitPetQuery(query.keyword || '').requirePetSafe,
      keyword: typeof query.keyword === 'string' ? query.keyword.normalize('NFC').trim().slice(0, 40) : '',
      ...(pf ? { primaryForm: pf } : {}),
      ...(sf ? { subForm: sf } : {}),
    } as const;
  }
  const isDefaultShelfQuery = (n: ReturnType<typeof normalizeBouquetQuery>) =>
    n.form === 'all' && !n.primaryForm && !n.subForm && n.sub === 'all' && !n.king && !n.speciesId && !n.petSafeOnly && !n.keyword;

  function filterBouquets<T extends AnyBouquet>(catalog: readonly T[], norm: ReturnType<typeof normalizeBouquetQuery>, speciesList: SpeciesList, mockKingCompat: boolean): T[] {
    const spById = new Map(speciesList.map(sp => [sp.id, sp]));
    let list = catalog.filter(isPlantPoolBouquet);
    if (norm.form !== 'all') list = list.filter(b => matchesBouquetForm(b, norm.form));
    if ((norm.primaryForm || norm.subForm) && matchesPrimaryAndSubForm) {
      list = list.filter(b => matchesPrimaryAndSubForm(b, norm.primaryForm || 'all', norm.subForm || 'all'));
    }
    if (norm.sub !== 'all') list = list.filter(b => Array.isArray(b.subFilters) && b.subFilters.includes(norm.sub as Exclude<BouquetSubFilter, 'all'>));
    if (norm.king === 'hot' && mockKingCompat) list = list.filter(b => HOT_RE.test(b.badgeText));
    else if (norm.king === 'gift') list = list.filter(b => Array.isArray(b.subFilters) && b.subFilters.includes('gift') || (mockKingCompat && GIFT_RE.test(b.badgeText)));
    else if (norm.king === 'daily') list = list.filter(b => b.dailyLight === true);
    else if (norm.king === 'pet') list = list.filter(b => b.petSafe === true);
    else if (norm.king === 'season' && norm.season) {
      const sk = norm.season as SeasonKey, bit = (['spring', 'summer', 'autumn', 'winter'] as const).indexOf(sk), months = SEASON_MONTHS[sk];
      if (bit >= 0) list = list.filter(b => !mockKingCompat && typeof b.seasonMask === 'number'
        ? Boolean(b.seasonMask & (1 << bit))
        : Array.isArray(b.speciesIds) && b.speciesIds.some(id => { const sp = spById.get(id); return Array.isArray(sp?.peakMonths) && sp.peakMonths.some(m => months.includes(m)); }));
    }
    if (norm.petSafeOnly) list = list.filter(b => b.petSafe === true);
    if (norm.speciesId) list = list.filter(b => Array.isArray(b.speciesIds) && b.speciesIds.includes(norm.speciesId));
    if (norm.keyword) {
      const words = splitPetQuery(norm.keyword).text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      list = list.filter(b => {
        const f = bouquetFormOf(b), dir = FORM_DIRECTORY_META[f], tax = resolveBouquetTaxonomy?.(b);
        const uses = SUB_FILTER_TABS.filter(i => i.id !== 'all' && Array.isArray(b.subFilters) && b.subFilters.includes(i.id));
        const spNames = (b.speciesIds || []).map(id => spById.get(id)?.name || '').filter(Boolean);
        const rVals = 'recipeSummary' in b && b.recipeSummary ? Object.values(b.recipeSummary) : [];
        const s = [
          b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText, FORM_LABEL_MAP[f] || '',
          dir?.name, dir?.subtitle, tax?.primaryLabel, tax?.subLabel, tax?.fullLabel,
          ...uses.map(u => u.label), ...spNames, ...rVals,
          String(b.badgeText || '').includes('长辈') ? '送妈妈 母亲节' : '', dir?.aliases,
          b.petSafe === true ? '猫狗友好 养宠友好 养宠安全 宠物安全 宠物友好' : '',
        ].join(' ').toLowerCase();
        return words.every(w => s.includes(w));
      });
    }
    return list;
  }

  function queryAndRankBouquetsLocal<T extends AnyBouquet>(catalog: readonly T[], norm: ReturnType<typeof normalizeBouquetQuery>, speciesList: SpeciesList, mockKingCompat = false): T[] {
    return rankBouquetsForShelf(filterBouquets(catalog, norm, speciesList, mockKingCompat), { strictClusterCap: isDefaultShelfQuery(norm) });
  }

  return {
    isPlantPoolBouquet, extractMainSpeciesIds, deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets,
    normalizeBouquetQuery, isDefaultShelfQuery, filterBouquets, queryAndRankBouquetsLocal,
  };
}
