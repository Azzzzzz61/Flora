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
    label: '夏 · 晴空荷露',
    shortLabel: '夏',
    className: 'season-summer',
    washStart: '#9FD8F2',
    washMid: '#BCEAD5',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['hydrangea', 'sunflower', 'lisianthus', 'rose', 'calla', 'chamomile'],
    flowerMood: '绣球、荷花、洋桔梗、白绿色系',
  },
  autumn: {
    key: 'autumn',
    label: '秋 · 金桂蜜杏',
    shortLabel: '秋',
    className: 'season-autumn',
    washStart: '#F6C88F',
    washMid: '#F4B99B',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['rose', 'carnation', 'sunflower', 'calla', 'lisianthus', 'orchid'],
    flowerMood: '桂花、香槟/焦糖玫瑰、向日葵',
  },
  winter: {
    key: 'winter',
    label: '冬 · 极光冰莓',
    shortLabel: '冬',
    className: 'season-winter',
    washStart: '#AEC6E8',
    washMid: '#DFCBEB',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['camellia', 'orchid', 'tulip', 'rose', 'carnation', 'hydrangea'],
    flowerMood: '冬青红果、白雪山、冷调花束',
  },
};

export function getSeasonMeta(season: SeasonKey): SeasonMeta {
  return SEASON_CONFIG[season] || SEASON_CONFIG.spring;
}
