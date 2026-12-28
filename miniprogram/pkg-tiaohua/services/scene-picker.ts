import {
  FORM_LABEL_MAP,
  RECIPIENT_OPTIONS,
  SCENE_FORM_OPTIONS,
  SCENE_GREETINGS,
  VIBE_OPTIONS,
} from '../../config/catalog-constants';
import { FEATURES } from '../../config/features';
import type { BouquetFormFilter, BouquetItem, BouquetSummary } from '../../types/bouquet';
import type {
  RecipientKey,
  ScenePickerFilter,
  ScenePickerMatchResult,
  ScenePickerOption,
  ScenePickerRecommendation,
  VibeKey,
} from '../../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import {
  bootstrapCatalog,
  getBouquetsIndex,
  getSceneConfig,
  getSpeciesIndex,
  isCatalogDegraded,
} from '../../services/catalog-client';
import { MOCK_DATA } from '../../services/mock-data';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from '../../services/request';

const MILD_SCENT_PATTERN = /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/;
const STRONG_SCENT_PATTERN = /浓郁|甜润|清冽森林/;

const RECIPIENT_REASON_TAG: Readonly<Record<RecipientKey, string>> = {
  lover: '适合送给恋人/伴侣',
  mom: '适合送给妈妈/长辈',
  friend: '适合送给闺蜜/朋友',
  male: '适合送给男生/同事',
  self: '适合送自己与居家摆放',
};

const VIBE_REASON_TAG: Readonly<Record<VibeKey, string>> = {
  fresh: '清透温柔气质',
  cool: '高级克制酷感',
  warm: '明媚热烈氛围',
  mild: '气味淡雅低香',
};

type AnyBouquet = BouquetSummary | BouquetItem;
type AnySpecies = SpeciesSummary | FlowerSpecies;

export interface ScenePickerMatchOptions {
  readonly limit?: number;
  readonly recipientAffinity?: Readonly<Partial<Record<RecipientKey, readonly string[]>>>;
  readonly vibeAffinity?: Readonly<Partial<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>>;
  readonly defaultOrder?: readonly string[];
}

export function getRecipientOptions(): readonly ScenePickerOption<RecipientKey>[] {
  return RECIPIENT_OPTIONS;
}

export function getVibeOptions(): readonly ScenePickerOption<VibeKey>[] {
  return VIBE_OPTIONS;
}

export function getSceneFormOptions(): readonly ScenePickerOption<BouquetFormFilter>[] {
  return SCENE_FORM_OPTIONS;
}

export function getGreetingPool(recipient: RecipientKey | ''): readonly string[] {
  return recipient ? SCENE_GREETINGS[recipient] : SCENE_GREETINGS.default;
}

export function isMildScentBouquet(
  bouquet: Pick<AnyBouquet, 'speciesIds'>,
  speciesById: ReadonlyMap<string, Pick<AnySpecies, 'scent'>>,
): boolean {
  const scents = bouquet.speciesIds
    .map((id) => speciesById.get(id)?.scent || '')
    .filter(Boolean);
  if (!scents.length) return false;
  if (scents.some((scent) => STRONG_SCENT_PATTERN.test(scent))) return false;
  return scents.some((scent) => MILD_SCENT_PATTERN.test(scent));
}

/**
 * 审核规则理由：仅取规则标签与公开审核展示字段，彻底不读取任何非公开字段。
 */
export function buildRuleMatchReason(
  bouquet: Pick<AnyBouquet, 'petSafe' | 'toneLabel' | 'stemsSummary' | 'badgeText'>,
  filter: ScenePickerFilter,
): string {
  const tags: string[] = [];
  if (filter.petSafeOnly && bouquet.petSafe) {
    tags.push('全束猫狗友好');
  }
  if (filter.recipient) {
    tags.push(RECIPIENT_REASON_TAG[filter.recipient]);
  }
  if (filter.vibe) {
    tags.push(VIBE_REASON_TAG[filter.vibe]);
  }
  const detailParts: string[] = [];
  if (bouquet.toneLabel && bouquet.toneLabel.trim()) {
    detailParts.push(bouquet.toneLabel.trim());
  }
  if (bouquet.stemsSummary && bouquet.stemsSummary.trim()) {
    detailParts.push(`主配花材含${bouquet.stemsSummary.trim()}`);
  }
  if (bouquet.badgeText && bouquet.badgeText.trim()) {
    detailParts.push(bouquet.badgeText.trim());
  }
  const base = detailParts.join('，') || '精选标准化花束配方';
  if (!tags.length) return base;
  return `${tags.join(' · ')}，${base}`;
}

/**
 * 纯确定性场景快选评分与匹配（与 workbench/shared/catalog-algo.mjs 100% 逐 ID 对齐）
 * 云模式下严禁依赖静态 Mock 默认数据。
 */
