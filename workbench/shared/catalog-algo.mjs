/**
 * Flora 共享纯排序、匹配与索引核心（零 Mock 依赖、零 FS/网络、纯确定性函数）
 *
 * 供以下三端共用，消除手抄漂移：
 * - tools/asset-pipeline/cli/sync-cloudbase.mjs（静态快照与索引预计算）
 * - cloudfunctions/flora-catalog/（降级查询与分页）
 * - miniprogram/services/*（Phase B 对接与金样本 100% 逐 ID 对齐）
 */

import { createShelfCore, splitPetQuery } from '../../miniprogram/services/shelf-core.ts';
import { createSceneCore } from '../../miniprogram/pkg-tiaohua/services/scene-core.ts';

export const CATALOG_ALGO_VERSION = 1;

export const RECIPE_PREF_OPTIONS = Object.freeze([
  '允许当日同色系微调',
  '不要百合/浓香',
  '养宠安全优先',
]);

export const CITY_OPTIONS = Object.freeze([
  '上海 · 静安',
  '上海 · 长宁',
  '杭州 · 西湖',
  '北京 · 朝阳',
  '成都 · 锦江',
  '不展示',
]);

export const LEGACY_BOUQUET_FORM_MAP = Object.freeze({
  bouquet: 'creative-bouquet',
  mini: 'mini-bouquet', bag: 'mini-bouquet',
  bucket: 'hug-bucket', box: 'gift-box', cake: 'gift-box',
  'lace-bouquet': 'korean-bouquet', 'box-bucket': 'gift-box',
  table: 'table-vase', basket: 'hand-basket',
});

export function normalizeBouquetForm(form, wrappingStyle) {
  if (form === 'bouquet') {
    if (wrappingStyle === 'korean-matte' || wrappingStyle === 'organza-lace') return 'korean-bouquet';
    if (wrappingStyle === 'french-minimal') return 'french-bouquet';
  }
  return Object.prototype.hasOwnProperty.call(LEGACY_BOUQUET_FORM_MAP, form)
    ? LEGACY_BOUQUET_FORM_MAP[form] : form;
}

export function bouquetFormOf(item) {
  return normalizeBouquetForm(item.form, item.wrappingStyle);
}

// 旧手捧筛选覆盖韩式、法式与创意三类。
export function matchesBouquetForm(item, filter) {
  if (filter === 'all') return true;
  const form = bouquetFormOf(item);
  if (filter === 'bouquet') return form === 'korean-bouquet'
    || form === 'french-bouquet' || form === 'creative-bouquet';
  return form === normalizeBouquetForm(filter);
}

export function normalizeBouquetRecord(item) {
  const form = bouquetFormOf(item);
  if (form === item.form) return item;
  const clusterKey = item.clusterKey?.replace(/^[^:]+::/, form + '::');
  return { ...item, form, clusterKey };
}

export const FORM_LABEL_MAP = Object.freeze({
  'korean-bouquet': '韩式手捧',
  'mini-bouquet': '迷你小束',
  'french-bouquet': '法式自然',
  'hug-bucket': '抱抱桶',
  'gift-box': '精致花盒',
  'table-vase': '瓶插桌花',
  'hand-basket': '手提花篮',
  'creative-bouquet': '创意花束',
});

export const FORM_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '推荐' }),
  ...Object.entries(FORM_LABEL_MAP).map(([id, label]) => Object.freeze({ id, label })),
]);

export const SUB_FILTER_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '全部款式' }),
  Object.freeze({ id: 'gentle', label: '温柔低饱和' }),
  Object.freeze({ id: 'gift', label: '生日 / 纪念日' }),
  Object.freeze({ id: 'long', label: '耐放好打理' }),
]);

