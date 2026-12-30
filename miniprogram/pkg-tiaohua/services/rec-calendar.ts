import { SEASON_MONTHS } from '../../config/catalog-constants';
import type { SeasonKey } from '../../config/features';
import { getSeasonMeta, SEASON_ORDER } from '../../config/seasons';
import type { BouquetItem, BouquetSummary } from '../../types/bouquet';
import type { ColorFamilyKey } from '../../types/scene-picker';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';

type AnyBouquet = BouquetSummary | BouquetItem;
type AnySpecies = SpeciesSummary | FlowerSpecies;
type SpeciesMap = ReadonlyMap<string, Pick<AnySpecies, 'id' | 'name' | 'peakMonths'>>;

export type FestivalKey =
  | 'new-year'
  | 'spring-festival'
  | 'valentines'
  | 'womens-day'
  | 'mothers-day'
  | '520'
  | 'graduation'
  | 'qixi'
  | 'teachers-day'
  | 'christmas';

export interface ActiveFestival {
  readonly key: FestivalKey;
  readonly label: string;
  readonly strength: number;
  readonly daysFromAnchor: number;
}

export interface SeasonSpeciesSets {
  readonly peakIds: ReadonlySet<string>;
  readonly adjacentIds: ReadonlySet<string>;
  readonly nonEvergreenInSeasonIds: ReadonlySet<string>;
}

/** 2026–2035 官方公历查表（农历正月初一 & 七月初七，单位 [月, 日]） */
const LUNAR_SPRING_FESTIVAL: Readonly<Record<number, readonly [number, number]>> = {
  2026: [2, 17],
  2027: [2, 6],
  2028: [1, 26],
  2029: [2, 13],
  2030: [2, 3],
  2031: [1, 23],
  2032: [2, 11],
  2033: [1, 31],
  2034: [2, 19],
  2035: [2, 8],
};

const LUNAR_QIXI: Readonly<Record<number, readonly [number, number]>> = {
  2026: [8, 19],
  2027: [8, 8],
  2028: [8, 26],
  2029: [8, 16],
  2030: [8, 5],
  2031: [8, 24],
  2032: [8, 12],
  2033: [8, 1],
  2034: [8, 20],
  2035: [8, 10],
};

const DAY_MS = 24 * 3600 * 1000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 按本地自然日格式化 YYYY-MM-DD（避免 UTC 跨日偏移） */
export function formatLocalDateIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function getSeasonKeyForDate(now: Date = new Date()): SeasonKey {
  const m = now.getMonth() + 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 11) return 'autumn';
  return 'winter';
}