export function matchScenePickerBouquets(
  filter: ScenePickerFilter,
  catalog?: readonly AnyBouquet[],
  speciesList?: readonly AnySpecies[],
  limitOrOpts: number | ScenePickerMatchOptions = 6,
): ScenePickerMatchResult {
  const opts: ScenePickerMatchOptions = typeof limitOrOpts === 'number'
    ? { limit: limitOrOpts }
    : limitOrOpts || {};

  const effectiveCatalog = catalog ?? (FEATURES.USE_MOCK_DATA ? MOCK_DATA.bouquets : []);
  const effectiveSpecies = speciesList ?? (FEATURES.USE_MOCK_DATA ? MOCK_DATA.species : []);
  const recipientAffinity = opts.recipientAffinity
    ?? (FEATURES.USE_MOCK_DATA ? MOCK_DATA.recipientAffinity : {});
  const vibeAffinity = opts.vibeAffinity
    ?? (FEATURES.USE_MOCK_DATA ? MOCK_DATA.vibeAffinity : {});
  const defaultOrder = opts.defaultOrder
    ?? (FEATURES.USE_MOCK_DATA ? MOCK_DATA.defaultPickerOrder : []);

  const maxItems = Math.max(1, Math.min(6, Math.floor(opts.limit ?? 6)));
  const speciesById = new Map(effectiveSpecies.map((sp) => [sp.id, sp]));
  const plantPool = effectiveCatalog.filter((b) => b.materialType !== 'artificial');

  const recipientList = filter.recipient ? (recipientAffinity[filter.recipient] || []) : null;
  const vibeList = filter.vibe && filter.vibe !== 'mild' ? (vibeAffinity[filter.vibe] || []) : null;
  const hasAnyFilter = Boolean(
    filter.recipient || filter.vibe || filter.form !== 'all' || filter.petSafeOnly,
  );

  interface ScoredEntry {
    readonly bouquet: AnyBouquet;
    readonly score: number;
    readonly origIndex: number;
  }

  const scored: ScoredEntry[] = [];

  for (let i = 0; i < plantPool.length; i += 1) {
    const bouquet = plantPool[i];
    if (filter.form !== 'all' && bouquet.form !== filter.form) continue;
    if (filter.petSafeOnly && bouquet.petSafe !== true) continue;

    let score = 0;
    if (recipientList !== null) {
      const rank = recipientList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 100 - rank * 6;
      if (filter.recipient === 'self' && bouquet.dailyLight) score += 8;
      if (filter.recipient === 'mom' && bouquet.subFilters.includes('long')) score += 8;
    }

    if (filter.vibe === 'mild') {
      if (!isMildScentBouquet(bouquet, speciesById)) continue;
      score += 60;
    } else if (vibeList !== null) {
      const rank = vibeList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 80 - rank * 4;
    }

    if (!hasAnyFilter) {
      const defaultRank = defaultOrder.indexOf(bouquet.id);
      score += defaultRank >= 0 ? 120 - defaultRank * 10 : 10;
    }

    if (bouquet.shelfTier === 'primary') score += 4;
    if (bouquet.petSafe === true) score += 2;

    scored.push({ bouquet, score, origIndex: i });
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.origIndex - b.origIndex));

  const items: ScenePickerRecommendation[] = scored.slice(0, maxItems).map(({ bouquet, score }) => ({
    bouquet,
    score,
    formLabel: FORM_LABEL_MAP[bouquet.form] || '花束',
    matchReason: buildRuleMatchReason(bouquet, filter),
  }));

  return {
    items,
    totalMatched: scored.length,
    greetingPool: getGreetingPool(filter.recipient),
  };
}

/**
 * 双模式异步场景快选入口：
 * - Mock 模式：使用本地 Mock 样本与规则亲和表；
 * - Cloud 模式：优先走静态版本化索引与审定 sceneConfig，不可用时回退 `flora-catalog::catalog.scene`。
 */
export async function matchScenePickerBouquetsAsync(
  filter: ScenePickerFilter,
  limit = 6,
): Promise<ScenePickerMatchResult> {
  if (FEATURES.USE_MOCK_DATA) {
    return mockDelay(
      matchScenePickerBouquets(filter, MOCK_DATA.bouquets, MOCK_DATA.species, {
        limit,
        recipientAffinity: MOCK_DATA.recipientAffinity,
        vibeAffinity: MOCK_DATA.vibeAffinity,
        defaultOrder: MOCK_DATA.defaultPickerOrder,
      }),
    );
  }

  if (isCatalogDegraded() && filter.petSafeOnly) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }

  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) {
    return { items: [], totalMatched: 0, greetingPool: getGreetingPool(filter.recipient) };
  }

  try {
    const [bIdx, sIdx, sceneCfg] = await Promise.all([
      getBouquetsIndex(ptr),
      getSpeciesIndex(ptr),
      getSceneConfig(ptr),
    ]);
    if (bIdx && sIdx && sceneCfg) {
      return matchScenePickerBouquets(filter, bIdx.items, sIdx.items, {
        limit,
        recipientAffinity: sceneCfg.config.recipientAffinity,
        vibeAffinity: sceneCfg.config.vibeAffinity,
        defaultOrder: sceneCfg.config.defaultOrder,
      });
    }
  } catch {
    // 回退至云函数
  }

  const res = await callFlora<{
    readonly version: string;
    readonly items: readonly ScenePickerRecommendation[];
    readonly total: number;
    readonly greetingPool: readonly string[];
  }>('flora-catalog', 'catalog.scene', {
    version: ptr.version,
    recipient: filter.recipient,
    vibe: filter.vibe,
    form: filter.form,
    petSafeOnly: filter.petSafeOnly,
    limit: Math.max(1, Math.min(6, Math.floor(limit))),
  });
  return {
    items: res.items || [],
    totalMatched: res.total ?? 0,
    greetingPool: res.greetingPool?.length ? res.greetingPool : getGreetingPool(filter.recipient),
  };
}