export const FORM_DIRECTORY_META = Object.freeze({
  'korean-bouquet': Object.freeze({ name: '韩式手捧', subtitle: '柔雾花纸与轻纱手捧花', aliases: '韩式花束 韩系手捧花 蕾丝手捧花 轻盈纱裙 经典自然螺旋打法 手捧花束 标准花束 巨型花束' }),
  'mini-bouquet': Object.freeze({ name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 小花束 迷你花束 小手捧' }),
  'french-bouquet': Object.freeze({ name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束 手捧花束 标准花束 巨型花束' }),
  'hug-bucket': Object.freeze({ name: '抱抱桶', subtitle: '圆筒抱花礼', aliases: '花桶 礼桶 圆筒花桶 抱桶' }),
  'gift-box': Object.freeze({ name: '精致花盒', subtitle: '免插瓶的精致花礼', aliases: '鲜花花盒 花盒 礼盒 礼盒花盒 蛋糕花 鲜花蛋糕 蛋糕花盒' }),
  'table-vase': Object.freeze({ name: '瓶插桌花', subtitle: '日常居家花艺', aliases: '瓶插 桌花 桌面花艺 桌花瓶插' }),
  'hand-basket': Object.freeze({ name: '手提花篮', subtitle: '松弛出片适合探望', aliases: '花篮 藤篮 手提花篮 开业花篮 开业花架' }),
  'creative-bouquet': Object.freeze({ name: '创意花束', subtitle: '别致造型手捧花', aliases: '折翼花束 折纸花束 雕塑花束 盲盒花束 创意花束 创意手捧花 巨型花束' }),
});

export const PRIMARY_FORMS = Object.freeze([
  'bouquet',
  'hug-bucket',
  'gift-box',
  'hand-basket',
  'table-vase',
]);

export const PRIMARY_FORM_SHORT_LABEL = Object.freeze({
  all: '推荐',
  bouquet: '花束',
  'hug-bucket': '抱抱桶',
  'gift-box': '花盒',
  'hand-basket': '花篮',
  'table-vase': '瓶插',
});

export const PRIMARY_FORM_FULL_LABEL = Object.freeze({
  bouquet: '花束',
  'hug-bucket': '抱抱桶',
  'gift-box': '花盒',
  'hand-basket': '花篮',
  'table-vase': '瓶插桌花',
});

export const PRIMARY_FORM_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: PRIMARY_FORM_SHORT_LABEL.all }),
  ...PRIMARY_FORMS.map((id) => Object.freeze({ id, label: PRIMARY_FORM_SHORT_LABEL[id] })),
]);

export const SUB_FORM_TABS_BY_PRIMARY = Object.freeze({
  bouquet: Object.freeze([
    Object.freeze({ id: 'all', label: '全部', fullLabel: '花束' }),
    Object.freeze({ id: 'handheld', label: '手捧', fullLabel: '手捧花束' }),
    Object.freeze({ id: 'standard', label: '标准', fullLabel: '标准花束' }),
    Object.freeze({ id: 'grand', label: '巨型', fullLabel: '巨型花束' }),
  ]),
  'gift-box': Object.freeze([
    Object.freeze({ id: 'all', label: '全部', fullLabel: '花盒' }),
    Object.freeze({ id: 'box-regular', label: '礼盒', fullLabel: '礼盒花盒' }),
    Object.freeze({ id: 'box-cake', label: '蛋糕花', fullLabel: '蛋糕花盒' }),
  ]),
  'hand-basket': Object.freeze([
    Object.freeze({ id: 'all', label: '全部', fullLabel: '花篮' }),
    Object.freeze({ id: 'basket-hand', label: '手提花篮', fullLabel: '手提花篮' }),
    Object.freeze({ id: 'basket-opening', label: '开业花篮', fullLabel: '开业花篮' }),
  ]),
  'hug-bucket': Object.freeze([]),
  'table-vase': Object.freeze([]),
});

export const BOUQUET_SIZE_TIERS = Object.freeze(['handheld', 'standard', 'grand']);
export const SUB_FORM_MIN_BUCKET_COUNT = 4;

export const SUB_FORM_LABEL_MAP = Object.freeze(
  Object.fromEntries(
    Object.values(SUB_FORM_TABS_BY_PRIMARY)
      .flat()
      .filter((item) => item.id !== 'all')
      .map((item) => [item.id, item.label]),
  ),
);

export const SUB_FORM_FULL_LABEL_MAP = Object.freeze(
  Object.fromEntries(
    Object.values(SUB_FORM_TABS_BY_PRIMARY)
      .flat()
      .filter((item) => item.id !== 'all')
      .map((item) => [item.id, item.fullLabel]),
  ),
);

