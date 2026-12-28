/**
 * Flora 共享纯排序、匹配与索引核心（零 Mock 依赖、零 FS/网络、纯确定性函数）
 *
 * 供以下三端共用，消除手抄漂移：
 * - tools/asset-pipeline/cli/sync-cloudbase.mjs（静态快照与索引预计算）
 * - cloudfunctions/flora-catalog/（降级查询与分页）
 * - miniprogram/services/*（Phase B 对接与金样本 100% 逐 ID 对齐）
 */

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
  box: 'box-bucket', bucket: 'box-bucket', cake: 'box-bucket',
  table: 'table-vase', basket: 'hand-basket',
});

export function normalizeBouquetForm(form, wrappingStyle) {
  if (form === 'bouquet') {
    if (wrappingStyle === 'korean-matte') return 'korean-bouquet';
    if (wrappingStyle === 'organza-lace') return 'lace-bouquet';
    if (wrappingStyle === 'french-minimal') return 'french-bouquet';
  }
  return Object.prototype.hasOwnProperty.call(LEGACY_BOUQUET_FORM_MAP, form)
    ? LEGACY_BOUQUET_FORM_MAP[form] : form;
}

export function bouquetFormOf(item) {
  return normalizeBouquetForm(item.form, item.wrappingStyle);
}

// 旧手捧筛选覆盖拆分后的四类。盒、桶合并后旧入口均指向同一格。
export function matchesBouquetForm(item, filter) {
  if (filter === 'all') return true;
  const form = bouquetFormOf(item);
  if (filter === 'bouquet') return form === 'korean-bouquet' || form === 'lace-bouquet'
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
  'lace-bouquet': '蕾丝纱裙',
  'french-bouquet': '法式自然',
  'mini-bouquet': '迷你小束',
  'box-bucket': '花盒抱桶',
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
  'korean-bouquet': Object.freeze({ name: '韩式手捧', subtitle: '柔雾花纸手捧花', aliases: '韩式花束 韩系手捧花 经典自然螺旋打法' }),
  'lace-bouquet': Object.freeze({ name: '蕾丝纱裙', subtitle: '轻盈纱裙手捧花', aliases: '蕾丝手捧花' }),
  'french-bouquet': Object.freeze({ name: '法式自然', subtitle: '自然舒展手捧花', aliases: '法式手捧花 法式花束' }),
  'mini-bouquet': Object.freeze({ name: '迷你小束', subtitle: '悦己轻礼无负担', aliases: '迷你束 小花束 迷你花束' }),
  'box-bucket': Object.freeze({ name: '花盒抱桶', subtitle: '免插瓶的精致花礼', aliases: '抱抱桶 花桶 鲜花花盒 礼盒 蛋糕花盒' }),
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

const DEFAULT_WINDOW_SIZE = 4;
const FRONT_CLUSTER_CAP = 2;

export function isPlantPoolBouquet(item) {
  return Boolean(item && typeof item === 'object' && item.materialType !== 'artificial');
}

export function extractMainSpeciesIds(item) {
  if (Array.isArray(item?.mainSpeciesIds) && item.mainSpeciesIds.length > 0) {
    const clean = new Set();
    for (const rawId of item.mainSpeciesIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (id) clean.add(id);
    }
    if (clean.size > 0) return [...clean].sort();
  }
  const main = new Set();
  const all = new Set();
  for (const stem of item?.stems || []) {
    const id = typeof stem?.speciesId === 'string' ? stem.speciesId.trim() : '';
    if (!id) continue;
    all.add(id);
    if (stem.role === 'main') main.add(id);
  }
  if (main.size > 0) return [...main].sort();
  if (all.size > 0) return [...all].sort();
  const fallback = new Set();
  for (const rawId of item?.speciesIds || []) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (id) fallback.add(id);
  }
  return [...fallback].sort();
}

export function deriveBouquetClusterKey(item) {
  if (typeof item?.clusterKey === 'string' && item.clusterKey.trim()) {
    return normalizeBouquetRecord(item).clusterKey.trim();
  }
  const mainIds = extractMainSpeciesIds(item);
  return `${item ? bouquetFormOf(item) : ''}::${mainIds.join('+')}`;
}

