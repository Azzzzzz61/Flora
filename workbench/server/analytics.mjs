import {
  PRIMARY_FORMS,
  PRIMARY_FORM_FULL_LABEL,
  PRIMARY_FORM_SHORT_LABEL,
  SEASON_MONTHS,
  SEASON_SPOTLIGHT_SPECIES,
  SUB_FORM_LABEL_MAP,
  SUB_FORM_MIN_BUCKET_COUNT,
  SUB_FORM_TABS_BY_PRIMARY,
  bouquetFormOf,
  resolveBouquetColorFamily,
  resolveBouquetTaxonomy,
} from '../shared/catalog-algo.mjs';
import {
  PET_LABELS,
  PET_SAFETY_DB,
  findPetRecord,
  processingConflict,
  recordIsSafe,
} from '../shared/pet-safety.mjs';
import { currentPetRevision } from '../shared/pet-revision.mjs';
import {
  BOUQUET_FORMS,
  MATERIAL_TYPES,
  deriveJobCluster,
  resolveEditorialStatus,
  resolveMaterialType,
  resolvePlushiePlacement,
} from '../shared/schema.mjs';
import { PET_DB_DIGEST } from './auto-qa.mjs';
import { isJobQaFresh } from './store.mjs';

export const PUBLISHED_JOB_STATUSES = Object.freeze(new Set(['published', 'exported', 'approved']));
export const COLOR_FAMILIES = Object.freeze(['pink', 'cream', 'peach', 'crimson', 'cool', 'green']);
export const COLOR_FAMILY_LABELS = Object.freeze({
  pink: '柔粉主花',
  cream: '奶白香槟',
  peach: '蜜桃暖阳',
  crimson: '浓郁酒红',
  cool: '清冷蓝紫',
  green: '森系绿意',
});
export const PET_BUCKETS = Object.freeze(['safe', 'warn', 'danger', 'dried-preserved', 'artificial']);
export const TOPIC_KEYS = Object.freeze(['daily', 'festival', 'season', 'cool', 'pet']);
export const TOPIC_LABELS = Object.freeze({
  daily: '日常见面',
  festival: '节日限定',
  season: '当季花信',
  cool: '冷感酷黑',
  pet: '养宠友好',
});
export const QA_HEALTH_KEYS = Object.freeze(['pass', 'warn', 'fail', 'stale']);
export const SEASON_ORDER = Object.freeze(['spring', 'summer', 'autumn', 'winter']);

const FESTIVE_STYLES = new Set([
  'acrylic-case',
  'organza-lace',
  'hatbox-bucket',
  'blindbox-wing',
  'christmas-knit',
  'faux-fur',
]);
const DANGER_LABEL_REGEX = /剧毒|严禁|高危/;
const TOXIC_LABEL_REGEX = /有毒/;

