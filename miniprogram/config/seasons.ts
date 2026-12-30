import type { SeasonKey } from './features';

export interface SeasonMeta {
  readonly key: SeasonKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly className: string;
  /** 仅允许替换的 2 个顶部流雾 Token（DESIGN.md §2.2 铁律） */
  readonly washStart: string;
  readonly washMid: string;
  readonly washEnd: string;
  /** 挑花首屏「四季动态热门花材快选条」展示的 6 种当季主花 ID */
  readonly spotlightSpeciesIds: readonly string[];
  /** 花季氛围联想说明 */
  readonly flowerMood: string;
}

export const SEASON_ORDER: readonly SeasonKey[] = ['spring', 'summer', 'autumn', 'winter'];

export const SEASON_CONFIG: Readonly<Record<SeasonKey, SeasonMeta>> = {
  spring: {
    key: 'spring',
    label: '春 · 樱桃嫩芽',
    shortLabel: '春',
    className: '',
    washStart: '#F7C5DA',
    washMid: '#E0EDC8',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['peony', 'tulip', 'rose', 'ranunculus', 'camellia', 'chamomile'],
    flowerMood: '荔枝玫瑰、郁金香、芍药',
  },
  summer: {
    key: 'summer',
    label: '夏 · 晴空柠阳',
    shortLabel: '夏',
    className: 'season-summer',
    washStart: '#9BD8F4',
    washMid: '#FBEFA8',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['hydrangea', 'sunflower', 'lisianthus', 'rose', 'calla', 'chamomile'],
    flowerMood: '绣球、向日葵、洋桔梗、晴空浅柠',
  },
  autumn: {
    key: 'autumn',
    label: '秋 · 银杏红枫',
    shortLabel: '秋',
    className: 'season-autumn',
    washStart: '#F5C882',
    washMid: '#EA9E9E',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['rose', 'carnation', 'sunflower', 'calla', 'lisianthus', 'orchid'],
    flowerMood: '银杏、红枫叶材、香槟/焦糖玫瑰',
  },
  winter: {
    key: 'winter',
    label: '冬 · 极光冰绿',
    shortLabel: '冬',
    className: 'season-winter',
    washStart: '#D6C1F0',
    washMid: '#B9E8DF',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['camellia', 'orchid', 'tulip', 'rose', 'carnation', 'hydrangea'],
    flowerMood: '银莲花、白雪山、冷调极光花束',
  },
};

export function getSeasonMeta(season: SeasonKey): SeasonMeta {
  return SEASON_CONFIG[season] || SEASON_CONFIG.spring;
}