function spreadEntriesWithWindow(entries, strictClusterCap, windowSize, initialPlaced = []) {
  if (entries.length <= 1) return [...entries];
  const remaining = [...entries];
  const placed = [];
  const recentBuffer = initialPlaced.slice(-windowSize);

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    const recent = recentBuffer.slice(-windowSize);

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let penalty = 0;
      for (let j = 0; j < recent.length; j += 1) {
        const prev = recent[j];
        const dist = recent.length - j;
        let pairPenalty = 0;
        if (cand.clusterKey && cand.clusterKey === prev.clusterKey) {
          pairPenalty += 100;
        }
        const samePalette = Boolean(cand.wrappingPalette && cand.wrappingPalette === prev.wrappingPalette);
        const sameStyle = Boolean(cand.wrappingStyle && cand.wrappingStyle === prev.wrappingStyle);
        const sameTone = Boolean(cand.toneLabel && cand.toneLabel === prev.toneLabel);
        if (samePalette && sameStyle) {
          pairPenalty += 45;
        } else if (samePalette || sameTone) {
          pairPenalty += 20;
        }
        if (strictClusterCap && bouquetFormOf(cand.item) === bouquetFormOf(prev.item)) {
          pairPenalty += 15;
        }
        if (pairPenalty > 0) {
          const recencyWeight = 1 + (windowSize - dist) * 0.05;
          penalty += pairPenalty * recencyWeight;
        }
      }
      const primaryBonus = strictClusterCap && cand.isPrimary ? 5 : 0;
      const score = -penalty + primaryBonus;
      if (
        score > bestScore ||
        (score === bestScore && cand.origIndex < remaining[bestIdx].origIndex)
      ) {
        bestScore = score;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    placed.push(chosen);
    recentBuffer.push(chosen);
  }
  return placed;
}

/**
 * 挑花货架三因子防疲劳打散排序（纯函数、确定性输出）
 * 与 miniprogram/services/bouquet.ts::rankBouquetsForShelf 保持 100% 逐 ID 对齐。
 */
export function rankBouquetsForShelf(items, options = {}) {
  const pool = (Array.isArray(items) ? items : []).filter(isPlantPoolBouquet);
  if (pool.length <= 1) return [...pool];
  const strictClusterCap = Boolean(options.strictClusterCap);
  const windowSize = Math.max(1, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE));

  const entries = pool.map((item, origIndex) => ({
    item,
    origIndex,
    clusterKey: deriveBouquetClusterKey(item),
    wrappingPalette: typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '',
    wrappingStyle: typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '',
    toneLabel: typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '',
    isPrimary: item.shelfTier === 'primary',
  }));

  if (!strictClusterCap) {
    return spreadEntriesWithWindow(entries, false, windowSize).map((e) => e.item);
  }

  const prioritized = [...entries].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.origIndex - b.origIndex;
  });
  const frontPool = [];
  const overflowPool = [];
  const clusterCounts = new Map();

  for (const entry of prioritized) {
    const count = clusterCounts.get(entry.clusterKey) ?? 0;
    if (count < FRONT_CLUSTER_CAP) {
      frontPool.push(entry);
      clusterCounts.set(entry.clusterKey, count + 1);
    } else {
      overflowPool.push(entry);
    }
  }

  const rankedFront = spreadEntriesWithWindow(frontPool, true, windowSize);
  const rankedOverflow = spreadEntriesWithWindow(overflowPool, false, windowSize, rankedFront);
  return [...rankedFront, ...rankedOverflow].map((e) => e.item);
}

function overlapCount(a, b) {
  if (!a?.length || !b?.length) return 0;
  const setB = new Set(b);
  let count = 0;
  for (const id of a) {
    if (setB.has(id)) count += 1;
  }
  return count;
}

/**
 * 详情页「相似花束」纯召回：同簇异包装 → 同形态主花交集 → 同色调互补，严格排除自身。
 * 与 miniprogram/services/bouquet.ts::pickSimilarBouquets 保持 100% 逐 ID 对齐。
 */
