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
  'korean-bouquet': { name: '韩式手捧', subtitle: '柔雾花纸与轻纱手捧花', aliases: '韩式花束 韩系手捧花 蕾丝手捧花 轻盈纱裙 经典自然螺旋打法 手捧花束 标准花束 巨型花束 小束 中束 大束 小花束 大花束' },
  'mini-bouquet': { name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 迷你花束 小手捧 小束 中束 大束 小花束 大花束' },
  'french-bouquet': { name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束 手捧花束 标准花束 巨型花束 小束 中束 大束 小花束 大花束' },
  'hug-bucket': { name: '抱抱桶', subtitle: '圆筒抱花礼', aliases: '花桶 礼桶 圆筒花桶 抱桶' },
  'gift-box': { name: '精致花盒', subtitle: '免插瓶的精致花礼', aliases: '鲜花花盒 花盒 礼盒 礼盒花盒 蛋糕花 鲜花蛋糕 蛋糕花盒' },
  'table-vase': { name: '瓶插', subtitle: '日常居家花艺', aliases: '瓶插桌花 瓶插 桌花 桌面花艺 桌花瓶插' },
  'hand-basket': { name: '手提花篮', subtitle: '松弛出片适合探望', aliases: '花篮 藤篮 手提花篮 开业花篮 开业花架' },
  'creative-bouquet': { name: '创意花束', subtitle: '别致造型手捧花', aliases: '折翼花束 折纸花束 雕塑花束 盲盒花束 创意花束 创意手捧花 巨型花束 小束 中束 大束 小花束 大花束' },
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
  bouquet: mkSub([['all', '全部', '花束'], ['handheld', '小束', '小束'], ['standard', '中束', '中束'], ['grand', '大束', '大束']]),
  'gift-box': mkSub([['all', '全部', '花盒'], ['box-regular', '礼盒', '礼盒花盒'], ['box-cake', '蛋糕花', '蛋糕花盒']]),
  'hand-basket': mkSub([['all', '全部', '花篮'], ['basket-hand', '手提花篮', '手提花篮'], ['basket-opening', '开业花篮', '开业花篮']]),
  'hug-bucket': [], 'table-vase': [],
};
export const BOUQUET_SIZE_TIERS: readonly BouquetSizeTier[] = ['handheld', 'standard', 'grand'];
export const SUB_FORM_MIN_BUCKET_COUNT = 4;

const SUB_META: Readonly<Record<string, SubFormTabItem>> = Object.fromEntries(
  Object.values(SUB_FORM_TABS_BY_PRIMARY).flat().filter(t => t.id !== 'all').map(t => [t.id, t]),
);
const BOUQUET_CONTAINER_FORMS = new Set<string>(['korean-bouquet', 'french-bouquet', 'mini-bouquet', 'creative-bouquet']);
const VALID_SIZE_TIERS = new Set<string>(BOUQUET_SIZE_TIERS);
const GRAND_PREFIX_RE = /^(?:超大号|特大号)/;
const HANDHELD_PREFIX_RE = /迷你|单支|袖珍|单手|小巧/;
const TEMPLATE_GRAND_RE = /大束|大圆束|大花束|云朵大束|圆球大束|求婚大束|繁花大束/;
const TEMPLATE_HANDHELD_RE = /小束|轻束|甜筒|单支|迷你|小花/;
const GRAND_TITLE_NOISE_RE = /大丽|大结|巨结|大折纸|大蝴蝶结|大朵|大花(?!束)|大叶|大白|大粉|大红|大绿|大黄|大蓝|大紫|大橙|大橘/g;
const GRAND_TITLE_STRONG_RE = /巨型|超大|特大|巨束|巨幅|百朵|99朵|盛大|抱满怀|奢华/;

export type TaxonomyInput = Partial<Pick<BouquetSummary, 'form' | 'wrappingStyle' | 'shortName' | 'name' | 'badgeText' | 'sizeTier' | 'subForm' | 'materialType' | 'speciesIds' | 'mainSpeciesIds' | 'stemsSummary'>> & {
  readonly sizeSpec?: string;
  readonly sizeTierOverride?: BouquetSizeTier | null;
  readonly accentSpeciesIds?: readonly string[];
  readonly flowers?: readonly unknown[];
};
export type BouquetTaxonomy = Readonly<{
  primaryForm: PrimaryBouquetForm;
  subForm: BouquetSubForm | null;
  sizeTier: BouquetSizeTier | null;
  autoSizeTier: BouquetSizeTier | null;
  sizeTierOverride: BouquetSizeTier | null;
  primaryLabel: string;
  subLabel: string;
  fullLabel: string;
  displayFormLabel: string;
}>;

function parseSizeSpecDims(sizeSpec?: string): { readonly w: number | null; readonly h: number | null } {
  const text = String(sizeSpec || '');
  const m3 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m3) return { w: Number(m3[1]), h: Number(m3[3]) };
  const m2 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m2) return { w: Number(m2[1]), h: Number(m2[2]) };
  const md = text.match(/直径[^\d]*(\d+(?:\.\d+)?)/);
  if (md) return { w: Number(md[1]), h: Number(md[1]) };
  return { w: null, h: null };
}

function extractSizeSpecPrefix(sizeSpec?: string): string {
  const text = String(sizeSpec || '').trim();
  if (!text) return '';
  const idx = text.search(/[·•]|约|\d/);
  return (idx < 0 ? text : text.slice(0, idx)).trim();
}

export function normalizeSizeTierOverride(value: unknown): BouquetSizeTier | null {
  return typeof value === 'string' && VALID_SIZE_TIERS.has(value) ? value as BouquetSizeTier : null;
}

