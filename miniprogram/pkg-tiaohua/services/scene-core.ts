import type { BouquetItem, BouquetSummary } from '../../types/bouquet';
import type { ColorFamilyKey, RecipientKey, ScenePickerQuery, ScenePickerResult, VibeKey } from '../../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';

type AnyBouquet = BouquetSummary | BouquetItem;
type AnySpecies = SpeciesSummary | FlowerSpecies;
type SpeciesMap = ReadonlyMap<string, AnySpecies>;

export interface SceneSummaries {
  readonly bouquets: readonly AnyBouquet[];
  readonly species: readonly AnySpecies[];
}

export type RelaxKey = 'form' | 'longLastingOnly' | 'mildScentOnly' | 'color' | 'recipient';
export interface SingleRelaxOption {
  readonly key: RelaxKey;
  readonly label: string;
  readonly releaseCount: number;
}

export function removeSceneFilter(query: ScenePickerQuery, key: RelaxKey): ScenePickerQuery {
  const next = { ...query, offset: 0 };
  switch (key) {
    case 'form': return { ...next, form: 'all' };
    case 'longLastingOnly': return { ...next, longLastingOnly: false };
    case 'mildScentOnly': return { ...next, mildScentOnly: false, vibe: query.vibe === 'mild' ? '' : query.vibe };
    case 'color': return { ...next, colorFamily: '' };
    case 'recipient': return { ...next, recipient: '' };
  }
}

export interface ScenePickerMatchOptions {
  readonly limit?: number;
  readonly recipientAffinity?: Readonly<Partial<Record<RecipientKey, readonly string[]>>>;
  readonly vibeAffinity?: Readonly<Partial<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>>;
  readonly defaultOrder?: readonly string[];
}

