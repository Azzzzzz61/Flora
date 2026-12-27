import type { BouquetFormFilter, BouquetItem, BouquetSummary } from './bouquet';

/**
 * 场景快选向导领域模型（纯确定性规则匹配）
 */

export type RecipientKey = 'lover' | 'mom' | 'friend' | 'male' | 'self';

export type VibeKey = 'fresh' | 'cool' | 'warm' | 'mild';

export interface ScenePickerOption<T extends string = string> {
  readonly key: T;
  readonly label: string;
}

export interface ScenePickerFilter {
  readonly recipient: RecipientKey | '';
  readonly vibe: VibeKey | '';
  readonly form: BouquetFormFilter;
  readonly petSafeOnly: boolean;
}

export interface ScenePickerRecommendation {
  readonly bouquet: BouquetSummary | BouquetItem;
  readonly score: number;
  readonly formLabel: string;
  readonly matchReason: string;
}

export interface ScenePickerMatchResult {
  readonly items: readonly ScenePickerRecommendation[];
  readonly totalMatched: number;
  readonly greetingPool: readonly string[];
}