function localDaySerial(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

/** 动态计算指定年份母亲节（5 月第 2 个周日）的公历日期 [5, day] */
export function getMothersDayDate(year: number): readonly [number, number] {
  const mayFirstDow = new Date(year, 4, 1).getDay();
  const secondSunday = 8 + ((7 - mayFirstDow) % 7);
  return [5, secondSunday];
}

/**
 * 复用 collection.ts 经验证的「排除 12 个月常青花、按主花峰月归季」口径，
 * 彻底规避 86.9% `seasonMask === 15` 失真陷阱。
 */
export function classifySeasonSpecies(
  species: SpeciesMap,
  season: SeasonKey,
): SeasonSpeciesSets {
  const spotlight = getSeasonMeta(season).spotlightSpeciesIds;
  const months = SEASON_MONTHS[season];
  const peakIds = new Set<string>();
  const adjacentIds = new Set<string>();
  const nonEvergreenInSeasonIds = new Set<string>();

  for (const { id, peakMonths } of species.values()) {
    if (!peakMonths?.length || peakMonths.length >= 12) continue;
    const hits = months.filter((month) => peakMonths.includes(month)).length;
    if (!hits) continue;
    nonEvergreenInSeasonIds.add(id);
    const short = peakMonths.length <= 6;
    const featured = spotlight.some((base) => id === base || id.startsWith(`${base}-`));
    if (
      (short &&
        SEASON_ORDER.every(
          (key) => SEASON_MONTHS[key].filter((month) => peakMonths.includes(month)).length <= hits,
        )) ||
      (featured && peakMonths.length <= 9 && hits === months.length)
    ) {
      peakIds.add(id);
    } else if (short || featured) {
      adjacentIds.add(id);
    }
  }
  return { peakIds, adjacentIds, nonEvergreenInSeasonIds };
}

function getMainSpeciesIds(bouquet: AnyBouquet): readonly string[] {
  if (bouquet.mainSpeciesIds?.length) return bouquet.mainSpeciesIds;
  if ('stems' in bouquet && Array.isArray(bouquet.stems)) {
    const mains = bouquet.stems
      .filter((s) => s.role === 'main' && s.speciesId)
      .map((s) => s.speciesId as string);
    if (mains.length) return mains;
  }
  return [];
}

/**
 * 计算单束花在指定季节的花期分：
 * - 主花精准命中峰月集合：1.0
 * - 主花命中当季非全年品种：0.55
 * - 其余（常青或非当季）：0
 */
export function scoreBouquetSeasonality(
  bouquet: AnyBouquet,
  species: SpeciesMap,
  season: SeasonKey,
  precomputed?: SeasonSpeciesSets,
): number {
  const sets = precomputed || classifySeasonSpecies(species, season);
  const mains = getMainSpeciesIds(bouquet);
  if (!mains.length) return 0;
  for (const id of mains) {
    if (sets.peakIds.has(id)) return 1.0;
  }
  for (const id of mains) {
    if (sets.adjacentIds.has(id) || sets.nonEvergreenInSeasonIds.has(id)) return 0.55;
  }
  return 0;
}

interface FestivalSpec {
  readonly key: FestivalKey;
  readonly label: string;
  readonly beforeDays: number;
  readonly afterDays: number;
  readonly peakStrength: number;
  readonly anchor: (year: number) => readonly [number, number] | null;
}

const FESTIVAL_SPECS: readonly FestivalSpec[] = [
  { key: 'new-year', label: '元旦', beforeDays: 5, afterDays: 1, peakStrength: 0.9, anchor: () => [1, 1] },
  {
    key: 'spring-festival',
    label: '春节',
    beforeDays: 10,
    afterDays: 5,
    peakStrength: 1.0,
    anchor: (y) => LUNAR_SPRING_FESTIVAL[y] || null,
  },
  { key: 'valentines', label: '情人节', beforeDays: 7, afterDays: 1, peakStrength: 1.0, anchor: () => [2, 14] },
  { key: 'womens-day', label: '妇女节', beforeDays: 6, afterDays: 1, peakStrength: 0.9, anchor: () => [3, 8] },
  {
    key: 'mothers-day',
    label: '母亲节',
    beforeDays: 7,
    afterDays: 1,
    peakStrength: 1.0,
    anchor: (y) => getMothersDayDate(y),
  },
  { key: '520', label: '520', beforeDays: 6, afterDays: 1, peakStrength: 0.95, anchor: () => [5, 20] },
  {
    key: 'qixi',
    label: '七夕',
    beforeDays: 7,
    afterDays: 1,
    peakStrength: 1.0,
    anchor: (y) => LUNAR_QIXI[y] || null,
  },
  { key: 'teachers-day', label: '教师节', beforeDays: 6, afterDays: 1, peakStrength: 0.95, anchor: () => [9, 10] },
  { key: 'christmas', label: '圣诞节', beforeDays: 9, afterDays: 1, peakStrength: 1.0, anchor: () => [12, 25] },
];

/** 获取当前本地自然日命中的所有活跃送花节庆（支持跨年窗口与 6 月毕业季温和升温） */
export function getActiveFestivals(now: Date = new Date()): ActiveFestival[] {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const todaySerial = localDaySerial(year, month, day);
  const active: ActiveFestival[] = [];

  for (const spec of FESTIVAL_SPECS) {
    let matched: ActiveFestival | null = null;
    for (const checkYear of [year - 1, year, year + 1]) {
      const md = spec.anchor(checkYear);
      if (!md) continue;
      const diff = todaySerial - localDaySerial(checkYear, md[0], md[1]);
      if (diff >= -spec.beforeDays && diff <= spec.afterDays) {
        const span = Math.max(1, diff < 0 ? spec.beforeDays : spec.afterDays);
        const closeness = 1 - (Math.abs(diff) / (span + 1)) * 0.25;
        const strength = Number((spec.peakStrength * closeness).toFixed(3));
        if (!matched || strength > matched.strength) {
          matched = { key: spec.key, label: spec.label, strength, daysFromAnchor: diff };
        }
      }
    }
    if (matched) active.push(matched);
  }

  // 毕业季：6/1–6/30 全月温和升温
  if (month === 6) {
    active.push({ key: 'graduation', label: '毕业季', strength: 0.65, daysFromAnchor: day - 15 });
  }

  active.sort((a, b) => b.strength - a.strength);
  return active;
}

const GIFT_FORMS = new Set(['hand-basket', 'hug-bucket', 'gift-box']);

function mainFlowerNames(bouquet: AnyBouquet, species: SpeciesMap): string {
  const mains = getMainSpeciesIds(bouquet);
  return mains.map((id) => species.get(id)?.name || '').join(' ');
}

function allFlowerNames(bouquet: AnyBouquet, species: SpeciesMap): string {
  const ids = bouquet.speciesIds?.length ? bouquet.speciesIds : getMainSpeciesIds(bouquet);
  return ids.map((id) => species.get(id)?.name || '').join(' ');
}

/** 计算花束对特定节庆的契合度 [0, 1]（圣诞严格松枝/冬青 1.0，红金/酒红 0.55 防刷屏） */
export function scoreBouquetFestival(
  bouquet: AnyBouquet,
  species: SpeciesMap,
  colorFamily: ColorFamilyKey,
  festival: FestivalKey,
): number {
  const mains = mainFlowerNames(bouquet, species);
  const text = `${bouquet.shortName || ''} ${bouquet.badgeText || ''} ${bouquet.toneLabel || ''}`;
  const style = bouquet.wrappingStyle || '';
  const palette = bouquet.wrappingPalette || '';
  const isGiftForm = GIFT_FORMS.has(bouquet.form);

  switch (festival) {
    case 'new-year':
    case 'spring-festival': {
      const strict =
        /蝴蝶兰|大花蕙兰|国兰|冬青|红果|银柳|腊梅|红掌|金桔/.test(mains) ||
        /新年|春节|年宵|元旦|鸿运|贺岁|红果|迎春/.test(text) ||
        (palette === 'crimson-red' && (isGiftForm || bouquet.form === 'table-vase'));
      if (strict) return 1.0;
      if (!bouquet.dailyLight && (colorFamily === 'crimson' || (colorFamily === 'peach' && isGiftForm))) {
        return 0.55;
      }
      return 0;
    }
    case 'valentines':
    case '520': {
      if (bouquet.dailyLight) return 0;
      const rose = /玫瑰|月季/.test(mains);
      const strict =
        (rose && (colorFamily === 'crimson' || colorFamily === 'pink' || palette === 'crimson-red' || palette === 'blush-pink')) ||
        /告白|表白|求婚|浪漫|情人|挚爱|520/.test(text);
      if (strict) return 1.0;
      if (
        rose ||
        style === 'organza-lace' ||
        style === 'acrylic-case' ||
        style === 'hatbox-bucket' ||
        colorFamily === 'crimson' ||
        colorFamily === 'pink'
      ) {
        return 0.55;
      }
      return 0;
    }
    case 'womens-day': {
      const strict =
        /郁金香|芍药|洋牡丹|玫瑰|康乃馨|绣球/.test(mains) &&
        (colorFamily === 'pink' || colorFamily === 'peach' || colorFamily === 'cream') ||
        /女神|妇女|悦己|宠爱|温柔/.test(text);
      if (strict) return 1.0;
      if (bouquet.dailyLight || colorFamily === 'pink' || colorFamily === 'peach' || style === 'korean-matte') {
        return 0.55;
      }
      return 0;
    }
    case 'mothers-day': {
      const strict =
        /康乃馨|芍药|蝴蝶兰|牡丹|百合/.test(mains) ||
        /母亲|妈妈|长辈|感恩/.test(text);
      if (strict) return 1.0;
      if (
        (isGiftForm || bouquet.form === 'table-vase') &&
        (colorFamily === 'pink' || colorFamily === 'peach' || colorFamily === 'cream')
      ) {
        return 0.55;
      }
      return 0;
    }
    case 'graduation': {
      const strict =
        /向日葵|香槟玫瑰|碎冰蓝|洋桔梗|雏菊|扶郎|非洲菊|满天星/.test(mains) ||
        /毕业|前程|向日葵|晴朗|元气/.test(text);
      if (strict) return 1.0;
      if (
        (colorFamily === 'peach' || colorFamily === 'cool' || colorFamily === 'cream') &&
        (bouquet.form === 'korean-bouquet' || bouquet.form === 'mini-bouquet' || bouquet.form === 'french-bouquet')
      ) {
        return 0.55;
      }
      return 0;
    }
    case 'qixi': {
      if (bouquet.dailyLight) return 0;
      const strict =
        (/玫瑰|月季|碎冰蓝|绣球|郁金香/.test(mains) &&
          (colorFamily === 'pink' || colorFamily === 'crimson' || colorFamily === 'cool')) ||
        /七夕|浪漫|告白|星空|碎冰蓝|求婚/.test(text) ||
        (style === 'organza-lace' || style === 'acrylic-case' || palette === 'dark-black');
      if (strict) return 1.0;
      if (colorFamily === 'pink' || colorFamily === 'crimson' || colorFamily === 'cool') {
        return 0.55;
      }
      return 0;
    }
    case 'teachers-day': {
      const strict =
        /向日葵|康乃馨|百合|蝴蝶兰|洋桔梗|郁金香/.test(mains) ||
        /教师|老师|师长|感恩|桃李/.test(text);
      if (strict) return 1.0;
      if (isGiftForm || bouquet.form === 'table-vase' || colorFamily === 'peach' || colorFamily === 'cream') {
        return 0.55;
      }
      return 0;
    }
    case 'christmas': {
      const allNames = allFlowerNames(bouquet, species);
      const strict =
        /冬青|松枝|冷杉|诺贝松|雪松|松果|红果/.test(allNames) ||
        style === 'christmas-knit' ||
        style === 'faux-fur' ||
        /圣诞|平安夜|冬青|松枝/.test(text);
      if (strict) return 1.0;
      if (colorFamily === 'crimson' || palette === 'crimson-red' || /冬日|红金|酒红/.test(text)) {
        return 0.55;
      }
      return 0;
    }
  }
}

/** 校验人工主推生效窗口（按当地自然日 YYYY-MM-DD，过期或未到自动回落 0） */
export function getActiveEditorialBoost(
  item: Pick<BouquetSummary, 'editorialBoost' | 'editorialStartDate' | 'editorialEndDate'>,
  todayIso: string,
): 0 | 1 | 2 {
  const boost = item.editorialBoost;
  if (boost !== 1 && boost !== 2) return 0;
  const start = typeof item.editorialStartDate === 'string' ? item.editorialStartDate.trim() : '';
  const end = typeof item.editorialEndDate === 'string' ? item.editorialEndDate.trim() : '';
  if (start && todayIso < start) return 0;
  if (end && todayIso > end) return 0;
  return boost;
}
