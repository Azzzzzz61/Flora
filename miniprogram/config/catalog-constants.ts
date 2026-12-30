import { bouquetFormOf, type BouquetForm, type BouquetFormFilter, type BouquetItem, type BouquetSizeTier, type BouquetSubFilter, type BouquetSubForm, type BouquetSubFormFilter, type BouquetSummary, type PrimaryBouquetForm, type PrimaryBouquetFormFilter, type RecipePrefTag } from '../types/bouquet';
import type { CollectionChannel, CollectionChannelKey } from '../types/collection';
import type { ColorFamilyKey, RecipientKey, ScenePickerOption, VibeKey } from '../types/scene-picker';
import type { SpeciesFilterKey, SpeciesQuickFilterKey, SpeciesSeasonFilter } from '../types/species';
import type { SeasonKey } from './features';

export const CATALOG_ALGO_VERSION = 1;
export const RECIPE_PREF_OPTIONS: readonly RecipePrefTag[] = ['允许当日同色系微调', '不要百合/浓香', '养宠安全优先'];
export const CITY_OPTIONS: readonly string[] = ['上海 · 静安', '上海 · 长宁', '杭州 · 西湖', '北京 · 朝阳', '成都 · 锦江', '不展示'];

export const FORM_LABEL_MAP: Readonly<Record<BouquetForm, string>> = {
  'korean-bouquet': '韩式手捧', 'mini-bouquet': '迷你小束', 'french-bouquet': '法式自然', 'hug-bucket': '抱抱桶',
  'gift-box': '精致花盒', 'table-vase': '瓶插桌花', 'hand-basket': '手提花篮', 'creative-bouquet': '创意花束',
};
export const FORM_TABS: readonly { readonly id: BouquetFormFilter; readonly label: string }[] = [
  { id: 'all', label: '推荐' },
  ...(Object.keys(FORM_LABEL_MAP) as BouquetForm[]).map(id => ({ id, label: FORM_LABEL_MAP[id] })),
];
export const SUB_FILTER_TABS: readonly { readonly id: BouquetSubFilter; readonly label: string }[] = [
  { id: 'all', label: '全部款式' }, { id: 'gentle', label: '温柔低饱和' },
  { id: 'gift', label: '生日 / 纪念日' }, { id: 'long', label: '耐放好打理' },
];
export const FORM_DIRECTORY_META: Readonly<Record<BouquetForm, { readonly name: string; readonly subtitle: string; readonly aliases: string }>> = {
  'korean-bouquet': { name: '韩式手捧', subtitle: '柔雾花纸与轻纱手捧花', aliases: '韩式花束 韩系手捧花 蕾丝手捧花 轻盈纱裙 经典自然螺旋打法 手捧花束 标准花束 巨型花束' },
  'mini-bouquet': { name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 小花束 迷你花束 小手捧' },
  'french-bouquet': { name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束 手捧花束 标准花束 巨型花束' },
  'hug-bucket': { name: '抱抱桶', subtitle: '圆筒抱花礼', aliases: '花桶 礼桶 圆筒花桶 抱桶' },
  'gift-box': { name: '精致花盒', subtitle: '免插瓶的精致花礼', aliases: '鲜花花盒 花盒 礼盒 礼盒花盒 蛋糕花 鲜花蛋糕 蛋糕花盒' },
  'table-vase': { name: '瓶插桌花', subtitle: '日常居家花艺', aliases: '瓶插 桌花 桌面花艺 桌花瓶插' },
  'hand-basket': { name: '手提花篮', subtitle: '松弛出片适合探望', aliases: '花篮 藤篮 手提花篮 开业花篮 开业花架' },
  'creative-bouquet': { name: '创意花束', subtitle: '别致造型手捧花', aliases: '折翼花束 折纸花束 雕塑花束 盲盒花束 创意花束 创意手捧花 巨型花束' },
};

export type SubFormTabItem = Readonly<{ id: BouquetSubFormFilter; label: string; fullLabel: string }>;
export const PRIMARY_FORM_SHORT_LABEL: Readonly<Record<PrimaryBouquetFormFilter, string>> = {
  all: '推荐', bouquet: '花束', 'hug-bucket': '抱抱桶', 'gift-box': '花盒', 'hand-basket': '花篮', 'table-vase': '瓶插',
};
export const PRIMARY_FORM_TABS: readonly { readonly id: PrimaryBouquetFormFilter; readonly label: string }[] =
  (Object.keys(PRIMARY_FORM_SHORT_LABEL) as PrimaryBouquetFormFilter[]).map(id => ({ id, label: PRIMARY_FORM_SHORT_LABEL[id] }));
const mkSub = (rows: readonly (readonly [BouquetSubFormFilter, string, string])[]): readonly SubFormTabItem[] =>
  rows.map(([id, label, fullLabel]) => ({ id, label, fullLabel }));
export const SUB_FORM_TABS_BY_PRIMARY: Readonly<Record<PrimaryBouquetForm, readonly SubFormTabItem[]>> = {
  bouquet: mkSub([['all', '全部', '花束'], ['handheld', '手捧', '手捧花束'], ['standard', '标准', '标准花束'], ['grand', '巨型', '巨型花束']]),
  'gift-box': mkSub([['all', '全部', '花盒'], ['box-regular', '礼盒', '礼盒花盒'], ['box-cake', '蛋糕花', '蛋糕花盒']]),
  'hand-basket': mkSub([['all', '全部', '花篮'], ['basket-hand', '手提花篮', '手提花篮'], ['basket-opening', '开业花篮', '开业花篮']]),
  'hug-bucket': [], 'table-vase': [],
};
export const SUB_FORM_MIN_BUCKET_COUNT = 4;

const SUB_META: Readonly<Record<string, SubFormTabItem>> = Object.fromEntries(
  Object.values(SUB_FORM_TABS_BY_PRIMARY).flat().filter(t => t.id !== 'all').map(t => [t.id, t]),
);
const R_GN = /大[丽结朵花叶白粉红绿黄蓝紫橙橘]|巨结|大折纸|大蝴蝶结/g;
export type TaxonomyInput = Partial<Pick<BouquetSummary, 'form' | 'wrappingStyle' | 'shortName' | 'name' | 'badgeText' | 'sizeTier' | 'subForm' | 'materialType'>> & { readonly sizeSpec?: string };
export type BouquetTaxonomy = Readonly<{ primaryForm: PrimaryBouquetForm; subForm: BouquetSubForm | null; sizeTier: BouquetSizeTier | null; primaryLabel: string; subLabel: string; fullLabel: string; displayFormLabel: string }>;

export function resolveBouquetTaxonomy(b?: TaxonomyInput | null): BouquetTaxonomy {
  const it = b || {}, form = it.form ? bouquetFormOf(it as Pick<BouquetSummary, 'form' | 'wrappingStyle'>) : 'creative-bouquet';
  const rawSub = (it.subForm || '').trim(), titles = `${it.shortName || ''} ${it.name || ''}`;
  let pf: PrimaryBouquetForm = 'table-vase', sf: BouquetSubForm | null = null, st: BouquetSizeTier | null = null;
  if (rawSub === 'basket-opening' || (form === 'table-vase' && /开业花架|大花架/.test(titles))) {
    pf = 'hand-basket'; sf = 'basket-opening';
  } else if (/^(?:korean|french|mini|creative)-bouquet$/.test(form)) {
    pf = 'bouquet';
    const t = (it.sizeTier || '').trim();
    if (t === 'handheld' || t === 'standard' || t === 'grand') st = t;
    else {
      const s = String(it.sizeSpec || '').trim(), i = s.search(/[·•]|约|\d/), p = i > 0 ? s.slice(0, i).trim() : '';
      const m = s.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)(?:\s*[×xX*]\s*(\d+(?:\.\d+)?))?/) || s.match(/直径[^\d]*(\d+(?:\.\d+)?)/);
      const w = m ? +m[1] : null, h = m ? +(m[3] || m[2] || m[1]) : null, cas = /瀑布/.test(p) || (h !== null && h >= 54);
      st = /^(?:超大号|特大号|大号)/.test(p) || (w !== null && w >= 44) || /巨型|超大|特大|巨束|巨幅|百朵|99朵|盛大|抱满怀/.test(titles.replace(R_GN, ''))
        ? 'grand' : form === 'mini-bouquet' || /迷你|单支|单手|小号|小中号|中小号|新娘手捧/.test(p) || (!cas && w !== null && w <= 34) ? 'handheld' : 'standard';
    }
    sf = st;
  } else if (form === 'hug-bucket') pf = 'hug-bucket';
  else if (form === 'gift-box' || (form === 'table-vase' && (it.wrappingStyle || '').trim() === 'acrylic-case')) {
    pf = 'gift-box';
    sf = rawSub === 'box-cake' || /蛋糕花盒|鲜花蛋糕|蛋糕盒/.test(titles) || /鲜花蛋糕/.test(it.badgeText || '') || /蛋糕礼/.test(it.sizeSpec || '') ? 'box-cake' : 'box-regular';
  } else if (form === 'hand-basket') { pf = 'hand-basket'; sf = 'basket-hand'; }
  const pl = PRIMARY_FORM_SHORT_LABEL[pf], sub = sf ? SUB_META[sf] : undefined, fl = sub ? sub.fullLabel : pf === 'table-vase' ? '瓶插桌花' : pl;
  return { primaryForm: pf, subForm: sf, sizeTier: st, primaryLabel: pl, subLabel: sub ? sub.label : '', fullLabel: fl, displayFormLabel: sub ? `${pl} · ${sub.label}` : fl };
}