export function pickSimilarBouquets(bouquetId, catalog, limit = 4) {
  const maxItems = Math.max(0, Math.floor(limit));
  if (!bouquetId || maxItems === 0 || !Array.isArray(catalog)) return [];
  const target = catalog.find((item) => item && item.id === bouquetId && isPlantPoolBouquet(item));
  if (!target) return [];

  const targetCluster = deriveBouquetClusterKey(target);
  const targetMain = extractMainSpeciesIds(target);
  const targetSpecies = target.speciesIds || [];
  const targetPalette = typeof target.wrappingPalette === 'string' ? target.wrappingPalette.trim() : '';
  const targetStyle = typeof target.wrappingStyle === 'string' ? target.wrappingStyle.trim() : '';
  const targetTone = typeof target.toneLabel === 'string' ? target.toneLabel.trim() : '';

  const scored = [];
  for (let i = 0; i < catalog.length; i += 1) {
    const item = catalog[i];
    if (!item || item.id === target.id || !isPlantPoolBouquet(item)) continue;
    const candCluster = deriveBouquetClusterKey(item);
    const candMain = extractMainSpeciesIds(item);
    const candPalette = typeof item.wrappingPalette === 'string' ? item.wrappingPalette.trim() : '';
    const candStyle = typeof item.wrappingStyle === 'string' ? item.wrappingStyle.trim() : '';
    const candTone = typeof item.toneLabel === 'string' ? item.toneLabel.trim() : '';
    const wrapSig = `${candPalette}|${candStyle}`;

    const paletteDiff = Boolean((targetPalette || candPalette) && candPalette !== targetPalette);
    const styleDiff = Boolean((targetStyle || candStyle) && candStyle !== targetStyle);
    const mainOverlap = overlapCount(candMain, targetMain);
    const allOverlap = overlapCount(item.speciesIds || [], targetSpecies);
    const sameForm = bouquetFormOf(item) === bouquetFormOf(target);
    const sameTone = Boolean(targetTone && candTone && candTone === targetTone);

    let tier = 3;
    let score = 0;
    if (candCluster === targetCluster) {
      tier = 1;
      const diffBonus = (paletteDiff ? 20 : 0) + (styleDiff ? 10 : 0);
      score = 300 + diffBonus + (item.shelfTier === 'primary' ? 2 : 0);
    } else if (sameForm && (mainOverlap > 0 || allOverlap > 0)) {
      tier = 2;
      score = 200 + mainOverlap * 15 + allOverlap * 5 + (paletteDiff ? 4 : 0);
    } else {
      tier = 3;
      score =
        (sameTone ? 120 : 0) +
        allOverlap * 20 +
        (sameForm ? 30 : 0) +
        (paletteDiff ? 4 : 0);
    }

    scored.push({ item, origIndex: i, tier, score, wrapSig });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.origIndex - b.origIndex;
  });

  const selected = [];
  const deferred = [];
  const seenTier1Wraps = new Set();

  for (const cand of scored) {
    if (selected.length >= maxItems) break;
    if (cand.tier === 1 && cand.wrapSig !== '|') {
      if (seenTier1Wraps.has(cand.wrapSig)) {
        deferred.push(cand);
        continue;
      }
      seenTier1Wraps.add(cand.wrapSig);
    }
    selected.push(cand.item);
  }
  for (const cand of deferred) {
    if (selected.length >= maxItems) break;
    selected.push(cand.item);
  }
  return selected;
}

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

// 灵感挑花算法与小程序 pkg-tiaohua/services/scene-picker.ts 保持一致。
const MILD_SCENT_PATTERN = /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/;
const STRONG_SCENT_PATTERN = /浓郁|甜润|清冽森林/;

export function isMildScentBouquet(
  bouquet,
  speciesById,
) {
  const scents = (bouquet.speciesIds || []).map(id => speciesById.get(id)?.scent || '');
  return !scents.some(scent => STRONG_SCENT_PATTERN.test(scent))
    && scents.some(scent => MILD_SCENT_PATTERN.test(scent));
}

function mainFlowerId(bouquet) {
  return bouquet.mainSpeciesIds?.[0] || bouquet.speciesIds?.[0] || '';
}

// 仅在色标缺失、中性或处于相邻色系边界时采用文案线索，避免包装纸主色干扰。
function colorHint(bouquet) {
  const text = (bouquet.shortName || '') + (bouquet.toneLabel || '');
  const word = text.match(/酒红|暗红|深红|粉红|玫红|蜜桃|香槟|[红粉蓝紫绿橙橘黄桃白奶]/)?.[0] || '';
  if (/粉|玫红/.test(word)) return 'pink';
  if (/红/.test(word)) return 'crimson';
  if (/蓝|紫/.test(word)) return 'cool';
  if (/绿/.test(word)) return 'green';
  if (/橙|橘|黄|桃/.test(word)) return 'peach';
  return 'cream';
}