const BOUQUET_CONTAINER_FORMS = new Set([
  'korean-bouquet',
  'french-bouquet',
  'mini-bouquet',
  'creative-bouquet',
]);
const VALID_SIZE_TIERS = new Set(BOUQUET_SIZE_TIERS);
const GRAND_PREFIX_RE = /^(?:超大号|特大号|大号)/;
const HANDHELD_PREFIX_RE = /迷你|单支|单手|小号|小中号|中小号|新娘手捧/;
const CASCADE_PREFIX_RE = /瀑布/;
const GRAND_TITLE_NOISE_RE = /大丽|大结|巨结|大折纸|大蝴蝶结|大朵|大花|大叶|大白|大粉|大红|大绿|大黄|大蓝|大紫|大橙|大橘/g;
const GRAND_TITLE_STRONG_RE = /巨型|超大|特大|巨束|巨幅|百朵|99朵|盛大|抱满怀/;
const CAKE_BOX_TITLE_RE = /蛋糕花盒|鲜花蛋糕|蛋糕盒/;
const CAKE_BOX_BADGE_RE = /鲜花蛋糕/;
const CAKE_BOX_SIZE_RE = /蛋糕礼/;
const OPENING_STAND_TITLE_RE = /开业花架|大花架/;

function parseSizeSpecDims(sizeSpec) {
  const text = String(sizeSpec || '');
  const m3 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m3) return { w: Number(m3[1]), h: Number(m3[3]) };
  const m2 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m2) return { w: Number(m2[1]), h: Number(m2[2]) };
  const md = text.match(/直径[^\d]*(\d+(?:\.\d+)?)/);
  if (md) return { w: Number(md[1]), h: Number(md[1]) };
  return { w: null, h: null };
}

function extractSizeSpecPrefix(sizeSpec) {
  const text = String(sizeSpec || '').trim();
  if (!text) return '';
  const idx = text.search(/[·•]|约|\d/);
  return (idx > 0 ? text.slice(0, idx) : '').trim();
}

/**
 * 按口径 B 计算「花束」一级容器的物理尺寸档位（handheld / standard / grand）。
 * 非花束容器返回 null；兼容不含 sizeSpec 的精简摘要输入。
 */
export function resolveBouquetSizeTier(bouquet) {
  if (!bouquet || typeof bouquet !== 'object') return null;
  const form = bouquetFormOf(bouquet) || 'creative-bouquet';
  if (!BOUQUET_CONTAINER_FORMS.has(form)) return null;

  const existingTier = typeof bouquet.sizeTier === 'string' ? bouquet.sizeTier.trim() : '';
  if (VALID_SIZE_TIERS.has(existingTier)) return existingTier;

  const sizeSpec = typeof bouquet.sizeSpec === 'string' ? bouquet.sizeSpec : '';
  const prefix = extractSizeSpecPrefix(sizeSpec);
  const { w, h } = parseSizeSpecDims(sizeSpec);
  const isCascade = CASCADE_PREFIX_RE.test(prefix) || (h !== null && h >= 54);
  const titles = `${String(bouquet.shortName || '')} ${String(bouquet.name || '')}`;
  const cleanedTitle = titles.replace(GRAND_TITLE_NOISE_RE, '');

  if (
    GRAND_PREFIX_RE.test(prefix) ||
    (w !== null && w >= 44) ||
    GRAND_TITLE_STRONG_RE.test(cleanedTitle)
  ) {
    return 'grand';
  }
  if (
    form === 'mini-bouquet' ||
    HANDHELD_PREFIX_RE.test(prefix) ||
    (!isCascade && w !== null && w <= 34)
  ) {
    return 'handheld';
  }
  return 'standard';
}

/**
 * 三端共享 SSOT：将任意花束（含完整明细或无 sizeSpec 精简摘要）解析为两级纯物理形态。
 */
