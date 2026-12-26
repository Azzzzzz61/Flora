import { MOCK_BOUQUETS } from '../mock/bouquets';
import {
  DEFAULT_PICKER_ORDER,
  FORM_LABEL_MAP,
  RECIPIENT_AFFINITY,
  RECIPIENT_OPTIONS,
  SCENE_FORM_OPTIONS,
  SCENE_GREETINGS,
  VIBE_AFFINITY,
  VIBE_OPTIONS,
} from '../mock/scene-picker';
import { MOCK_SPECIES } from '../mock/species';
import type { BouquetFormFilter, BouquetItem } from '../types/bouquet';
import type {
  RecipientKey,
  ScenePickerFilter,
  ScenePickerMatchResult,
  ScenePickerOption,
  ScenePickerRecommendation,
  VibeKey,
} from '../types/scene-picker';
import type { FlowerSpecies } from '../types/species';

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
  bouquet: BouquetItem,
  speciesById: ReadonlyMap<string, FlowerSpecies>,
): boolean {
  const scents = bouquet.speciesIds
    .map((id) => speciesById.get(id)?.scent || '')
    .filter(Boolean);
  if (!scents.length) return false;
  if (scents.some((scent) => STRONG_SCENT_PATTERN.test(scent))) return false;
  return scents.some((scent) => MILD_SCENT_PATTERN.test(scent));
}

function buildMatchReason(
  bouquet: BouquetItem,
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
  const base = bouquet.aiReason.trim();
  if (!tags.length) return base;
  return `${tags.join(' · ')}，${base}`;
}

/**
 * 纯本地确定性场景快选评分与匹配（无网络延迟、无假思考、严格遵守养宠隔离）
 */
export function matchScenePickerBouquets(
  filter: ScenePickerFilter,
  catalog: readonly BouquetItem[] = MOCK_BOUQUETS,
  speciesList: readonly FlowerSpecies[] = MOCK_SPECIES,
  limit = 6,
): ScenePickerMatchResult {
  const maxItems = Math.max(1, Math.min(6, Math.floor(limit)));
  const speciesById = new Map(speciesList.map((sp) => [sp.id, sp]));
  const plantPool = catalog.filter((b) => b.materialType !== 'artificial');

  const recipientList = filter.recipient ? RECIPIENT_AFFINITY[filter.recipient] : null;
  const vibeList = filter.vibe && filter.vibe !== 'mild' ? VIBE_AFFINITY[filter.vibe] : null;
  const hasAnyFilter = Boolean(
    filter.recipient || filter.vibe || filter.form !== 'all' || filter.petSafeOnly,
  );

  interface ScoredEntry {
    readonly bouquet: BouquetItem;
    readonly score: number;
    readonly origIndex: number;
  }

  const scored: ScoredEntry[] = [];

  for (let i = 0; i < plantPool.length; i += 1) {
    const bouquet = plantPool[i];
    if (filter.form !== 'all' && bouquet.form !== filter.form) continue;
    if (filter.petSafeOnly && !bouquet.petSafe) continue;

    let score = 0;

    if (recipientList) {
      const rank = recipientList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 100 - rank * 6;
      if (filter.recipient === 'self' && bouquet.dailyLight) score += 8;
      if (filter.recipient === 'mom' && bouquet.subFilters.includes('long')) score += 8;
    }

    if (filter.vibe === 'mild') {
      if (!isMildScentBouquet(bouquet, speciesById)) continue;
      score += 60;
    } else if (vibeList) {
      const rank = vibeList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 80 - rank * 4;
    }

    if (!hasAnyFilter) {
      const defaultRank = DEFAULT_PICKER_ORDER.indexOf(bouquet.id);
      score += defaultRank >= 0 ? 120 - defaultRank * 10 : 10;
    }

    if (bouquet.shelfTier === 'primary') score += 4;
    if (bouquet.petSafe) score += 2;

    scored.push({ bouquet, score, origIndex: i });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.origIndex - b.origIndex;
  });

  const items: ScenePickerRecommendation[] = scored.slice(0, maxItems).map(({ bouquet, score }) => ({
    bouquet,
    score,
    formLabel: FORM_LABEL_MAP[bouquet.form] || '花束',
    matchReason: buildMatchReason(bouquet, filter),
  }));

  return {
    items,
    totalMatched: scored.length,
    greetingPool: getGreetingPool(filter.recipient),
  };
}
