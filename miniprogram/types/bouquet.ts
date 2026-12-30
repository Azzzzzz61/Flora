import type { SeasonKey } from '../config/features';
import type { OrbPalette, StemSpec } from './species';

/**
 * 领域模型 2：100% 平台 PGC 标准化花束图鉴与微信定制配方卡
 */

export type BouquetForm =
  | 'korean-bouquet'
  | 'mini-bouquet'
  | 'french-bouquet'
  | 'hug-bucket'
  | 'gift-box'
  | 'table-vase'
  | 'hand-basket'
  | 'creative-bouquet';

export const LEGACY_BOUQUET_FORM_MAP = Object.freeze({
  bouquet: 'creative-bouquet',
  mini: 'mini-bouquet', bag: 'mini-bouquet',
  bucket: 'hug-bucket', box: 'gift-box', cake: 'gift-box',
  'lace-bouquet': 'korean-bouquet', 'box-bucket': 'gift-box',
  table: 'table-vase', basket: 'hand-basket',
});

type LegacyForm = keyof typeof LEGACY_BOUQUET_FORM_MAP;
type FormRecord = Pick<BouquetSummary, 'form' | 'wrappingStyle' | 'clusterKey'>;

export function normalizeBouquetForm(form: BouquetForm | LegacyForm, wrappingStyle?: string): BouquetForm {
  if (form === 'bouquet') {
    if (wrappingStyle === 'korean-matte' || wrappingStyle === 'organza-lace') return 'korean-bouquet';
    if (wrappingStyle === 'french-minimal') return 'french-bouquet';
  }
  return Object.prototype.hasOwnProperty.call(LEGACY_BOUQUET_FORM_MAP, form)
    ? LEGACY_BOUQUET_FORM_MAP[form as LegacyForm] : form as BouquetForm;
}

export function bouquetFormOf(item: FormRecord) {
  return normalizeBouquetForm(item.form, item.wrappingStyle);
}

// 旧手捧筛选覆盖韩式、法式与创意三类。
export function matchesBouquetForm(item: FormRecord, filter: BouquetFormFilter | LegacyForm) {
  if (filter === 'all') return true;
  const form = bouquetFormOf(item);
  if (filter === 'bouquet') return form === 'korean-bouquet'
    || form === 'french-bouquet' || form === 'creative-bouquet';
  return form === normalizeBouquetForm(filter);
}

export function normalizeBouquetRecord<T extends FormRecord>(item: T): T {
  const form = bouquetFormOf(item);
  if (form === item.form) return item;
  const clusterKey = item.clusterKey?.replace(/^[^:]+::/, form + '::');
  return { ...item, form, clusterKey };
}

export type BouquetFormFilter = 'all' | BouquetForm;
export type PrimaryBouquetForm = 'bouquet' | 'hug-bucket' | 'gift-box' | 'hand-basket' | 'table-vase';
export type PrimaryBouquetFormFilter = 'all' | PrimaryBouquetForm;
export type BouquetSizeTier = 'handheld' | 'standard' | 'grand';
export type BouquetSubForm = BouquetSizeTier | 'box-regular' | 'box-cake' | 'basket-hand' | 'basket-opening';
export type BouquetSubFormFilter = 'all' | BouquetSubForm;
export type BouquetSubFilter = 'all' | 'gentle' | 'gift' | 'long';
export type BouquetBadgeTone = 'lime' | 'blush' | 'iris' | 'soft';
export type BouquetMaterialType = 'fresh' | 'dried-preserved' | 'artificial';
export type BouquetKingFilter = '' | 'all' | 'hot' | 'season' | 'gift' | 'daily' | 'pet';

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

/** 统一目录分页结构（version 绑定同一快照，禁止跨版拼接） */
export interface Page<T> {
  readonly version: string;
  readonly items: readonly T[];
  readonly total: number;
  readonly nextCursor: string | null;
}