export function resolveBouquetTaxonomy(bouquet) {
  const item = bouquet && typeof bouquet === 'object' ? bouquet : {};
  const form = bouquetFormOf(item) || 'creative-bouquet';
  const wrappingStyle = typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '';
  const rawSubForm = typeof item.subForm === 'string' ? item.subForm.trim() : '';
  const titles = `${String(item.shortName || '')} ${String(item.name || '')}`;
  const badgeText = String(item.badgeText || '');
  const sizeSpec = String(item.sizeSpec || '');

  let primaryForm;
  let subForm = null;
  let sizeTier = null;

  const isOpeningStand =
    rawSubForm === 'basket-opening' ||
    (form === 'table-vase' && OPENING_STAND_TITLE_RE.test(titles));
  const isAcrylicBox = form === 'table-vase' && wrappingStyle === 'acrylic-case';

  if (isOpeningStand) {
    primaryForm = 'hand-basket';
    subForm = 'basket-opening';
  } else if (BOUQUET_CONTAINER_FORMS.has(form)) {
    primaryForm = 'bouquet';
    sizeTier = resolveBouquetSizeTier(item);
    subForm = sizeTier;
  } else if (form === 'hug-bucket') {
    primaryForm = 'hug-bucket';
  } else if (form === 'gift-box' || isAcrylicBox) {
    primaryForm = 'gift-box';
    const isCake =
      rawSubForm === 'box-cake' ||
      CAKE_BOX_TITLE_RE.test(titles) ||
      CAKE_BOX_BADGE_RE.test(badgeText) ||
      CAKE_BOX_SIZE_RE.test(sizeSpec);
    subForm = isCake ? 'box-cake' : 'box-regular';
  } else if (form === 'hand-basket') {
    primaryForm = 'hand-basket';
    subForm = 'basket-hand';
  } else {
    primaryForm = 'table-vase';
  }

  const primaryLabel = PRIMARY_FORM_SHORT_LABEL[primaryForm] || primaryForm;
  const primaryFullLabel = PRIMARY_FORM_FULL_LABEL[primaryForm] || primaryLabel;
  const subLabel = subForm ? SUB_FORM_LABEL_MAP[subForm] || '' : '';
  const fullLabel = subForm ? SUB_FORM_FULL_LABEL_MAP[subForm] || primaryFullLabel : primaryFullLabel;
  const displayFormLabel = subLabel ? `${primaryLabel} · ${subLabel}` : primaryFullLabel;

  return {
    primaryForm,
    subForm,
    sizeTier,
    primaryLabel,
    subLabel,
    fullLabel,
    displayFormLabel,
  };
}

/**
 * 按两级纯物理形态精准匹配（primaryForm / subForm 传空或 'all' 表示不限该层级）。
 */
export function matchesPrimaryAndSubForm(bouquet, primaryForm = 'all', subForm = 'all') {
  const targetPrimary = typeof primaryForm === 'string' && primaryForm.trim() ? primaryForm.trim() : 'all';
  const targetSub = typeof subForm === 'string' && subForm.trim() ? subForm.trim() : 'all';
  if (targetPrimary === 'all' && targetSub === 'all') return true;
  const tax = resolveBouquetTaxonomy(bouquet);
  if (targetPrimary !== 'all' && tax.primaryForm !== targetPrimary) return false;
  if (targetSub !== 'all' && tax.subForm !== targetSub) return false;
  return true;
}

export const RECIPIENT_OPTIONS = Object.freeze([
  Object.freeze({ key: 'lover', label: '恋人/伴侣' }),
  Object.freeze({ key: 'mom', label: '妈妈/长辈' }),
  Object.freeze({ key: 'friend', label: '闺蜜/朋友' }),
  Object.freeze({ key: 'male', label: '男生/同事' }),
  Object.freeze({ key: 'self', label: '送自己/居家' }),
]);

export const VIBE_OPTIONS = Object.freeze([
  Object.freeze({ key: 'fresh', label: '清透温柔' }),
  Object.freeze({ key: 'cool', label: '高级酷感' }),
  Object.freeze({ key: 'warm', label: '明媚热烈' }),
  Object.freeze({ key: 'mild', label: '淡雅低香' }),
]);

export const SCENE_FORM_OPTIONS = Object.freeze(
  FORM_TABS.map(({ id, label }) => Object.freeze({ key: id, label: id === 'all' ? '全部' : label })),
);

export const SEASON_MONTHS = Object.freeze({
  spring: Object.freeze([3, 4, 5]),
  summer: Object.freeze([6, 7, 8]),
  autumn: Object.freeze([9, 10, 11]),
  winter: Object.freeze([12, 1, 2]),
});

export const SEASON_SPOTLIGHT_SPECIES = Object.freeze({
  spring: Object.freeze(['peony', 'tulip', 'rose', 'ranunculus', 'camellia', 'chamomile']),
  summer: Object.freeze(['hydrangea', 'sunflower', 'lisianthus', 'rose', 'calla', 'chamomile']),
  autumn: Object.freeze(['rose', 'carnation', 'sunflower', 'calla', 'lisianthus', 'orchid']),
  winter: Object.freeze(['camellia', 'orchid', 'tulip', 'rose', 'carnation', 'hydrangea']),
});

export const HUAJIAN_SEASON_TABS = Object.freeze([
  Object.freeze({ key: 'all', label: '全部' }),
  Object.freeze({ key: 'hot', label: '热门' }),
  Object.freeze({ key: 'spring', label: '春花' }),
  Object.freeze({ key: 'summer', label: '夏花' }),
  Object.freeze({ key: 'autumn', label: '秋韵' }),
  Object.freeze({ key: 'winter', label: '冬枝' }),
  Object.freeze({ key: 'evergreen', label: '四季常有' }),
]);

