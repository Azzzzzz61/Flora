import type { BouquetForm, BouquetFormFilter, BouquetSubFilter, RecipePrefTag } from '../types/bouquet';
import type { CollectionChannel, CollectionChannelKey } from '../types/collection';
import type { ColorFamilyKey, RecipientKey, ScenePickerOption, VibeKey } from '../types/scene-picker';
import type { SpeciesFilterKey, SpeciesQuickFilterKey, SpeciesSeasonFilter } from '../types/species';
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

export const FORM_LABEL_MAP: Readonly<Record<BouquetForm, string>> = {
  'korean-bouquet': '韩式手捧',
  'mini-bouquet': '迷你小束',
  'french-bouquet': '法式自然',
  'hug-bucket': '抱抱桶',
  'gift-box': '精致花盒',
  'table-vase': '瓶插桌花',
  'hand-basket': '手提花篮',
  'creative-bouquet': '创意花束',
};

export const FORM_TABS: readonly { readonly id: BouquetFormFilter; readonly label: string }[] = [
  { id: 'all', label: '推荐' },
  ...(Object.keys(FORM_LABEL_MAP) as BouquetForm[]).map(id => ({ id, label: FORM_LABEL_MAP[id] })),
];

export const SUB_FILTER_TABS: readonly { readonly id: BouquetSubFilter; readonly label: string }[] = [
  { id: 'all', label: '全部款式' },
  { id: 'gentle', label: '温柔低饱和' },
  { id: 'gift', label: '生日 / 纪念日' },
  { id: 'long', label: '耐放好打理' },
];