/** 从 sourceNote 回退提取 @handle（例如 "Ins @aliceflower.sg · alice-001b" -> "aliceflower.sg"） */
export function extractShopFromSourceNote(sourceNote) {
  if (typeof sourceNote !== 'string' || !sourceNote.trim()) return '';
  const match = sourceNote.match(/(?:^|[\s(（:：·,，])@([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})/);
  if (!match) return '';
  return match[1].replace(/\.+$/, '');
}

/** 优先结构化来源与作者标记，旧素材仅采信明确的店铺目录或 @handle。 */
export function jobShopId(job) {
  const direct = String(
    job?.sourceMeta?.shopId ||
      job?.sourceMeta?.handle ||
      job?.sourceMeta?.blogger ||
      '',
  )
    .trim()
    .replace(/^@+/, '');
  if (direct) return direct;
  const fromNote = extractShopFromSourceNote(job?.sourceNote);
  if (fromNote) return fromNote;
  for (const file of Array.isArray(job?.sourceFiles) ? job.sourceFiles : []) {
    const shop = file?.shopId || file?.handle || file?.blogger;
    if (typeof shop === 'string' && shop.trim()) return shop.trim().replace(/^@+/, '');
    for (const raw of typeof file === 'string' ? [file] : [file?.path, file?.name, file?.originalName]) {
      if (typeof raw !== 'string') continue;
      const source = raw.replaceAll('\\', '/');
      const folder = source.match(/(?:^|\/)shops\/@?([\w][\w.-]{0,63})\//i);
      if (folder) return folder[1];
      const handle = extractShopFromSourceNote(source.replace(/\//g, ' ').replace(/\.(?:jpe?g|png|webp)$/i, ''));
      if (handle) return handle;
    }
  }
  return job?.origin === 'flora-base' ? 'flora-base' : '';
}

export function jobShopKey(job) {
  return jobShopId(job).toLowerCase();
}

export function isPublishedJob(job) {
  return Boolean(job && PUBLISHED_JOB_STATUSES.has(job.status));
}

export function isPublishedSpecies(record) {
  return Boolean(record && (record.status === 'published' || record.status === 'approved'));
}

export function getJobQaHealth(job) {
  if (!job || job.qaStale === true || !job.qa || !isJobQaFresh(job, job.qa)) return 'stale';
  const summary = job.qa.summary || {};
  const blocked = Number(summary.blocked) || 0;
  const warned = Number(summary.warned) || 0;
  if (blocked > 0) return 'fail';
  if (warned > 0) return 'warn';
  return 'pass';
}

export function isJobPetDigestMismatch(job) {
  if (!job || !job.qa || typeof job.qa !== 'object') return true;
  if (job.qa.petDbDigest && job.qa.petDbDigest !== PET_DB_DIGEST) return true;
  if (!currentPetRevision(job, job.qa, PET_SAFETY_DB)) return true;
  return false;
}

export function getSpeciesPetSeverity(record) {
  if (!record || typeof record !== 'object') return 'warn';
  const dbRecord = findPetRecord(record.id, record.name, record.latin, PET_SAFETY_DB);
  if (record.petSafe === true && (!dbRecord || recordIsSafe(dbRecord))) return 'safe';
  const label = String(dbRecord?.petLabel || record.petLabel || '');
  if (DANGER_LABEL_REGEX.test(label)) return 'danger';
  return 'warn';
}

function petLabelRank(label) {
  if (DANGER_LABEL_REGEX.test(label)) return 4;
  if (TOXIC_LABEL_REGEX.test(label)) return 3;
  if (/加工|误吞|划伤/.test(label)) return 2;
  return 1;
}

/** 计算单束花的养宠 5 桶分类（petBucket）及具体非安全花材列表（toxicIngredients） */
export function analyzeJobPetSafety(job, speciesMap = new Map()) {
  const materialType = resolveMaterialType(job);
  if (materialType === 'artificial') {
    return { petBucket: 'artificial', toxicIngredients: [] };
  }

  const rawItems = Array.isArray(job?.ingredients) && job.ingredients.length > 0
    ? job.ingredients
    : Array.isArray(job?.bouquet?.stems)
      ? job.bouquet.stems
      : [];

  const seen = new Set();
  const toxicEntries = [];

  for (const item of rawItems) {
    if (!item || item.role === 'wrapping') continue;
    const speciesId = typeof item.speciesId === 'string' ? item.speciesId.trim() : '';
    const sp = speciesId ? speciesMap.get(speciesId) : null;
    const name = String(item.name || sp?.name || speciesId || '未知花材').trim();
    const latin = String(item.latin || sp?.latin || '').trim();
    const dedupKey = speciesId || name;
    if (!dedupKey || seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const dbRecord = findPetRecord(speciesId, name, latin, PET_SAFETY_DB);
    const hasProcConflict = dbRecord ? processingConflict(item, dbRecord) : false;
    const safe = Boolean(
      speciesId &&
        dbRecord &&
        recordIsSafe(dbRecord) &&
        sp?.petSafe !== false &&
        item.petSafe !== false &&
        !hasProcConflict,
    );
    if (safe) continue;

    let label = '';
    if (hasProcConflict) {
      label = PET_LABELS.processing;
    } else if (dbRecord?.petLabel && dbRecord.petLabel !== PET_LABELS.friendly) {
      label = dbRecord.petLabel;
    } else if (sp?.petLabel && sp.petLabel !== PET_LABELS.friendly) {
      label = sp.petLabel;
    } else if (item.petLabel && item.petLabel !== PET_LABELS.friendly) {
      label = item.petLabel;
    } else {
      label = dbRecord ? PET_LABELS.unknown : '未在养宠库登记 · 请远离猫狗';
    }
    const rank = petLabelRank(label);
    const severity = rank === 4 ? 'danger' : 'warn';
    toxicEntries.push({
      speciesId: speciesId || '',
      name,
      severity,
      reason: label,
      _rank: rank,
    });
  }

  toxicEntries.sort((a, b) => b._rank - a._rank || a.name.localeCompare(b.name, 'zh-CN'));
  const toxicIngredients = toxicEntries.slice(0, 8).map(({ _rank, ...rest }) => rest);

  if (materialType === 'dried-preserved') {
    return { petBucket: 'dried-preserved', toxicIngredients };
  }
  if (job?.bouquet?.petSafe === true && toxicEntries.length === 0) {
    return { petBucket: 'safe', toxicIngredients: [] };
  }
  if (toxicEntries.some((entry) => entry.severity === 'danger')) {
    return { petBucket: 'danger', toxicIngredients };
  }
  return { petBucket: 'warn', toxicIngredients };
}

export function extractJobMainSpeciesIds(job) {
  const main = new Set();
  for (const ing of Array.isArray(job?.ingredients) ? job.ingredients : []) {
    if (ing && ing.role === 'main' && typeof ing.speciesId === 'string' && ing.speciesId.trim()) {
      main.add(ing.speciesId.trim());
    }
  }
  if (main.size === 0 && Array.isArray(job?.bouquet?.stems)) {
    for (const stem of job.bouquet.stems) {
      if (stem && stem.role === 'main' && typeof stem.speciesId === 'string' && stem.speciesId.trim()) {
        main.add(stem.speciesId.trim());
      }
    }
  }
  return [...main].sort();
}

export function toAlgoBouquet(job) {
  const bouquet = job?.bouquet || {};
  const form = bouquetFormOf(bouquet) || 'creative-bouquet';
  const mainSpeciesIds = extractJobMainSpeciesIds(job);
  const materialType = resolveMaterialType(job);
  return {
    ...bouquet,
    form,
    mainSpeciesIds,
    materialType,
    wrappingPalette: bouquet.wrappingPalette || job?.sourceMeta?.wrappingPalette || '',
    wrappingStyle: bouquet.wrappingStyle || job?.sourceMeta?.wrappingStyle || '',
  };
}

export function resolveJobColorFamily(job, speciesMap) {
  return resolveBouquetColorFamily(toAlgoBouquet(job), speciesMap);
}

export function resolveJobTaxonomy(job) {
  return resolveBouquetTaxonomy(toAlgoBouquet(job));
}

/** 预计算四季峰值主花 ID 集合（与 miniprogram/pkg-tiaohua/services/collection.ts 同源） */
export function buildSeasonPeakIndex(speciesMap) {
  const bySeason = {};
  const any = new Set();
  for (const season of SEASON_ORDER) {
    const spotlight = SEASON_SPOTLIGHT_SPECIES[season] || [];
    const months = SEASON_MONTHS[season] || [];
    const peakIds = new Set();
    for (const sp of speciesMap.values()) {
      const peakMonths = sp?.peakMonths;
      if (!Array.isArray(peakMonths) || peakMonths.length === 0 || peakMonths.length >= 12) continue;
      const hits = months.filter((m) => peakMonths.includes(m)).length;
      if (!hits) continue;
      const short = peakMonths.length <= 6;
      const featured = spotlight.some((base) => sp.id === base || sp.id.startsWith(`${base}-`));
      const isPeakSeason =
        (short && SEASON_ORDER.every((key) => SEASON_MONTHS[key].filter((m) => peakMonths.includes(m)).length <= hits)) ||
        (featured && peakMonths.length <= 9 && hits === months.length);
      if (isPeakSeason) {
        peakIds.add(sp.id);
        any.add(sp.id);
      }
    }
    bySeason[season] = peakIds;
  }
  return { ...bySeason, any };
}

/** 按小程序五大专题校准口径判断花束是否命中指定专题 */
export function matchesJobTopic(job, topic, speciesMap, seasonPeakIndex) {
  if (!job || resolveMaterialType(job) === 'artificial') return false;
  const b = toAlgoBouquet(job);
  const mainIds = b.mainSpeciesIds || [];

  switch (topic) {
    case 'daily':
      return b.dailyLight === true;
    case 'pet':
      return b.materialType === 'fresh' && b.petSafe === true;
    case 'festival': {
      if (b.dailyLight === true) return false;
      const names = mainIds.map((id) => speciesMap.get(id)?.name).filter(Boolean).join(' ');
      const rose = /玫瑰|月季/.test(names);
      const maternal = /康乃馨|芍药|蝴蝶兰/.test(names);
      const winter =
        /冬青|松枝|冷杉|诺贝松|雪松/.test(names) ||
        b.wrappingStyle === 'christmas-knit' ||
        b.wrappingStyle === 'faux-fur';
      const giftForm = ['hand-basket', 'hug-bucket', 'gift-box'].includes(resolveBouquetTaxonomy(b).primaryForm);
      const badge = String(b.badgeText || '');
      return Boolean(
        giftForm ||
          FESTIVE_STYLES.has(b.wrappingStyle || '') ||
          rose ||
          maternal ||
          winter ||
          /礼|节庆|限定|告白|表白|求婚|浪漫|纪念|生日|母亲|妈妈|长辈|感恩|圣诞|冬日/.test(badge),
      );
    }
    case 'season': {
      const peakSet = seasonPeakIndex?.any;
      if (!peakSet || peakSet.size === 0) return false;
      return mainIds.some((id) => peakSet.has(id));
    }
    case 'cool': {
      const palette = b.wrappingPalette || '';
      const color = mainIds.length > 0 ? resolveBouquetColorFamily(b, speciesMap) : '';
      if (b.wrappingStyle === 'organza-lace' && (palette === 'blush-pink' || color === 'pink')) {
        return false;
      }
      const badge = String(b.badgeText || '');
      const black = palette === 'dark-black' || /黑纸|黑系|曜石|黑金|酷黑|暗黑/.test(badge);
      const blue = palette === 'pastel-blue' || palette === 'lavender' || color === 'cool';
      const red = palette === 'crimson-red' || color === 'crimson';
      const minimal = palette === 'bare-stem' || palette === 'kraft-oat' || b.wrappingStyle === 'french-minimal';
      return black || blue || red || minimal || color === 'green';
    }
    default:
      return false;
  }
}

export function jobHasSpeciesId(job, speciesId) {
  if (!job || !speciesId) return false;
  const target = String(speciesId).trim();
  if (!target) return false;
  if (Array.isArray(job.ingredients)) {
    for (const item of job.ingredients) {
      if (item && item.role !== 'wrapping' && item.speciesId === target) return true;
    }
  }
  if (Array.isArray(job.bouquet?.speciesIds) && job.bouquet.speciesIds.includes(target)) return true;
  if (Array.isArray(job.bouquet?.stems)) {
    for (const stem of job.bouquet.stems) {
      if (stem && stem.speciesId === target) return true;
    }
  }
  return false;
}

/** 一次遍历全库花束，构建单花 -> 花束引用计数（排除仿真花束） */
export function buildSpeciesUsageStats(jobs) {
  const stats = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || resolveMaterialType(job) === 'artificial') continue;
    const ids = new Set();
    for (const ing of Array.isArray(job.ingredients) ? job.ingredients : []) {
      if (ing && ing.role !== 'wrapping' && typeof ing.speciesId === 'string' && ing.speciesId.trim()) {
        ids.add(ing.speciesId.trim());
      }
    }
    for (const spId of Array.isArray(job.bouquet?.speciesIds) ? job.bouquet.speciesIds : []) {
      if (typeof spId === 'string' && spId.trim()) ids.add(spId.trim());
    }
    const published = isPublishedJob(job);
    for (const id of ids) {
      let entry = stats.get(id);
      if (!entry) {
        entry = { bouquetCount: 0, publishedBouquetCount: 0 };
        stats.set(id, entry);
      }
      entry.bouquetCount += 1;
      if (published) entry.publishedBouquetCount += 1;
    }
  }
  return stats;
}

/** 按当前 status 队列全库精确计算多维 facets（绝不只算当前页） */
export function computeQueueFacets(queueJobs, filteredTotal, { groups, speciesMap, seasonPeakIndex }) {
  const forms = Object.fromEntries(BOUQUET_FORMS.map((f) => [f, 0]));
  const primaryForms = Object.fromEntries(PRIMARY_FORMS.map((f) => [f, 0]));
  const subForms = Object.fromEntries(Object.keys(SUB_FORM_LABEL_MAP).map((s) => [s, 0]));
  const shops = {};
  const materials = {
    ...Object.fromEntries(MATERIAL_TYPES.map((m) => [m, 0])),
    'non-artificial': 0,
  };
  const petBuckets = Object.fromEntries(PET_BUCKETS.map((b) => [b, 0]));
  const topics = Object.fromEntries(TOPIC_KEYS.map((t) => [t, 0]));
  const colorFamilies = Object.fromEntries(COLOR_FAMILIES.map((c) => [c, 0]));
  const qaHealth = Object.fromEntries(QA_HEALTH_KEYS.map((k) => [k, 0]));
  let dailyLightCount = 0;
  let multiClusterCount = 0;
  let plushieCount = 0;

  for (const job of queueJobs) {
    if (!job) continue;
    const form = bouquetFormOf(job.bouquet || {}) || 'creative-bouquet';
    forms[form] = (forms[form] || 0) + 1;
    const tax = resolveJobTaxonomy(job);
    primaryForms[tax.primaryForm] = (primaryForms[tax.primaryForm] || 0) + 1;
    if (tax.subForm) subForms[tax.subForm] = (subForms[tax.subForm] || 0) + 1;

    const shop = jobShopId(job);
    if (shop) shops[shop] = (shops[shop] || 0) + 1;

    const mat = resolveMaterialType(job);
    materials[mat] = (materials[mat] || 0) + 1;
    if (mat !== 'artificial') materials['non-artificial'] += 1;

    const { petBucket } = analyzeJobPetSafety(job, speciesMap);
    petBuckets[petBucket] = (petBuckets[petBucket] || 0) + 1;

    for (const topic of TOPIC_KEYS) {
      if (matchesJobTopic(job, topic, speciesMap, seasonPeakIndex)) {
        topics[topic] += 1;
      }
    }

    const color = resolveJobColorFamily(job, speciesMap);
    colorFamilies[color] = (colorFamilies[color] || 0) + 1;

    const health = getJobQaHealth(job);
    qaHealth[health] = (qaHealth[health] || 0) + 1;

    if (job.bouquet?.dailyLight === true) dailyLightCount += 1;

    const ck = deriveJobCluster(job).clusterKey;
    if ((groups.get(ck)?.length || 1) >= 2) multiClusterCount += 1;

    const placement = resolvePlushiePlacement(job);
    if (
      placement === 'embedded' ||
      placement === 'detached' ||
      (!placement && job.sourceMeta?.hasPlushie === true)
    ) {
      plushieCount += 1;
    }
  }

  const sortedShops = Object.fromEntries(
    Object.entries(shops).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );

  return {
    totalInQueue: queueJobs.length,
    filteredTotal,
    forms,
    primaryForms,
    subForms,
    shops: sortedShops,
    materials,
    petBuckets,
    topics,
    colorFamilies,
    qaHealth,
    dailyLightCount,
    multiClusterCount,
    plushieCount,
  };
}

const PRIMARY_FORM_LABELS_ONLY = Object.freeze(
  Object.fromEntries(PRIMARY_FORMS.map((pf) => [pf, PRIMARY_FORM_SHORT_LABEL[pf]])),
);

function buildPrimaryHeatmapMatrix(jobs, speciesMap) {
  const byForm = Object.fromEntries(PRIMARY_FORMS.map((f) => [f, 0]));
  const byColor = Object.fromEntries(COLOR_FAMILIES.map((c) => [c, 0]));
  const cells = Object.fromEntries(
    PRIMARY_FORMS.map((f) => [f, Object.fromEntries(COLOR_FAMILIES.map((c) => [c, 0]))]),
  );
  for (const job of jobs) {
    const { primaryForm } = resolveJobTaxonomy(job);
    const color = resolveJobColorFamily(job, speciesMap);
    byForm[primaryForm] = (byForm[primaryForm] || 0) + 1;
    byColor[color] = (byColor[color] || 0) + 1;
    if (cells[primaryForm]) cells[primaryForm][color] = (cells[primaryForm][color] || 0) + 1;
  }
  return {
    total: jobs.length,
    forms: [...PRIMARY_FORMS],
    formLabels: { ...PRIMARY_FORM_LABELS_ONLY },
    byPrimaryForm: { ...byForm },
    byForm,
    byColor,
    cells,
  };
}

function buildLegacyHeatmapMatrix(jobs, speciesMap) {
  const byForm = Object.fromEntries(BOUQUET_FORMS.map((f) => [f, 0]));
  const byColor = Object.fromEntries(COLOR_FAMILIES.map((c) => [c, 0]));
  const cells = Object.fromEntries(
    BOUQUET_FORMS.map((f) => [f, Object.fromEntries(COLOR_FAMILIES.map((c) => [c, 0]))]),
  );
  for (const job of jobs) {
    const form = bouquetFormOf(job.bouquet || {}) || 'creative-bouquet';
    const color = resolveJobColorFamily(job, speciesMap);
    byForm[form] = (byForm[form] || 0) + 1;
    byColor[color] = (byColor[color] || 0) + 1;
    if (cells[form]) cells[form][color] = (cells[form][color] || 0) + 1;
  }
  return {
    total: jobs.length,
    byForm,
    byColor,
    cells,
  };
}

function resolveSubFormSeverity(count) {
  if (count < SUB_FORM_MIN_BUCKET_COUNT) return 'critical';
  if (count < 10) return 'low';
  return 'ok';
}

function buildSubFormBreakdown(publishedNonArtificialJobs) {
  const totalAll = publishedNonArtificialJobs.length;
  const primaryTotals = Object.fromEntries(PRIMARY_FORMS.map((pf) => [pf, 0]));
  const primaryPetTotals = Object.fromEntries(PRIMARY_FORMS.map((pf) => [pf, 0]));
  const subTotals = Object.fromEntries(Object.keys(SUB_FORM_LABEL_MAP).map((sf) => [sf, 0]));
  const subPetTotals = Object.fromEntries(Object.keys(SUB_FORM_LABEL_MAP).map((sf) => [sf, 0]));

  for (const job of publishedNonArtificialJobs) {
    const tax = resolveJobTaxonomy(job);
    const isPet = resolveMaterialType(job) === 'fresh' && job.bouquet?.petSafe === true;
    primaryTotals[tax.primaryForm] = (primaryTotals[tax.primaryForm] || 0) + 1;
    if (isPet) primaryPetTotals[tax.primaryForm] = (primaryPetTotals[tax.primaryForm] || 0) + 1;
    if (tax.subForm) {
      subTotals[tax.subForm] = (subTotals[tax.subForm] || 0) + 1;
      if (isPet) subPetTotals[tax.subForm] = (subPetTotals[tax.subForm] || 0) + 1;
    }
  }

  const byPrimary = {};
  const groups = [];
  for (const primaryForm of PRIMARY_FORMS) {
    const total = primaryTotals[primaryForm] || 0;
    const petSafe = primaryPetTotals[primaryForm] || 0;
    const rawTabs = (SUB_FORM_TABS_BY_PRIMARY[primaryForm] || []).filter((tab) => tab.id !== 'all');
    const items = rawTabs.map((tab) => {
      const count = subTotals[tab.id] || 0;
      return {
        id: tab.id,
        label: tab.label,
        fullLabel: tab.fullLabel,
        count,
        petSafe: subPetTotals[tab.id] || 0,
        sharePct: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
        totalSharePct: totalAll > 0 ? Number(((count / totalAll) * 100).toFixed(1)) : 0,
        severity: resolveSubFormSeverity(count),
        miniprogramVisible: count >= SUB_FORM_MIN_BUCKET_COUNT,
        filterQuery: {
          status: 'published',
          materialType: 'non-artificial',
          primaryForm,
          subForm: tab.id,
        },
      };
    });
    const hasSubForms = items.length > 0;
    const subTabsActive = items.filter((item) => item.count >= SUB_FORM_MIN_BUCKET_COUNT).length >= 2;
    const group = {
      primaryForm,
      label: PRIMARY_FORM_SHORT_LABEL[primaryForm] || primaryForm,
      fullLabel: PRIMARY_FORM_FULL_LABEL[primaryForm] || primaryForm,
      total,
      petSafe,
      sharePct: totalAll > 0 ? Number(((total / totalAll) * 100).toFixed(1)) : 0,
      severity: resolveSubFormSeverity(total),
      hasSubForms,
      subTabsActive,
      items,
      filterQuery: {
        status: 'published',
        materialType: 'non-artificial',
        primaryForm,
      },
    };
    byPrimary[primaryForm] = group;
    groups.push(group);
  }

  return {
    minVisibleBucket: SUB_FORM_MIN_BUCKET_COUNT,
    total: totalAll,
    byPrimary,
    groups,
  };
}

function computeTopGaps(gapMatrix, subFormBreakdown, topicCoverage) {
  const gaps = [];
  const all = gapMatrix.allNonArtificial;
  const pet = gapMatrix.petSafeOnly;

  // 0) 二级细分缺口（例如开业花篮 < 4 标 critical、蛋糕花 < 10 标 low/high）
  for (const group of subFormBreakdown?.groups || []) {
    for (const item of group.items || []) {
      if (item.severity === 'critical') {
        gaps.push({
          id: `subform-${group.primaryForm}-${item.id}`,
          severity: 'critical',
          priority: 1,
          title: `${group.label} · ${item.label}严重紧缺`,
          reason: `「${group.label} · ${item.label}」当前仅 ${item.count} 束（低于小程序点亮阈值 ${SUB_FORM_MIN_BUCKET_COUNT} 束），补齐满 ${SUB_FORM_MIN_BUCKET_COUNT} 束即可自动激活二级栏。`,
          count: item.count,
          filterQuery: item.filterQuery,
        });
      } else if (item.severity === 'low') {
        gaps.push({
          id: `subform-${group.primaryForm}-${item.id}`,
          severity: 'high',
          priority: 3,
          title: `${group.label} · ${item.label}偏少`,
          reason: `「${group.label} · ${item.label}」当前共 ${item.count} 束（低于 10 束健康线），建议持续补齐款式。`,
          count: item.count,
          filterQuery: item.filterQuery,
        });
      }
    }
  }

  // 1) 养宠友好 6 大色系缺口
  for (const color of COLOR_FAMILIES) {
    const count = pet.byColor[color] || 0;
    const colorLabel = COLOR_FAMILY_LABELS[color] || color;
    if (count === 0) {
      gaps.push({
        id: `pet-color-${color}`,
        severity: 'critical',
        priority: 1,
        title: `养宠友好 · ${colorLabel}空白`,
        reason: `当前已发布养宠友好池（${pet.total} 束）中「${colorLabel}」为 0 束，建议优先补齐纯猫狗友好绿植/同色主花款。`,
        count,
        filterQuery: { status: 'published', materialType: 'non-artificial', petBucket: 'safe', colorFamily: color },
      });
    } else if (count <= 5) {
      gaps.push({
        id: `pet-color-${color}`,
        severity: count <= 2 ? 'critical' : 'high',
        priority: 2,
        title: `养宠友好 · ${colorLabel}紧缺`,
        reason: `养宠友好池中「${colorLabel}」仅 ${count} 束，色系覆盖偏薄，建议定向补货。`,
        count,
        filterQuery: { status: 'published', materialType: 'non-artificial', petBucket: 'safe', colorFamily: color },
      });
    }
  }

  // 2) 养宠友好 5 大一级物理容器缺口
  for (const primaryForm of PRIMARY_FORMS) {
    const count = pet.byForm[primaryForm] || 0;
    const formLabel = PRIMARY_FORM_SHORT_LABEL[primaryForm] || primaryForm;
    if (count <= 4) {
      gaps.push({
        id: `pet-form-${primaryForm}`,
        severity: count <= 2 ? 'critical' : 'high',
        priority: 2,
        title: `养宠友好 · ${formLabel}极少`,
        reason: `养宠友好池中「${formLabel}」仅 ${count} 束，形态供给明显不足，影响养宠专区分栏完整度。`,
        count,
        filterQuery: { status: 'published', materialType: 'non-artificial', petBucket: 'safe', primaryForm },
      });
    } else if (count <= 8) {
      gaps.push({
        id: `pet-form-${primaryForm}`,
        severity: 'medium',
        priority: 5,
        title: `养宠友好 · ${formLabel}偏薄`,
        reason: `养宠友好池中「${formLabel}」共 ${count} 束，建议持续补充至 10 束以上。`,
        count,
        filterQuery: { status: 'published', materialType: 'non-artificial', petBucket: 'safe', primaryForm },
      });
    }
  }

  // 3) 全库非仿真 5×6 物理形态×色系零值或极薄格子
  for (const primaryForm of PRIMARY_FORMS) {
    const formLabel = PRIMARY_FORM_SHORT_LABEL[primaryForm] || primaryForm;
    for (const color of COLOR_FAMILIES) {
      const count = all.cells[primaryForm]?.[color] || 0;
      const colorLabel = COLOR_FAMILY_LABELS[color] || color;
      if (count === 0) {
        gaps.push({
          id: `cell-${primaryForm}-${color}`,
          severity: 'critical',
          priority: 2,
          title: `${formLabel} × ${colorLabel}空白`,
          reason: `全库已发布非仿真花束中「${formLabel} × ${colorLabel}」当前 0 束，存在货架空洞。`,
          count,
          filterQuery: { status: 'published', materialType: 'non-artificial', primaryForm, colorFamily: color },
        });
      } else if (count <= 2 && all.total >= 100) {
        gaps.push({
          id: `cell-${primaryForm}-${color}`,
          severity: count === 1 ? 'high' : 'medium',
          priority: 4,
          title: `${formLabel} × ${colorLabel}稀缺`,
          reason: `「${formLabel} × ${colorLabel}」仅 ${count} 束，场景组合筛选容易见底。`,
          count,
          filterQuery: { status: 'published', materialType: 'non-artificial', primaryForm, colorFamily: color },
        });
      }
    }
  }

  // 4) 全库非仿真 5 大一级物理形态低占比缺口
  if (all.total >= 100) {
    for (const primaryForm of PRIMARY_FORMS) {
      const count = all.byForm[primaryForm] || 0;
      const sharePct = Number(((count / all.total) * 100).toFixed(1));
      if (sharePct < 4.0) {
        const formLabel = PRIMARY_FORM_SHORT_LABEL[primaryForm] || primaryForm;
        gaps.push({
          id: `all-form-${primaryForm}`,
          severity: 'high',
          priority: 3,
          title: `${formLabel}整体库存偏低`,
          reason: `全库仅 ${count} 束（占比 ${sharePct}%），低于 4% 形态均衡线，建议优先拓源。`,
          count,
          filterQuery: { status: 'published', materialType: 'non-artificial', primaryForm },
        });
      }
    }

    // 5) 全库非仿真 6 大色系低占比缺口
    for (const color of COLOR_FAMILIES) {
      const count = all.byColor[color] || 0;
      const sharePct = Number(((count / all.total) * 100).toFixed(1));
      if (sharePct < 5.0) {
        const colorLabel = COLOR_FAMILY_LABELS[color] || color;
        gaps.push({
          id: `all-color-${color}`,
          severity: 'high',
          priority: 3,
          title: `${colorLabel}全库占比偏低`,
          reason: `全库仅 ${count} 束（占比 ${sharePct}%），低于 5% 色系均衡线。`,
          count,
          filterQuery: { status: 'published', materialType: 'non-artificial', colorFamily: color },
        });
      }
    }
  }

  // 6) 五大专题低覆盖预警
  for (const topic of topicCoverage) {
    if (all.total >= 50 && topic.sharePct < 10.0) {
      gaps.push({
        id: `topic-${topic.key}`,
        severity: 'high',
        priority: 3,
        title: `专题「${topic.label}」覆盖率偏低`,
        reason: `当前仅 ${topic.count} 束（占比 ${topic.sharePct}%），建议持续扩充该专题精品货源。`,
        count: topic.count,
        filterQuery: topic.filterQuery,
      });
    }
  }

  const severityOrder = { critical: 0, high: 1, medium: 2 };
  gaps.sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] ||
      a.priority - b.priority ||
      a.count - b.count ||
      a.id.localeCompare(b.id),
  );
  return gaps.slice(0, 12).map(({ priority, ...rest }) => rest);
}

const editorialCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export function editorialToday() {
  return editorialCalendar.format(new Date());
}

export function jobEditorial(job, today) {
  const bouquet = job.bouquet;
  const editorialStatus = resolveMaterialType(job) === 'artificial' ? 'none' : resolveEditorialStatus(bouquet, today);
  const tagged = editorialStatus !== 'none';
  return {
    editorialStatus,
    editorialBoost: tagged ? bouquet.editorialBoost : 0,
    editorialStartDate: tagged ? bouquet.editorialStartDate || '' : '',
    editorialEndDate: tagged ? bouquet.editorialEndDate || '' : '',
  };
}

/** 构建总览与选源缺口指挥 API 响应（GET /api/dashboard） */
export function buildDashboardData({ jobs = [], speciesList = [] }) {
  const safeJobs = Array.isArray(jobs) ? jobs.filter(Boolean) : [];
  const safeSpecies = Array.isArray(speciesList) ? speciesList.filter(Boolean) : [];
  const speciesMap = new Map(safeSpecies.map((sp) => [sp.id, sp]));
  const seasonPeakIndex = buildSeasonPeakIndex(speciesMap);

  let publishedNonArtificial = 0;
  let pendingNonArtificial = 0;
  let isolatedArtificialPending = 0;
  let qaPassCount = 0;
  let qaWarnCount = 0;
  let qaFailCount = 0;
  let qaStaleCount = 0;
  let petDigestMismatchCount = 0;
  let missingShopCount = 0;

  const publishedNonArtificialJobs = [];
  const petSafePublishedJobs = [];
  const shopMap = new Map();
  const today = editorialToday();
  const editorialSummary = {
    totalTagged: 0, activeCount: 0, scheduledCount: 0, expiredCount: 0, boost1Count: 0, boost2Count: 0,
  };

  for (const job of safeJobs) {
    const published = isPublishedJob(job);
    const mat = resolveMaterialType(job);
    const { editorialStatus, editorialBoost } = jobEditorial(job, today);
    if (editorialStatus !== 'none') {
      editorialSummary.totalTagged++;
      editorialSummary[editorialStatus + 'Count']++;
      editorialSummary['boost' + editorialBoost + 'Count']++;
    }
    if (published) {
      if (mat !== 'artificial') {
        publishedNonArtificial += 1;
        publishedNonArtificialJobs.push(job);
        if (mat === 'fresh' && job.bouquet?.petSafe === true) {
          petSafePublishedJobs.push(job);
        }
      }
    } else if (mat === 'artificial') {
      isolatedArtificialPending += 1;
    } else {
      pendingNonArtificial += 1;
    }

    const health = getJobQaHealth(job);
    if (health === 'pass') qaPassCount += 1;
    else if (health === 'warn') qaWarnCount += 1;
    else if (health === 'fail') qaFailCount += 1;
    else qaStaleCount += 1;

    if (isJobPetDigestMismatch(job)) petDigestMismatchCount += 1;

    const shop = jobShopId(job);
    if (!shop) {
      missingShopCount += 1;
    } else {
      let entry = shopMap.get(shop);
      if (!entry) {
        entry = {
          shop,
          total: 0,
          published: 0,
          pendingArtificial: 0,
          fresh: 0,
          driedPreserved: 0,
          artificial: 0,
          petSafe: 0,
          sharePct: 0,
          forms: Object.fromEntries(BOUQUET_FORMS.map((f) => [f, 0])),
          primaryForms: Object.fromEntries(PRIMARY_FORMS.map((f) => [f, 0])),
        };
        shopMap.set(shop, entry);
      }
      entry.total += 1;
      if (published) entry.published += 1;
      else if (mat === 'artificial') entry.pendingArtificial += 1;
      if (mat === 'fresh') entry.fresh += 1;
      else if (mat === 'dried-preserved') entry.driedPreserved += 1;
      else if (mat === 'artificial') entry.artificial += 1;
      if (mat === 'fresh' && job.bouquet?.petSafe === true) entry.petSafe += 1;
      const form = bouquetFormOf(job.bouquet || {}) || 'creative-bouquet';
      entry.forms[form] = (entry.forms[form] || 0) + 1;
      const { primaryForm } = resolveJobTaxonomy(job);
      entry.primaryForms[primaryForm] = (entry.primaryForms[primaryForm] || 0) + 1;
    }
  }

  let publishedSpecies = 0;
  let pendingSpecies = 0;
  for (const sp of safeSpecies) {
    if (isPublishedSpecies(sp)) publishedSpecies += 1;
    else pendingSpecies += 1;
  }

  const totalJobs = safeJobs.length;
  const shopMatrix = [...shopMap.values()]
    .map((entry) => ({
      ...entry,
      sharePct: totalJobs > 0 ? Number(((entry.total / totalJobs) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.total - a.total || a.shop.localeCompare(b.shop));

  const gapMatrix = {
    allNonArtificial: buildPrimaryHeatmapMatrix(publishedNonArtificialJobs, speciesMap),
    petSafeOnly: buildPrimaryHeatmapMatrix(petSafePublishedJobs, speciesMap),
  };

  const legacyFormMatrix = {
    allNonArtificial: buildLegacyHeatmapMatrix(publishedNonArtificialJobs, speciesMap),
    petSafeOnly: buildLegacyHeatmapMatrix(petSafePublishedJobs, speciesMap),
  };

  const subFormBreakdown = buildSubFormBreakdown(publishedNonArtificialJobs);

  const seasonBreakdown = { spring: 0, summer: 0, autumn: 0, winter: 0 };
  const topicCounts = Object.fromEntries(TOPIC_KEYS.map((k) => [k, 0]));
  const topicForms = Object.fromEntries(['daily', 'pet'].map(key =>
    [key, Object.fromEntries(PRIMARY_FORMS.map(form => [form, 0]))]));
  for (const job of publishedNonArtificialJobs) {
    for (const key of TOPIC_KEYS) {
      if (matchesJobTopic(job, key, speciesMap, seasonPeakIndex)) {
        topicCounts[key] += 1;
        if (topicForms[key]) topicForms[key][resolveJobTaxonomy(job).primaryForm] += 1;
      }
    }
    const mainIds = extractJobMainSpeciesIds(job);
    for (const season of SEASON_ORDER) {
      if (mainIds.some((id) => seasonPeakIndex[season].has(id))) {
        seasonBreakdown[season] += 1;
      }
    }
  }

  const denom = publishedNonArtificialJobs.length;
  const topicCoverage = TOPIC_KEYS.map((key) => {
    const count = topicCounts[key] || 0;
    const item = {
      key,
      label: TOPIC_LABELS[key],
      count,
      sharePct: denom > 0 ? Number(((count / denom) * 100).toFixed(1)) : 0,
      filterQuery: {
        status: 'published',
        materialType: 'non-artificial',
        topic: key,
      },
    };
    if (key === 'season') item.bySeason = seasonBreakdown;
    if (topicForms[key]) item.byPrimaryForm = topicForms[key];
    return item;
  });

  const topGaps = computeTopGaps(gapMatrix, subFormBreakdown, topicCoverage);
  const petDbList = Array.isArray(PET_SAFETY_DB)
    ? PET_SAFETY_DB
    : PET_SAFETY_DB?.species || PET_SAFETY_DB?.items || [];

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    editorialSummary,
    releaseReadiness: {
      totalJobs,
      publishedNonArtificial,
      pendingNonArtificial,
      isolatedArtificialPending,
      totalSpecies: safeSpecies.length,
      publishedSpecies,
      pendingSpecies,
      qaPassCount,
      qaWarnCount,
      qaFailCount,
      qaStaleCount,
      petDigestMismatchCount,
      currentPetDbDigest: PET_DB_DIGEST,
      petDbRecordCount: petDbList.length,
      missingShopCount,
    },
    shopMatrix,
    gapMatrix,
    legacyFormMatrix,
    subFormBreakdown,
    topGaps,
    topicCoverage,
  };
}
