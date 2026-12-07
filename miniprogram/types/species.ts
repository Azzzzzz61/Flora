/**
 * 领域模型 1：全花材单花标本百科 & 花束爆炸拆解单材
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
  | 'petSafe';

export interface SpeciesAlternative {
  readonly name: string;
  readonly hex: string;
}

/** 单花纯白标本百科（首批 12 种核心切花） */
export interface FlowerSpecies {
  readonly id: string;
  readonly name: string;
  readonly latin: string;
  readonly vibe: string;
  /** 相对媒体键，经 resolveMediaUrl() 解析 */
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  readonly scent: string;
  readonly petSafe: boolean;
  readonly petLabel: string;
  readonly tags: readonly SpeciesMoodTag[];
  readonly meaning: string;
  /** 醒花与养护 3 步要点 */
  readonly careSteps: readonly string[];
  /** 花店缺货同色系平替 */
  readonly alternatives: readonly SpeciesAlternative[];
  /** 含该花的推荐花束 ID */
  readonly relatedBouquetIds: readonly string[];
}

export type StemRole = 'main' | 'secondary' | 'foliage' | 'wrapping';

/** 花束爆炸拆解中的单材独立分卡（S04 联动 S06） */
export interface StemSpec {
  readonly id: string;
  /** 若可归入 12 种核心单花百科，填对应 speciesId */
  readonly speciesId?: string;
  readonly stepIndex: '①' | '②' | '③' | '④';
  readonly role: StemRole;
  readonly roleLabel: string;
  readonly isMain: boolean;
  readonly name: string;
  readonly latin: string;
  readonly quantity: string;
  readonly imageKey: string;
  readonly orb: OrbPalette;
  readonly season: string;
  readonly vaseLife: string;
  readonly scent: string;
  readonly petSafe?: boolean;
  readonly petLabel?: string;
  readonly meaning: string;
  readonly altText: string;
  readonly alternatives: readonly SpeciesAlternative[];
  readonly careSteps: readonly string[];
  readonly relatedBouquetIds: readonly string[];
}