export function resolveBouquetColorFamily(bouquet, speciesMap) {
  const hex = speciesMap.get(mainFlowerId(bouquet))?.orb?.[0] || '';
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return colorHint(bouquet);
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const light = (max + min) / 2;
  if (light >= 0.94 || (light >= 0.86 && delta < 0.095)) return 'cream';
  if (delta < 0.04 || light < 0.12) return colorHint(bouquet);
  const saturation = delta / (1 - Math.abs(2 * light - 1));
  if (saturation < 0.13) return colorHint(bouquet);
  const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  const hue = (sector * 60 + 360) % 360;
  if (hue >= 65 && hue < 175) return 'green';
  if (hue >= 175 && hue < 300) return 'cool';
  if (hue >= 13 && hue < 65) {
    if (light > 0.85 && (hue >= 30 || colorHint(bouquet) === 'cream')) return 'cream';
    return 'peach';
  }
  if (hue >= 300 && hue < 338) return 'pink';
  if (light < 0.55 || (light < 0.65 && saturation > 0.72)) return 'crimson';
  if (hue >= 5 && hue < 13 && colorHint(bouquet) === 'peach') return 'peach';
  return 'pink';
}

const GIFT_TERMS = {
  lover: /恋人|伴侣|爱人|爱情|表白|告白|求婚|纪念|偏爱|浪漫|挚爱/,
  elder: /妈妈|母亲|父亲|长辈|师长|老师|探望|敬意|感恩|康健|长寿/,
  friend: /闺蜜|姐妹|朋友|好友|挚友|友谊|友情|生辰|生日|毕业/,
  male: /男生|男性|男友|男士|父亲|同事|商务|职场|事业|开业|新程/,
  self: /自己|悦己|居家|日常|新居|书房|桌面|独处|松弛|治愈/,
};

export function scoreRecipientMatch(
  bouquet,
  recipient,
  speciesMap,
  color = resolveBouquetColorFamily(bouquet, speciesMap),
) {
  if (!recipient) return 0;
  const key = recipient === 'mom' ? 'elder' : recipient;
  const terms = GIFT_TERMS[key];
  const mains = bouquet.mainSpeciesIds?.length ? bouquet.mainSpeciesIds : [mainFlowerId(bouquet)];
  const flowers = mains.map(id => speciesMap.get(id));
  const names = flowers.map(sp => sp?.name).join(' ');
  // 第二代摘要无 giftFor，用公开花语、标签与品种补充。每一层语义只计一次，不偏向大配方。
  const giftMatches = (sp) => sp && 'giftFor' in sp && sp.giftFor?.some(word => terms.test(word));
  const gift = flowers.some(giftMatches) ? 12
    : bouquet.speciesIds?.some(id => giftMatches(speciesMap.get(id))) ? 4 : 0;
  const meaning = flowers.some(sp => terms.test(sp?.meaningShort || '')) ? 6 : 0;
  const base = gift + meaning;
  const palette = bouquet.wrappingPalette || '';
  const style = bouquet.wrappingStyle || '';
  const form = bouquetFormOf(bouquet);
  switch (key) {
    case 'lover':
      return base + (/玫瑰|月季/.test(names) ? 24 : 0)
        + (color === 'crimson' ? 22 : color === 'pink' ? 14 : 0)
        + (/crimson-red|blush-pink/.test(palette) ? 8 : 0)
        + (/organza-lace|acrylic-case/.test(style) ? 5 : 0)
        + (flowers.some(sp => sp?.tags?.includes('romantic')) ? 3 : 0);
    case 'elder':
      return base + (/蝴蝶兰|兰花|国兰|大花蕙兰|康乃馨|芍药|牡丹|百合/.test(names) ? 21 : 0)
        + (bouquet.subFilters?.includes('long') ? 21 : 0)
        + (form === 'hand-basket' ? 18 : form === 'table-vase' ? 8 : 0)
        + (flowers.some(sp => sp?.tags?.includes('elder')) ? 9 : 0)
        + (color === 'peach' || color === 'pink' ? 4 : 0);
    case 'friend':
      return base + (color === 'pink' || color === 'peach' ? 19 : color === 'cool' ? 15 : 0)
        + (/blush-pink|lavender|pastel-blue/.test(palette) ? 13 : 0)
        + (style === 'korean-matte' ? 17 : style === 'organza-lace' ? 8 : 0)
        + (/郁金香|洋牡丹|洋桔梗|非洲菊|雏菊|扶郎|绣球/.test(names) ? 12 : 0);
    case 'male':
      return base + (color === 'cool' || color === 'green' ? 22 : 0)
        + (/dark-black|bare-stem|kraft-oat/.test(palette) ? 20 : 0)
        + (style === 'french-minimal' ? 12 : 0)
        + (/马蹄莲|红掌|安祖花|飞燕草|鸢尾|向日葵|松枝|海芋/.test(names) ? 13 : 0)
        + (flowers.some(sp => sp?.tags?.includes('minimal')) ? 4 : 0);
    case 'self':
      return base + (bouquet.dailyLight ? 32 : 0)
        + (form === 'mini-bouquet' || form === 'table-vase' ? 24 : 0)
        + (bouquet.subFilters?.includes('long') ? 7 : 0)
        + (palette === 'bare-stem' || style === 'ceramic-vase' ? 6 : 0)
        - (/新娘捧|新娘手捧|毕业|婚礼/.test(bouquet.shortName) ? 15 : 0);
  }
}

