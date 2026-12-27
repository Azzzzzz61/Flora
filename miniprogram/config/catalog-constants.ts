import type { BouquetForm, BouquetFormFilter, BouquetSubFilter, RecipePrefTag } from '../types/bouquet';
import type { RecipientKey, ScenePickerOption, VibeKey } from '../types/scene-picker';
import type { SpeciesFilterKey, SpeciesSeasonFilter } from '../types/species';
import type { SeasonKey } from './features';

/**
 * 独立静态 UI 常量表（无任何 Mock 数据依赖，Cloud 生产包与 Mock 开发包共用）
 * 与 workbench/shared/catalog-algo.mjs 保持 1:1 对齐。
 */

export const CATALOG_ALGO_VERSION = 1;

export const RECIPE_PREF_OPTIONS: readonly RecipePrefTag[] = [
  '允许当日同色系微调',
  '不要百合/浓香',
  '养宠安全优先',
];

export const CITY_OPTIONS: readonly string[] = [
  '上海 · 静安',
  '上海 · 长宁',
  '杭州 · 西湖',
  '北京 · 朝阳',
  '成都 · 锦江',
  '不展示',
];

export const FORM_TABS: readonly { readonly id: BouquetFormFilter; readonly label: string }[] = [
  { id: 'all', label: '推荐' },
  { id: 'bouquet', label: '手捧花' },
  { id: 'bucket', label: '抱抱桶' },
  { id: 'basket', label: '花篮' },
  { id: 'box', label: '花盒' },
  { id: 'table', label: '桌花' },
  { id: 'mini', label: '迷你束' },
];

export const SUB_FILTER_TABS: readonly { readonly id: BouquetSubFilter; readonly label: string }[] = [
  { id: 'all', label: '全部款式' },
  { id: 'gentle', label: '温柔低饱和' },
  { id: 'gift', label: '生日 / 纪念日' },
  { id: 'long', label: '耐放好打理' },
];

export const FORM_LABEL_MAP: Readonly<Record<BouquetForm, string>> = {
  bouquet: '手捧花',
  mini: '迷你束',
  table: '桌花',
  basket: '花篮',
  box: '花盒',
  bucket: '抱抱桶',
};

export const FORM_DIRECTORY_META: Readonly<Record<BouquetForm, { readonly name: string; readonly subtitle: string }>> = {
  bouquet: { name: '手捧花', subtitle: '经典自然螺旋打法' },
  bucket: { name: '抱抱桶', subtitle: '立体免插瓶好打理' },
  basket: { name: '手提花篮', subtitle: '松弛出片适合探望' },
  box: { name: '鲜花花盒', subtitle: '精致仪式感藏礼' },
  table: { name: '桌花瓶插', subtitle: '居家客厅日常美学' },
  mini: { name: '迷你小束', subtitle: '悦己轻礼无负担' },
};

export const RECIPIENT_OPTIONS: readonly ScenePickerOption<RecipientKey>[] = [
  { key: 'lover', label: '恋人/伴侣' },
  { key: 'mom', label: '妈妈/长辈' },
  { key: 'friend', label: '闺蜜/朋友' },
  { key: 'male', label: '男生/同事' },
  { key: 'self', label: '送自己/居家' },
];

export const VIBE_OPTIONS: readonly ScenePickerOption<VibeKey>[] = [
  { key: 'fresh', label: '清透温柔' },
  { key: 'cool', label: '高级酷感' },
  { key: 'warm', label: '明媚热烈' },
  { key: 'mild', label: '淡雅低香' },
];

export const SCENE_FORM_OPTIONS: readonly ScenePickerOption<BouquetFormFilter>[] = [
  { key: 'all', label: '不限' },
  { key: 'bouquet', label: '手捧花' },
  { key: 'mini', label: '迷你束' },
  { key: 'table', label: '桌花' },
  { key: 'basket', label: '花篮' },
  { key: 'box', label: '花盒' },
  { key: 'bucket', label: '抱抱桶' },
];

export const SCENE_GREETINGS: Readonly<Record<RecipientKey | 'default', readonly string[]>> = {
  default: [
    '愿你手边有花，心里有光。',
    '寻常日子，也值得一束花。',
    '把好天气，留一份给你。',
    '愿此刻的欢喜，慢慢开。',
  ],
  lover: [
    '寻常的一天，因为是和你，就值得纪念。',
    '偏爱不用等节日，今天也想把花送给你。',
    '想把此刻的温柔和欢喜，都交到你手里。',
    '四季流转，你在身边便是好风景。',
  ],
  mom: [
    '愿花在案头慢慢开，愿您日日都有好心情。',
    '不用忙碌的日子里，请先好好照顾自己。',
    '把一份轻盈的好天气送给您，愿平安喜乐常伴。',
    '感谢您一直以来的温柔照料，愿岁岁安康。',
  ],
  friend: [
    '又是一年花开，愿你自在生长，事事明朗。',
    '带来一点晴天，陪你度过今天。',
    '愿你的小愿望，都有地方慢慢开花。',
    '和合拍的人分享一束花，心情也会变轻盈。',
  ],
  male: [
    '愿往后的日子，安静明亮，自在舒展。',
    '祝新程顺遂，忙碌之余也有松弛时刻。',
    '一束克制清爽的绿意与花影，祝今日好心情。',
    '愿生活有条不紊，案头常有新意。',
  ],
  self: [
    '一小束晴天，送给认真生活的自己。',
    '把喜欢的颜色摆在窗边，今天也要轻盈度过。',
    '不必等待特别的理由，今天本身就值得被犒赏。',
    '愿屋里有花香，心里有留白。',
  ],
};

export interface SpeciesFilterOption {
  readonly key: SpeciesFilterKey;
  readonly label: string;
}

export const SPECIES_FILTER_OPTIONS: readonly SpeciesFilterOption[] = [
  { key: 'all', label: '全部' },
  { key: 'seasonal', label: '当季正美' },
  { key: 'petSafe', label: '养宠安全' },
  { key: 'longLasting', label: '超长花期' },
  { key: 'romantic', label: '温柔浪漫' },
  { key: 'elder', label: '送长辈' },
  { key: 'minimal', label: '清冷高级' },
];

export const SEASON_MONTHS: Readonly<Record<SeasonKey, readonly number[]>> = {
  spring: [3, 4, 5],
  summer: [6, 7, 8],
  autumn: [9, 10, 11],
  winter: [12, 1, 2],
};

export interface HuajianSeasonTab {
  readonly key: SpeciesSeasonFilter;
  readonly label: string;
}

export const HUAJIAN_SEASON_TABS: readonly HuajianSeasonTab[] = [
  { key: 'all', label: '全部' },
  { key: 'hot', label: '热门' },
  { key: 'spring', label: '春花' },
  { key: 'summer', label: '夏花' },
  { key: 'autumn', label: '秋韵' },
  { key: 'winter', label: '冬枝' },
  { key: 'evergreen', label: '四季常有' },
];

export const HUAJIAN_HOT_SPECIES_IDS: readonly string[] = [
  'rose', 'peony', 'tulip', 'ranunculus', 'pieris',
  'eucalyptus', 'spiraea', 'hydrangea', 'sunflower', 'lisianthus',
];
