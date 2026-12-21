import type { OrbPalette, StemSpec } from './species';

/**
 * 领域模型 2：100% 平台 PGC 标准化花束图鉴与微信定制配方卡
 * 对照：prototypes/tiaohua.html（S01 / S02 / S04 / S07）& prototypes/wode.html（S02）
 */

export type BouquetForm =
  | 'bouquet'
  | 'bucket'
  | 'basket'
  | 'box'
  | 'table'
  | 'mini';

export type BouquetFormFilter = 'all' | BouquetForm;

export type BouquetSubFilter = 'all' | 'gentle' | 'gift' | 'long';

export type BouquetBadgeTone = 'lime' | 'blush' | 'iris' | 'soft';

export type BouquetMaterialType = 'fresh' | 'dried-preserved' | 'artificial';

/** 微信定制配方卡一键可勾选偏好（S07 与我的 S02 1:1 统一） */
export type RecipePrefTag =
  | '允许当日同色系微调'
  | '不要百合/浓香'
  | '养宠安全优先';

export interface BouquetRecipeSummary {
  readonly main: string;
  readonly secondary: string;
  readonly foliage: string;
}

export interface BouquetFormDirectoryItem {
  readonly id: BouquetForm;
  readonly name: string;
  readonly subtitle: string;
  readonly imageKey: string;
}

/** 标准化花束主实体 */
export interface BouquetItem {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverImageKey: string;
  readonly form: BouquetForm;
  readonly speciesIds: readonly string[];
  readonly subFilters: readonly Exclude<BouquetSubFilter, 'all'>[];
  readonly orb: OrbPalette;
  readonly toneLabel: string;
  readonly badgeText: string;
  readonly badgeTone: BouquetBadgeTone;
  readonly sizeSpec: string;
  readonly vaseLife: string;
  /** 适合日常随手买、居家小摆件的轻巧花束（不涉及任何价格/金额） */
  readonly dailyLight: boolean;
  /** 整束花材（含叶材）均对猫狗友好，无高风险花材 */
  readonly petSafe: boolean;
  readonly recipeSummary: BouquetRecipeSummary;
  readonly defaultGreeting: string;
  readonly aiReason: string;
  /** 花束花材与叶材独立百科项 */
  readonly stems: readonly StemSpec[];
  /** 以下后台内部策展与材质分流字段，严禁透传至小程序前台展示文本 */
  readonly materialType?: BouquetMaterialType;
  readonly clusterKey?: string;
  readonly wrappingPalette?: string;
  readonly wrappingStyle?: string;
  readonly shelfTier?: 'primary' | 'variant';
  readonly plushiePlacement?: 'none' | 'embedded';
}

/** 微信定制配方卡标准数据结构（页面展示 + Canvas 2D 高清导出共用） */
export interface BouquetRecipeCard {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly sizeSpec: string;
  readonly coverImageKey: string;
  readonly orb: OrbPalette;
  readonly recipeSummary: BouquetRecipeSummary;
  readonly vaseLife: string;
  readonly selectedPrefs: readonly RecipePrefTag[];
  readonly customNote: string;
  readonly greeting: string;
  readonly budget: string;
  readonly pickupTime: string;
}

export interface BouquetListQuery {
  readonly form?: BouquetFormFilter;
  readonly sub?: BouquetSubFilter;
  readonly speciesId?: string;
  readonly keyword?: string;
}
