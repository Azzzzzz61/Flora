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
  'korean-bouquet': Object.freeze({ name: '韩式手捧', subtitle: '柔雾花纸与轻纱手捧花', aliases: '韩式花束 韩系手捧花 蕾丝手捧花 轻盈纱裙 经典自然螺旋打法' }),
  'mini-bouquet': Object.freeze({ name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 小花束 迷你花束' }),
  'french-bouquet': Object.freeze({ name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束' }),
  'hug-bucket': Object.freeze({ name: '抱抱桶', subtitle: '圆筒抱花礼', aliases: '花桶 礼桶 圆筒花桶' }),
  'gift-box': Object.freeze({ name: '精致花盒', subtitle: '免插瓶的精致花礼', aliases: '鲜花花盒 礼盒 蛋糕花盒' }),
  'table-vase': Object.freeze({ name: '瓶插桌花', subtitle: '日常居家花艺', aliases: '桌面花艺 桌花瓶插' }),
  'hand-basket': Object.freeze({ name: '手提花篮', subtitle: '松弛出片适合探望', aliases: '花篮 藤篮' }),
  'creative-bouquet': Object.freeze({ name: '创意花束', subtitle: '别致造型手捧花', aliases: '创意手捧花 毛绒花束' }),
});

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
const shelf = createShelfCore(forms, { FORM_LABEL_MAP, FORM_DIRECTORY_META, SUB_FILTER_TABS, SEASON_MONTHS });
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
} = createSceneCore(forms, FORM_LABEL_MAP);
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