const COLOR_REASON = {
  pink: '柔粉主花', cream: '奶白香槟', peach: '蜜桃暖阳',
  crimson: '浓郁酒红', cool: '清冷蓝紫', green: '森系绿意',
};
const RECIPIENT_REASON = {
  lover: '适合送恋人', elder: '适合送长辈', mom: '适合送长辈',
  friend: '适合送闺蜜', male: '送男生优选', self: '悦己日常',
};

export function buildRuleMatchReason(
  bouquet,
  query,
  color = query.colorFamily || '',
) {
  const tags = [];
  if (query.petSafeOnly && bouquet.petSafe === true) tags.push('猫狗友好');
  if (query.longLastingOnly) tags.push('瓶插耐放');
  if (query.mildScentOnly || query.vibe === 'mild') tags.push('淡雅低香');
  if (color) tags.push(COLOR_REASON[color]);
  if (query.recipient) tags.push(RECIPIENT_REASON[query.recipient]);
  tags.push('花礼灵感', '日常精选');
  return tags.slice(0, 2).join(' · ');
}

/** 空态每次只取消一个条件，始终保留养宠开关。无可放宽条件时返回原引用。 */
export function computeRelaxedSceneQuery(query, matchedCount = 0) {
  if (matchedCount > 0) return query;
  const next = { ...query, offset: 0 };
  if (query.form && query.form !== 'all') return { ...next, form: 'all' };
  if (query.longLastingOnly) return { ...next, longLastingOnly: false };
  if (query.mildScentOnly || query.vibe === 'mild') {
    return { ...next, mildScentOnly: false, vibe: query.vibe === 'mild' ? '' : query.vibe };
  }
  if (query.colorFamily) return { ...next, colorFamily: '' };
  if (query.recipient || query.vibe) return { ...next, recipient: '', vibe: '' };
  return query;
}

