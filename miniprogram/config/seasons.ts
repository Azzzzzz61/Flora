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
  /** 逛花首屏随季节变化的实用养护搜索占位词 */
  readonly guanghuaSearchHint: {
    readonly recommend: string;
    readonly follow: string;
  };
  /** 花季氛围联想说明 */
  readonly flowerMood: string;
}

export const SEASON_ORDER: readonly SeasonKey[] = ['spring', 'summer', 'autumn', 'winter'];

export const SEASON_CONFIG: Readonly<Record<SeasonKey, SeasonMeta>> = {
  spring: {
    key: 'spring',
    label: '春 · 樱雾粉紫',
    shortLabel: '春',
    className: '',
    washStart: '#CFC8EA',
    washMid: '#F3C8DC',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['peony', 'tulip', 'rose', 'ranunculus', 'camellia', 'chamomile'],
    guanghuaSearchHint: {
      recommend: '搜多肉徒长怎么办、郁金香醒花、居家绿植…',
      follow: '搜已关注花友的养植日记、插瓶与晒花…',
    },
    flowerMood: '荔枝玫瑰、郁金香、芍药',
  },
  summer: {
    key: 'summer',
    label: '夏 · 晴空薄荷',
    shortLabel: '夏',
    className: 'season-summer',
    washStart: '#C8E4EC',
    washMid: '#D4ECDD',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['hydrangea', 'sunflower', 'lisianthus', 'rose', 'calla', 'chamomile'],
    guanghuaSearchHint: {
      recommend: '搜绣球垂头怎么救、多肉度夏控水、客厅绿植…',
      follow: '搜已关注花友的度夏养护、清透插瓶动态…',
    },
    flowerMood: '绣球、荷花、洋桔梗、白绿色系',
  },
  autumn: {
    key: 'autumn',
    label: '秋 · 桂影暖杏',
    shortLabel: '秋',
    className: 'season-autumn',
    washStart: '#F3D5B8',
    washMid: '#F2D0D6',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['rose', 'carnation', 'sunflower', 'calla', 'lisianthus', 'orchid'],
    guanghuaSearchHint: {
      recommend: '搜多肉上色露养、秋季插瓶配色、送花灵感…',
      follow: '搜已关注花友的秋日露养、低饱和花束动态…',
    },
    flowerMood: '桂花、香槟/焦糖玫瑰、向日葵',
  },
  winter: {
    key: 'winter',
    label: '冬 · 初雪冷莓',
    shortLabel: '冬',
    className: 'season-winter',
    washStart: '#D5DCEF',
    washMid: '#E7D4E8',
    washEnd: '#FFFFFF',
    spotlightSpeciesIds: ['camellia', 'orchid', 'tulip', 'rose', 'carnation', 'hydrangea'],
    guanghuaSearchHint: {
      recommend: '搜龟背竹越冬浇水、银柳腊梅插瓶、年宵盆栽…',
      follow: '搜已关注花友的冬日暖房养护与晒花动态…',
    },
    flowerMood: '冬青红果、白雪山、冷调花束',
  },
};

export function getSeasonMeta(season: SeasonKey): SeasonMeta {
  return SEASON_CONFIG[season] || SEASON_CONFIG.spring;
}
