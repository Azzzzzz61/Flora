/**
 * 领域模型 1：全花材单花标本百科 & 花束单材卡
 * 对照：prototypes/tiaohua.html（S04 / S05 / S06）
 */

export type OrbPalette = readonly [string, string, string];

/** 全花材图鉴目录（S05）轻量气质筛选标签 */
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

/** 花鉴首页「时令花历」横滑分类（hot 为固定经典热门，不随四季流雾主题变化） */
export type SpeciesSeasonFilter =
  | 'all'
  | 'hot'
  | 'spring'
  | 'summer'
  | 'autumn'
  | 'winter'
  | 'evergreen';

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

/** 鲜切花与瓶插叶材 */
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
  /** 相对媒体键，经 resolveMediaUrl() 解析 */
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  /** 真实植物养护难度（独立于 petSafe），如「省心好养 / 日常照料 / 需多留意」 */
  readonly careDifficulty: string;
  readonly scent: string;
  readonly petSafe: boolean;
  readonly petLabel: string;
  readonly tags: readonly SpeciesMoodTag[];
  readonly meaning: string;
  /** 4–6 字极简花语/气质，用于花鉴列表卡副标题 */
  readonly meaningShort: string;
  /** 35–65 字走心克制的花语故事/文化寓意 */
  readonly story: string;
  /** 对应星座（可选，仅公认传统花填写），如「金牛座 · 天秤座」 */
  readonly zodiac?: string;
  /** 传统诞生月（可选，仅传统十二月诞生花填写），如「六月诞生花」 */
  readonly birthMonth?: string;
  /** 2–3 个适合赠送对象/场景短标签 */
  readonly giftFor: readonly string[];
  /** 醒花与养护 3 步要点 */
  readonly careSteps: readonly string[];
  /** 花店缺货同色系平替 */
  readonly alternatives: readonly SpeciesAlternative[];
  /** 含该花的推荐花束 ID */
  readonly relatedBouquetIds: readonly string[];
}

export type StemRole = 'main' | 'secondary' | 'foliage';

/** 花束「所用花材」中的单材独立分卡（S04 联动 S06） */
export interface StemSpec {
  readonly id: string;
  /** 若可归入花鉴，填对应 speciesId */
  readonly speciesId?: string;
  readonly stepIndex: '①' | '②' | '③';
  readonly role: StemRole;
  readonly roleLabel: string;
  readonly isMain: boolean;
  readonly name: string;
  readonly latin: string;
  /** 兼容历史结构，默认不再记录数量 */
  readonly quantity?: string;
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  /** 单材养护难度 */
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