// 以剩余最高分为锚点，仅在近分窗口内轮换。窗口独立于页长，续页复现同一前缀。
function spreadSceneEntries(scored, end, seed) {
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const placed = [];
  const clusters = new Map();
  const flowers = new Map();
  let width = 0;
  let pivot = seed;
  while (scored.length && placed.length < end) {
    while (width < scored.length && scored[0].score - scored[width].score <= 12) width++;
    pivot %= width;
    const pos = placed.length;
    const previous = placed[pos - 1];
    let best = 0;
    let lowest = Infinity;
    // 同质目录限制候选扫描量。优先避开近期同款，其次是主花、包装和色系。
    for (let i = 0; i < Math.min(width, 64); i++) {
      const index = (pivot + i) % width;
      const entry = scored[index];
      const b = entry.bouquet;
      const main = mainFlowerId(b);
      const cluster = b.clusterKey || bouquetFormOf(b) + '::' + main;
      const penalty = (pos - (clusters.get(cluster) ?? -12) < 12 ? 100 : 0)
        + (main && pos - (flowers.get(main) ?? -3) < 3 ? 10 : 0)
        + (b.wrappingPalette && b.wrappingPalette === previous?.bouquet.wrappingPalette ? 2 : 0)
        + (entry.colorFamily === previous?.colorFamily ? 1 : 0);
      if (penalty < lowest) {
        lowest = penalty;
        best = index;
        if (!penalty) break;
      }
    }
    const [chosen] = scored.splice(best, 1);
    const main = mainFlowerId(chosen.bouquet);
    clusters.set(chosen.bouquet.clusterKey || bouquetFormOf(chosen.bouquet) + '::' + main, pos);
    flowers.set(main, pos);
    placed.push(chosen);
    width--;
    if (best < pivot) pivot--;
    if (!width) pivot = seed;
  }
  return placed;
}

function scenePage(query) {
  const offset = Math.max(0, Math.floor(query.offset || 0));
  const limit = Math.max(1, Math.floor(query.limit ?? 12));
  return { offset, limit };
}

function matchScene(
  query,
  catalog,
  species,
  options,
) {
  const { offset, limit } = scenePage({ ...query, limit: options.limit ?? query.limit });
  const seed = query.shuffleSeed && Number.isSafeInteger(query.shuffleSeed) && query.shuffleSeed > 0
    ? query.shuffleSeed : 0;
  const speciesMap = new Map(species.map(sp => [sp.id, sp]));
  const recipient = query.recipient === 'mom' ? 'elder' : query.recipient;
  const affinity = options.recipientAffinity;
  const recipients = recipient ? affinity?.[recipient] ?? (recipient === 'elder' ? affinity?.mom : []) : [];
  const vibe = query.vibe === 'mild' ? '' : query.vibe;
  const vibes = vibe ? options.vibeAffinity?.[vibe] : [];
  const preferred = new Set(recipients);
  const legacyVibe = new Set(vibes);
  const curated = new Set(options.defaultOrder);
  const scored = [];
  for (let index = 0; index < catalog.length; index++) {
    const raw = catalog[index];
    if (!raw || raw.materialType === 'artificial') continue;
    const bouquet = normalizeBouquetRecord(raw);
    if (query.form && query.form !== 'all' && !matchesBouquetForm(bouquet, query.form)) continue;
    if (query.petSafeOnly && bouquet.petSafe !== true) continue;
    if (query.longLastingOnly && !bouquet.subFilters?.includes('long')) continue;
    if ((query.mildScentOnly || query.vibe === 'mild') && !isMildScentBouquet(bouquet, speciesMap)) continue;
    const colorFamily = resolveBouquetColorFamily(bouquet, speciesMap);
    if (query.colorFamily && colorFamily !== query.colorFamily) continue;
    let score = scoreRecipientMatch(bouquet, recipient || '', speciesMap, colorFamily);
    if (preferred.has(bouquet.id)) score += 5;
    if (legacyVibe.has(bouquet.id)) score += 5;
    if (!recipient && !vibe && curated.has(bouquet.id)) score += 10;
    if (bouquet.shelfTier === 'primary') score += 3;
    scored.push({ bouquet, colorFamily, score, index });
  }

  const totalMatched = scored.length;
  const entries = spreadSceneEntries(scored, offset + limit, seed);
  const items = entries.slice(offset).map(({ bouquet, score, colorFamily }) => ({
    bouquet, score, colorFamily,
    formLabel: FORM_LABEL_MAP[bouquetFormOf(bouquet)] || '花束',
    matchReason: buildRuleMatchReason(bouquet, query, colorFamily),
  }));
  return { items, totalMatched, hasMore: offset + items.length < totalMatched, offset, limit };
}

export function matchScenePickerBouquets(query, catalog, speciesList, options = {}) {
  return matchScene(query || {}, catalog || [], speciesList || [],
    typeof options === 'number' ? { limit: options } : options);
}