// 只由挑花分包和 Node 目录入口实例化，主包不依赖本模块。
export function createSceneCore(
  forms: Pick<typeof import('../../types/bouquet'),
    'bouquetFormOf' | 'matchesBouquetForm' | 'normalizeBouquetRecord'> & {
    readonly matchesPrimaryAndSubForm?: (b: AnyBouquet, primaryForm?: string, subForm?: string) => boolean;
    readonly resolveBouquetTaxonomy?: (b: AnyBouquet) => { readonly fullLabel: string };
    readonly PRIMARY_FORM_SHORT_LABEL?: Readonly<Record<string, string>>;
  },
  FORM_LABEL_MAP: typeof import('../../config/catalog-constants').FORM_LABEL_MAP,
) {
  const { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord } = forms;
  const PRIMARY_FORM_KEYS = new Set(['bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase']);
  const MILD_SCENT_PATTERN = /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/;
  const STRONG_SCENT_PATTERN = /浓郁|甜润|清冽森林/;

  function isMildScentBouquet(
    bouquet: Pick<AnyBouquet, 'speciesIds'>,
    speciesById: ReadonlyMap<string, Pick<AnySpecies, 'scent'>>,
  ): boolean {
    const scents = (bouquet.speciesIds || []).map(id => speciesById.get(id)?.scent || '');
    return !scents.some(scent => STRONG_SCENT_PATTERN.test(scent))
      && scents.some(scent => MILD_SCENT_PATTERN.test(scent));
  }

  function mainFlowerId(bouquet: AnyBouquet): string {
    return bouquet.mainSpeciesIds?.[0] || bouquet.speciesIds?.[0] || '';
  }

  // 仅在色标缺失、中性或处于相邻色系边界时采用文案线索，避免包装纸主色干扰。
  function colorHint(bouquet: AnyBouquet): ColorFamilyKey {
    const text = (bouquet.shortName || '') + (bouquet.toneLabel || '');
    const word = text.match(/黑红|酒红|暗红|深红|粉红|玫红|蜜桃|香槟|墨黑|炭黑|黑紫|曜黑|[红粉蓝紫绿橙橘黄桃白奶黑]/)?.[0] || '';
    if (/粉|玫红/.test(word)) return 'pink';
    if (/红/.test(word)) return 'crimson';
    if (/黑|蓝|紫/.test(word)) return 'cool';
    if (/绿/.test(word)) return 'green';
    if (/橙|橘|黄|桃/.test(word)) return 'peach';
    return 'cream';
  }

  function resolveBouquetColorFamily(bouquet: AnyBouquet, speciesMap: SpeciesMap): ColorFamilyKey {
    const hex = speciesMap.get(mainFlowerId(bouquet))?.orb?.[0] || '';
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return colorHint(bouquet);
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const light = (max + min) / 2;
    if (light >= 0.94 || (light >= 0.86 && delta < 0.095)) return 'cream';
    if (delta < 0.04 || light < 0.12) return colorHint(bouquet);
    const saturation = delta / (1 - Math.abs(2 * light - 1));
    if (saturation < 0.13) return colorHint(bouquet);
    const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
    const hue = (sector * 60 + 360) % 360;
    if (hue >= 65 && hue < 175) return 'green';
    if (hue >= 175 && hue < 300) return 'cool';
    if (hue >= 13 && hue < 65) {
      if (light > 0.85 && (hue >= 30 || colorHint(bouquet) === 'cream')) return 'cream';
      return 'peach';
    }
    if (hue >= 300 && hue < 338) return 'pink';
    if (light < 0.55 || (light < 0.65 && saturation > 0.72)) return 'crimson';
    if (hue >= 5 && hue < 13 && colorHint(bouquet) === 'peach') return 'peach';
    return 'pink';
  }

  const GIFT_TERMS = {
    lover: /恋人|伴侣|爱人|爱情|表白|告白|求婚|纪念|偏爱|浪漫|挚爱/,
    elder: /妈妈|母亲|父亲|长辈|师长|老师|探望|敬意|感恩|康健|长寿/,
    friend: /闺蜜|姐妹|朋友|好友|挚友|友谊|友情|生辰|生日|毕业/,
    male: /男生|男性|男友|男士|父亲|同事|商务|职场|事业|开业|新程/,
    self: /自己|悦己|居家|日常|新居|书房|桌面|独处|松弛|治愈/,
  };

  function scoreRecipientMatch(
    bouquet: AnyBouquet,
    recipient: RecipientKey | '',
    speciesMap: SpeciesMap,
    color = resolveBouquetColorFamily(bouquet, speciesMap),
  ): number {
    if (!recipient) return 0;
    const key = recipient === 'mom' ? 'elder' : recipient;
    const terms = GIFT_TERMS[key];
    const mains = bouquet.mainSpeciesIds?.length ? bouquet.mainSpeciesIds : [mainFlowerId(bouquet)];
    const flowers = mains.map(id => speciesMap.get(id));
    const names = flowers.map(sp => sp?.name).join(' ');
    // 第二代摘要无 giftFor，用公开花语、标签与品种补充。每一层语义只计一次，不偏向大配方。
    const giftMatches = (sp?: AnySpecies) => sp && 'giftFor' in sp && sp.giftFor?.some(word => terms.test(word));
    const gift = flowers.some(giftMatches) ? 12
      : bouquet.speciesIds?.some(id => giftMatches(speciesMap.get(id))) ? 4 : 0;
    const meaning = flowers.some(sp => terms.test(sp?.meaningShort || '')) ? 6 : 0;
    const base = gift + meaning;
    const palette = bouquet.wrappingPalette || '';
    const style = bouquet.wrappingStyle || '';
    const form = bouquetFormOf(bouquet);
    switch (key) {
      case 'lover':
        return base + (/玫瑰|月季/.test(names) ? 24 : 0)
          + (color === 'crimson' ? 22 : color === 'pink' ? 14 : 0)
          + (/crimson-red|blush-pink/.test(palette) ? 8 : 0)
          + (/organza-lace|acrylic-case/.test(style) ? 5 : 0)
          + (flowers.some(sp => sp?.tags?.includes('romantic')) ? 3 : 0);
      case 'elder':
        return base + (/蝴蝶兰|兰花|国兰|大花蕙兰|康乃馨|芍药|牡丹|百合/.test(names) ? 21 : 0)
          + (bouquet.subFilters?.includes('long') ? 21 : 0)
          + (form === 'hand-basket' ? 18 : form === 'table-vase' ? 8 : 0)
          + (flowers.some(sp => sp?.tags?.includes('elder')) ? 9 : 0)
          + (color === 'peach' || color === 'pink' ? 4 : 0);
      case 'friend':
        return base + (color === 'pink' || color === 'peach' ? 19 : color === 'cool' ? 15 : 0)
          + (/blush-pink|lavender|pastel-blue/.test(palette) ? 13 : 0)
          + (style === 'korean-matte' ? 17 : style === 'organza-lace' ? 8 : 0)
          + (/郁金香|洋牡丹|洋桔梗|非洲菊|雏菊|扶郎|绣球/.test(names) ? 12 : 0);
      case 'male':
        return base + (color === 'cool' || color === 'green' ? 22 : 0)
          + (/dark-black|bare-stem|kraft-oat/.test(palette) ? 20 : 0)
          + (style === 'french-minimal' ? 12 : 0)
          + (/马蹄莲|红掌|安祖花|飞燕草|鸢尾|向日葵|松枝|海芋/.test(names) ? 13 : 0)
          + (flowers.some(sp => sp?.tags?.includes('minimal')) ? 4 : 0);
      case 'self':
        return base + (bouquet.dailyLight ? 32 : 0)
          + (form === 'mini-bouquet' || form === 'table-vase' ? 24 : 0)
          + (bouquet.subFilters?.includes('long') ? 7 : 0)
          + (palette === 'bare-stem' || style === 'ceramic-vase' ? 6 : 0)
          - (/新娘捧|新娘手捧|毕业|婚礼/.test(bouquet.shortName) ? 15 : 0);
    }
  }

  const COLOR_REASON = {
    pink: '柔粉主花', cream: '奶白香槟', peach: '蜜桃暖阳',
    crimson: '浓郁酒红', cool: '清冷蓝紫', green: '森系绿意',
  };
  const RECIPIENT_REASON = {
    lover: '适合送恋人', elder: '适合送长辈', mom: '适合送长辈',
    friend: '适合送闺蜜', male: '送男生优选', self: '悦己日常',
  };

  function buildRuleMatchReason(
    _bouquet: Pick<AnyBouquet, 'petSafe'>,
    query: ScenePickerQuery,
    color: ColorFamilyKey | '' = query.colorFamily || '',
  ): string {
    const tags = [];
    if (query.recipient) tags.push(RECIPIENT_REASON[query.recipient]);
    if (color) tags.push(COLOR_REASON[color]);
    if (query.longLastingOnly) tags.push('瓶插耐放');
    if (query.mildScentOnly || query.vibe === 'mild') tags.push('淡雅低香');
    tags.push('花礼灵感', '日常精选');
    return tags.slice(0, 2).join(' · ');
  }

  /** 空态每次只取消一个条件，始终保留养宠开关。无可放宽条件时返回原引用。 */
  function computeRelaxedSceneQuery(query: ScenePickerQuery, matchedCount = 0): ScenePickerQuery {
    if (matchedCount > 0) return query;
    const next = { ...query, offset: 0 };
    if (query.form && query.form !== 'all') return { ...next, form: 'all' };
    if (query.longLastingOnly) return { ...next, longLastingOnly: false };
    if (query.mildScentOnly || query.vibe === 'mild') {
      return { ...next, mildScentOnly: false, vibe: query.vibe === 'mild' ? '' : query.vibe };
    }
    if (query.colorFamily) return { ...next, colorFamily: '' };
    if (query.recipient || query.vibe) return { ...next, recipient: '', vibe: '' };
    return query;
  }

  interface SceneEntry {
    readonly bouquet: AnyBouquet;
    readonly colorFamily: ColorFamilyKey;
    readonly score: number;
    readonly index: number;
  }

  const COLOR_RELAX_LABEL: Readonly<Record<ColorFamilyKey, string>> = {
    ...COLOR_REASON,
    crimson: '暗红酒红',
  };

  function computeSingleRelaxOptions(query: ScenePickerQuery, summaries: SceneSummaries): SingleRelaxOption[] {
    const options: SingleRelaxOption[] = [];
    function tryRemove(key: RelaxKey, label: string) {
      const next = removeSceneFilter(query, key);
      // 只取总数，避免为每个选项生成整页推荐。
      const { totalMatched } = matchScene(next, summaries.bouquets, summaries.species, { limit: 1 });
      if (totalMatched) options.push({ key, label, releaseCount: totalMatched });
    }
    if (query.form && query.form !== 'all') {
      const label = forms.PRIMARY_FORM_SHORT_LABEL?.[query.form]
        || FORM_LABEL_MAP[query.form as keyof typeof FORM_LABEL_MAP]
        || query.form;
      tryRemove('form', label);
    }
    if (query.longLastingOnly) tryRemove('longLastingOnly', '耐放');
    if (query.mildScentOnly || query.vibe === 'mild') tryRemove('mildScentOnly', '淡雅低香');
    if (query.colorFamily) tryRemove('color', COLOR_RELAX_LABEL[query.colorFamily]);
    if (query.recipient) tryRemove('recipient', RECIPIENT_REASON[query.recipient]);
    return options.sort((a, b) => b.releaseCount - a.releaseCount);
  }

  // 以剩余最高分为锚点，仅在近分窗口内轮换。窗口独立于页长，续页复现同一前缀。
  function spreadSceneEntries(scored: SceneEntry[], end: number, seed: number): SceneEntry[] {
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    const placed: SceneEntry[] = [];
    const clusters = new Map<string, number>();
    const flowers = new Map<string, number>();
    let width = 0;
    let pivot = seed;
    while (scored.length && placed.length < end) {
      while (width < scored.length && scored[0].score - scored[width].score <= 12) width++;
      pivot %= width;
      const pos = placed.length;
      const previous = placed[pos - 1];
      let best = 0;
      let lowest = Infinity;
      // 同质目录限制候选扫描量。优先避开近期同款，其次是主花、包装和色系。
      for (let i = 0; i < Math.min(width, 64); i++) {
        const index = (pivot + i) % width;
        const entry = scored[index];
        const b = entry.bouquet;
        const main = mainFlowerId(b);
        const cluster = b.clusterKey || bouquetFormOf(b) + '::' + main;
        const penalty = (pos - (clusters.get(cluster) ?? -12) < 12 ? 100 : 0)
          + (main && pos - (flowers.get(main) ?? -3) < 3 ? 10 : 0)
          + (b.wrappingPalette && b.wrappingPalette === previous?.bouquet.wrappingPalette ? 2 : 0)
          + (entry.colorFamily === previous?.colorFamily ? 1 : 0);
        if (penalty < lowest) {
          lowest = penalty;
          best = index;
          if (!penalty) break;
        }
      }
      const [chosen] = scored.splice(best, 1);
      const main = mainFlowerId(chosen.bouquet);
      clusters.set(chosen.bouquet.clusterKey || bouquetFormOf(chosen.bouquet) + '::' + main, pos);
      flowers.set(main, pos);
      placed.push(chosen);
      width--;
      if (best < pivot) pivot--;
      if (!width) pivot = seed;
    }
    return placed;
  }

  function scenePage(query: ScenePickerQuery) {
    const offset = Math.max(0, Math.floor(query.offset || 0));
    const limit = Math.max(1, Math.floor(query.limit ?? 12));
    return { offset, limit };
  }

  function matchScene(
    query: ScenePickerQuery,
    catalog: readonly AnyBouquet[],
    species: readonly AnySpecies[],
    options: ScenePickerMatchOptions,
  ): ScenePickerResult {
    const { offset, limit } = scenePage({ ...query, limit: options.limit ?? query.limit });
    const seed = query.shuffleSeed && Number.isSafeInteger(query.shuffleSeed) && query.shuffleSeed > 0
      ? query.shuffleSeed : 0;
    const speciesMap = new Map(species.map(sp => [sp.id, sp]));
    const recipient = query.recipient === 'mom' ? 'elder' : query.recipient;
    const affinity = options.recipientAffinity;
    const recipients = recipient ? affinity?.[recipient] ?? (recipient === 'elder' ? affinity?.mom : []) : [];
    const vibe = query.vibe === 'mild' ? '' : query.vibe;
    const vibes = vibe ? options.vibeAffinity?.[vibe] : [];
    const preferred = new Set(recipients);
    const legacyVibe = new Set(vibes);
    const curated = new Set(options.defaultOrder);
    const scored: SceneEntry[] = [];
    for (let index = 0; index < catalog.length; index++) {
      const raw = catalog[index];
      if (!raw || raw.materialType === 'artificial') continue;
      const bouquet = normalizeBouquetRecord(raw);
      if (query.form && query.form !== 'all') {
        const matched = forms.matchesPrimaryAndSubForm && PRIMARY_FORM_KEYS.has(query.form)
          ? forms.matchesPrimaryAndSubForm(bouquet, query.form, 'all')
          : matchesBouquetForm(bouquet, query.form);
        if (!matched) continue;
      }
      if (query.petSafeOnly && bouquet.petSafe !== true) continue;
      if (query.longLastingOnly && !bouquet.subFilters?.includes('long')) continue;
      if ((query.mildScentOnly || query.vibe === 'mild') && !isMildScentBouquet(bouquet, speciesMap)) continue;
      const colorFamily = resolveBouquetColorFamily(bouquet, speciesMap);
      if (query.colorFamily && colorFamily !== query.colorFamily) continue;
      let score = scoreRecipientMatch(bouquet, recipient || '', speciesMap, colorFamily);
      if (preferred.has(bouquet.id)) score += 5;
      if (legacyVibe.has(bouquet.id)) score += 5;
      if (!recipient && !vibe && curated.has(bouquet.id)) score += 10;
      if (bouquet.shelfTier === 'primary') score += 3;
      scored.push({ bouquet, colorFamily, score, index });
    }

    const totalMatched = scored.length;
    const entries = spreadSceneEntries(scored, offset + limit, seed);
    const items = entries.slice(offset).map(({ bouquet, score, colorFamily }) => ({
      bouquet, score, colorFamily,
      formLabel: forms.resolveBouquetTaxonomy
        ? forms.resolveBouquetTaxonomy(bouquet).fullLabel
        : (FORM_LABEL_MAP[bouquetFormOf(bouquet)] || '花束'),
      matchReason: buildRuleMatchReason(bouquet, query, colorFamily),
    }));
    return { items, totalMatched, hasMore: offset + items.length < totalMatched, offset, limit };
  }

  return {
    isMildScentBouquet, resolveBouquetColorFamily, scoreRecipientMatch, buildRuleMatchReason,
    computeRelaxedSceneQuery, computeSingleRelaxOptions, scenePage, matchScene,
  };
}