export const HUAJIAN_HOT_SPECIES_IDS = Object.freeze([
  'rose',
  'peony',
  'tulip',
  'ranunculus',
  'pieris',
  'eucalyptus',
  'spiraea',
  'hydrangea',
  'sunflower',
  'lisianthus',
]);

// 纯算法的唯一实现位于微信主包与挑花分包的两个 core 模块。Node 24 原生擦除类型，
// 构包器只把这两个白名单依赖编入独立 ESM，微信运行时不引用工作台或跨包加载。
const forms = { bouquetFormOf, matchesBouquetForm, normalizeBouquetRecord };
const shelf = createShelfCore(
  { ...forms, matchesPrimaryAndSubForm, resolveBouquetTaxonomy },
  { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS },
);
export const {
  isPlantPoolBouquet, extractMainSpeciesIds, deriveBouquetClusterKey, rankBouquetsForShelf, pickSimilarBouquets,
} = shelf;

/**
 * 为发布池所有可见植物花束预计算相似花束有序 ID 映射（默认每束最多 12 个）。
 */
export function buildSimilarBouquetsIndex(catalog, maxPerBouquet = 12) {
  const pool = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet);
  const index = {};
  for (const bouquet of pool) {
    const picks = pickSimilarBouquets(bouquet.id, pool, maxPerBouquet);
    const seen = new Set();
    const ids = [];
    for (const item of picks) {
      if (item.id && item.id !== bouquet.id && !seen.has(item.id)) {
        seen.add(item.id);
        ids.push(item.id);
      }
    }
    index[bouquet.id] = ids;
  }
  return index;
}

/**
 * 从当前植物池全量重建单花 → 有序花束 ID 反向倒排索引及计数。
 * 彻底消除过时的 relatedBouquetIds。
 */
export function buildSpeciesBouquetIndex(catalog) {
  const pool = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet);
  const bySpecies = Object.create(null);
  for (const bouquet of pool) {
    if (!bouquet?.id) continue;
    const uniqueSpecies = new Set();
    for (const spId of bouquet.speciesIds || []) {
      if (typeof spId === 'string' && spId.trim()) uniqueSpecies.add(spId.trim());
    }
    for (const spId of uniqueSpecies) {
      if (!bySpecies[spId]) bySpecies[spId] = [];
      bySpecies[spId].push(bouquet.id);
    }
  }
  const speciesToBouquetIds = {};
  const counts = {};
  for (const spId of Object.keys(bySpecies).sort()) {
    speciesToBouquetIds[spId] = bySpecies[spId];
    counts[spId] = bySpecies[spId].length;
  }
  return { speciesToBouquetIds, counts };
}

const {
  isMildScentBouquet, resolveBouquetColorFamily, scoreRecipientMatch, buildRuleMatchReason,
  computeRelaxedSceneQuery, matchScene,
} = createSceneCore({ ...forms, resolveBouquetTaxonomy }, FORM_LABEL_MAP);
export { isMildScentBouquet, resolveBouquetColorFamily, scoreRecipientMatch, buildRuleMatchReason, computeRelaxedSceneQuery };

export function matchScenePickerBouquets(query, catalog, speciesList, options = {}) {
  return matchScene(query || {}, catalog || [], speciesList || [],
    typeof options === 'number' ? { limit: options } : options);
}

const HOT_BOUQUET_MIN_COUNT = 20;
const HOT_FALLBACK_LIMIT = 16;

function speciesBouquetCountOf(sp) {
  if (typeof sp?.bouquetCount === 'number' && Number.isFinite(sp.bouquetCount)) return sp.bouquetCount;
  if (Array.isArray(sp?.relatedBouquetIds)) return sp.relatedBouquetIds.length;
  return 0;
}

export function isEvergreenSpecies(sp) {
  if (!sp || typeof sp !== 'object') return false;
  return (Array.isArray(sp.peakMonths) && sp.peakMonths.length >= 10)
    || /四季|全年供应|常青/.test(String(sp.season || ''));
}

export function matchesSeasonMonths(sp, season) {
  const months = SEASON_MONTHS[season];
  if (!months || !Array.isArray(sp?.peakMonths)) return false;
  return sp.peakMonths.some((month) => months.includes(month));
}