export function isEvergreenSpecies(sp) {
  if (!sp || typeof sp !== 'object') return false;
  return (Array.isArray(sp.peakMonths) && sp.peakMonths.length >= 10)
    || /四季|全年供应|常青/.test(String(sp.season || ''))
    || (sp.longLasting === true && sp.category === 'cut-flower');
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
    return list
      .filter((sp) => HUAJIAN_HOT_SPECIES_IDS.includes(sp.id))
      .sort((a, b) => HUAJIAN_HOT_SPECIES_IDS.indexOf(a.id) - HUAJIAN_HOT_SPECIES_IDS.indexOf(b.id));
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
  const speciesById = new Map((Array.isArray(speciesList) ? speciesList : []).map((sp) => [sp.id, sp]));
  let list = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet).map(normalizeBouquetRecord);

  const form = query.form && query.form !== 'all' ? query.form : 'all';
  const sub = query.sub && query.sub !== 'all' ? query.sub : 'all';
  const king = query.king && query.king !== 'all' ? query.king : '';
  const season = query.season || '';
  const speciesId = typeof query.speciesId === 'string' ? query.speciesId.trim() : '';
  const petSafeOnly = Boolean(query.petSafeOnly);
  const words = normalizeKeywordWords(query.keyword);

  if (form !== 'all') {
    list = list.filter((b) => matchesBouquetForm(b, form));
  }
  if (sub !== 'all') {
    list = list.filter((b) => Array.isArray(b.subFilters) && b.subFilters.includes(sub));
  }
  if (king === 'gift') {
    list = list.filter((b) => Array.isArray(b.subFilters) && b.subFilters.includes('gift'));
  } else if (king === 'daily') {
    list = list.filter((b) => b.dailyLight === true);
  } else if (king === 'pet') {
    list = list.filter((b) => b.petSafe === true);
  } else if (king === 'season' && season && Object.hasOwn(SEASON_MONTHS, season)) {
    const seasonBit = ['spring', 'summer', 'autumn', 'winter'].indexOf(season);
    list = list.filter((b) => {
      if (typeof b.seasonMask === 'number') return Boolean(b.seasonMask & (1 << seasonBit));
      return (b.speciesIds || []).some((id) => matchesSeasonMonths(speciesById.get(id), season));
    });
  }
  if (petSafeOnly) {
    list = list.filter((b) => b.petSafe === true);
  }
  if (speciesId) {
    list = list.filter((b) => Array.isArray(b.speciesIds) && b.speciesIds.includes(speciesId));
  }
  if (words.length > 0) {
    list = list.filter((b) => {
      const formLabel = FORM_LABEL_MAP[bouquetFormOf(b)] || '';
      const dir = FORM_DIRECTORY_META[bouquetFormOf(b)];
      const uses = SUB_FILTER_TABS.filter((item) => item.id !== 'all' && Array.isArray(b.subFilters) && b.subFilters.includes(item.id));
      const speciesNames = (b.speciesIds || []).map((id) => speciesById.get(id)?.name || '').filter(Boolean);
      const recipeValues = b.recipeSummary && typeof b.recipeSummary === 'object' ? Object.values(b.recipeSummary) : [];
      const searchable = [
        b.shortName,
        b.name,
        b.stemsSummary,
        b.toneLabel,
        b.badgeText,
        formLabel,
        dir?.name,
        dir?.subtitle,
        ...uses.map((u) => u.label),
        ...speciesNames,
        ...recipeValues,
        String(b.badgeText || '').includes('长辈') ? '送妈妈 母亲节' : '',
        dir?.aliases,
      ].join(' ').toLowerCase();
      return words.every((word) => searchable.includes(word));
    });
  }

  const strictClusterCap = form === 'all' && !king && sub === 'all' && !speciesId && !petSafeOnly && words.length === 0;
  return rankBouquetsForShelf(list, { strictClusterCap });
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
  const words = normalizeKeywordWords(query.keyword);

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
    const requirePetSafe = words.some((w) => /猫狗友好|养宠|宠物安全/.test(w));
    const requireFoliage = words.some((w) => /叶材|绿叶/.test(w));
    list = list.filter((sp) => {
      if (requirePetSafe && sp.petSafe !== true) return false;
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
        sp.petSafe ? '猫狗友好 养宠 宠物安全' : '',
      ].join(' ').toLowerCase();
      return words.every((word) => searchable.includes(word));
    });
  }
  return list;
}
