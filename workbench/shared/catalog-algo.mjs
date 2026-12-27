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

export const FORM_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '推荐' }),
  Object.freeze({ id: 'bouquet', label: '手捧花' }),
  Object.freeze({ id: 'bucket', label: '抱抱桶' }),
  Object.freeze({ id: 'basket', label: '花篮' }),
  Object.freeze({ id: 'box', label: '花盒' }),
  Object.freeze({ id: 'table', label: '桌花' }),
  Object.freeze({ id: 'mini', label: '迷你束' }),
]);

export const SUB_FILTER_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '全部款式' }),
  Object.freeze({ id: 'gentle', label: '温柔低饱和' }),
  Object.freeze({ id: 'gift', label: '生日 / 纪念日' }),
  Object.freeze({ id: 'long', label: '耐放好打理' }),
]);

export const FORM_LABEL_MAP = Object.freeze({
  bouquet: '手捧花',
  mini: '迷你束',
  table: '桌花',
  basket: '花篮',
  box: '花盒',
  bucket: '抱抱桶',
});

export const FORM_DIRECTORY_META = Object.freeze({
  bouquet: Object.freeze({ name: '手捧花', subtitle: '经典自然螺旋打法' }),
  bucket: Object.freeze({ name: '抱抱桶', subtitle: '立体免插瓶好打理' }),
  basket: Object.freeze({ name: '手提花篮', subtitle: '松弛出片适合探望' }),
  box: Object.freeze({ name: '鲜花花盒', subtitle: '精致仪式感藏礼' }),
  table: Object.freeze({ name: '桌花瓶插', subtitle: '居家客厅日常美学' }),
  mini: Object.freeze({ name: '迷你小束', subtitle: '悦己轻礼无负担' }),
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

export const SCENE_FORM_OPTIONS = Object.freeze([
  Object.freeze({ key: 'all', label: '不限' }),
  Object.freeze({ key: 'bouquet', label: '手捧花' }),
  Object.freeze({ key: 'mini', label: '迷你束' }),
  Object.freeze({ key: 'table', label: '桌花' }),
  Object.freeze({ key: 'basket', label: '花篮' }),
  Object.freeze({ key: 'box', label: '花盒' }),
  Object.freeze({ key: 'bucket', label: '抱抱桶' }),
]);

export const SCENE_GREETINGS = Object.freeze({
  default: Object.freeze([
    '愿你手边有花，心里有光。',
    '寻常日子，也值得一束花。',
    '把好天气，留一份给你。',
    '愿此刻的欢喜，慢慢开。',
  ]),
  lover: Object.freeze([
    '寻常的一天，因为是和你，就值得纪念。',
    '偏爱不用等节日，今天也想把花送给你。',
    '想把此刻的温柔和欢喜，都交到你手里。',
    '四季流转，你在身边便是好风景。',
  ]),
  mom: Object.freeze([
    '愿花在案头慢慢开，愿您日日都有好心情。',
    '不用忙碌的日子里，请先好好照顾自己。',
    '把一份轻盈的好天气送给您，愿平安喜乐常伴。',
    '感谢您一直以来的温柔照料，愿岁岁安康。',
  ]),
  friend: Object.freeze([
    '又是一年花开，愿你自在生长，事事明朗。',
    '带来一点晴天，陪你度过今天。',
    '愿你的小愿望，都有地方慢慢开花。',
    '和合拍的人分享一束花，心情也会变轻盈。',
  ]),
  male: Object.freeze([
    '愿往后的日子，安静明亮，自在舒展。',
    '祝新程顺遂，忙碌之余也有松弛时刻。',
    '一束克制清爽的绿意与花影，祝今日好心情。',
    '愿生活有条不紊，案头常有新意。',
  ]),
  self: Object.freeze([
    '一小束晴天，送给认真生活的自己。',
    '把喜欢的颜色摆在窗边，今天也要轻盈度过。',
    '不必等待特别的理由，今天本身就值得被犒赏。',
    '愿屋里有花香，心里有留白。',
  ]),
});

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

const MILD_SCENT_PATTERN = /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/;
const STRONG_SCENT_PATTERN = /浓郁|甜润|清冽森林/;

export const RECIPIENT_REASON_TAG = Object.freeze({
  lover: '适合送给恋人/伴侣',
  mom: '适合送给妈妈/长辈',
  friend: '适合送给闺蜜/朋友',
  male: '适合送给男生/同事',
  self: '适合送自己与居家摆放',
});

export const VIBE_REASON_TAG = Object.freeze({
  fresh: '清透温柔气质',
  cool: '高级克制酷感',
  warm: '明媚热烈氛围',
  mild: '气味淡雅低香',
});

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
    return item.clusterKey.trim();
  }
  const mainIds = extractMainSpeciesIds(item);
  return `${item?.form || ''}::${mainIds.join('+')}`;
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
        if (strictClusterCap && cand.item.form === prev.item.form) {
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
    const sameForm = item.form === target.form;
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

export function getGreetingPool(recipient) {
  return recipient && Object.hasOwn(SCENE_GREETINGS, recipient)
    ? SCENE_GREETINGS[recipient]
    : SCENE_GREETINGS.default;
}

export function isMildScentBouquet(bouquet, speciesById) {
  const scents = (bouquet?.speciesIds || [])
    .map((id) => speciesById.get(id)?.scent || '')
    .filter(Boolean);
  if (!scents.length) return false;
  if (scents.some((scent) => STRONG_SCENT_PATTERN.test(scent))) return false;
  return scents.some((scent) => MILD_SCENT_PATTERN.test(scent));
}

/**
 * 无 AI 字样的规则化匹配理由（仅取规则标签 + 审定公开展示字段，绝不读取 aiReason）。
 */
export function buildRuleMatchReason(bouquet, filter) {
  const tags = [];
  if (filter?.petSafeOnly && bouquet?.petSafe) {
    tags.push('全束猫狗友好');
  }
  if (filter?.recipient && Object.hasOwn(RECIPIENT_REASON_TAG, filter.recipient)) {
    tags.push(RECIPIENT_REASON_TAG[filter.recipient]);
  }
  if (filter?.vibe && Object.hasOwn(VIBE_REASON_TAG, filter.vibe)) {
    tags.push(VIBE_REASON_TAG[filter.vibe]);
  }
  const detailParts = [];
  if (typeof bouquet?.toneLabel === 'string' && bouquet.toneLabel.trim()) {
    detailParts.push(bouquet.toneLabel.trim());
  }
  if (typeof bouquet?.stemsSummary === 'string' && bouquet.stemsSummary.trim()) {
    detailParts.push(`主配花材含${bouquet.stemsSummary.trim()}`);
  }
  if (typeof bouquet?.badgeText === 'string' && bouquet.badgeText.trim()) {
    detailParts.push(bouquet.badgeText.trim());
  }
  const base = detailParts.join('，') || '精选标准化花束配方';
  if (!tags.length) return base;
  return `${tags.join(' · ')}，${base}`;
}

/**
 * 场景快选确定性评分与匹配（无 Mock 默认实参、无 AI 字样、支持审定亲和表与安全空态）
 *
 * @param {object} filter - { recipient?: string, vibe?: string, form?: string, petSafeOnly?: boolean }
 * @param {readonly object[]} catalog - 当前版本花束列表
 * @param {readonly object[]} speciesList - 当前版本单花列表（含 scent 字段）
 * @param {object} [options] - { limit?: number, recipientAffinity?: Record<string, string[]>, vibeAffinity?: Record<string, string[]>, defaultOrder?: string[], reasonBuilder?: Function }
 */
export function matchScenePickerBouquets(filter, catalog, speciesList, options = {}) {
  const safeFilter = {
    recipient: typeof filter?.recipient === 'string' ? filter.recipient : '',
    vibe: typeof filter?.vibe === 'string' ? filter.vibe : '',
    form: typeof filter?.form === 'string' && filter.form ? filter.form : 'all',
    petSafeOnly: Boolean(filter?.petSafeOnly),
  };
  const maxItems = Math.max(1, Math.min(6, Math.floor(options.limit ?? 6)));
  const speciesById = new Map((Array.isArray(speciesList) ? speciesList : []).map((sp) => [sp.id, sp]));
  const plantPool = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet);

  const recipientAffinity = options.recipientAffinity && typeof options.recipientAffinity === 'object'
    ? options.recipientAffinity
    : {};
  const vibeAffinity = options.vibeAffinity && typeof options.vibeAffinity === 'object'
    ? options.vibeAffinity
    : {};
  const defaultOrder = Array.isArray(options.defaultOrder) ? options.defaultOrder : [];
  const reasonBuilder = typeof options.reasonBuilder === 'function'
    ? options.reasonBuilder
    : buildRuleMatchReason;

  const recipientList = safeFilter.recipient
    ? (Array.isArray(recipientAffinity[safeFilter.recipient]) ? recipientAffinity[safeFilter.recipient] : [])
    : null;
  const vibeList = safeFilter.vibe && safeFilter.vibe !== 'mild'
    ? (Array.isArray(vibeAffinity[safeFilter.vibe]) ? vibeAffinity[safeFilter.vibe] : [])
    : null;
  const hasAnyFilter = Boolean(
    safeFilter.recipient || safeFilter.vibe || safeFilter.form !== 'all' || safeFilter.petSafeOnly,
  );

  const scored = [];
  for (let i = 0; i < plantPool.length; i += 1) {
    const bouquet = plantPool[i];
    if (safeFilter.form !== 'all' && bouquet.form !== safeFilter.form) continue;
    if (safeFilter.petSafeOnly && bouquet.petSafe !== true) continue;

    let score = 0;
    if (recipientList !== null) {
      const rank = recipientList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 100 - rank * 6;
      if (safeFilter.recipient === 'self' && bouquet.dailyLight) score += 8;
      if (safeFilter.recipient === 'mom' && Array.isArray(bouquet.subFilters) && bouquet.subFilters.includes('long')) {
        score += 8;
      }
    }

    if (safeFilter.vibe === 'mild') {
      if (!isMildScentBouquet(bouquet, speciesById)) continue;
      score += 60;
    } else if (vibeList !== null) {
      const rank = vibeList.indexOf(bouquet.id);
      if (rank < 0) continue;
      score += 80 - rank * 4;
    }

    if (!hasAnyFilter) {
      const defaultRank = defaultOrder.indexOf(bouquet.id);
      score += defaultRank >= 0 ? 120 - defaultRank * 10 : 10;
    }

    if (bouquet.shelfTier === 'primary') score += 4;
    if (bouquet.petSafe === true) score += 2;

    scored.push({ bouquet, score, origIndex: i });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.origIndex - b.origIndex;
  });

  const items = scored.slice(0, maxItems).map(({ bouquet, score }) => ({
    bouquet,
    score,
    formLabel: FORM_LABEL_MAP[bouquet.form] || '花束',
    matchReason: reasonBuilder(bouquet, safeFilter),
  }));

  return {
    items,
    totalMatched: scored.length,
    greetingPool: getGreetingPool(safeFilter.recipient),
  };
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
  let list = (Array.isArray(catalog) ? catalog : []).filter(isPlantPoolBouquet);

  const form = query.form && query.form !== 'all' ? query.form : 'all';
  const sub = query.sub && query.sub !== 'all' ? query.sub : 'all';
  const king = query.king && query.king !== 'all' ? query.king : '';
  const season = query.season || '';
  const speciesId = typeof query.speciesId === 'string' ? query.speciesId.trim() : '';
  const petSafeOnly = Boolean(query.petSafeOnly);
  const words = normalizeKeywordWords(query.keyword);

  if (form !== 'all') {
    list = list.filter((b) => b.form === form);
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
      const formLabel = FORM_LABEL_MAP[b.form] || '';
      const dir = FORM_DIRECTORY_META[b.form];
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
        b.form === 'mini' ? '小花束 迷你花束' : '',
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