export const FORM_DIRECTORY_META: Readonly<Record<BouquetForm, {
  readonly name: string; readonly subtitle: string; readonly aliases: string;
}>> = {
  'korean-bouquet': { name: '韩式手捧', subtitle: '柔雾花纸与轻纱手捧花', aliases: '韩式花束 韩系手捧花 蕾丝手捧花 轻盈纱裙 经典自然螺旋打法' },
  'mini-bouquet': { name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 小花束 迷你花束' },
  'french-bouquet': { name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束' },
  'hug-bucket': { name: '抱抱桶', subtitle: '圆筒抱花礼', aliases: '花桶 礼桶 圆筒花桶' },
  'gift-box': { name: '精致花盒', subtitle: '免插瓶的精致花礼', aliases: '鲜花花盒 礼盒 蛋糕花盒' },
  'table-vase': { name: '瓶插桌花', subtitle: '日常居家花艺', aliases: '桌面花艺 桌花瓶插' },
  'hand-basket': { name: '手提花篮', subtitle: '松弛出片适合探望', aliases: '花篮 藤篮' },
  'creative-bouquet': { name: '创意花束', subtitle: '别致造型手捧花', aliases: '创意手捧花 毛绒花束' },
};

export const INSPIRATION_RECIPIENT_OPTIONS = [
  { key: 'lover', label: '送恋人' },
  { key: 'elder', label: '送长辈' },
  { key: 'friend', label: '送闺蜜' },
  { key: 'male', label: '送男生' },
  { key: 'self', label: '悦己日常' },
] as const satisfies readonly ScenePickerOption<RecipientKey>[];

export const COLOR_FAMILY_OPTIONS = [
  { key: 'pink', label: '柔粉', color: '#F2A7BD' },
  { key: 'cream', label: '奶白香槟', color: '#EFE6D5' },
  { key: 'peach', label: '蜜桃暖阳', color: '#F4B07A' },
  { key: 'crimson', label: '暗红酒红', color: '#9B283A' },
  { key: 'cool', label: '清冷蓝紫', color: '#94A8D8' },
  { key: 'green', label: '森系绿意', color: '#7CA982' },
] as const satisfies readonly (ScenePickerOption<ColorFamilyKey> & { readonly color: string })[];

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

export const SCENE_FORM_OPTIONS: readonly ScenePickerOption<BouquetFormFilter>[] =
  FORM_TABS.map(({ id, label }) => ({ key: id, label: id === 'all' ? '全部' : label }));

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

export interface HuajianQuickFilterOption {
  readonly key: SpeciesQuickFilterKey;
  readonly label: string;
}

export const HUAJIAN_QUICK_FILTERS: readonly HuajianQuickFilterOption[] = [
  { key: 'petSafe', label: '猫狗友好' },
  { key: 'easyCare', label: '省心好养' },
  { key: 'longLasting', label: '耐放' },
  { key: 'mildScent', label: '淡雅低香' },
];

export interface HuajianColorOption {
  readonly key: ColorFamilyKey;
  readonly label: string;
  readonly color: string;
}

export const HUAJIAN_COLOR_OPTIONS: readonly HuajianColorOption[] = [
  { key: 'pink', label: '柔粉', color: '#F2A7BD' },
  { key: 'cream', label: '奶白香槟', color: '#EFE6D5' },
  { key: 'peach', label: '蜜桃暖阳', color: '#F4B07A' },
  { key: 'crimson', label: '炽烈红', color: '#9B283A' },
  { key: 'cool', label: '蓝紫清冷', color: '#94A8D8' },
  { key: 'green', label: '莫兰迪绿', color: '#7CA982' },
];

export const HUAJIAN_HOT_SPECIES_IDS: readonly string[] = [
  'rose', 'peony', 'tulip', 'ranunculus', 'pieris',
  'eucalyptus', 'spiraea', 'hydrangea', 'sunflower', 'lisianthus',
];

export const COLLECTION_CHANNELS: readonly CollectionChannel[] = [
  {
    key: 'daily', title: '日常见面', subtitle: '轻盈好拿，见朋友与悦己都刚刚好',
    icon: '/assets/tiaohua/king-daily.png',
    subTabs: [
      { key: 'all', label: '全部' },
      { key: 'mini-bouquet', label: '迷你小束' },
      { key: 'table-vase', label: '瓶插桌花' },
      { key: 'long', label: '耐放好养' },
    ],
  },
  {
    key: 'festival', title: '节日限定', subtitle: '重要日子的仪式感花礼，浓烈而体面',
    icon: '/assets/tiaohua/king-festival.png',
    subTabs: [
      { key: 'all', label: '全部' },
      { key: 'romance', label: '浪漫告白' },
      { key: 'mothers', label: '母亲节' },
      { key: 'birthday', label: '生日纪念' },
      { key: 'winter-fest', label: '圣诞冬日' },
    ],
  },
  {
    key: 'season', title: '当季花信', subtitle: '只采此刻花期正盛的应季主花',
    icon: '/assets/tiaohua/king-season.png',
    subTabs: [
      { key: 'spring', label: '春花' },
      { key: 'summer', label: '夏花' },
      { key: 'autumn', label: '秋韵' },
      { key: 'winter', label: '冬枝' },
    ],
  },
  {
    key: 'cool', title: '冷感酷黑', subtitle: '利落克制不甜腻，酷感与送男生都出众',
    icon: '/assets/tiaohua/king-cool.png',
    subTabs: [
      { key: 'all', label: '全部' },
      { key: 'obsidian', label: '曜石酷黑' },
      { key: 'blue-violet', label: '清冷蓝紫' },
      { key: 'crimson', label: '暗红酒红' },
      { key: 'minimal', label: '极简素枝' },
    ],
  },
  {
    key: 'pet', title: '养宠友好', subtitle: '',
    icon: '/assets/tiaohua/king-pet.png',
    petSafetyNotice: '全束花材经 ASPCA 核验对猫狗友好',
    subTabs: SCENE_FORM_OPTIONS,
  },
];

export function normalizeCollectionChannel(raw?: string): CollectionChannelKey {
  if (raw === 'hot' || raw === 'gift') return 'festival';
  return COLLECTION_CHANNELS.find(channel => channel.key === raw)?.key ?? 'daily';
}