export function filterSpeciesBySeason(species, filter) {
  const list = Array.isArray(species) ? species : [];
  if (!filter || filter === 'all') return [...list];
  if (filter === 'hot') {
    const indexed = list.map((sp, idx) => ({ sp, idx, count: speciesBouquetCountOf(sp) }));
    const high = indexed.filter((entry) => entry.count >= HOT_BOUQUET_MIN_COUNT);
    const pool = high.length > 0 ? high : indexed.filter((entry) => entry.count >= 1);
    pool.sort((a, b) => b.count - a.count || a.idx - b.idx);
    const picked = high.length > 0 ? pool : pool.slice(0, HOT_FALLBACK_LIMIT);
    return picked.map((entry) => entry.sp);
  }
  if (filter === 'evergreen') return list.filter(isEvergreenSpecies);
  return list.filter((sp) => matchesSeasonMonths(sp, filter));
}

export function normalizeKeywordWords(keyword) {
  if (typeof keyword !== 'string') return [];
  const trimmed = keyword.normalize('NFC').trim().toLowerCase();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).filter(Boolean).slice(0, 6);
}

/**
 * 计算花束的季节掩码（bit0=spring, bit1=summer, bit2=autumn, bit3=winter）
 */
export function computeBouquetSeasonMask(bouquet, speciesById) {
  const keys = ['spring', 'summer', 'autumn', 'winter'];
  let mask = 0;
  for (let bit = 0; bit < keys.length; bit += 1) {
    const season = keys[bit];
    const matched = (bouquet?.speciesIds || []).some((spId) => {
      const sp = speciesById.get(spId);
      return sp ? matchesSeasonMonths(sp, season) : false;
    });
    if (matched) mask |= 1 << bit;
  }
  return mask;
}

/**
 * 筛选并全局排序花束（先全局过滤 + 全局排序，再由外层分页，禁止页内重排）
 */
export function queryAndRankBouquets(catalog, query = {}, speciesList = []) {
  const pool = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet).map(normalizeBouquetRecord);
  return shelf.queryAndRankBouquetsLocal(pool, shelf.normalizeBouquetQuery(query), Array.isArray(speciesList) ? speciesList : []);
}

/**
 * 筛选单花（支持 category / filter / season / seasonTab / keyword + 宠物/叶材硬筛）
 */
export function querySpeciesList(speciesList, query = {}) {
  let list = Array.isArray(speciesList) ? [...speciesList] : [];
  const category = query.category && query.category !== 'all' ? query.category : 'all';
  const filter = query.filter && query.filter !== 'all' ? query.filter : 'all';
  const season = query.season || 'spring';
  const seasonTab = query.seasonTab || '';
  const { requirePetSafe, text } = splitPetQuery(typeof query.keyword === 'string' ? query.keyword : '');
  const words = normalizeKeywordWords(text);
  if (requirePetSafe) list = list.filter(sp => sp.petSafe === true);

  if (category !== 'all') {
    list = list.filter((sp) => sp.category === category);
  }
  if (seasonTab && seasonTab !== 'all') {
    list = filterSpeciesBySeason(list, seasonTab);
  }
  if (filter !== 'all') {
    const spotlight = SEASON_SPOTLIGHT_SPECIES[season] || SEASON_SPOTLIGHT_SPECIES.spring;
    list = list.filter((sp) => {
      switch (filter) {
        case 'seasonal':
          return sp.category === 'cut-flower' ? spotlight.includes(sp.id) : matchesSeasonMonths(sp, season);
        case 'longLasting':
          return sp.longLasting === true;
        case 'petSafe':
          return sp.petSafe === true;
        default:
          return Array.isArray(sp.tags) && sp.tags.includes(filter);
      }
    });
  }
  if (words.length > 0) {
    const requireFoliage = words.some((w) => /叶材|绿叶/.test(w));
    list = list.filter((sp) => {
      if (requireFoliage && sp.category !== 'foliage') return false;
      const searchable = [
        sp.name,
        sp.latin,
        sp.vibe,
        sp.shortMeta,
        sp.meaningShort,
        sp.meaning,
        sp.story,
        sp.season,
        sp.scent,
        sp.petLabel,
        ...(Array.isArray(sp.giftFor) ? sp.giftFor : []),
        ...(Array.isArray(sp.tags) ? sp.tags : []),
        sp.category === 'foliage' ? '叶材 绿叶' : '切花 鲜花',
      ].join(' ').toLowerCase();
      return words.every((word) => searchable.includes(word));
    });
  }
  return list;
}