export function matchesPrimaryAndSubForm(b: TaxonomyInput, primaryForm = 'all', subForm = 'all'): boolean {
  const pf = primaryForm?.trim() || 'all', sf = subForm?.trim() || 'all';
  if (pf === 'all' && sf === 'all') return true;
  const tax = resolveBouquetTaxonomy(b);
  return (pf === 'all' || tax.primaryForm === pf) && (sf === 'all' || tax.subForm === sf);
}

export function getVisibleSubFormTabs(primaryForm: PrimaryBouquetFormFilter, allBouquets: readonly (BouquetSummary | BouquetItem)[]): readonly SubFormTabItem[] {
  const tabs = primaryForm && primaryForm !== 'all' ? SUB_FORM_TABS_BY_PRIMARY[primaryForm] : undefined;
  if (!tabs?.length) return [];
  const pool = allBouquets.filter(b => b && b.materialType !== 'artificial');
  const min = pool.length > 50 ? SUB_FORM_MIN_BUCKET_COUNT : 1, counts: Record<string, number> = {};
  for (const b of pool) {
    const t = resolveBouquetTaxonomy(b);
    if (t.primaryForm === primaryForm && t.subForm) counts[t.subForm] = (counts[t.subForm] || 0) + 1;
  }
  const ok = tabs.filter(t => t.id !== 'all' && (counts[t.id] || 0) >= min);
  return ok.length >= 2 ? [tabs[0], ...ok] : [];
}