function countBouquetSpecies(item: TaxonomyInput): number {
  const ids = new Set<string>();
  for (const list of [item.speciesIds, item.mainSpeciesIds, item.accentSpeciesIds]) {
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    }
  }
  if (ids.size) return ids.size;
  if (Array.isArray(item.flowers) && item.flowers.length) return item.flowers.length;
  return String(item.stemsSummary || '').split(/[·、,，/]/).filter(part => part.trim()).length;
}

/** S1-v3 自动推荐（与 workbench/shared/catalog-algo.mjs 100% 逐分支一致） */
export function resolveAutoBouquetSizeTier(item?: TaxonomyInput | null): BouquetSizeTier | null {
  if (!item || typeof item !== 'object') return null;
  const form = item.form ? bouquetFormOf(item as Pick<BouquetSummary, 'form' | 'wrappingStyle'>) : 'creative-bouquet';
  if (!BOUQUET_CONTAINER_FORMS.has(form)) return null;
  const sizeSpec = typeof item.sizeSpec === 'string' ? item.sizeSpec.trim() : '';
  if (!sizeSpec && typeof item.sizeTier === 'string' && VALID_SIZE_TIERS.has(item.sizeTier)) return item.sizeTier;

  const prefix = extractSizeSpecPrefix(sizeSpec);
  const { w, h } = parseSizeSpecDims(sizeSpec);
  const title = `${item.shortName || ''} ${item.name || ''}`.replace(GRAND_TITLE_NOISE_RE, '');
  const isCascade = prefix.includes('瀑布') || title.includes('瀑布') || (w !== null && h !== null && w >= 28 && w < 40 && h >= 46);
  const template = prefix === '中大号' &&
    ((w === 38 && (h === 45 || h === 50)) || (w === 42 && (h === 50 || h === 52)));

  if (GRAND_PREFIX_RE.test(prefix) || (w !== null && w >= 46) ||
      (prefix.startsWith('大号') && w !== null && w >= 44 && !isCascade) ||
      GRAND_TITLE_STRONG_RE.test(title) || (template && TEMPLATE_GRAND_RE.test(title))) {
    return 'grand';
  }
  const speciesCount = countBouquetSpecies(item);
  if (form === 'mini-bouquet') return w !== null && w >= 26 && speciesCount >= 6 ? 'standard' : 'handheld';
  if (HANDHELD_PREFIX_RE.test(prefix) ||
      (template && speciesCount <= 2 && TEMPLATE_HANDHELD_RE.test(title)) ||
      (!isCascade && w !== null && (w <= 28 || (w <= 30 && (speciesCount <= 3 || form === 'french-bouquet'))))) {
    return 'handheld';
  }
  return 'standard';
}

export function resolveBouquetSizeTier(item?: TaxonomyInput | null): BouquetSizeTier | null {
  if (!item || typeof item !== 'object') return null;
  const form = item.form ? bouquetFormOf(item as Pick<BouquetSummary, 'form' | 'wrappingStyle'>) : 'creative-bouquet';
  const override = normalizeSizeTierOverride(item.sizeTierOverride);
  if (override && BOUQUET_CONTAINER_FORMS.has(form)) return override;
  return resolveAutoBouquetSizeTier(item);
}

export function resolveBouquetTaxonomy(b?: TaxonomyInput | null): BouquetTaxonomy {
  const it = b || {}, form = it.form ? bouquetFormOf(it as Pick<BouquetSummary, 'form' | 'wrappingStyle'>) : 'creative-bouquet';
  const rawSub = (it.subForm || '').trim(), titles = `${it.shortName || ''} ${it.name || ''}`;
  let pf: PrimaryBouquetForm = 'table-vase', sf: BouquetSubForm | null = null;
  let st: BouquetSizeTier | null = null, autoSt: BouquetSizeTier | null = null, overrideSt: BouquetSizeTier | null = null;
  if (rawSub === 'basket-opening' || (form === 'table-vase' && /开业花架|大花架/.test(titles))) {
    pf = 'hand-basket'; sf = 'basket-opening';
  } else if (BOUQUET_CONTAINER_FORMS.has(form)) {
    pf = 'bouquet';
    autoSt = resolveAutoBouquetSizeTier(it);
    overrideSt = normalizeSizeTierOverride(it.sizeTierOverride);
    st = overrideSt || autoSt;
    sf = st;
  } else if (form === 'hug-bucket') pf = 'hug-bucket';
  else if (form === 'gift-box' || (form === 'table-vase' && (it.wrappingStyle || '').trim() === 'acrylic-case')) {
    pf = 'gift-box';
    sf = rawSub === 'box-cake' || /蛋糕花盒|鲜花蛋糕|蛋糕盒/.test(titles) || /鲜花蛋糕/.test(it.badgeText || '') || /蛋糕礼/.test(it.sizeSpec || '') ? 'box-cake' : 'box-regular';
  } else if (form === 'hand-basket') { pf = 'hand-basket'; sf = 'basket-hand'; }
  const pl = PRIMARY_FORM_SHORT_LABEL[pf], sub = sf ? SUB_META[sf] : undefined, fl = sub ? sub.fullLabel : pl;
  return {
    primaryForm: pf, subForm: sf, sizeTier: st, autoSizeTier: autoSt, sizeTierOverride: overrideSt,
    primaryLabel: pl, subLabel: sub ? sub.label : '', fullLabel: fl, displayFormLabel: sub ? `${pl} · ${sub.label}` : fl,
  };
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
