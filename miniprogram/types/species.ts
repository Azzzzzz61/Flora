import type { SeasonKey } from '../config/features';
import type { ColorFamilyKey } from './scene-picker';

/**
 * 领域模型 1：全花材单花标本百科 & 花束单材卡
 */

export type OrbPalette = readonly [string, string, string];

/** 全花材图鉴目录轻量气质筛选标签 */
export type SpeciesMoodTag = 'romantic' | 'elder' | 'minimal';

export type SpeciesFilterKey =
  | 'all'
  | 'seasonal'
  | 'romantic'
  | 'elder'
  | 'minimal'
  | 'longLasting'
  | 'petSafe';

export type SpeciesCategory = 'cut-flower' | 'foliage';
export type SpeciesCategoryFilter = 'all' | SpeciesCategory;

/** 花鉴首页「时令花历」横滑分类 */
export type SpeciesSeasonFilter =
  | 'all'
  | 'hot'
  | 'spring'
  | 'summer'
  | 'autumn'
  | 'winter'
  | 'evergreen';

/** 花鉴首页单行极轻实用筛选胶囊（100% 仅依赖 speciesIndex 22 键） */
export type SpeciesQuickFilterKey =
  | 'petSafe'
  | 'easyCare'
  | 'longLasting'
  | 'mildScent';

export interface HuajianCollection {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly category: SpeciesCategoryFilter;
  readonly filter: SpeciesFilterKey;
  readonly tone: 'mint' | 'sage' | 'blush';
  readonly previewSpeciesIds: readonly string[];
}

export interface SpeciesAlternative {
  readonly name: string;
  readonly hex: string;
}

/** 单花轻量摘要（花鉴瀑布墙、搜索、同属切换、养宠计算与场景低香校验共用） */
export interface SpeciesSummary {
  readonly id: string;
  readonly category: SpeciesCategory;
  readonly name: string;
  readonly latin: string;
  readonly vibe: string;
  readonly shortMeta?: string;
  readonly meaningShort: string;
  /** 列表缩略图键（Cloud 640px WebP；Mock 指向同款 JPG） */
  readonly thumbImageKey: string;
  /** 详情与大图预览高清 960px JPG 键 */
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly peakMonths: readonly number[];
  readonly longLasting?: boolean;
  readonly vaseLife: string;
  readonly careDifficulty: string;
  readonly scent: string;
  readonly petSafe: boolean;
  readonly petLabel: string;
  readonly tags: readonly SpeciesMoodTag[];
  readonly genus?: string;
  readonly bouquetCount?: number;
  readonly detailKey?: string;
}

/** 鲜切花与瓶插叶材完整详情实体 */
export interface FlowerSpecies {
  readonly category: SpeciesCategory;
  readonly longLasting?: boolean;
  readonly peakMonths: readonly number[];
  readonly buyingTips: readonly string[];
  readonly rescueTips: readonly string[];
  readonly vaseStyling: string;
  readonly id: string;
  readonly name: string;
  readonly latin: string;
  readonly vibe: string;
  readonly shortMeta?: string;
  readonly thumbImageKey?: string;
  /** 相对媒体键，经 resolveMediaUrl() 解析（指向高清 JPG） */
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  readonly careDifficulty: string;
  readonly scent: string;
  readonly petSafe: boolean;
  readonly petLabel: string;
  readonly tags: readonly SpeciesMoodTag[];
  readonly meaning: string;
  readonly meaningShort: string;
  readonly story: string;
  readonly zodiac?: string;
  readonly birthMonth?: string;
  readonly giftFor: readonly string[];
  readonly careSteps: readonly string[];
  readonly alternatives: readonly SpeciesAlternative[];
  readonly relatedBouquetIds: readonly string[];
  readonly genus?: string;
  readonly bouquetCount?: number;
  readonly detailKey?: string;
}

export interface SpeciesListQuery {
  readonly category?: SpeciesCategoryFilter;
  readonly filter?: SpeciesFilterKey;
  readonly season?: SeasonKey;
  readonly seasonTab?: SpeciesSeasonFilter | '';
  readonly quickFilter?: SpeciesQuickFilterKey | '';
  readonly colorFamily?: ColorFamilyKey | '';
  readonly keyword?: string;
}

export type StemRole = 'main' | 'secondary' | 'foliage';

/** 花束「所用花材」中的单材独立分卡 */
export interface StemSpec {
  readonly id: string;
  readonly speciesId?: string;
  readonly stepIndex: '①' | '②' | '③';
  readonly role: StemRole;
  readonly roleLabel: string;
  readonly isMain: boolean;
  readonly name: string;
  readonly latin: string;
  /** 兼容历史结构，禁止写入公开 DTO */
  readonly quantity?: string;
  readonly thumbImageKey?: string;
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  readonly careDifficulty?: string;
  readonly scent: string;
  readonly petSafe?: boolean;
  readonly petLabel?: string;
  readonly meaning: string;
  readonly altText: string;
  readonly alternatives: readonly SpeciesAlternative[];
  readonly careSteps: readonly string[];
  readonly relatedBouquetIds: readonly string[];
}