export const INSPIRATION_RECIPIENT_OPTIONS = [
  { key: 'lover', label: '送恋人' }, { key: 'elder', label: '送长辈' }, { key: 'friend', label: '送闺蜜' },
  { key: 'male', label: '送男生' }, { key: 'self', label: '悦己日常' },
] as const satisfies readonly ScenePickerOption<RecipientKey>[];

export const COLOR_FAMILY_OPTIONS = [
  { key: 'pink', label: '柔粉', color: '#F2A7BD' }, { key: 'cream', label: '奶白香槟', color: '#EFE6D5' },
  { key: 'peach', label: '蜜桃暖阳', color: '#F4B07A' }, { key: 'crimson', label: '暗红酒红', color: '#9B283A' },
  { key: 'cool', label: '清冷蓝紫', color: '#94A8D8' }, { key: 'green', label: '森系绿意', color: '#7CA982' },
] as const satisfies readonly (ScenePickerOption<ColorFamilyKey> & { readonly color: string })[];

export const RECIPIENT_OPTIONS: readonly ScenePickerOption<RecipientKey>[] = [
  { key: 'lover', label: '恋人/伴侣' }, { key: 'mom', label: '妈妈/长辈' }, { key: 'friend', label: '闺蜜/朋友' },
  { key: 'male', label: '男生/同事' }, { key: 'self', label: '送自己/居家' },
];
export const VIBE_OPTIONS: readonly ScenePickerOption<VibeKey>[] = [
  { key: 'fresh', label: '清透温柔' }, { key: 'cool', label: '高级酷感' }, { key: 'warm', label: '明媚热烈' }, { key: 'mild', label: '淡雅低香' },
];
export const SCENE_FORM_OPTIONS: readonly ScenePickerOption<PrimaryBouquetFormFilter>[] =
  PRIMARY_FORM_TABS.map(({ id, label }) => ({ key: id, label: id === 'all' ? '全部' : label }));

