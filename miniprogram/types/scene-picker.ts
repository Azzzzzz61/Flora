import type { BouquetFormFilter, BouquetItem, BouquetSummary, PrimaryBouquetFormFilter } from './bouquet';

/**
 * 场景快选向导领域模型（纯确定性规则匹配）
 */

export type RecipientKey = 'lover' | 'elder' | 'mom' | 'friend' | 'male' | 'self';

export type ColorFamilyKey = 'pink' | 'cream' | 'peach' | 'crimson' | 'cool' | 'green';
export type SceneFormKey = PrimaryBouquetFormFilter | BouquetFormFilter;

export type VibeKey = 'fresh' | 'cool' | 'warm' | 'mild';

export interface ScenePickerOption<T extends string = string> {
  readonly key: T;
  readonly label: string;
}

export interface ScenePickerQuery {
  readonly recipient: RecipientKey | '';
  readonly vibe?: VibeKey | '';
  readonly form: SceneFormKey;
  readonly colorFamily?: ColorFamilyKey | '';
  readonly petSafeOnly: boolean;
  readonly mildScentOnly?: boolean;
  readonly longLastingOnly?: boolean;
  readonly offset?: number;
  readonly limit?: number;
  readonly shuffleSeed?: number;
}

export interface ScenePickerRecommendation {
  readonly bouquet: BouquetSummary | BouquetItem;
  readonly score: number;
  readonly formLabel: string;
  readonly colorFamily?: ColorFamilyKey;
  readonly matchReason: string;
}

export interface ScenePickerResult {
  readonly items: readonly ScenePickerRecommendation[];
  readonly totalMatched: number;
  readonly hasMore: boolean;
  readonly offset: number;
  readonly limit: number;
}

export type ScenePickerFilter = ScenePickerQuery;
export type ScenePickerMatchResult = ScenePickerResult;