/** 标准化花束轻量摘要（列表、推荐、搜索与收藏夹卡片共用） */
export interface BouquetSummary {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsSummary: string;
  /** 列表缩略图键（Cloud 640px WebP；Mock 指向同款 JPG） */
  readonly thumbImageKey: string;
  /** 详情、预览、配方卡与名片导出高清 JPG 键 */
  readonly coverImageKey: string;
  readonly form: BouquetForm;
  readonly speciesIds: readonly string[];
  readonly mainSpeciesIds?: readonly string[];
  readonly subFilters: readonly Exclude<BouquetSubFilter, 'all'>[];
  readonly orb: OrbPalette;
  readonly toneLabel: string;
  readonly badgeText: string;
  readonly badgeTone: BouquetBadgeTone;
  readonly dailyLight: boolean;
  readonly petSafe: boolean;
  readonly materialType?: BouquetMaterialType;
  readonly seasonMask?: number;
  readonly clusterKey?: string;
  readonly wrappingPalette?: string;
  readonly wrappingStyle?: string;
  readonly sizeTier?: BouquetSizeTier;
  readonly subForm?: BouquetSubForm | string;
  readonly shelfTier?: 'primary' | 'variant';
  readonly shopBucket?: string;
  readonly editorialBoost?: 0 | 1 | 2;
  readonly editorialStartDate?: string;
  readonly editorialEndDate?: string;
  readonly detailKey?: string;
}

/** 标准化花束完整详情实体（按需读取） */
export interface BouquetItem {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly thumbImageKey?: string;
  readonly coverImageKey: string;
  readonly form: BouquetForm;
  readonly speciesIds: readonly string[];
  readonly mainSpeciesIds?: readonly string[];
  readonly subFilters: readonly Exclude<BouquetSubFilter, 'all'>[];
  readonly orb: OrbPalette;
  readonly toneLabel: string;
  readonly badgeText: string;
  readonly badgeTone: BouquetBadgeTone;
  readonly sizeSpec: string;
  readonly vaseLife: string;
  readonly dailyLight: boolean;
  readonly petSafe: boolean;
  readonly recipeSummary: BouquetRecipeSummary;
  /** 仅限 Mock 历史数据结构兼容；公开云端 DTO 与前台展示禁止输出 */
  readonly aiReason?: string;
  readonly stems: readonly StemSpec[];
  readonly materialType?: BouquetMaterialType;
  readonly seasonMask?: number;
  readonly clusterKey?: string;
  readonly wrappingPalette?: string;
  readonly wrappingStyle?: string;
  readonly sizeTier?: BouquetSizeTier;
  readonly subForm?: BouquetSubForm | string;
  readonly shelfTier?: 'primary' | 'variant';
  readonly plushiePlacement?: 'none' | 'embedded';
  readonly detailKey?: string;
}

/** 微信定制配方卡标准数据结构（页面展示 + Canvas 2D 高清导出共用） */
export interface BouquetRecipeCard {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly form?: BouquetForm;
  readonly materialType?: BouquetMaterialType;
  readonly wrappingStyle?: string;
  readonly sizeTier?: BouquetSizeTier;
  readonly subForm?: BouquetSubForm | string;
  readonly sizeSpec: string;
  readonly coverImageKey: string;
  readonly orb: OrbPalette;
  readonly recipeSummary: BouquetRecipeSummary;
  readonly vaseLife: string;
  readonly selectedPrefs: readonly RecipePrefTag[];
  readonly customNote: string;
  readonly budget: string;
  readonly pickupTime: string;
}

export interface BouquetListQuery {
  readonly form?: BouquetFormFilter;
  readonly primaryForm?: PrimaryBouquetFormFilter;
  readonly subForm?: BouquetSubFormFilter;
  readonly sub?: BouquetSubFilter;
  readonly king?: BouquetKingFilter;
  readonly season?: SeasonKey | '';
  readonly speciesId?: string;
  readonly petSafeOnly?: boolean;
  readonly keyword?: string;
}