export interface SpeciesFilterOption { readonly key: SpeciesFilterKey; readonly label: string }
export const SPECIES_FILTER_OPTIONS: readonly SpeciesFilterOption[] = [
  { key: 'all', label: '全部' }, { key: 'seasonal', label: '当季正美' }, { key: 'petSafe', label: '养宠安全' },
  { key: 'longLasting', label: '超长花期' }, { key: 'romantic', label: '温柔浪漫' }, { key: 'elder', label: '送长辈' }, { key: 'minimal', label: '清冷高级' },
];
export const SEASON_MONTHS: Readonly<Record<SeasonKey, readonly number[]>> = { spring: [3, 4, 5], summer: [6, 7, 8], autumn: [9, 10, 11], winter: [12, 1, 2] };

export interface HuajianSeasonTab { readonly key: SpeciesSeasonFilter; readonly label: string }
export const HUAJIAN_SEASON_TABS: readonly HuajianSeasonTab[] = [
  { key: 'all', label: '全部' }, { key: 'hot', label: '热门' }, { key: 'spring', label: '春花' }, { key: 'summer', label: '夏花' },
  { key: 'autumn', label: '秋韵' }, { key: 'winter', label: '冬枝' }, { key: 'evergreen', label: '四季常有' },
];
export interface HuajianQuickFilterOption { readonly key: SpeciesQuickFilterKey; readonly label: string }
export const HUAJIAN_QUICK_FILTERS: readonly HuajianQuickFilterOption[] = [
  { key: 'petSafe', label: '猫狗友好' }, { key: 'easyCare', label: '省心好养' }, { key: 'longLasting', label: '耐放' }, { key: 'mildScent', label: '淡雅低香' },
];
export interface HuajianColorOption { readonly key: ColorFamilyKey; readonly label: string; readonly color: string }
export const HUAJIAN_COLOR_OPTIONS: readonly HuajianColorOption[] = [
  { key: 'pink', label: '柔粉', color: '#F2A7BD' }, { key: 'cream', label: '奶白香槟', color: '#EFE6D5' },
  { key: 'peach', label: '蜜桃暖阳', color: '#F4B07A' }, { key: 'crimson', label: '炽烈红', color: '#9B283A' },
  { key: 'cool', label: '蓝紫清冷', color: '#94A8D8' }, { key: 'green', label: '莫兰迪绿', color: '#7CA982' },
];
export const HUAJIAN_HOT_SPECIES_IDS: readonly string[] = ['rose', 'peony', 'tulip', 'ranunculus', 'pieris', 'eucalyptus', 'spiraea', 'hydrangea', 'sunflower', 'lisianthus'];

export const COLLECTION_CHANNELS: readonly CollectionChannel[] = [
  { key: 'daily', title: '日常见面', subtitle: '轻盈好拿，见朋友与悦己都刚刚好', icon: '/assets/tiaohua/king-daily.png' },
  { key: 'festival', title: '节日限定', subtitle: '重要日子的仪式感花礼，浓烈而体面', icon: '/assets/tiaohua/king-festival.png' },
  { key: 'season', title: '当季花信', subtitle: '只采此刻花期正盛的应季主花', icon: '/assets/tiaohua/king-season.png' },
  { key: 'cool', title: '冷感酷黑', subtitle: '利落克制不甜腻，酷感与送男生都出众', icon: '/assets/tiaohua/king-cool.png' },
  { key: 'pet', title: '养宠友好', subtitle: '', icon: '/assets/tiaohua/king-pet.png', petSafetyNotice: '全束花材经 ASPCA 核验对猫狗友好' },
];
export function normalizeCollectionChannel(raw?: string): CollectionChannelKey {
  if (raw === 'hot' || raw === 'gift') return 'festival';
  return COLLECTION_CHANNELS.find(channel => channel.key === raw)?.key ?? 'daily';
}
