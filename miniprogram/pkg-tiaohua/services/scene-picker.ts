import {
  FORM_LABEL_MAP,
  PRIMARY_FORM_SHORT_LABEL,
  RECIPIENT_OPTIONS,
  SCENE_FORM_OPTIONS,
  VIBE_OPTIONS,
  matchesPrimaryAndSubForm,
  resolveBouquetTaxonomy,
} from '../../config/catalog-constants';
import { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord } from '../../types/bouquet';
import { FEATURES } from '../../config/features';
import type { BouquetItem, BouquetSummary, PrimaryBouquetFormFilter } from '../../types/bouquet';
import type {
  RecipientKey,
  ScenePickerQuery,
  ScenePickerResult,
  ScenePickerOption,
  VibeKey,
} from '../../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import { rememberBouquetSummaries } from '../../services/bouquet';
import {
  bootstrapCatalog,
  getBouquetsIndex,
  getSceneConfig,
  getSpeciesIndex,
  isCatalogDegraded,
} from '../../services/catalog-client';
import { MOCK_DATA } from '../../services/mock-data';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from '../../services/request';
import { createSceneCore, type ScenePickerMatchOptions, type SingleRelaxOption } from './scene-core';

export type { ScenePickerMatchOptions } from './scene-core';

type AnyBouquet = BouquetSummary | BouquetItem;
type AnySpecies = SpeciesSummary | FlowerSpecies;

export function getRecipientOptions(): readonly ScenePickerOption<RecipientKey>[] {
  return RECIPIENT_OPTIONS;
}

export function getVibeOptions(): readonly ScenePickerOption<VibeKey>[] {
  return VIBE_OPTIONS;
}

export function getSceneFormOptions(): readonly ScenePickerOption<PrimaryBouquetFormFilter>[] {
  return SCENE_FORM_OPTIONS;
}

const {
  isMildScentBouquet, resolveBouquetColorFamily, scoreRecipientMatch, buildRuleMatchReason,
  computeRelaxedSceneQuery, computeSingleRelaxOptions, scenePage, matchScene,
} = createSceneCore(
  {
    bouquetFormOf,
    matchesBouquetForm,
    normalizeBouquetRecord,
    matchesPrimaryAndSubForm,
    resolveBouquetTaxonomy,
    PRIMARY_FORM_SHORT_LABEL,
  },
  FORM_LABEL_MAP,
);
export { isMildScentBouquet, resolveBouquetColorFamily, scoreRecipientMatch, buildRuleMatchReason, computeRelaxedSceneQuery, computeSingleRelaxOptions };

export function matchScenePickerBouquets(
  query: ScenePickerQuery,
  catalog?: readonly AnyBouquet[],
  speciesList?: readonly AnySpecies[],
  limitOrOpts: number | ScenePickerMatchOptions = {},
): ScenePickerResult {
  const options = typeof limitOrOpts === 'number' ? { limit: limitOrOpts } : limitOrOpts;
  const mock = FEATURES.USE_MOCK_DATA ? MOCK_DATA : undefined;
  const defaults = !catalog && mock ? {
    recipientAffinity: mock.recipientAffinity,
    vibeAffinity: mock.vibeAffinity,
    defaultOrder: mock.defaultPickerOrder,
  } : {};
  return matchScene(query, catalog ?? mock?.bouquets ?? [], speciesList ?? mock?.species ?? [], {
    ...defaults, ...options,
  });
}

function assertPetFilterAvailable(query: ScenePickerQuery): void {
  if (isCatalogDegraded() && query.petSafeOnly) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂时停用养宠安全筛选');
  }
}

/** 优先在版本化摘要上计算。亲和表为可选加分项，不依赖详情对象。 */
export async function matchScenePickerBouquetsAsync(
  query: ScenePickerQuery,
  limit = query.limit ?? 12,
  onEmpty?: (options: SingleRelaxOption[]) => void,
): Promise<ScenePickerResult> {
  if (FEATURES.USE_MOCK_DATA) {
    const result = matchScenePickerBouquets({ ...query, limit });
    if (!result.totalMatched) onEmpty?.(computeSingleRelaxOptions(query, MOCK_DATA));
    return mockDelay(result);
  }

  assertPetFilterAvailable(query);
  const ptr = await bootstrapCatalog();
  assertPetFilterAvailable(query);
  const page = scenePage({ ...query, limit });
  if (ptr.empty || !ptr.version) {
    return { items: [], totalMatched: 0, hasMore: false, ...page };
  }

  const indexes = await Promise.all([
    getBouquetsIndex(ptr),
    getSpeciesIndex(ptr),
    getSceneConfig(ptr).catch(() => null),
  ]).catch(() => null);
  assertPetFilterAvailable(query);
  if (indexes && indexes[0] && indexes[1]) {
    const [bIdx, sIdx, sceneCfg] = indexes;
    rememberBouquetSummaries(bIdx.items);
    const result = matchScenePickerBouquets(query, bIdx.items, sIdx.items, { ...sceneCfg?.config, limit });
    if (!result.totalMatched) onEmpty?.(computeSingleRelaxOptions(query, { bouquets: bIdx.items, species: sIdx.items }));
    return result;
  }

  const res = await callFlora<ScenePickerResult & { readonly total: number }>(
    'flora-catalog', 'catalog.scene', {
      version: ptr.version,
      recipient: query.recipient,
      vibe: query.vibe || '',
      form: query.form,
      colorFamily: query.colorFamily || '',
      petSafeOnly: query.petSafeOnly,
      mildScentOnly: query.mildScentOnly || query.vibe === 'mild',
      longLastingOnly: query.longLastingOnly || false,
      shuffleSeed: query.shuffleSeed ?? 0,
      ...page,
    },
  );
  assertPetFilterAvailable(query);
  if (query.petSafeOnly && res.items.some(rec => rec.bouquet.petSafe !== true)) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '养宠安全信息待核实');
  }
  const totalMatched = res.totalMatched ?? res.total;
  const items = res.items.map(rec => {
    const normalized = normalizeBouquetRecord(rec.bouquet);
    return {
      ...rec,
      bouquet: normalized,
      formLabel: resolveBouquetTaxonomy(normalized).fullLabel,
    };
  });
  rememberBouquetSummaries(items.map(rec => rec.bouquet));
  return { items, totalMatched, hasMore: page.offset + res.items.length < totalMatched, ...page };
}
