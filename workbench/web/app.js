/**
 * Flora Studio 本地审核工作台 · 应用逻辑（纯原生 ES Module）
 *
 * 三工作台指挥结构：
 * - 总览：发版前兆指示灯、5 物理形态 × 6 色系缺口热力表、二级细分库存条、Top 补货雷达、花店占比矩阵与 5 大专题覆盖
 * - 花束：精简队列 + 中栏统一全库多维筛选 + 键盘极速审图流 + 机器预审 + 配方精修 + 实时预览
 * - 花材：全量单花标本与养宠毒理母库（轻量摘要分页）+ 单花预审 + 花鉴百科精修 + 关联花束反查
 *
 * 零外部依赖、零 CDN；所有服务端错误来自本地 /api/* 契约。
 */

import {
  escapeHtml,
  escapeAttr,
  formatBytes,
  buildPreviewModel,
  renderPhoneHTML,
  syncPhoneLive as syncPhoneLiveDom,
  FORM_LABELS,
  LEGACY_FORM_LABELS,
  PRIMARY_FORMS,
  PRIMARY_FORM_LABELS,
  SUB_FORM_OPTIONS_BY_PRIMARY,
  SUB_FORM_LABELS,
  resolvePreviewTaxonomy,
  normalizeFormValue,
  formDisplayLabel,
  ROLE_ORDER,
  ROLE_LABELS,
} from './preview.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
let dragOverlayDepth = 0;

const MAX_BOUQUET_IMAGES = 12;
const MAX_SPECIES_IMAGES = 3;
const AUTOSAVE_DEBOUNCE_MS = 650;

const STAGE_TABS_BOUQUET = [
  ['cover', '成品与参考对照'],
];
const STAGE_TABS_SPECIES = [
  ['specimen', '单花标本'],
  ['compare', '对比原图'],
];
const PREVIEW_TAB_DEFS = [
  ['scan', '挑花'],
  ['detail', '详情'],
  ['card', '花束卡'],
  ['species', '单花'],
];

const PUBLISHED_STATUSES = Object.freeze(['published', 'exported', 'approved']);

const BOUQUET_GALLERY_FILTERS = Object.freeze([
  ['all', '全部'],
  ...PRIMARY_FORMS.map((key) => [key, PRIMARY_FORM_LABELS[key]]),
  ['dailyLight', '日常轻束'],
  ['petSafe', '养宠友好'],
]);

const SPECIES_SUBGROUP_LABELS = Object.freeze({
  rose: '玫瑰',
  main: '主花',
  filler: '配花',
  'foliage-branch': '叶枝果材',
});

const SPECIES_GALLERY_FILTERS = Object.freeze([
  ['all', '全部'],
  ['rose', '玫瑰'],
  ['main', '主花'],
  ['filler', '配花'],
  ['foliage-branch', '叶枝果材'],
  ['petSafe', '养宠友好'],
  ['petDanger', '对猫剧毒'],
  ['petWarn', '有毒慎用'],
  ['miniprogram', '小程序已同步'],
]);

const COLOR_FAMILIES = Object.freeze(['pink', 'cream', 'peach', 'crimson', 'cool', 'green']);
const COLOR_FAMILY_LABELS = Object.freeze({
  pink: '柔粉主花',
  cream: '奶白香槟',
  peach: '蜜桃暖阳',
  crimson: '浓郁酒红',
  cool: '清冷蓝紫',
  green: '森系绿意',
});

const UNIFIED_MATERIAL_OPTIONS = Object.freeze([
  ['', '全部材质'],
  ['non-artificial', '排除仿真'],
  ['fresh', '鲜切花'],
  ['dried-preserved', '干花·永生'],
  ['artificial', '仿真工艺'],
]);

const TOPIC_FILTER_OPTIONS = Object.freeze([
  ['', '全部专题'],
  ['daily', '日常见面'],
  ['festival', '节日限定'],
  ['season', '当季花信'],
  ['cool', '冷感酷黑'],
  ['pet', '养宠友好'],
]);

const COLOR_FILTER_OPTIONS = Object.freeze([
  ['', '全部色系'],
  ...COLOR_FAMILIES.map((key) => [key, COLOR_FAMILY_LABELS[key]]),
]);

const PET_BUCKET_OPTIONS = Object.freeze([
  ['', '全部养宠'],
  ['safe', '养宠友好'],
  ['warn', '有毒慎用'],
  ['danger', '对猫剧毒'],
  ['dried-preserved', '干花·永生'],
  ['artificial', '仿真隔离'],
]);

const QA_HEALTH_OPTIONS = Object.freeze([
  ['', '全部预审'],
  ['pass', '预审通过'],
  ['warn', '有提醒'],
  ['fail', '红灯拦截'],
  ['stale', '缓存过期'],
]);

const SEASON_LABELS = Object.freeze({
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
});

const SPECIES_PAGE_LIMIT = 48;

const QA_PILL_ORDER = [
  'media.cover',
  'plushie.placement',
  'pet-safety.aspca',
  'catalog.references',
  'schema.newSpecies',
  'newSpecies.review',
  'media.specimen',
  'schema.bouquet',
  'compliance.content',
  'media.audit',
  'curation.cluster',
];

const QA_PILL_BASE = Object.freeze({
  'media.cover': '影棚白底',
  'plushie.placement': '玩偶位置',
  'curation.cluster': '相似花束',
  'media.specimen': '单花标本',
  'schema.bouquet': '花束 Schema',
  'schema.newSpecies': '新花建档',
  'newSpecies.review': '新花审定',
  'catalog.references': '花鉴词表对齐',
  'pet-safety.aspca': 'ASPCA 养宠安全',
  'compliance.content': '内容合规',
  'media.audit': '媒体体检',
  'schema.species': '花鉴字段完整',
});

const CURATION_FIELD_KEYS = Object.freeze([
  'materialType',
  'plushiePlacement',
  'wrappingPalette',
  'wrappingStyle',
  'shelfTier',
]);

const MATERIAL_TYPE_OPTIONS = Object.freeze([
  ['fresh', '鲜切花 (fresh)'],
  ['dried-preserved', '干花·永生 (dried-preserved)'],
  ['artificial', '仿真工艺 (artificial)'],
]);

const QUEUE_MATERIAL_FILTERS = Object.freeze([
  ['', '全部材质'],
  ['fresh', '鲜切花'],
  ['dried-preserved', '干花·永生'],
  ['artificial', '仿真工艺'],
]);

const PLUSHIE_PLACEMENT_OPTIONS = Object.freeze([
  ['', '未标记'],
  ['none', '无玩偶 (none)'],
  ['embedded', '内嵌玩偶 · 保留 (embedded)'],
  ['detached', '外置玩偶 · 须重拍 (detached)'],
]);

const WRAPPING_PALETTE_OPTIONS = Object.freeze([
  ['', '未标记'],
  ['cream-white', '奶白米杏 (cream-white)'],
  ['blush-pink', '柔粉浅樱 (blush-pink)'],
  ['dark-black', '曜黑深灰 (dark-black)'],
  ['crimson-red', '正红酒红 (crimson-red)'],
  ['kraft-oat', '牛皮燕麦 (kraft-oat)'],
  ['pastel-blue', '雾蓝晴空 (pastel-blue)'],
  ['lavender', '浅紫香芋 (lavender)'],
  ['mint-sage', '薄荷鼠尾草 (mint-sage)'],
  ['clear-acrylic', '透明亚克力 (clear-acrylic)'],
  ['natural-rattan', '自然藤编 (natural-rattan)'],
  ['bare-stem', '无纸裸枝 (bare-stem)'],
]);

const WRAPPING_STYLE_OPTIONS = Object.freeze([
  ['', '未标记'],
  ['korean-matte', '韩式雾面纸 (korean-matte)'],
  ['organza-lace', '欧根纱蕾丝 (organza-lace)'],
  ['faux-fur', '毛绒冬日风 (faux-fur)'],
  ['french-minimal', '法式极简纸 (french-minimal)'],
  ['rattan-basket', '手提藤编篮 (rattan-basket)'],
  ['acrylic-case', '透明礼盒箱 (acrylic-case)'],
  ['hatbox-bucket', '圆筒抱抱桶 (hatbox-bucket)'],
  ['ceramic-vase', '陶瓷花瓶 (ceramic-vase)'],
  ['christmas-knit', '圣诞针织风 (christmas-knit)'],
  ['blindbox-wing', '盲盒翼展风 (blindbox-wing)'],
]);

const SHELF_TIER_OPTIONS = Object.freeze([
  ['', '未分级'],
  ['primary', '主推代表款 (primary)'],
  ['variant', '同簇变体款 (variant)'],
  ['archive', '归档备用 (archive)'],
]);

const EDITORIAL_BOOST_OPTIONS = Object.freeze([
  [0, '常规（0）'],
  [1, '主推加权（+1）'],
  [2, '首页强推（+2）'],
]);

const EDITORIAL_FILTER_OPTIONS = Object.freeze([
  ['', '全部主推'],
  ['any', '已标主推'],
  ['active', '生效中'],
  ['scheduled', '排期待生效'],
  ['expired', '已过期'],
  ['1', '+1 主推'],
  ['2', '+2 强推'],
]);

const QA_PILL_BASE_SPECIES = Object.freeze({
  'schema.species': '花鉴字段完整',
  'media.specimen': '白底纯净度',
  'pet-safety.aspca': 'ASPCA 养宠安全',
  'compliance.content': '内容合规',
});

const BOUQUET_JOB_STEPS = [
  {
    title: '上传成品图与参考素材',
    pending: '待上传正面成品图',
    active: (p) => `正在上传素材 ${Number(p?.uploadPercent) || 0}%`,
    done: (nj) => `已上传 1 张成品图${nj.images.length ? ` + ${nj.images.length} 张原帖参考图` : ''}`,
  },
  {
    title: '无白边标准输出',
    pending: '等待上传完成',
    active: '正在按标准画幅无白边输出 1200×1200 主图与 600×600 缩略图…',
    done: '已生成零白边 1200×1200 主图与 600×600 缩略图',
  },
  {
    title: '识花建档与配方映射',
    pending: '等待标准化完成',
    active: '正在补全中文花束信息与花材母库映射…',
    done: '已完成花束信息与花材叶材配方整理',
  },
  {
    title: '机器预审',
    pending: '等待建档完成',
    active: '正在执行机器预审（画质 / Schema / ASPCA / 内容合规）…',
    done: '机器预审完成',
  },
];

const SPECIES_JOB_STEPS = [
  {
    title: '上传单花成品图',
    pending: '待上传 960×960 纯白底单花图',
    active: (p) => `正在上传素材 ${Number(p?.uploadPercent) || 0}%`,
    done: (nj) => `已上传 1 张单花成品图${nj.images.length ? ` + ${nj.images.length} 张原图` : ''}`,
  },
  {
    title: '标准化单花标本',
    pending: '等待上传完成',
    active: '正在无白边标准化为 960×960 纯白底标本图…',
    done: '已生成 960×960 纯白底标准标本图',
  },
  {
    title: '花鉴词条与毒理建档',
    pending: '等待标准化完成',
    active: '正在整理花鉴百科字段与 ASPCA 猫狗毒理校验…',
    done: '已完成花鉴字段整理',
  },
  {
    title: '机器预审',
    pending: '等待建档完成',
    active: '正在执行单花预审（Schema / 白底 / ASPCA / 内容合规）…',
    done: '单花机器预审完成',
  },
];

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.4 11.4 12.8 4.8"/></svg>';

const UPLOAD_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V5"/><path d="M7.5 9.5 12 5l4.5 4.5"/><path d="M4.5 15.5v2.3c0 .7.5 1.2 1.2 1.2h12.6c.7 0 1.2-.5 1.2-1.2v-2.3"/></svg>';

const LEAF_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21V6"/><path d="M12 12c-3.2 0-5.4-1.9-5.8-5.2 3.4-.2 5.6 1.6 5.8 5.2Z"/><path d="M12 15.5c3 0 5.2-1.8 5.6-5-3.2-.2-5.4 1.6-5.6 5Z"/><circle cx="12" cy="4.4" r="1.6"/></svg>';

const SPECIES_CATEGORY_LABELS = Object.freeze({ 'cut-flower': '鲜切花', foliage: '绿枝' });
const CARE_DIFFICULTIES = Object.freeze(['省心好养', '日常照料', '需多留意']);
const SPECIES_EDIT_KEYS = Object.freeze([
  'category',
  'name',
  'latin',
  'season',
  'peakMonths',
  'vaseLife',
  'careDifficulty',
  'scent',
  'petSafe',
  'petLabel',
  'meaningShort',
  'story',
  'zodiac',
  'birthMonth',
  'giftFor',
  'buyingTips',
  'careSteps',
  'userPrompt',
]);

function createEmptyNewJob(mode) {
  return {
    mode: mode === 'species' ? 'species' : 'bouquet',
    cover: null,
    images: [],
    referenceName: '',
    latin: '',
    sourceNote: '',
    userPrompt: '',
    authorCaption: '',
    phase: 'form',
    submitting: false,
    error: '',
    notice: '',
    progress: null,
    timer: null,
  };
}

const QUEUE_STATUS_FILTERS = Object.freeze([
  ['', '全部待审'],
  ['ready_for_review', '预审通过'],
  ['needs_attention', '需修正'],
]);

const QUEUE_FORM_FILTERS = Object.freeze([
  ['', '全部形态'],
  ...Object.entries(FORM_LABELS),
]);

const QUEUE_PET_FILTERS = Object.freeze([
  ['', '全部养宠'],
  ['true', '养宠友好'],
  ['false', '需高处摆放'],
]);

const SUMMARY_PAGE_LIMIT = 48;
let pendingSearchTimer = null;

const state = {
  status: null,
  csrfToken: '',
  jobs: [],
  jobDetails: new Map(),
  jobsSummary: {
    rows: [],
    nextCursor: null,
    total: 0,
    version: '',
    counts: null,
    facets: null,
    loading: false,
  },
  dashboard: {
    data: null,
    loading: false,
    error: '',
    heatmapMode: 'all',
    batchQaBusy: false,
  },
  feedback: {
    configured: false,
    reachable: true,
    loaded: false,
    loading: false,
    saving: false,
    error: '',
    statusFilter: 'unread',
    categoryFilter: 'all',
    items: [],
    total: 0,
    hasMore: false,
    counts: { all: 0, unread: 0, read: 0, archived: 0 },
    unreadBadge: 0,
    selectedId: null,
    noteDrafts: {},
  },
  selectedJobs: new Map(),
  selectedJobMeta: new Map(),
  species: [],
  speciesSummaryCounts: null,
  speciesQueueLimit: SPECIES_PAGE_LIMIT,
  speciesGalleryLimit: SPECIES_PAGE_LIMIT,
  speciesModeVisited: false,
  shortcutHintOpen: false,
  clusters: null,
  clusterMap: new Map(),
  activeJobId: null,
  activeSpeciesId: null,
  mode: 'bouquet',
  modeTabs: { bouquet: 'pending', species: 'pending' },
  leftTab: 'pending',
  pendingView: 'grid',
  publishedView: 'grid',
  pendingGridScrollTop: 0,
  publishedGridScrollTop: 0,
  queueCuration: {
    shop: '',
    form: '',
    primaryForm: '',
    subForm: '',
    status: '',
    materialType: '',
    topic: '',
    colorFamily: '',
    petSafe: '',
    petBucket: '',
    qaHealth: '',
    editorialBoost: '',
    speciesId: '',
    speciesName: '',
    dailyLightOnly: false,
    multiClusterOnly: false,
    plushieOnly: false,
    clusterKey: '',
    query: '',
  },
  bouquetGallery: { filter: 'all', query: '', multiClusterOnly: false, plushieOnly: false, clusterKey: '' },
  speciesGallery: { filter: 'all', query: '' },
  speciesSearch: '',
  curationDetailsOpen: false,
  stageTab: 'cover',
  previewTab: 'detail',
  previewDetailTab: 'cover',
  previewSpeciesTab: 'story',
  previewSaved: true,
  qaExpanded: false,
  qaSpeciesExpanded: false,
  compareRefIndex: 0,
  compareSpeciesRefIndex: 0,
  assetVersions: new Map(),
  speciesAssetVersions: new Map(),
  editRevisions: new Map(),
  savedRevisions: new Map(),
  saveTimers: new Map(),
  saveChains: new Map(),
  speciesEditRevisions: new Map(),
  speciesSavedRevisions: new Map(),
  speciesSaveTimers: new Map(),
  speciesSaveChains: new Map(),
  saveState: { id: null, status: 'idle', at: null, message: '' },
  speciesSaveState: { id: null, status: 'idle', at: null, message: '' },
  busy: {},
  modal: null,
  newJob: createEmptyNewJob('bouquet'),
};

/* ───────────────────────── 通用工具 ───────────────────────── */

function activeJob() {
  return findJob(state.activeJobId);
}

function findJob(jobId) {
  if (!jobId) return null;
  if (state.jobDetails.has(jobId)) return state.jobDetails.get(jobId);
  return state.jobs.find((job) => job && job.id === jobId) || null;
}

function summaryRowToJobStub(row) {
  if (!row || !row.id) return null;
  const cached = state.jobDetails.get(row.id);
  if (cached) {
    return {
      ...cached,
      status: row.status,
      shop: row.shop || cached.shop || '',
      clusterKey: row.clusterKey || cached.clusterKey || '',
      clusterSize: Number(row.clusterSize) || cached.clusterSize || 1,
      coverUrl: row.coverUrl ?? cached.coverUrl ?? null,
      coverThumbUrl: row.coverThumbUrl ?? cached.coverThumbUrl ?? null,
      updatedAt: row.updatedAt || cached.updatedAt || '',
      revision: row.revision || row.updatedAt || cached.updatedAt || '',
      qaSummary: row.qaSummary ?? cached.qaSummary ?? null,
      qaStale: Boolean(row.qaStale),
      qaStaleReason: row.qaStaleReason || '',
      qaHealth: row.qaHealth || cached.qaHealth || '',
      petBucket: row.petBucket || cached.petBucket || '',
      toxicIngredients: Array.isArray(row.toxicIngredients) ? row.toxicIngredients : cached.toxicIngredients || [],
      colorFamily: row.colorFamily || cached.colorFamily || '',
      primaryForm: row.primaryForm || cached.primaryForm || '',
      subForm: row.subForm !== undefined ? row.subForm : cached.subForm ?? null,
      sizeTier: row.sizeTier !== undefined ? row.sizeTier : cached.sizeTier ?? null,
      autoSizeTier: row.autoSizeTier !== undefined ? row.autoSizeTier : cached.autoSizeTier ?? null,
      sizeTierOverride: row.sizeTierOverride !== undefined ? row.sizeTierOverride : cached.sizeTierOverride ?? null,
      displayFormLabel: row.displayFormLabel || cached.displayFormLabel || '',
      editorialStatus: row.editorialStatus ?? cached.editorialStatus ?? 'none',
      editorialBoost: Number(row.editorialBoost ?? cached.editorialBoost ?? 0) || 0,
      editorialStartDate: row.editorialStartDate ?? cached.editorialStartDate ?? '',
      editorialEndDate: row.editorialEndDate ?? cached.editorialEndDate ?? '',
      bouquet: cached.bouquet
        ? {
            ...cached.bouquet,
            ...(row.sizeTierOverride !== undefined ? { sizeTierOverride: row.sizeTierOverride } : {}),
            editorialBoost: Number(row.editorialBoost ?? cached.bouquet.editorialBoost ?? 0) || 0,
            editorialStartDate: row.editorialStartDate ?? cached.bouquet.editorialStartDate ?? '',
            editorialEndDate: row.editorialEndDate ?? cached.bouquet.editorialEndDate ?? '',
          }
        : cached.bouquet,
      canApprove: Boolean(row.canApprove),
    };
  }
  return {
    id: row.id,
    origin: row.origin || 'workbench',
    status: row.status,
    shop: row.shop || '',
    primaryForm: row.primaryForm || '',
    subForm: row.subForm ?? null,
    sizeTier: row.sizeTier ?? null,
    autoSizeTier: row.autoSizeTier ?? null,
    sizeTierOverride: row.sizeTierOverride ?? null,
    displayFormLabel: row.displayFormLabel || '',
    editorialStatus: row.editorialStatus || 'none',
    editorialBoost: Number(row.editorialBoost) || 0,
    editorialStartDate: row.editorialStartDate || '',
    editorialEndDate: row.editorialEndDate || '',
    draftId: row.draftId || '',
    updatedAt: row.updatedAt || '',
    publishedAt: row.publishedAt || null,
    revision: row.revision || row.updatedAt || '',
    materialType: row.materialType || 'fresh',
    plushiePlacement: row.plushiePlacement ?? null,
    wrappingPalette: row.wrappingPalette ?? null,
    wrappingStyle: row.wrappingStyle ?? null,
    shelfTier: row.shelfTier ?? null,
    clusterKey: row.clusterKey || '',
    clusterSize: Number(row.clusterSize) || 1,
    coverUrl: row.coverUrl || null,
    coverThumbUrl: row.coverThumbUrl || null,
    mediaUrls: { cover: row.coverUrl || null, coverThumb: row.coverThumbUrl || null, references: [], species: {}, catalog: {} },
    bouquet: {
      id: row.id,
      shortName: row.shortName || '',
      name: row.name || '',
      stemsSummary: row.stemsSummary || '',
      form: row.form || 'creative-bouquet',
      sizeTier: row.sizeTier ?? undefined,
      autoSizeTier: row.autoSizeTier ?? undefined,
      ...(row.sizeTierOverride ? { sizeTierOverride: row.sizeTierOverride } : {}),
      subForm: row.subForm ?? undefined,
      petSafe: row.petSafe === true,
      dailyLight: row.dailyLight === true,
      materialType: row.materialType || 'fresh',
      plushiePlacement: row.plushiePlacement ?? null,
      wrappingPalette: row.wrappingPalette ?? null,
      wrappingStyle: row.wrappingStyle ?? null,
      shelfTier: row.shelfTier ?? null,
      editorialBoost: Number(row.editorialBoost) || 0,
      editorialStartDate: row.editorialStartDate || '',
      editorialEndDate: row.editorialEndDate || '',
      clusterKey: row.clusterKey || '',
      stems: [],
    },
    sourceMeta: {
      shopId: row.shop || '',
      draftId: row.draftId || '',
      hasPlushie: Boolean(row.hasPlushie),
      plushiePlacement: row.plushiePlacement ?? null,
      materialType: row.materialType || 'fresh',
    },
    ingredients: [],
    newSpecies: [],
    latestExport: row.latestExportVersion > 0 ? { version: row.latestExportVersion } : null,
    exports: row.hasExport ? [{ version: row.latestExportVersion || 1 }] : [],
    lastRejection: row.hasRejection ? { reason: '已驳回退修' } : null,
    qa: row.qaSummary ? { summary: row.qaSummary, checks: [] } : null,
    qaSummary: row.qaSummary || null,
    qaStale: Boolean(row.qaStale),
    qaStaleReason: row.qaStaleReason || '',
    qaHealth: row.qaHealth || '',
    petBucket: row.petBucket || '',
    toxicIngredients: Array.isArray(row.toxicIngredients) ? row.toxicIngredients : [],
    colorFamily: row.colorFamily || '',
    canApprove: Boolean(row.canApprove),
    _isSummaryStub: true,
  };
}

function buildSummaryJobsUrl({ tab = state.leftTab, cursor = '', limit = SUMMARY_PAGE_LIMIT } = {}) {
  const params = new URLSearchParams();
  params.set('view', 'summary');
  params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  const q = state.queueCuration || {};
  const g = state.bouquetGallery || {};
  if (tab === 'published') {
    params.set('status', 'published');
  } else {
    params.set('status', q.status || 'pending');
  }
  const shop = q.shop || '';
  const form = q.form || (tab === 'published' && g.filter && !['all', 'dailyLight', 'petSafe'].includes(g.filter) && !PRIMARY_FORMS.includes(g.filter) ? g.filter : '');
  const primaryForm = q.primaryForm || (tab === 'published' && g.filter && PRIMARY_FORMS.includes(g.filter) ? g.filter : '');
  const subForm = q.subForm || '';
  const materialType = q.materialType || '';
  const topic = q.topic || '';
  const colorFamily = q.colorFamily || '';
  const petSafe = q.petSafe || (tab === 'published' && g.filter === 'petSafe' ? 'true' : '');
  const petBucket = q.petBucket || '';
  const qaHealth = q.qaHealth || '';
  const editorialBoost = q.editorialBoost || '';
  const speciesId = q.speciesId || '';
  const dailyLightOnly = Boolean(q.dailyLightOnly || (tab === 'published' && g.filter === 'dailyLight'));
  const clusterKey = q.clusterKey || (tab === 'published' ? g.clusterKey || '' : '');
  const multiClusterOnly = Boolean(q.multiClusterOnly || (tab === 'published' && g.multiClusterOnly));
  const plushieOnly = Boolean(q.plushieOnly || (tab === 'published' && g.plushieOnly));
  const queryText = String(q.query || (tab === 'published' ? g.query || '' : '')).trim();
  if (shop) params.set('shop', shop);
  if (form) params.set('form', form);
  if (primaryForm) params.set('primaryForm', primaryForm);
  if (subForm) params.set('subForm', subForm);
  if (materialType) params.set('materialType', materialType);
  if (topic) params.set('topic', topic);
  if (colorFamily) params.set('colorFamily', colorFamily);
  if (petSafe) params.set('petSafe', petSafe);
  if (petBucket) params.set('petBucket', petBucket);
  if (qaHealth) params.set('qaHealth', qaHealth);
  if (editorialBoost) params.set('editorialBoost', editorialBoost);
  if (speciesId) params.set('speciesId', speciesId);
  if (dailyLightOnly) params.set('dailyLight', 'true');
  if (clusterKey) params.set('clusterKey', clusterKey);
  if (multiClusterOnly) params.set('multiClusterOnly', 'true');
  if (plushieOnly) params.set('plushie', 'any');
  if (queryText) params.set('q', queryText);
  return `/api/jobs?${params.toString()}`;
}

let summaryRequest = 0;

async function loadJobsSummary({ append = false, autoSelectFirst = false, tab = state.leftTab } = {}) {
  if (state.jobsSummary.loading && append) return null;
  const cursor = append ? state.jobsSummary.nextCursor || '' : '';
  if (append && !cursor) return null;
  const request = ++summaryRequest;
  state.jobsSummary.loading = true;
  try {
    const response = await apiGet(buildSummaryJobsUrl({ tab, cursor, limit: SUMMARY_PAGE_LIMIT }));
    if (request !== summaryRequest) return null;
    const incomingRows = Array.isArray(response?.rows) ? response.rows : [];
    let mergedRows;
    if (append) {
      const seen = new Set(state.jobsSummary.rows.map((r) => r.id));
      mergedRows = [...state.jobsSummary.rows];
      for (const row of incomingRows) {
        if (row && row.id && !seen.has(row.id)) {
          mergedRows.push(row);
          seen.add(row.id);
        }
      }
    } else {
      mergedRows = incomingRows;
    }
    state.jobsSummary = {
      rows: mergedRows,
      nextCursor: response?.nextCursor || null,
      total: Number(response?.total ?? mergedRows.length),
      version: response?.version || '',
      counts: response?.counts || state.jobsSummary.counts,
      facets: response?.facets || state.jobsSummary.facets || null,
      loading: false,
    };
    for (const row of incomingRows) {
      const cached = state.jobDetails.get(row.id);
      if (cached && cached.updatedAt !== row.updatedAt && revisionOf(row.id) === savedRevisionOf(row.id)) state.jobDetails.delete(row.id);
    }
    const stubs = mergedRows.map(summaryRowToJobStub).filter(Boolean);
    for (const stub of stubs) ensureVersions(stub);
    state.jobs = stubs;
    // 切换离开待审标签时清空勾选；待审内翻页/筛选时保留跨页人工勾选集合，仅移除明确已发布离队项（绝不自动新增勾选）
    if (tab !== 'pending') {
      state.selectedJobs.clear();
      if (state.selectedJobMeta) state.selectedJobMeta.clear();
    } else {
      for (const stub of stubs) {
        if (stub && !isPendingJob(stub)) {
          state.selectedJobs.delete(stub.id);
          if (state.selectedJobMeta) state.selectedJobMeta.delete(stub.id);
        }
      }
    }
    if (autoSelectFirst && tab === 'pending') {
      const preferred = stubs.find((j) => j.id === state.activeJobId)
        || stubs.find((j) => j.id === 'lychee-spiraea')
        || stubs[0]
        || null;
      state.activeJobId = preferred ? preferred.id : null;
      if (state.activeJobId) await ensureJobDetail(state.activeJobId);
    }
    return response;
  } catch (error) {
    if (request !== summaryRequest) return null;
    if (append && error.status === 409 && error.data?.code === 'STALE_CURSOR') {
      return loadJobsSummary({ tab, autoSelectFirst });
    }
    throw error;
  } finally {
    if (request === summaryRequest) state.jobsSummary.loading = false;
  }
}

async function ensureJobDetail(jobId, { force = false } = {}) {
  if (!jobId) return null;
  const cached = state.jobDetails.get(jobId);
  if (cached && !cached._isSummaryStub && !force) return cached;
  try {
    const response = await apiGet(`/api/jobs/${encodeURIComponent(jobId)}`);
    const full = response?.job && response.job.id ? { ...response, ...response.job } : response;
    if (!full || !full.id) return null;
    delete full._isSummaryStub;
    state.jobDetails.set(full.id, full);
    const idx = state.jobs.findIndex((j) => j && j.id === full.id);
    if (idx >= 0) state.jobs[idx] = full;
    ensureVersions(full);
    if (state.mode === 'bouquet' && state.activeJobId === full.id && !isGalleryView()) {
      renderCenter();
      renderRight();
    }
    return full;
  } catch {
    return null;
  }
}

function activeSpecies() {
  return state.species.find((sp) => sp && sp.id === state.activeSpeciesId) || null;
}

function findSpecies(speciesId) {
  return state.species.find((sp) => sp && sp.id === speciesId) || null;
}

function isPublishedStatus(status) {
  return PUBLISHED_STATUSES.includes(status);
}

function isPublishedJob(job) {
  return Boolean(job && isPublishedStatus(job.status));
}

function isPendingJob(job) {
  return Boolean(job && !isPublishedStatus(job.status));
}

function isPublishedSpecies(sp) {
  return Boolean(sp && isPublishedStatus(sp.status));
}

function isPendingSpecies(sp) {
  return Boolean(sp && !isPublishedStatus(sp.status));
}

function pendingJobs() {
  return state.jobs.filter(isPendingJob);
}

function publishedJobs() {
  return state.jobs.filter(isPublishedJob);
}

function pendingSpeciesList() {
  return state.species.filter(isPendingSpecies);
}

function publishedSpeciesList() {
  return state.species.filter(isPublishedSpecies);
}

function publishedVersionOf(record) {
  if (!record) return 0;
  const latest = Number(record.latestExport?.version);
  if (Number.isFinite(latest) && latest > 0) return latest;
  const exportsList = Array.isArray(record.exports) ? record.exports : [];
  for (let i = exportsList.length - 1; i >= 0; i -= 1) {
    const version = Number(exportsList[i]?.version);
    if (Number.isFinite(version) && version > 0) return version;
  }
  return 0;
}

function hasExportRecord(record) {
  if (!record) return false;
  if (record.latestExport && Number(record.latestExport.version) > 0) return true;
  const exportsList = Array.isArray(record.exports) ? record.exports : [];
  return exportsList.length > 0;
}

function speciesSubGroupOf(sp) {
  if (sp?.subGroup && SPECIES_SUBGROUP_LABELS[sp.subGroup]) return sp.subGroup;
  if (sp?.category === 'foliage') return 'foliage-branch';
  if (typeof sp?.id === 'string' && (sp.id === 'rose' || sp.id.startsWith('rose-'))) return 'rose';
  return 'main';
}

function galleryBadgeLabel(record) {
  const version = publishedVersionOf(record);
  if (record?.origin === 'flora-base' && !version) {
    if (record?.syncScope === 'studio-master') return '母库待上云';
    if (record?.syncScope === 'miniprogram') return '小程序已同步';
    return 'Flora 基准';
  }
  if (version > 0) return `v${version}`;
  return '已发布';
}

function detailPublishInfo(record) {
  const version = publishedVersionOf(record);
  if (record?.origin === 'flora-base' && !version) {
    if (record?.syncScope === 'studio-master') {
      return { label: '母库高清（待上云解锁）', kind: 'base', version: 0 };
    }
    return { label: 'Flora 小程序已同步', kind: 'base', version: 0 };
  }
  if (version > 0) return { label: `已发布 v${version}`, kind: 'version', version };
  return { label: '已发布', kind: 'published', version: 0 };
}

function isOverviewMode() {
  return state.mode === 'overview';
}

function isPendingGridView() {
  return state.mode === 'bouquet' && state.leftTab === 'pending' && state.pendingView === 'grid';
}

function isPublishedGalleryView() {
  return (state.mode === 'bouquet' || state.mode === 'species') && state.leftTab === 'published' && state.publishedView === 'grid';
}

function isGalleryView() {
  return isPendingGridView() || isPublishedGalleryView();
}

function isJobCheckableForBatch(job) {
  return Boolean(job && isPendingJob(job) && job.canApprove === true && jobMaterialType(job) !== 'artificial');
}

function jobUncheckableReason(job) {
  if (!job) return '当前不可签核';
  if (jobMaterialType(job) === 'artificial') {
    return '仿真花处于隔离保护态，禁止批量签核（请进入单束精修单独核对）';
  }
  if (job.qaStale) return '预审缓存已过期，请进入单束精修重跑预审';
  const summary = job.qa?.summary || job.qaSummary;
  if (summary && Number(summary.blocked) > 0) return '存在红灯拦截项，请先进入单束精修处理';
  if (summary && Number(summary.warned) > 0) return '存在待确认项（如新花材/提醒），请先进入单束精修确认';
  if (job.lastRejection) return '已驳回退修，请精修并重跑预审后再签核';
  return '机器预审尚未通过，暂不可批量勾选';
}

function hasPendingCurationFilter() {
  const q = state.queueCuration || {};
  return Boolean(
    q.multiClusterOnly ||
      q.plushieOnly ||
      q.dailyLightOnly ||
      q.clusterKey ||
      q.materialType ||
      q.shop ||
      q.form ||
      q.primaryForm ||
      q.subForm ||
      q.status ||
      q.topic ||
      q.colorFamily ||
      q.petSafe ||
      q.petBucket ||
      q.qaHealth ||
      q.editorialBoost ||
      q.speciesId ||
      String(q.query || '').trim(),
  );
}

function currentGalleryState() {
  return state.mode === 'species' ? state.speciesGallery : state.bouquetGallery;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function revisionOf(jobId) {
  return Number(state.editRevisions.get(jobId) || 0);
}

function savedRevisionOf(jobId) {
  return Number(state.savedRevisions.get(jobId) || 0);
}

function speciesRevisionOf(speciesId) {
  return Number(state.speciesEditRevisions.get(speciesId) || 0);
}

function speciesSavedRevisionOf(speciesId) {
  return Number(state.speciesSavedRevisions.get(speciesId) || 0);
}

function jobFileUrl(jobId, rel) {
  if (!jobId || typeof rel !== 'string') return '';
  const cleaned = rel.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\\') || cleaned.includes('\0')) return '';
  return `/files/${encodeURIComponent(jobId)}/${cleaned.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`;
}

function jobVersions(job) {
  if (!state.assetVersions.has(job.id)) {
    state.assetVersions.set(job.id, {
      token: Date.now(),
      cover: 0,
      stem: 0,
      specimen: {},
    });
  }
  return state.assetVersions.get(job.id);
}

function ensureVersions(job) {
  if (job && job.id) jobVersions(job);
}

function versionSuffix(job, key, id) {
  const versions = jobVersions(job);
  const value = key === 'specimen' ? Number(versions.specimen?.[id] || 0) : Number(versions[key] || 0);
  return `${versions.token}-${key === 'specimen' ? `specimen-${id || 'x'}-` : ''}${value}`;
}

function bust(job, key, url, id) {
  if (!job || !job.id || !url) return '';
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${encodeURIComponent(versionSuffix(job, key, id))}`;
}

function bumpVersion(jobId, key, id) {
  const job = findJob(jobId);
  if (!job) return;
  const versions = jobVersions(job);
  if (key === 'specimen') {
    versions.specimen = versions.specimen || {};
    versions.specimen[id] = Number(versions.specimen[id] || 0) + 1;
  } else {
    versions[key] = Number(versions[key] || 0) + 1;
  }
}

function speciesSpecimenUrl(sp) {
  if (!sp) return '';
  const url = sp.specimenUrl || sp.imageUrl || '';
  if (!url) return '';
  const version = state.speciesAssetVersions.get(sp.id);
  if (!version) return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;
}

function bumpSpeciesVersion(speciesId) {
  if (!speciesId) return;
  state.speciesAssetVersions.set(speciesId, Number(state.speciesAssetVersions.get(speciesId) || 0) + 1);
}

function buildAssets(job) {
  const mediaUrls = job?.mediaUrls || {};
  const species = {};
  for (const sp of job?.newSpecies || []) {
    if (!sp || !sp.id) continue;
    const url = mediaUrls.species?.[sp.id] || jobFileUrl(job.id, sp.imageKey);
    if (url) species[sp.id] = bust(job, 'specimen', url, sp.id);
  }
  const stemImages = {};
  for (const ingredient of job?.ingredients || []) {
    if (!ingredient || !ingredient.imageUrl) continue;
    const key = ingredient.speciesId || ingredient.name || '';
    if (!key) continue;
    const url = ingredient.isNewSpecies && ingredient.speciesId
      ? bust(job, 'specimen', ingredient.imageUrl, ingredient.speciesId)
      : bust(job, 'stem', ingredient.imageUrl, key);
    stemImages[key] = url;
    if (ingredient.name) stemImages[ingredient.name] = url;
  }
  return {
    cover: bust(job, 'cover', job.coverUrl || mediaUrls.cover || ''),
    coverThumb: bust(job, 'cover', job.coverThumbUrl || job.coverUrl || mediaUrls.cover || ''),
    references: Array.isArray(job.referenceUrls) && job.referenceUrls.length > 0
      ? job.referenceUrls
      : (job?.referenceImages || []).map((rel) => jobFileUrl(job.id, rel)).filter(Boolean),
    species,
    stemImages,
  };
}

function latestExportVersion(record) {
  const list = Array.isArray(record?.exports) ? record.exports : [];
  if (!list.length) return 0;
  const last = list[list.length - 1];
  return Number(last?.version) || list.length;
}

function exportPathLabel(packageDir, id, version) {
  const raw = String(packageDir || '').trim().replace(/\\/g, '/');
  if (raw.includes('dist-packages')) return raw.slice(raw.indexOf('dist-packages'));
  if (raw.startsWith('/')) return raw;
  if (raw) return `dist-packages/${raw.replace(/^\/+/, '')}`;
  return `dist-packages/${id || ''}/v${version || 1}`;
}

function exportPathFull(packageDir, id, version) {
  const distRoot = String(state.status?.workspace?.distDir || state.status?.distDir || '').replace(/\/+$/, '');
  const raw = String(packageDir || '').trim().replace(/\\/g, '/');
  if (raw.startsWith('/')) return raw;
  const relative = (raw || `${id || ''}/v${version || 1}`).replace(/^\/+/, '');
  if (distRoot) return `${distRoot}/${relative}`;
  return `workbench/dist-packages/${relative}`;
}

function formatTimeLabel(input) {
  if (!input) return '';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDateTime(input) {
  if (!input) return '';
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toast(message, kind = 'info', options = {}) {
  const root = $('#toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = String(message || '');
  el.appendChild(text);
  const action = options && options.action;
  if (action && action.label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.dataset.action = action.action || 'toast-dismiss';
    btn.textContent = action.label;
    el.appendChild(btn);
  }
  root.appendChild(el);
  while (root.children.length > 4) root.removeChild(root.firstElementChild);
  const lifetime = action && action.label ? 6500 : 3200;
  window.setTimeout(() => el.classList.add('is-leaving'), lifetime);
  window.setTimeout(() => {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, lifetime + 300);
}

async function apiFetch(path, options = {}) {
  const method = options.method || 'GET';
  const isWrite = !['GET', 'HEAD'].includes(method);
  const needCsrf = isWrite || options.requireCsrf === true || String(path).startsWith('/api/feedback');
  if (needCsrf) {
    if (!state.csrfToken) state.csrfToken = (await apiGet('/api/status')).csrfToken;
    if (!state.csrfToken) throw new Error('本地会话已失效，请刷新工作台');
    const headers = new Headers(options.headers);
    headers.set('X-Flora-Studio-Token', state.csrfToken);
    if (isWrite && options.body == null) headers.set('Content-Type', 'application/json');
    options = { ...options, headers, ...(isWrite ? { body: options.body ?? '{}' } : {}) };
  }
  const { requireCsrf: _omitCsrf, ...fetchOptions } = options;
  const response = await fetch(path, { ...fetchOptions, mode: 'same-origin', redirect: 'error' });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const error = new Error((data && (data.error || data.message)) || `请求失败（HTTP ${response.status}）`);
    if (response.status === 403) state.csrfToken = '';
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

async function apiGet(path) {
  return apiFetch(path, { method: 'GET', headers: { Accept: 'application/json' } });
}

/* ───────────────────────── 资产与预览模型 ─────────────────── */

function pickNeighborJob(job) {
  const others = state.jobs.filter((item) => item && item.id !== job.id);
  return (
    others.find((item) => isPublishedJob(item) && (item.coverThumbUrl || item.coverUrl)) ||
    others.find((item) => item.coverThumbUrl || item.coverUrl) ||
    others[0] ||
    null
  );
}

function previewModelForJob(job) {
  const neighborJob = pickNeighborJob(job);
  const neighborAssets = neighborJob
    ? {
        coverThumb: bust(
          neighborJob,
          'cover',
          neighborJob.coverThumbUrl || neighborJob.coverUrl || neighborJob.mediaUrls?.cover || '',
        ),
      }
    : null;
  return buildPreviewModel({
    job,
    status: state.status,
    assets: buildAssets(job),
    neighborJob,
    neighborAssets,
    speciesLibrary: state.species,
  });
}

function previewModelForSpecies(sp) {
  if (!sp) return null;
  const record = { ...sp, specimenUrl: speciesSpecimenUrl(sp), imageUrl: speciesSpecimenUrl(sp) };
  return buildPreviewModel({
    status: state.status,
    librarySpecies: record,
    speciesLibrary: state.species,
  });
}

function currentPreviewModel() {
  if (state.mode === 'species') return previewModelForSpecies(activeSpecies());
  const job = activeJob();
  return job ? previewModelForJob(job) : null;
}

function syncPhoneLive() {
  const zoom = $('#phoneZoom');
  if (!zoom) return;
  const model = currentPreviewModel();
  if (!model) return;
  syncPhoneLiveDom(zoom, model);
}

/* ───────────────────────── 顶栏 ───────────────────────────── */

function renderTopbar() {
  const status = state.status;
  const pill = $('#statusPill');
  if (pill) {
    const live = status?.mode === 'live';
    const provider = live ? [status.visionProvider, status.imageProvider].filter(Boolean).join(' · ') : '';
    pill.classList.toggle('is-live', Boolean(live));
    pill.innerHTML = `<span class="status-dot" aria-hidden="true"></span><span class="status-text">${live ? '模型已连' : '演示模式'}</span>${
      live && provider ? `<span class="status-provider">${escapeHtml(provider)}</span>` : ''
    }`;
    pill.setAttribute(
      'aria-label',
      live ? `模型已连：${provider || '已配置驱动'}，点击查看驱动状态` : '演示模式，点击查看驱动状态与配置指引',
    );
  }
  const newBtn = $('#newTaskBtn');
  if (newBtn) {
    newBtn.textContent = state.mode === 'species' ? '+ 新增花材' : '+ 创建新花束';
  }
}

/* ───────────────────────── 左栏：花束队列 / 花材母库 ─────── */

function jobStatusPill(job) {
  if (!job) return { label: '待处理', cls: 'is-neutral' };
  if (isPublishedJob(job)) {
    const info = detailPublishInfo(job);
    return { label: info.kind === 'base' ? 'Flora 基准' : info.label, cls: 'is-exported' };
  }
  if (job.status === 'processing') return { label: '生成中', cls: 'is-neutral' };
  if (job.status === 'failed') return { label: '生成失败', cls: 'is-danger' };
  const summary = job.qa?.summary;
  if (summary && Number(summary.blocked) > 0) return { label: '需修正拦截', cls: 'is-danger' };
  if (job.status === 'ready_for_review' && summary && Number(summary.warned) === 0) {
    return { label: '预审通过', cls: 'is-lime' };
  }
  if (summary && Number(summary.warned) > 0) return { label: '待确认新花材', cls: 'is-warn' };
  if (job.lastRejection) return { label: '已驳回退修', cls: 'is-warn' };
  return { label: '待确认', cls: 'is-warn' };
}

function buildJobsApiUrl({ clusterKey = '', plushie = '', materialType = '', status = '' } = {}) {
  const params = new URLSearchParams();
  if (clusterKey) params.set('clusterKey', clusterKey);
  if (plushie) params.set('plushie', plushie);
  if (materialType) params.set('materialType', materialType);
  if (status) params.set('status', status);
  const qs = params.toString();
  return qs ? `/api/jobs?${qs}` : '/api/jobs';
}

function applyClustersResponse(response) {
  state.clusters = response && Array.isArray(response.clusters) ? response : null;
  const map = new Map();
  if (state.clusters) {
    for (const cluster of state.clusters.clusters) {
      if (cluster && cluster.clusterKey) map.set(cluster.clusterKey, cluster);
    }
  }
  state.clusterMap = map;
}

function jobClusterKey(job) {
  return String(job?.clusterKey || job?.bouquet?.clusterKey || '').trim();
}

function jobClusterSize(job) {
  const key = jobClusterKey(job);
  if (!key) return 1;
  const fromMap = state.clusterMap.get(key);
  if (fromMap && Number(fromMap.size) > 0) return Number(fromMap.size);
  if (Number(job?.clusterSize) > 0) return Number(job.clusterSize);
  let count = 0;
  for (const item of state.jobs) {
    if (jobClusterKey(item) === key) count += 1;
  }
  return Math.max(1, count);
}

function jobPlushiePlacement(job) {
  const valid = ['none', 'embedded', 'detached'];
  const source = job?.sourceMeta?.plushiePlacement;
  if (source === 'detached') return 'detached';
  const bouquetVal = job?.bouquet?.plushiePlacement;
  if (valid.includes(bouquetVal)) return bouquetVal;
  if (valid.includes(job?.plushiePlacement)) return job.plushiePlacement;
  return valid.includes(source) ? source : null;
}

function isPlushieJob(job) {
  const placement = jobPlushiePlacement(job);
  if (placement === 'embedded' || placement === 'detached') return true;
  if (placement === 'none') return false;
  return job?.sourceMeta?.hasPlushie === true;
}

function jobMaterialType(job) {
  const valid = ['fresh', 'dried-preserved', 'artificial'];
  for (const candidate of [job?.bouquet?.materialType, job?.materialType, job?.sourceMeta?.materialType]) {
    if (valid.includes(candidate)) return candidate;
  }
  return 'fresh';
}

function speciesNameById(speciesId) {
  if (!speciesId) return '';
  const fromLibrary = (state.species || []).find((sp) => sp && sp.id === speciesId);
  if (fromLibrary?.name) return fromLibrary.name;
  const fromCatalog = (state.status?.catalog || []).find((sp) => sp && sp.id === speciesId);
  if (fromCatalog?.name) return fromCatalog.name;
  return speciesId;
}

function formatClusterLabel(clusterKey) {
  const raw = String(clusterKey || '').trim();
  if (!raw) return '未聚类';
  const [form, speciesPart = ''] = raw.split('::');
  const formLabel = formDisplayLabel(form) || form || '创意花束';
  if (speciesPart.trim() === 'artificial') return `${formLabel} · 仿真独立`;
  const ids = speciesPart.split('+').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) return formLabel;
  const names = ids.slice(0, 3).map(speciesNameById);
  const suffix = ids.length > 3 ? ` 等${ids.length}种` : '';
  return `${formLabel} · ${names.join(' + ')}${suffix}`;
}

function renderJobCard(job) {
  const pill = jobStatusPill(job);
  const thumb = job.coverThumbUrl || job.coverUrl || '';
  const selected = job.id === state.activeJobId;
  const clusterKey = jobClusterKey(job);
  const clusterSize = jobClusterSize(job);
  const placement = jobPlushiePlacement(job);
  const hasPlushie = isPlushieJob(job);
  const materialType = jobMaterialType(job);
  const materialChip =
    materialType === 'artificial'
      ? '<span class="job-pill is-artificial" title="仿真工艺花束，默认不入花鉴单花母库">仿真工艺·不入花鉴</span>'
      : materialType === 'dried-preserved'
        ? '<span class="job-pill is-dried" title="干花·永生花束">干花·永生</span>'
        : '';
  const clusterChip = clusterSize >= 2 && clusterKey
    ? `<button type="button" class="job-pill is-cluster ${state.queueCuration.clusterKey === clusterKey ? 'is-active' : ''}" data-action="focus-cluster" data-scope="queue" data-cluster-key="${escapeAttr(clusterKey)}" title="点击只看同主花簇（共 ${clusterSize} 款）">同主花 ×${clusterSize}</button>`
    : '';
  const plushieChip = hasPlushie
    ? placement === 'detached'
      ? '<span class="job-pill is-danger" title="检测到独立外置玩偶，须去玩偶重拍">⚠ 外置玩偶</span>'
      : '<span class="job-pill is-iris" title="嵌入式玩偶，保留原样">内嵌玩偶</span>'
    : '';
  const showBatchCheckbox = state.mode === 'bouquet' && state.leftTab === 'pending' && isPendingJob(job);
  const checkable = showBatchCheckbox && isJobCheckableForBatch(job);
  const batchChecked = checkable && state.selectedJobs.has(job.id);
  const checkTitle = checkable
    ? '勾选加入批量签核（默认不勾选，人工逐项审视）'
    : jobUncheckableReason(job);
  const shopLabel = job.shop || job.sourceMeta?.shopId || job.sourceMeta?.handle || '';
  const shopChip = shopLabel && shopLabel !== 'flora-base'
    ? `<span class="job-pill is-neutral" title="来源店铺">${escapeHtml(shopLabel)}</span>`
    : '';
  return `
    <div class="job-card ${selected ? 'is-selected' : ''} ${batchChecked ? 'is-batch-checked' : ''}" role="button" tabindex="0" data-action="select-job" data-job-id="${escapeAttr(job.id)}" aria-pressed="${selected}">
      ${
        showBatchCheckbox
          ? `<label class="job-check-wrap ${checkable ? '' : 'is-disabled'}" data-stop-card="1" title="${escapeAttr(checkTitle)}">
              <input type="checkbox" class="job-check" data-batch-check="${escapeAttr(job.id)}" data-revision="${escapeAttr(job.updatedAt || job.revision || '')}" ${batchChecked ? 'checked' : ''} ${checkable ? '' : 'disabled'} aria-label="勾选花束 ${escapeAttr(job.bouquet?.shortName || job.id)}">
            </label>`
          : ''
      }
      <span class="job-thumb">${
        thumb
          ? `<img src="${escapeAttr(bust(job, 'cover', thumb))}" alt="" loading="lazy" decoding="async" draggable="false">`
          : LEAF_SVG
      }</span>
      <span class="job-main">
        <span class="job-name">${escapeHtml(job.bouquet?.shortName || '未命名花束')}</span>
        <span class="job-meta">
          <span class="job-pill ${pill.cls}">${escapeHtml(pill.label)}</span>
          ${shopChip}
          ${materialChip}
          ${clusterChip}
          ${plushieChip}
        </span>
      </span>
    </div>`;
}

function speciesStatusPill(sp) {
  if (!sp) return { label: '待终审', cls: 'is-pending' };
  if (isPublishedSpecies(sp)) {
    const info = detailPublishInfo(sp);
    return { label: info.kind === 'base' ? 'Flora 基准' : info.label, cls: 'is-approved' };
  }
  if (sp.status === 'draft' || sp.status === 'ready_for_review') return { label: '待终审', cls: 'is-pending' };
  return { label: '需修正', cls: 'is-danger' };
}

function filteredSpecies() {
  const list = state.species || [];
  const query = String(state.speciesSearch || '').trim().toLowerCase();
  return list.filter((sp) => {
    if (!sp) return false;
    if (state.leftTab === 'published' ? !isPublishedSpecies(sp) : !isPendingSpecies(sp)) return false;
    if (query) {
      const name = String(sp.name || '').toLowerCase();
      const latin = String(sp.latin || '').toLowerCase();
      const meaning = String(sp.meaningShort || '').toLowerCase();
      if (!name.includes(query) && !latin.includes(query) && !meaning.includes(query)) return false;
    }
    return true;
  });
}

function renderSpeciesCard(sp) {
  const pill = speciesStatusPill(sp);
  const imageUrl = speciesSpecimenUrl(sp);
  const selected = sp.id === state.activeSpeciesId;
  const categoryLabel = SPECIES_CATEGORY_LABELS[sp.category === 'foliage' ? 'foliage' : 'cut-flower'];
  const isDanger = sp.petSeverity === 'danger';
  const count = Number(sp.bouquetCount) || 0;
  return `
    <button type="button" class="species-card ${selected ? 'is-selected' : ''}" data-action="select-species" data-species-id="${escapeAttr(sp.id)}" aria-pressed="${selected}">
      <span class="species-thumb">${
        imageUrl
          ? `<img src="${escapeAttr(imageUrl)}" alt="${escapeAttr(sp.name || '花材')}" loading="lazy" decoding="async" draggable="false">`
          : LEAF_SVG
      }</span>
      <span class="species-main">
        <span class="species-name">${escapeHtml(sp.name || '未命名花材')}</span>
        <span class="species-meta">
          <span class="species-pill ${pill.cls}">${escapeHtml(pill.label)}</span>
          ${isDanger ? '<span class="species-pill is-danger">对猫剧毒</span>' : ''}
          <span class="species-cat">${escapeHtml(categoryLabel)}${count > 0 ? ` · <span class="tabular">${count}束</span>` : ''}</span>
        </span>
      </span>
    </button>`;
}

function renderQueueTabs() {
  const tabsEl = $('#queueTabs');
  if (!tabsEl) return;
  const counts = state.jobsSummary.counts;
  const pendingCount = state.mode === 'species'
    ? pendingSpeciesList().length
    : (counts ? Number(counts.pending) : pendingJobs().length);
  const publishedCount = state.mode === 'species'
    ? publishedSpeciesList().length
    : (counts ? Number(counts.published) : publishedJobs().length);
  const tabs = [
    ['pending', '待终审', pendingCount],
    ['published', '已发布', publishedCount],
  ];
  tabsEl.innerHTML = tabs
    .map(
      ([key, label, count]) => `
      <button type="button" class="underline-tab ${state.leftTab === key ? 'active' : ''}" role="tab" aria-selected="${state.leftTab === key}" data-action="left-tab" data-tab="${key}">
        <span>${label}</span><span class="count-badge tabular">${count}</span>
      </button>`,
    )
    .join('');
}

function filteredQueueJobs() {
  const base = state.leftTab === 'published' ? publishedJobs() : pendingJobs();
  const q = state.queueCuration || {};
  const {
    multiClusterOnly,
    plushieOnly,
    dailyLightOnly,
    clusterKey,
    materialType,
    shop,
    form,
    primaryForm,
    subForm,
    status,
    petSafe,
    petBucket,
    qaHealth,
    query,
  } = q;
  const normShop = String(shop || '').trim().replace(/^@+/, '').toLowerCase();
  const normQuery = String(query || '').trim().toLowerCase();
  return base.filter((job) => {
    if (materialType) {
      const mat = jobMaterialType(job);
      if (materialType === 'non-artificial') {
        if (mat === 'artificial') return false;
      } else if (mat !== materialType) {
        return false;
      }
    }
    if (clusterKey && jobClusterKey(job) !== clusterKey) return false;
    if (multiClusterOnly && jobClusterSize(job) < 2) return false;
    if (plushieOnly && !isPlushieJob(job)) return false;
    if (dailyLightOnly && job.bouquet?.dailyLight !== true) return false;
    if (normShop) {
      const jobShop = String(job.shop || job.sourceMeta?.shopId || job.sourceMeta?.handle || (job.origin === 'flora-base' ? 'flora-base' : '')).trim().replace(/^@+/, '').toLowerCase();
      if (jobShop !== normShop) return false;
    }
    if (form) {
      const actual = normalizeFormValue(job.bouquet?.form, job.bouquet?.wrappingStyle);
      const matched = form === 'bouquet'
        ? (actual === 'korean-bouquet' || actual === 'french-bouquet' || actual === 'creative-bouquet')
        : actual === normalizeFormValue(form);
      if (!matched) return false;
    }
    if (primaryForm || subForm) {
      const tax = job.primaryForm ? { primaryForm: job.primaryForm, subForm: job.subForm ?? null } : resolvePreviewTaxonomy(job);
      if (primaryForm && tax.primaryForm !== primaryForm) return false;
      if (subForm && tax.subForm !== subForm) return false;
    }
    if (state.leftTab !== 'published' && status && job.status !== status) return false;
    if (petSafe === 'true' && job.bouquet?.petSafe !== true) return false;
    if (petSafe === 'false' && job.bouquet?.petSafe !== false) return false;
    if (petBucket && job.petBucket && job.petBucket !== petBucket) return false;
    if (qaHealth && job.qaHealth && job.qaHealth !== qaHealth) return false;
    if (normQuery && !bouquetMatchesQuery(job, normQuery)) return false;
    return true;
  });
}

function renderBatchReviewBar() {
  const bar = $('#batchReviewBar');
  if (!bar) return;
  if (state.mode !== 'bouquet' || state.leftTab !== 'pending') {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const selectedCount = state.selectedJobs.size;
  const busy = Boolean(state.busy['batch-approve']);
  bar.hidden = false;
  bar.innerHTML = `
    <div class="batch-review-row">
      <div class="batch-review-meta">
        <span class="batch-review-label">已人工勾选 <strong class="batch-review-count tabular">${selectedCount}</strong> 束</span>
        ${
          selectedCount > 0
            ? '<button type="button" class="batch-clear-btn" data-action="clear-batch-selection">清空</button>'
            : ''
        }
      </div>
      <button type="button" class="btn-batch-approve" data-action="open-batch-approve" ${selectedCount === 0 || busy ? 'disabled' : ''}>
        ${busy ? '签核中…' : `批量签核所选（${selectedCount} 束）`}
      </button>
    </div>`;
}

function renderQueueCurationBar() {
  const bar = $('#queueCurationBar');
  if (!bar) return;
  // 全部多维筛选已统一收归中栏顶部筛选条，左栏瘦身为纯精简队列
  bar.hidden = true;
  bar.innerHTML = '';
}

function renderQueueList() {
  const listEl = $('#queueList');
  if (!listEl) return;
  if (state.mode === 'species') {
    const list = filteredSpecies();
    if (!list.length) {
      const hasQuery = String(state.speciesSearch || '').trim();
      listEl.innerHTML = `<div class="queue-empty">${
        hasQuery
          ? '没有匹配的花材。<br>试试花名或学名关键词。'
          : state.leftTab === 'published'
            ? '还没有已发布的花材。<br>发布后会自动出现在这里。'
            : '待终审队列为空。<br>点击右上角「+ 新增花材」或把单花参考图拖入窗口任意位置开始。'
      }</div>`;
      return;
    }
    const limit = Number(state.speciesQueueLimit) || SPECIES_PAGE_LIMIT;
    const visible = list.slice(0, limit);
    const loadMoreHtml = list.length > visible.length
      ? `<button type="button" class="queue-load-more tabular" data-action="load-more-species-queue">加载更多（已显示 ${visible.length} / ${list.length}）</button>`
      : '';
    listEl.innerHTML = visible.map((sp) => renderSpeciesCard(sp)).join('') + loadMoreHtml;
    return;
  }
  const list = filteredQueueJobs();
  const hasCurationFilter = hasPendingCurationFilter();
  if (!list.length) {
    listEl.innerHTML = `<div class="queue-empty">${
      hasCurationFilter
        ? '当前筛选条件下没有匹配花束。<br><button type="button" class="inline-link queue-empty-reset" data-action="reset-queue-curation">清除全部筛选</button>'
        : state.leftTab === 'published'
          ? '还没有已发布的花束。<br>发布后会出现在已发布画廊。'
          : '待终审队列为空。<br>点击右上角「+ 创建新花束」或把花束参考图拖入窗口任意位置开始。'
    }</div>`;
    return;
  }
  const loadMoreHtml = state.jobsSummary.nextCursor
    ? `<button type="button" class="queue-load-more tabular" data-action="load-more-jobs" ${state.jobsSummary.loading ? 'disabled' : ''}>${
        state.jobsSummary.loading
          ? '加载中…'
          : `加载更多（已显示 ${state.jobsSummary.rows.length} / ${state.jobsSummary.total}）`
      }</button>`
    : '';
  listEl.innerHTML = list.map((job) => renderJobCard(job)).join('') + loadMoreHtml;
}

function renderModeSwitch() {
  const switchEl = $('#workbenchSwitch');
  if (switchEl) {
    $$('.mode-switch-btn', switchEl).forEach((btn) => {
      const active = btn.dataset.mode === state.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }
  const bouquetCount = $('#bouquetCount');
  if (bouquetCount) {
    bouquetCount.textContent = String(state.jobsSummary.counts?.all ?? state.jobs.length);
  }
  const speciesCount = $('#speciesCount');
  if (speciesCount) {
    speciesCount.textContent = String(state.speciesSummaryCounts?.total ?? state.species.length);
  }
  renderFeedbackBadge();

  const titleEl = $('#leftTitle');
  if (titleEl) titleEl.textContent = state.mode === 'species' ? '花材母库' : '任务队列';

  const searchWrap = $('#speciesSearchWrap');
  if (searchWrap) searchWrap.hidden = state.mode !== 'species';
  const searchInput = $('#speciesSearchInput');
  if (searchInput && state.mode === 'species' && searchInput.value !== state.speciesSearch) {
    searchInput.value = state.speciesSearch;
  }
  if (searchInput) {
    searchInput.placeholder = '搜花名 / 学名…';
  }
}

function renderLeft() {
  renderModeSwitch();
  renderQueueTabs();
  renderQueueCurationBar();
  renderBatchReviewBar();
  renderQueueList();
}

/* ───────────────────────── 中栏：审片舞台 ─────────────────── */

function renderStageTabs() {
  const tabsEl = $('#stageTabs');
  if (!tabsEl) return;
  const defs = state.mode === 'species' ? STAGE_TABS_SPECIES : STAGE_TABS_BOUQUET;
  tabsEl.innerHTML = defs
    .map(
      ([key, label]) =>
        `<button type="button" class="underline-tab ${state.stageTab === key ? 'active' : ''}" role="tab" aria-selected="${state.stageTab === key}" data-action="stage-tab" data-stage="${key}">${escapeHtml(label)}</button>`,
    )
    .join('');
}

function renderStage() {
  const mount = $('#stageMount');
  if (!mount) return;
  renderStageTabs();
  if (state.mode === 'species') {
    renderSpeciesStage(mount);
    return;
  }
  const job = activeJob();
  if (!job) {
    mount.innerHTML = `
      <div class="empty-workbench">
        <h2>还没有花束审片任务</h2>
        <p>点击右上角「+ 创建新花束」，或把多张花束参考图拖入窗口任意位置，自动完成识花建档、正面影棚标准化与机器预审。</p>
        <button type="button" class="btn-primary" data-action="new-task">+ 创建新花束</button>
      </div>`;
    return;
  }
  const assets = buildAssets(job);
  mount.innerHTML = stagePairHTML(job, assets);
}

function stagePairHTML(job, assets) {
  const busyReplace = Boolean(state.busy['replace-cover']);
  const refs = assets.references || [];
  let index = Number.isInteger(state.compareRefIndex) ? state.compareRefIndex : 0;
  if (refs.length > 0) index = Math.min(Math.max(0, index), refs.length - 1);
  else index = 0;
  state.compareRefIndex = index;
  const referenceUrl = refs[index] || '';
  const handle = job.sourceMeta?.handle ? `@${String(job.sourceMeta.handle).replace(/^@/, '')}` : '';
  const refPill = refs.length > 0
    ? `原帖参考${refs.length > 1 ? ` ${index + 1}/${refs.length}` : ''}${handle ? ` · ${handle}` : ''}`
    : '原帖参考图';
  const thumbs =
    refs.length > 1
      ? `<div class="compare-ref-switch" role="group" aria-label="切换原帖多角度参考图">${refs
          .map(
            (url, i) =>
              `<button type="button" class="compare-ref-thumb ${i === index ? 'active' : ''}" data-action="compare-ref" data-index="${i}" aria-label="查看第 ${i + 1} 张参考原图" aria-pressed="${i === index}"><img src="${escapeAttr(url)}" alt="" draggable="false"></button>`,
          )
          .join('')}</div>`
      : '';
  return `
    <section class="stage-pair" aria-label="花束正面成品与原帖多角度参考对照">
      <div class="pair-card pair-cover">
        <span class="pair-pill">正面成品图</span>
        <div class="pair-media">
          ${
            assets.cover
              ? `<img class="pair-img cover" src="${escapeAttr(assets.cover)}" alt="${escapeAttr(job.bouquet?.name || '花束成品')}" draggable="false">`
              : '<div class="pair-empty">暂未上传花束成品图</div>'
          }
        </div>
        <div class="pair-tools">
          <input type="file" id="coverReplaceInput" class="sr-only" accept="image/*" data-upload="cover" ${busyReplace ? 'disabled' : ''}>
          <label for="coverReplaceInput" class="pair-tool ${busyReplace ? 'is-disabled' : ''}">${busyReplace ? '替换中…' : '本地替换'}</label>
        </div>
      </div>
      <div class="pair-card pair-reference">
        <span class="pair-pill">${escapeHtml(refPill)}</span>
        <div class="pair-media">
          ${
            referenceUrl
              ? `<img class="pair-img contain" src="${escapeAttr(referenceUrl)}" alt="原帖参考图" draggable="false">`
              : `<div class="pair-empty-card">
                  <span class="pair-empty-kicker">${job.origin === 'flora-base' ? 'Flora 线上基准' : '未附原图'}</span>
                  <div class="pair-empty-title">暂无原帖多角度参考图</div>
                  <p class="pair-empty-desc">创建花束时可在次框顺手附带 Ins 原帖多角度照片，方便审片时左右逐张核对花材与还原度。</p>
                </div>`
          }
        </div>
        ${thumbs}
      </div>
    </section>`;
}

function renderSpeciesStage(mount) {
  const sp = activeSpecies();
  if (!sp) {
    mount.innerHTML = `
      <div class="empty-workbench">
        <h2>还没有可审核的花材</h2>
        <p>点击右上角「+ 新增花材」，或把单花 / 叶材参考图拖入窗口任意位置，自动完成识花建档、960×960 纯白标本图与单花预审。</p>
        <button type="button" class="btn-primary" data-action="new-task">+ 新增花材</button>
      </div>`;
    return;
  }
  const imageUrl = speciesSpecimenUrl(sp);
  if (state.stageTab === 'compare') {
    mount.innerHTML = speciesCompareHTML(sp);
    return;
  }
  const busyReplace = Boolean(state.busy[`species-replace:${sp.id}`]);
  mount.innerHTML = `
    <section class="stage-specimen" aria-label="单花标本审片舞台">
      <div class="specimen-stage">
        <div class="specimen-frame">
          ${
            imageUrl
              ? `<img class="specimen-img" src="${escapeAttr(imageUrl)}" alt="${escapeAttr(sp.name || '单花')} 白底标本图" draggable="false">`
              : '<div class="specimen-empty">暂无单花标本图</div>'
          }
        </div>
        <div class="specimen-tools">
          <input type="file" id="speciesReplaceInput" class="sr-only" accept="image/*" data-upload="species-specimen" data-species-id="${escapeAttr(sp.id)}" ${busyReplace ? 'disabled' : ''}>
          <label for="speciesReplaceInput" class="stage-tool ${busyReplace ? 'is-disabled' : ''}">${busyReplace ? '替换中…' : '本地替换'}</label>
        </div>
      </div>
    </section>`;
}

function speciesCompareHTML(sp) {
  const refs = Array.isArray(sp.referenceUrls)
    ? sp.referenceUrls.filter(Boolean)
    : (Array.isArray(sp.referenceImages) ? sp.referenceImages.map((item) => item?.url).filter(Boolean) : []);
  let index = Number.isInteger(state.compareSpeciesRefIndex) ? state.compareSpeciesRefIndex : 0;
  if (refs.length > 0) index = Math.min(Math.max(0, index), refs.length - 1);
  else index = 0;
  state.compareSpeciesRefIndex = index;
  const referenceUrl = refs[index] || '';
  const specimenUrl = speciesSpecimenUrl(sp);
  const busyRemake = Boolean(state.busy[`species-remake:${sp.id}`]);
  const busyReplace = Boolean(state.busy[`species-replace:${sp.id}`]);
  const thumbs =
    refs.length > 1
      ? `<div class="compare-ref-switch" role="group" aria-label="选择参考原图">${refs
          .map(
            (url, i) =>
              `<button type="button" class="compare-ref-thumb ${i === index ? 'active' : ''}" data-action="species-compare-ref" data-index="${i}" aria-label="查看第 ${i + 1} 张参考原图" aria-pressed="${i === index}"><img src="${escapeAttr(url)}" alt="" draggable="false"></button>`,
          )
          .join('')}</div>`
      : '';
  const leftPanel =
    refs.length > 0
      ? `<figure class="compare-panel">
          <span class="compare-label">原始参考图${refs.length > 1 ? ` ${index + 1}/${refs.length}` : ''}</span>
          <img class="compare-img" src="${escapeAttr(referenceUrl)}" alt="原始参考图" draggable="false">
        </figure>`
      : `<figure class="compare-panel compare-panel-empty">
          <span class="compare-label">原始参考图</span>
          <div class="compare-empty-hint">
            <div class="compare-empty-title">Flora 预加载基础款暂无上传参考图</div>
            <p class="compare-empty-desc">可直接本地替换 960×960 纯白单花成品图，或上传原图参考。</p>
            <div class="compare-empty-actions">
              <input type="file" id="speciesCompareReplaceInput" class="sr-only" accept="image/*" data-upload="species-specimen" data-species-id="${escapeAttr(sp.id)}" ${busyReplace ? 'disabled' : ''}>
              <label for="speciesCompareReplaceInput" class="pair-tool ${busyReplace ? 'is-disabled' : ''}">${busyReplace ? '替换中…' : '本地替换成品图'}</label>
            </div>
          </div>
        </figure>`;
  return `
    <section class="stage-card stage-compare" aria-label="原始参考图与标准白底单花对比">
      <div class="compare-grid">
        ${leftPanel}
        <figure class="compare-panel">
          <span class="compare-label">标准白底标本图</span>
          ${
            specimenUrl
              ? `<img class="compare-img compare-img-specimen" src="${escapeAttr(specimenUrl)}" alt="标准白底标本图" draggable="false">`
              : '<div class="compare-empty">暂无标本图</div>'
          }
        </figure>
      </div>
      ${thumbs}
    </section>`;
}

/* ───────────────────────── 机器预审条 ─────────────────────── */

function qaPillLabel(check, kind) {
  if (check.id === 'newSpecies.review' && check.level === 'warn') return '新花待确认';
  if (kind === 'species' && QA_PILL_BASE_SPECIES[check.id]) return QA_PILL_BASE_SPECIES[check.id];
  return QA_PILL_BASE[check.id] || check.title || check.id || '体检项';
}

function orderChecksForPills(checks, kind) {
  const remaining = [...checks];
  const ordered = [];
  if (kind === 'species') {
    for (const id of ['schema.species', 'media.specimen', 'pet-safety.aspca', 'compliance.content']) {
      const idx = remaining.findIndex((check) => check && check.id === id);
      if (idx >= 0) {
        ordered.push(remaining[idx]);
        remaining.splice(idx, 1);
      }
    }
    return ordered.concat(remaining);
  }
  for (const id of QA_PILL_ORDER) {
    const idx = remaining.findIndex((check) => check && check.id === id);
    if (idx >= 0) {
      ordered.push(remaining[idx]);
      remaining.splice(idx, 1);
    }
  }
  return ordered.concat(remaining);
}

function prioritizeChecksForSummary(checks, kind) {
  const ordered = orderChecksForPills(checks, kind);
  if (kind === 'species') return ordered;
  const urgent = ordered.filter(
    (check) => check && (check.level === 'block' || check.level === 'warn'),
  );
  const normal = ordered.filter(
    (check) => !check || (check.level !== 'block' && check.level !== 'warn'),
  );
  return urgent.concat(normal);
}

function collectQaDetailBullets(check) {
  if (!check) return [];
  if (check.id === 'compliance.content' && Array.isArray(check.issues)) {
    return check.issues.map((issue) => {
      if (typeof issue === 'string') return issue;
      if (!issue || typeof issue !== 'object') return '';
      return `${issue.label || issue.type || '问题'}${issue.term ? `「${issue.term}」` : ''}${
        issue.field ? ` @ ${issue.field}` : ''
      }${issue.message ? `：${issue.message}` : ''}`;
    }).filter(Boolean);
  }
  if (check.id === 'pet-safety.aspca' && Array.isArray(check.riskySpecies)) {
    return check.riskySpecies.map((item) => {
      const risk =
        item.riskLevel === 'unknown'
          ? '未知毒理'
          : item.riskLevel === 'conflict'
            ? '物种字段冲突'
            : 'ASPCA 有毒';
      return `${item.name || item.speciesId || '花材'}（${risk}${item.riskNote ? `：${item.riskNote}` : ''}）`;
    });
  }
  if (Array.isArray(check.issues)) {
    return check.issues
      .map((issue) => {
        if (typeof issue === 'string') return issue;
        if (!issue || typeof issue !== 'object') return '';
        return String(issue.message || issue.label || issue.type || issue.term || '');
      })
      .filter(Boolean);
  }
  if (Array.isArray(check.errors)) {
    return check.errors.map((item) => String(item || '')).filter(Boolean);
  }
  return [];
}

function renderQaCheckRow(check) {
  const level = check.level === 'block' ? 'block' : check.level === 'warn' ? 'warn' : 'pass';
  const icon = level === 'pass' ? '✓' : level === 'warn' ? '!' : '✕';
  const stateLabel = level === 'pass' ? '通过' : level === 'warn' ? '提醒' : '拦截';
  const allBullets = collectQaDetailBullets(check);
  const bullets = allBullets.slice(0, 6);
  const moreCount = allBullets.length - bullets.length;
  return `
    <div class="qa-check-row is-${level}">
      <span class="qa-check-ico" aria-hidden="true">${icon}</span>
      <div class="qa-check-body">
        <div class="qa-check-title">${escapeHtml(check.title || check.id || '体检项')}<span class="qa-check-state">${stateLabel}</span></div>
        <div class="qa-check-msg">${escapeHtml(check.message || '')}</div>
        ${
          bullets.length
            ? `<ul class="qa-check-issues">${bullets.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}${
                moreCount > 0 ? `<li>…另有 ${moreCount} 项，详见提示文案</li>` : ''
              }</ul>`
            : ''
        }
      </div>
    </div>`;
}

function renderIsolationBanner() {
  const mount = $('#isolationBannerMount');
  if (!mount) return;
  if (state.mode !== 'bouquet') {
    mount.innerHTML = '';
    return;
  }
  const job = activeJob();
  if (!job || jobMaterialType(job) !== 'artificial') {
    mount.innerHTML = '';
    return;
  }
  mount.innerHTML = `
    <div class="isolation-banner" role="alert">
      <div class="isolation-banner-main">
        <span class="isolation-badge">仿真工艺 · 隔离保护</span>
        <span class="isolation-title">禁入小程序主池与批量签核 · 不入花鉴单花母库</span>
      </div>
      <span class="isolation-sub">仿真花束已强制隔离（petSafe 固定 false），批量签核与键盘 A 快捷签核均已硬锁拦截。</span>
    </div>`;
}

function renderQA() {
  const mount = $('#qaMount');
  if (!mount) return;
  const kind = state.mode === 'species' ? 'species' : 'bouquet';
  const source = kind === 'species' ? activeSpecies() : activeJob();
  if (!source) {
    mount.innerHTML = '';
    return;
  }
  const qa = kind === 'species' ? source.qaReport : source.qa;
  const isStale = Boolean(source.qaStale === true || !qa);
  const busyQa = Boolean(state.busy['qa'] || state.busy['species-qa']);
  const rerunBtnHtml = `<button type="button" class="qa-rerun ${isStale ? 'is-stale-cta' : ''}" data-action="qa-rerun" ${busyQa ? 'disabled' : ''}>${busyQa ? '重跑中…' : '重跑预审'}</button>`;

  if (!qa) {
    const staleReason = source.qaStaleReason || '尚未生成机器预审报告或毒理库已更新';
    mount.innerHTML = `
      <div class="qa-strip is-stale">
        <div class="qa-summary">
          <span class="qa-dot is-warn" aria-hidden="true"></span>
          <span class="tabular">预审缓存已过期 / 待执行</span>
        </div>
        <div class="qa-warn-reason" title="${escapeAttr(staleReason)}">${escapeHtml(staleReason)}</div>
        <div class="qa-strip-actions">${rerunBtnHtml}</div>
      </div>`;
    return;
  }
  const summary = qa.summary || {};
  const checks = Array.isArray(qa.checks) ? qa.checks : [];
  const passed = Number(summary.passed) || 0;
  const warned = Number(summary.warned) || 0;
  const blocked = Number(summary.blocked) || 0;
  const total = Number(summary.total) || checks.length;
  const isBlocked = blocked > 0;
  const blockCheck = checks.find((check) => check && check.level === 'block');
  const staleReason = isStale ? (source.qaStaleReason || '预审缓存已过期，请重跑后签核') : '';
  const inlineReason = isBlocked && blockCheck ? `拦截：${blockCheck.message || blockCheck.title || '存在红灯项'}` : '';
  const warnReason = !isBlocked && isStale ? staleReason : (!isBlocked && warned > 0 ? `${warned} 项待确认` : '');
  const prioritized = prioritizeChecksForSummary(checks, kind);
  const visibleChecks = prioritized.slice(0, 4);
  const expanded = kind === 'species' ? state.qaSpeciesExpanded : state.qaExpanded;
  const pills = visibleChecks
    .map((check) => {
      const level = check.level === 'block' ? 'block' : check.level === 'warn' ? 'warn' : 'pass';
      const icon = level === 'pass' ? '✓' : level === 'warn' ? '!' : '✕';
      return `<button type="button" class="qa-pill is-${level}" data-action="qa-pill" title="${escapeAttr(check.message || check.title || '')}"><span class="qa-pill-icon" aria-hidden="true">${icon}</span><span>${escapeHtml(qaPillLabel(check, kind))}</span></button>`;
    })
    .join('');
  const detail = expanded
    ? `<div class="qa-detail" id="qaDetail">
        <div class="qa-detail-head">
          <div class="qa-detail-title">完整体检明细 <span class="qa-counts tabular">通过 ${passed} · 提醒 ${warned} · 拦截 ${blocked} · 共 ${total} 项</span></div>
          ${rerunBtnHtml}
        </div>
        <div class="qa-check-list">${checks.map((check) => renderQaCheckRow(check)).join('')}</div>
      </div>`
    : '';
  mount.innerHTML = `
    <div class="qa-strip ${isBlocked ? 'is-block' : isStale ? 'is-stale' : ''}">
      <div class="qa-summary">
        <span class="qa-dot ${isBlocked ? 'is-block' : (isStale || warned > 0) ? 'is-warn' : ''}" aria-hidden="true"></span>
        <span class="tabular">${isStale ? `预审已过期 · 上次 ${passed}/${total}` : `机器预审 ${passed}/${total} 通过`}</span>
      </div>
      ${inlineReason ? `<div class="qa-block-reason" title="${escapeAttr(inlineReason)}">${escapeHtml(inlineReason)}</div>` : ''}
      ${warnReason ? `<div class="qa-warn-reason" title="${escapeAttr(warnReason)}">${escapeHtml(warnReason)}</div>` : ''}
      <div class="qa-pills" aria-label="机器预审项目">${pills}</div>
      <div class="qa-strip-actions">
        ${rerunBtnHtml}
        <button type="button" class="qa-expand" data-action="qa-toggle" aria-expanded="${expanded}" aria-controls="qaDetail">
          <span>全部 ${total} 项</span><span class="qa-chevron" aria-hidden="true">▾</span>
        </button>
      </div>
    </div>
    ${detail}`;
}

function scrollQaDetailIntoView() {
  const detail = $('#qaDetail');
  if (!detail || typeof detail.scrollIntoView !== 'function') return;
  detail.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

function renderRejectionNote() {
  const mount = $('#rejectionMount');
  if (!mount) return;
  const source = state.mode === 'species' ? activeSpecies() : activeJob();
  const rejections = Array.isArray(source?.rejections) ? source.rejections : [];
  const last = source?.lastRejection || rejections[rejections.length - 1] || null;
  if (!source || !last) {
    mount.innerHTML = '';
    return;
  }
  mount.innerHTML = `
    <div class="rejection-note" role="note">
      <span class="rejection-k">最近驳回退修</span>
      <span class="rejection-reason">${escapeHtml(last.reason || '')}</span>
      <span class="rejection-meta">${escapeHtml(last.rejectedBy || '')}${last.rejectedAt ? ` · ${escapeHtml(formatDateTime(last.rejectedAt))}` : ''}</span>
    </div>`;
}

/* ───────────────────────── 新花材自动建档卡 ───────────────── */

function ingredientThumbUrl(job, ingredient, assets) {
  if (!ingredient) return '';
  if (ingredient.isNewSpecies && ingredient.speciesId && assets.species?.[ingredient.speciesId]) {
    return assets.species[ingredient.speciesId];
  }
  if (ingredient.imageUrl) {
    const key = ingredient.speciesId || ingredient.name || '';
    return ingredient.isNewSpecies && ingredient.speciesId
      ? bust(job, 'specimen', ingredient.imageUrl, ingredient.speciesId)
      : bust(job, 'stem', ingredient.imageUrl, key);
  }
  if (ingredient.speciesId && assets.stemImages?.[ingredient.speciesId]) {
    return assets.stemImages[ingredient.speciesId];
  }
  return '';
}

function renderNewSpecies() {
  const mount = $('#newSpeciesMount');
  if (!mount) return;
  if (state.mode === 'species') {
    mount.innerHTML = '';
    return;
  }
  const job = activeJob();
  const list = Array.isArray(job?.newSpecies) ? job.newSpecies : [];
  if (!job || list.length === 0) {
    mount.innerHTML = '';
    return;
  }
  const assets = buildAssets(job);
  mount.innerHTML = `
    <section class="ns-section" aria-label="新花材自动建档">
      <div class="ns-section-head">
        <span class="section-kicker">新花材自动建档</span>
        <span class="section-hint">自动收录进本任务词条，花束终审通过后自动沉淀进花材库并同步至单花百科</span>
      </div>
      ${list.map((sp, index) => renderNewSpeciesCard(job, sp, index, assets)).join('')}
    </section>`;
}

function renderNewSpeciesCard(job, sp, index, assets) {
  const id = sp.id || `species-${index}`;
  const pending = sp.reviewStatus === 'pending' || sp.needsReview === true;
  const imageUrl = assets.species?.[id] || '';
  const careStepsText = Array.isArray(sp.careSteps) ? sp.careSteps.join('\n') : '';
  const busyRegen = Boolean(state.busy[`specimen-regen:${id}`]);
  const busyReplace = Boolean(state.busy[`specimen-replace:${id}`]);
  const busyConfirm = Boolean(state.busy[`species-confirm:${id}`]);
  const meaningLen = Array.from(String(sp.meaningShort || '')).length;
  const petSafe = sp.petSafe === true;
  return `
    <article class="ns-card" data-species-id="${escapeAttr(id)}">
      <div class="ns-media">
        <div class="ns-thumb">${
          imageUrl
            ? `<img src="${escapeAttr(imageUrl)}" alt="${escapeAttr(sp.name || '新花材')} 白底标本图" draggable="false">`
            : '<span class="ns-thumb-empty">暂无标本图</span>'
        }</div>
        <div class="ns-media-actions">
          <input type="file" id="speciesReplace-${escapeAttr(id)}" class="sr-only" accept="image/*" data-upload="specimen" data-species-id="${escapeAttr(id)}" ${busyReplace ? 'disabled' : ''}>
          <label for="speciesReplace-${escapeAttr(id)}" class="mini-btn ${busyReplace ? 'is-disabled' : ''}">${busyReplace ? '上传中…' : '本地上传单花图'}</label>
        </div>
      </div>
      <div class="ns-body">
        <div class="ns-head">
          <div class="ns-title-group">
            <span class="ns-kicker">新花材</span>
            <span class="ns-name-preview">${escapeHtml(sp.name || '未命名')}</span>
            <span class="ns-status ${pending ? 'is-pending' : 'is-confirmed'}">${pending ? '待人工确认' : '已审定'}</span>
            <span class="ns-id tabular">${escapeHtml(id)}</span>
          </div>
          <div class="ns-head-actions">
            ${
              pending
                ? `<button type="button" class="mini-btn is-primary" data-action="species-confirm" data-species-id="${escapeAttr(id)}" ${busyConfirm ? 'disabled' : ''}>${busyConfirm ? '确认中…' : '确认词条无误'}</button>`
                : ''
            }
          </div>
        </div>
        <div class="ns-fields">
          <label class="field">
            <span class="field-label">花名</span>
            <input type="text" class="field-input" data-edit="species.${index}.name" value="${escapeAttr(sp.name || '')}" placeholder="如 飞燕草">
          </label>
          <label class="field">
            <span class="field-label">学名</span>
            <input type="text" class="field-input" data-edit="species.${index}.latin" value="${escapeAttr(sp.latin || '')}" placeholder="拉丁学名">
          </label>
          <label class="field">
            <span class="field-label">短花语 <em>4–6 字</em></span>
            <div class="input-counter-wrap">
              <input type="text" class="field-input" maxlength="6" data-edit="species.${index}.meaningShort" value="${escapeAttr(sp.meaningShort || '')}" placeholder="极简花语">
              <span class="counter">${meaningLen}/6</span>
            </div>
          </label>
          <div class="field field-switch">
            <span class="field-label">猫狗安全 <em>ASPCA</em></span>
            <label class="switch-label">
              <input type="checkbox" class="switch-input" data-edit="species.${index}.petSafe" ${petSafe ? 'checked' : ''} aria-label="该新花材是否对猫狗安全">
              <span class="switch-track" aria-hidden="true"><span class="switch-knob"></span></span>
              <span class="switch-text">${petSafe ? '对猫狗友好' : '需高处摆放 / 避免误食'}</span>
            </label>
          </div>
          <label class="field field-span2">
            <span class="field-label">猫狗安全说明</span>
            <input type="text" class="field-input" data-edit="species.${index}.petLabel" value="${escapeAttr(sp.petLabel || '')}" placeholder="如 对猫狗有毒，请高处摆放">
          </label>
          <label class="field field-span2">
            <span class="field-label">养花步骤 <em>每行一步，至少 3 步</em></span>
            <textarea class="field-input field-textarea" rows="3" data-edit="species.${index}.careSteps" placeholder="醒花、换水、摆放要点…">${escapeHtml(careStepsText)}</textarea>
          </label>
        </div>
        ${
          pending
            ? '<p class="ns-pending-note">该新花材词条尚未人工审定：核对花名、学名、短花语、猫狗安全说明与养护步骤后，点击「确认词条无误」消除黄灯。</p>'
            : ''
        }
      </div>
    </article>`;
}

/* ───────────────────────── 无框配方编辑区 ─────────────────── */

function renderPetSuggestionHTML(job) {
  const petSafe = job?.bouquet?.petSafe === true;
  const isArtificial = jobMaterialType(job) === 'artificial';
  const hasSuggestion = typeof job?.suggestedPetSafe === 'boolean';
  const suggested = isArtificial ? false : job?.suggestedPetSafe === true;
  const mismatch = isArtificial ? petSafe : hasSuggestion && suggested !== petSafe;
  const text = isArtificial
    ? '非植物工艺材质 · 不可标为猫狗友好'
    : hasSuggestion
      ? `系统 ASPCA 建议：${suggested ? '可标为猫狗友好' : '不建议标为猫狗友好'}`
      : '系统 ASPCA 建议：待预审计算';
  return `<span class="pet-suggestion">${escapeHtml(text)}</span>${
    mismatch ? ' <button type="button" class="inline-link" data-action="use-suggested-petsafe">采用系统建议</button>' : ''
  }`;
}

function renderToxicIngredientsHTML(job) {
  const list = Array.isArray(job?.toxicIngredients) ? job.toxicIngredients : [];
  if (!list.length) return '';
  const items = list
    .map((entry) => {
      const isDanger = entry.severity === 'danger';
      const cls = isDanger ? 'toxic-chip is-danger' : 'toxic-chip is-warn';
      const label = `${isDanger ? '☠ 剧毒' : '⚠ 慎用'} · ${entry.name || entry.speciesId || '花材'}`;
      const title = entry.reason || (isDanger ? '对猫狗剧毒' : '养宠慎用');
      if (entry.speciesId) {
        return `<button type="button" class="${cls}" data-action="jump-to-species" data-species-id="${escapeAttr(entry.speciesId)}" title="${escapeAttr(title)}（点击直查单花百科）">${escapeHtml(label)}</button>`;
      }
      return `<span class="${cls}" title="${escapeAttr(title)}">${escapeHtml(label)}</span>`;
    })
    .join('');
  return `<div class="toxic-ingredients-bar" aria-label="具名非安全花材明细"><span class="toxic-bar-label">非安全花材：</span>${items}</div>`;
}

const SIZE_TIER_LABELS = Object.freeze({
  handheld: '小束',
  standard: '中束',
  grand: '大束',
});

const SIZE_TIER_SHORT_LABELS = Object.freeze({
  handheld: '小',
  standard: '中',
  grand: '大',
});

function resolveJobTaxonomyClient(job) {
  const computed = resolvePreviewTaxonomy(job);
  if (!job || typeof job !== 'object') return computed;
  const primaryForm = job.primaryForm || computed.primaryForm;
  if (primaryForm !== 'bouquet') {
    return {
      ...computed,
      primaryForm,
      subForm: job.subForm !== undefined ? job.subForm : computed.subForm,
      sizeTier: null,
      autoSizeTier: null,
      sizeTierOverride: null,
      displayFormLabel: job.displayFormLabel || computed.displayFormLabel,
    };
  }
  const hasExplicitOverride = Object.prototype.hasOwnProperty.call(job, 'sizeTierOverride')
    || Boolean(job.bouquet && Object.prototype.hasOwnProperty.call(job.bouquet, 'sizeTierOverride'));
  const rawOverride = job.bouquet && Object.prototype.hasOwnProperty.call(job.bouquet, 'sizeTierOverride')
    ? job.bouquet.sizeTierOverride
    : job.sizeTierOverride;
  const sizeTierOverride = hasExplicitOverride
    ? (['handheld', 'standard', 'grand'].includes(rawOverride) ? rawOverride : null)
    : computed.sizeTierOverride;
  const autoSizeTier = ['handheld', 'standard', 'grand'].includes(job.autoSizeTier)
    ? job.autoSizeTier
    : (computed.autoSizeTier || computed.sizeTier || 'standard');
  const sizeTier = sizeTierOverride || (['handheld', 'standard', 'grand'].includes(job.sizeTier) ? job.sizeTier : autoSizeTier);
  const subLabel = SIZE_TIER_LABELS[sizeTier] || computed.subLabel;
  return {
    ...computed,
    primaryForm: 'bouquet',
    subForm: sizeTier,
    sizeTier,
    autoSizeTier,
    sizeTierOverride,
    subLabel,
    fullLabel: subLabel || computed.fullLabel,
    displayFormLabel: subLabel ? `花束 · ${subLabel}` : (job.displayFormLabel || computed.displayFormLabel),
  };
}

function renderTaxonomyTagHTML(job) {
  const tax = resolveJobTaxonomyClient(job);
  if (tax.primaryForm === 'bouquet' && tax.sizeTierOverride) {
    const manualLabel = SIZE_TIER_LABELS[tax.sizeTierOverride] || tax.subLabel;
    const autoLabel = SIZE_TIER_LABELS[tax.autoSizeTier] || '中束';
    return `<span class="gallery-tag is-taxonomy is-manual-tier" title="已手动覆写为${escapeAttr(manualLabel)}（S1-v3 自动推荐：${escapeAttr(autoLabel)}）">手动·${escapeHtml(manualLabel)}</span>`;
  }
  return `<span class="gallery-tag is-taxonomy" title="小程序归属位置：${escapeAttr(tax.displayFormLabel)}">${escapeHtml(tax.displayFormLabel)}</span>`;
}

function renderSizeTierQuickBarHTML(job, { compact = true } = {}) {
  if (!job || !job.id) return '';
  const tax = resolveJobTaxonomyClient(job);
  if (tax.primaryForm !== 'bouquet') return '';
  const busy = Boolean(state.busy[`size-tier:${job.id}`]);
  const override = tax.sizeTierOverride;
  const autoTier = tax.autoSizeTier || tax.sizeTier || 'standard';
  const autoLabel = SIZE_TIER_LABELS[autoTier] || '中束';
  const autoBtnLabel = compact ? '自动' : `自动(${autoLabel})`;
  const buttons = [
    `<button type="button" class="size-tier-btn is-auto ${!override ? 'is-active' : ''}" data-action="set-size-tier" data-job-id="${escapeAttr(job.id)}" data-tier="" aria-pressed="${!override}" ${busy ? 'disabled' : ''} title="回退 S1-v3 自动推荐（${escapeAttr(autoLabel)}）">${escapeHtml(autoBtnLabel)}</button>`,
    ...(['handheld', 'standard', 'grand']).map((tier) => {
      const full = SIZE_TIER_LABELS[tier];
      const text = compact ? SIZE_TIER_SHORT_LABELS[tier] : full;
      const isOverrideActive = override === tier;
      const isAutoMatch = !override && autoTier === tier;
      return `<button type="button" class="size-tier-btn ${isOverrideActive ? 'is-active is-manual' : ''} ${isAutoMatch ? 'is-auto-match' : ''}" data-action="set-size-tier" data-job-id="${escapeAttr(job.id)}" data-tier="${tier}" aria-pressed="${isOverrideActive}" ${busy ? 'disabled' : ''} title="一键切为${escapeAttr(full)}（免重审即时生效）">${escapeHtml(text)}</button>`;
    }),
  ].join('');
  return `<div class="size-tier-bar ${compact ? 'is-compact' : 'is-detail'} ${override ? 'is-overridden' : ''} ${busy ? 'is-busy' : ''}" data-stop-card="1" data-size-tier-bar="${escapeAttr(job.id)}" role="group" aria-label="一键切换花束大小分档（免重审）">${buttons}</div>`;
}

function renderEditorTaxonomyHTML(job) {
  const tax = resolveJobTaxonomyClient(job);
  const manualPill = tax.primaryForm === 'bouquet' && tax.sizeTierOverride
    ? `<span class="size-tier-manual-pill" title="已手动覆写（自动推荐：${escapeAttr(SIZE_TIER_LABELS[tax.autoSizeTier] || '中束')}）">手动·${escapeHtml(SIZE_TIER_LABELS[tax.sizeTierOverride] || tax.subLabel)}</span>`
    : '';
  const quickBar = tax.primaryForm === 'bouquet'
    ? `<div class="editor-size-tier-row">${renderSizeTierQuickBarHTML(job, { compact: false })}<span class="editor-size-tier-note">免重审即时生效</span></div>`
    : '';
  return `<div class="editor-taxonomy-wrap" id="editorTaxonomyWrap"><div class="editor-taxonomy-hint" id="editorTaxonomyBadge" title="按束形、尺寸与命名映射的小程序展示归属">小程序归属：<strong>${escapeHtml(tax.displayFormLabel)}</strong>${manualPill}</div>${quickBar}</div>`;
}

function renderEditor() {
  const mount = $('#editorMount');
  if (!mount) return;
  if (state.mode === 'species') {
    renderSpeciesEditor(mount);
    return;
  }
  const job = activeJob();
  if (!job) {
    mount.innerHTML = '';
    return;
  }
  const bouquet = job.bouquet || {};
  const ingredients = Array.isArray(job.ingredients) ? job.ingredients : [];
  const assets = buildAssets(job);
  const grouped = ROLE_ORDER.map((role) => ({
    role,
    items: ingredients
      .map((ingredient, index) => ({ ingredient, index }))
      .filter((entry) => entry.ingredient && entry.ingredient.role === role),
  }));
  const rowsHtml = grouped
    .map(({ role, items }) =>
      items
        .map(({ ingredient, index }) => {
          const thumb = ingredientThumbUrl(job, ingredient, assets);
          return `
            <div class="ing-row">
              <span class="ing-role">${ROLE_LABELS[role]}</span>
              <span class="ing-thumb">${
                thumb
                  ? `<img src="${escapeAttr(thumb)}" alt="" draggable="false">`
                  : '<span class="ing-thumb-empty" aria-hidden="true"></span>'
              }</span>
              <input type="text" class="field-input ing-name" list="catalog-names" data-edit="ingredient.${index}.name" value="${escapeAttr(ingredient.name || '')}" placeholder="花材名称" aria-label="${ROLE_LABELS[role]}花材名称">
              <button type="button" class="ing-remove" data-action="remove-ingredient" data-index="${index}" aria-label="删除${escapeAttr(ingredient.name || '花材')}" title="删除此行">×</button>
            </div>`;
        })
        .join(''),
    )
    .join('');
  const materialType = jobMaterialType(job);
  const isArtificial = materialType === 'artificial';
  const emptyRows = ingredients.length === 0
    ? isArtificial
      ? '<div class="ing-empty is-artificial">仿真工艺花束不入花鉴单花母库，可保持空配料直接保存与审定。</div>'
      : '<div class="ing-empty">暂无花材，点击下方「+ 添加花材」开始配料。</div>'
    : '';
  const formEntries = Object.entries(FORM_LABELS);
  const rawForm = bouquet.form || '';
  const hasKnownNewForm = Object.prototype.hasOwnProperty.call(FORM_LABELS, rawForm);
  const mappedNewForm = rawForm ? normalizeFormValue(rawForm, bouquet.wrappingStyle) : 'creative-bouquet';
  const legacyFormOption = rawForm && !hasKnownNewForm
    ? `<option value="${escapeAttr(rawForm)}" selected>${escapeHtml(LEGACY_FORM_LABELS[rawForm] || `旧形态 (${rawForm})`)} → 建议改选「${escapeHtml(FORM_LABELS[mappedNewForm] || mappedNewForm)}」</option>`
    : '';
  const petSafe = bouquet.petSafe === true;
  const dailyLight = bouquet.dailyLight === true;
  const shortLen = Array.from(String(bouquet.shortName || '')).length;
  const mismatch = isArtificial
    ? petSafe
    : typeof job.suggestedPetSafe === 'boolean' && (job.suggestedPetSafe === true) !== petSafe;
  mount.innerHTML = `
    <section class="editor-section" aria-label="花束信息与配方精修">
      <div class="editor-top">
        <label class="title-field">
          <span class="field-label">花束全称</span>
          <input type="text" class="bouquet-title-input" data-edit="bouquet.name" value="${escapeAttr(bouquet.name || '')}" placeholder="给这束花起一个完整的名字">
        </label>
        <div class="meta-controls">
          <label class="mini-field">
            <span class="field-label">短名 <em>≤10 字</em></span>
            <span class="input-wrap">
              <input type="text" class="field-input" maxlength="10" data-edit="bouquet.shortName" value="${escapeAttr(bouquet.shortName || '')}" placeholder="货架短名">
              <span class="counter">${shortLen}/10</span>
            </span>
          </label>
          <div class="mini-field">
            <label class="field-label" for="editorFormSelect">束形</label>
            <select id="editorFormSelect" class="field-input field-select" data-edit="bouquet.form">
              ${legacyFormOption}${formEntries.map(([value, label]) => `<option value="${escapeAttr(value)}" ${rawForm === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
            </select>
            ${renderEditorTaxonomyHTML(job)}
          </div>
          <div class="mini-field switch-field">
            <span class="field-label">日常轻束</span>
            <div class="pet-control">
              <label class="switch-label">
                <input type="checkbox" class="switch-input" data-edit="bouquet.dailyLight" ${dailyLight ? 'checked' : ''} aria-label="是否为日常轻束">
                <span class="switch-track" aria-hidden="true"><span class="switch-knob"></span></span>
                <span class="switch-text" id="dailyLightText">${dailyLight ? '日常轻束' : '常规花束'}</span>
              </label>
            </div>
          </div>
          <div class="mini-field pet-field">
            <span class="field-label">猫狗友好</span>
            <div class="pet-control">
              <label class="switch-label">
                <input type="checkbox" class="switch-input" data-edit="bouquet.petSafe" ${petSafe ? 'checked' : ''} aria-label="整束花材是否对猫狗友好">
                <span class="switch-track" aria-hidden="true"><span class="switch-knob"></span></span>
                <span class="switch-text" id="petSwitchText">${petSafe ? '已标为友好' : '需高处摆放'}</span>
              </label>
            </div>
            <div class="pet-hint ${mismatch ? 'is-mismatch' : ''}" id="petSuggestionBox">${renderPetSuggestionHTML(job)}</div>
          </div>
        </div>
        ${renderToxicIngredientsHTML(job)}
      </div>
      <div class="editor-columns">
        <div class="ingredients-panel">
          <div class="panel-head">
            <span class="panel-title">花材与叶材配方${isArtificial ? ' <span class="job-pill is-artificial">仿真工艺·不入花鉴</span>' : ''}</span>
            <span class="panel-hint tabular">${isArtificial ? '仿真花束允许空配料，自动隔离花鉴单花库' : `共 ${ingredients.length} 项 · 仅记花材品种与角色，修改自动保存并重跑预审`}</span>
          </div>
          <div class="ing-list">${rowsHtml}${emptyRows}</div>
          <div class="ing-add-row">
            <select class="role-select" id="addIngredientRole" aria-label="新增花材所属角色">
              ${ROLE_ORDER.map((role) => `<option value="${role}" ${role === 'secondary' ? 'selected' : ''}>${ROLE_LABELS[role]}</option>`).join('')}
            </select>
            <button type="button" class="ghost-add" data-action="add-ingredient">+ 添加花材</button>
          </div>
        </div>
        <div class="greeting-panel">
          <div class="greeting-card">
            <div class="greeting-head">
              <span class="greeting-title">推荐语 <em>aiReason</em></span>
              <span class="greeting-hint">用于挑花与配方说明</span>
            </div>
            <textarea class="reason-input" data-edit="bouquet.aiReason" rows="4" placeholder="一句克制、有画面感的推荐理由…">${escapeHtml(bouquet.aiReason || '')}</textarea>
            <div class="greeting-divider"></div>
            <details class="prompt-details" ${job.authorCaption || job.sourceMeta?.postUrl ? 'open' : ''}>
              <summary class="prompt-summary">
                <span class="greeting-title is-sub">原帖作者文案 <em>仅内部参考</em></span>
                <span class="greeting-hint">${job.sourceMeta?.handle ? escapeHtml('@' + String(job.sourceMeta.handle).replace(/^@/, '')) : '不展示给小程序用户'}</span>
              </summary>
              <textarea class="reason-input prompt-input" data-edit="job.authorCaption" rows="3" placeholder="可粘贴原帖作者配文、标签或花材说明，辅助补全中文花束信息…">${escapeHtml(job.authorCaption || '')}</textarea>
            </details>
          </div>
        </div>
      </div>
      ${renderCurationDetailsHTML(job)}
    </section>`;
}

function renderCurationSelectOptions(options, currentValue) {
  const val = currentValue || '';
  return options
    .map(([value, label]) => `<option value="${escapeAttr(value)}" ${val === value ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

function editorialTodayIso() {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function jobEditorialMeta(job) {
  if (!job || (typeof jobMaterialType === 'function' && jobMaterialType(job) === 'artificial')) {
    return { boost: 0, startDate: '', endDate: '', status: 'none' };
  }
  const b = job.bouquet || {};
  const rawBoost = Number(b.editorialBoost ?? job.editorialBoost ?? 0);
  const boost = rawBoost === 2 ? 2 : rawBoost === 1 ? 1 : 0;
  if (!boost) return { boost: 0, startDate: '', endDate: '', status: 'none' };
  const startDate = String(b.editorialStartDate ?? job.editorialStartDate ?? '').trim();
  const endDate = String(b.editorialEndDate ?? job.editorialEndDate ?? '').trim();
  const today = editorialTodayIso();
  let status = 'active';
  if (startDate && today < startDate) status = 'scheduled';
  else if (endDate && today > endDate) status = 'expired';
  return { boost, startDate, endDate, status };
}

function editorialDateRangeLabel(startDate, endDate) {
  if (startDate && endDate) return `${startDate} ~ ${endDate}`;
  if (startDate) return `${startDate} 起长期有效`;
  if (endDate) return `即日起至 ${endDate}`;
  return '长期有效';
}

function renderEditorialBadgeHTML(job, { pill = false } = {}) {
  const ed = jobEditorialMeta(job);
  if (!ed.boost || ed.status === 'none') return '';
  const range = editorialDateRangeLabel(ed.startDate, ed.endDate);
  let label = ed.boost === 2 ? '★ 强推' : '★ 主推';
  let cls = ed.boost === 2 ? 'is-editorial-strong' : 'is-editorial-active';
  let title = `${ed.boost === 2 ? '首页强推（+2）' : '主推加权（+1）'} · 生效中（${range}）`;
  if (ed.status === 'scheduled') {
    label = '★ 排期中';
    cls = 'is-editorial-scheduled';
    title = `排期待生效（${range}）`;
  } else if (ed.status === 'expired') {
    label = '★ 已过期';
    cls = 'is-editorial-expired';
    title = `排期已过期（${range}），小程序端已自动回落常规`;
  }
  const baseCls = pill ? 'job-pill' : 'gallery-editorial-badge';
  return `<span class="${baseCls} ${cls}" title="${escapeAttr(title)}">${escapeHtml(label)}</span>`;
}

function renderCurationDetailsHTML(job) {
  const bouquet = job?.bouquet || {};
  const clusterKey = jobClusterKey(job);
  const clusterSize = jobClusterSize(job);
  const materialVal = jobMaterialType(job);
  const isArtificial = materialVal === 'artificial';
  const plushieVal = bouquet.plushiePlacement || jobPlushiePlacement(job) || '';
  const paletteVal = bouquet.wrappingPalette || job.wrappingPalette || '';
  const styleVal = bouquet.wrappingStyle || job.wrappingStyle || '';
  const tierVal = bouquet.shelfTier || job.shelfTier || '';
  const editorial = jobEditorialMeta(job);
  const editorialBusy = Boolean(state.busy[`editorial:${job.id}`]);
  const editorialPill = renderEditorialBadgeHTML(job, { pill: true });
  const boostOpts = (typeof EDITORIAL_BOOST_OPTIONS !== 'undefined'
    ? EDITORIAL_BOOST_OPTIONS
    : [[0, '常规（0）'], [1, '主推加权（+1）'], [2, '首页强推（+2）']]
  )
    .map(([v, label]) => `<option value="${v}" ${editorial.boost === v ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
  const shouldOpen = state.curationDetailsOpen || plushieVal === 'detached' || isArtificial || editorial.boost > 0;
  const focusScope = state.leftTab === 'published' && state.publishedView === 'grid' ? 'gallery' : 'queue';
  return `
    <details class="curation-details" id="curationDetails" ${shouldOpen ? 'open' : ''}>
      <summary class="curation-summary">
        <span class="curation-summary-left">
          <span class="curation-summary-title">内部策展排序</span>
          <span class="curation-summary-note">仅后台打散与材质分流用，不对小程序用户展示</span>
        </span>
        <span class="curation-summary-badges">
          ${editorialPill}
          ${isArtificial ? '<span class="job-pill is-artificial">仿真工艺·不入花鉴</span>' : materialVal === 'dried-preserved' ? '<span class="job-pill is-dried">干花·永生</span>' : ''}
          ${plushieVal === 'detached' ? '<span class="job-pill is-danger">⚠ 外置玩偶拦截</span>' : ''}
          ${clusterSize >= 2 ? `<span class="job-pill is-cluster tabular">同主花 ×${clusterSize}</span>` : ''}
          <span class="curation-chevron" aria-hidden="true">▾</span>
        </span>
      </summary>
      <div class="curation-body">
        <div class="curation-readonly-row">
          <div class="curation-readonly-item">
            <span class="field-label">相似簇 <em>clusterKey</em></span>
            <span class="curation-cluster-code" id="curationClusterKey">${escapeHtml(clusterKey || '—')}</span>
          </div>
          <div class="curation-readonly-item is-size">
            <span class="field-label">同簇规模</span>
            <span class="curation-cluster-size tabular" id="curationClusterSize">${clusterSize} 款</span>
          </div>
          ${
            clusterSize >= 2 && clusterKey
              ? `<button type="button" class="btn-ghost curation-focus-btn" data-action="focus-cluster" data-scope="${focusScope}" data-cluster-key="${escapeAttr(clusterKey)}">查看同簇 ${clusterSize} 款</button>`
              : ''
          }
        </div>
        <div class="curation-grid">
          <label class="mini-field">
            <span class="field-label">花束材质 <em>materialType</em></span>
            <select class="field-input field-select" data-edit="bouquet.materialType">
              ${renderCurationSelectOptions(MATERIAL_TYPE_OPTIONS, materialVal)}
            </select>
          </label>
          <label class="mini-field">
            <span class="field-label">玩偶位置 <em>plushiePlacement</em></span>
            <select class="field-input field-select" data-edit="bouquet.plushiePlacement">
              ${renderCurationSelectOptions(PLUSHIE_PLACEMENT_OPTIONS, plushieVal)}
            </select>
          </label>
          <label class="mini-field">
            <span class="field-label">内部包装色系 <em>wrappingPalette</em></span>
            <select class="field-input field-select" data-edit="bouquet.wrappingPalette">
              ${renderCurationSelectOptions(WRAPPING_PALETTE_OPTIONS, paletteVal)}
            </select>
          </label>
          <label class="mini-field">
            <span class="field-label">内部包装风格 <em>wrappingStyle</em></span>
            <select class="field-input field-select" data-edit="bouquet.wrappingStyle">
              ${renderCurationSelectOptions(WRAPPING_STYLE_OPTIONS, styleVal)}
            </select>
          </label>
          <label class="mini-field">
            <span class="field-label">货架层级 <em>shelfTier</em></span>
            <select class="field-input field-select" data-edit="bouquet.shelfTier">
              ${renderCurationSelectOptions(SHELF_TIER_OPTIONS, tierVal)}
            </select>
          </label>
        </div>
        <div class="editorial-schedule-card" id="editorialSchedulePanel" data-job-id="${escapeAttr(job.id)}">
          <div class="editorial-schedule-head">
            <div class="editorial-schedule-title-wrap">
              <span class="editorial-schedule-title">首页主推排期（免重审）</span>
              ${editorialPill}
            </div>
            <button type="button" class="btn-editorial-save" data-action="save-editorial" ${isArtificial || editorialBusy ? 'disabled' : ''}>${editorialBusy ? '保存中…' : '保存主推（免重审）'}</button>
          </div>
          ${isArtificial ? '<p class="editorial-schedule-warn">仿真花不可设为首页主推</p>' : ''}
          <div class="editorial-schedule-grid">
            <label class="mini-field">
              <span class="field-label">主推权重 <em>editorialBoost</em></span>
              <select class="field-input field-select" data-editorial-input="editorialBoost" ${isArtificial ? 'disabled' : ''}>
                ${boostOpts}
              </select>
            </label>
            <label class="mini-field">
              <span class="field-label">生效开始日</span>
              <input type="date" class="field-input" data-editorial-input="editorialStartDate" value="${escapeAttr(editorial.boost > 0 ? editorial.startDate : '')}" ${isArtificial || editorial.boost === 0 ? 'disabled' : ''}>
            </label>
            <label class="mini-field">
              <span class="field-label">生效截止日</span>
              <input type="date" class="field-input" data-editorial-input="editorialEndDate" value="${escapeAttr(editorial.boost > 0 ? editorial.endDate : '')}" ${isArtificial || editorial.boost === 0 ? 'disabled' : ''}>
            </label>
          </div>
          <p class="editorial-schedule-hint">留空表示长期有效，过期后小程序端自动回落常规</p>
        </div>
      </div>
    </details>`;
}

function speciesPetSwitchText(petSafe) {
  return petSafe ? '对猫狗友好' : '需高处摆放 / 避免误食';
}

function renderSpeciesEditor(mount) {
  const sp = activeSpecies();
  if (!sp) {
    mount.innerHTML = '';
    return;
  }
  const peakMonths = Array.isArray(sp.peakMonths) ? sp.peakMonths.map(Number) : [];
  const meaningLen = Array.from(String(sp.meaningShort || '')).length;
  const petSafe = sp.petSafe === true;
  const category = sp.category === 'foliage' ? 'foliage' : 'cut-flower';
  const difficulty = CARE_DIFFICULTIES.includes(sp.careDifficulty) ? sp.careDifficulty : '日常照料';
  const giftText = Array.isArray(sp.giftFor) ? sp.giftFor.join('、') : '';
  const buyingText = Array.isArray(sp.buyingTips) ? sp.buyingTips.join('\n') : '';
  const careText = Array.isArray(sp.careSteps) ? sp.careSteps.join('\n') : '';
  const monthPills = Array.from({ length: 12 }, (_, i) => i + 1)
    .map((month) => {
      const active = peakMonths.includes(month);
      return `<button type="button" class="month-pill ${active ? 'active' : ''}" data-action="toggle-peak-month" data-month="${month}" aria-pressed="${active}">${month}月</button>`;
    })
    .join('');
  mount.innerHTML = `
    <section class="editor-section species-editor" aria-label="花材百科与花鉴精修">
      <div class="species-editor-head">
        <span class="section-kicker">花鉴百科精修</span>
        <span class="section-hint">无框编辑实时同步右侧 Flora 单花图鉴百科，修改后自动保存并重跑单花预审</span>
      </div>
      <div class="sp-form-grid">
        <label class="field">
          <span class="field-label">花名</span>
          <input type="text" class="field-input" data-species-edit="name" value="${escapeAttr(sp.name || '')}" placeholder="如 玫瑰">
        </label>
        <label class="field">
          <span class="field-label">学名</span>
          <input type="text" class="field-input" data-species-edit="latin" value="${escapeAttr(sp.latin || '')}" placeholder="拉丁学名">
        </label>
        <label class="field">
          <span class="field-label">分类</span>
          <select class="field-input field-select" data-species-edit="category">
            <option value="cut-flower" ${category === 'cut-flower' ? 'selected' : ''}>鲜切花 cut-flower</option>
            <option value="foliage" ${category === 'foliage' ? 'selected' : ''}>绿枝叶材 foliage</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">养护难度</span>
          <select class="field-input field-select" data-species-edit="careDifficulty">
            ${CARE_DIFFICULTIES.map((item) => `<option value="${escapeAttr(item)}" ${difficulty === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}
          </select>
        </label>
        <label class="field field-span2">
          <span class="field-label">应季描述</span>
          <input type="text" class="field-input" data-species-edit="season" value="${escapeAttr(sp.season || '')}" placeholder="如 春夏应季 4–8 月 / 四季稳定供应">
        </label>
        <div class="field field-span2">
          <span class="field-label">高峰月份 <em>1–12 多选</em></span>
          <div class="month-pills" role="group" aria-label="高峰月份多选">${monthPills}</div>
        </div>
        <label class="field">
          <span class="field-label">花香</span>
          <input type="text" class="field-input" data-species-edit="scent" value="${escapeAttr(sp.scent || '')}" placeholder="如 淡玫瑰花果香">
        </label>
        <label class="field">
          <span class="field-label">瓶插期</span>
          <input type="text" class="field-input" data-species-edit="vaseLife" value="${escapeAttr(sp.vaseLife || '')}" placeholder="如 瓶插 5–8 天">
        </label>
        <div class="field field-span2 species-pet-field">
          <span class="field-label">ASPCA 猫狗安全</span>
          <label class="switch-label">
            <input type="checkbox" class="switch-input" data-species-edit="petSafe" ${petSafe ? 'checked' : ''} aria-label="该花材是否对猫狗安全">
            <span class="switch-track" aria-hidden="true"><span class="switch-knob"></span></span>
            <span class="switch-text" id="speciesPetSwitchText">${escapeHtml(speciesPetSwitchText(petSafe))}</span>
          </label>
          <p class="field-note">依据 ASPCA 毒理库精确匹配物种；误标为友好会触发红灯拦截，请按真实物种修正。</p>
        </div>
        <label class="field field-span2">
          <span class="field-label">猫狗安全说明 <em>petLabel</em></span>
          <input type="text" class="field-input" data-species-edit="petLabel" value="${escapeAttr(sp.petLabel || '')}" placeholder="如 对猫狗友好 / 对猫狗有毒，请高处摆放">
        </label>
      </div>
      <div class="species-editor-columns">
        <div class="species-encyclopedia-panel">
          <div class="greeting-head">
            <span class="greeting-title"><span class="greeting-ico" aria-hidden="true">✎</span>花语与花鉴档案</span>
            <span class="greeting-hint">同步右侧单花图鉴百科</span>
          </div>
          <div class="sp-form-grid sp-form-grid-compact">
            <label class="field field-span2">
              <span class="field-label">短花语 <em>4–6 字</em></span>
              <div class="input-counter-wrap">
                <input type="text" class="field-input" maxlength="6" data-species-edit="meaningShort" value="${escapeAttr(sp.meaningShort || '')}" placeholder="极简花语">
                <span class="counter">${meaningLen}/6</span>
              </div>
            </label>
            <label class="field field-span2">
              <span class="field-label">花语故事 <em>20–120 字</em></span>
              <textarea class="field-input field-textarea" rows="3" data-species-edit="story" placeholder="克制完整的花语故事…">${escapeHtml(sp.story || sp.meaning || '')}</textarea>
            </label>
            <label class="field">
              <span class="field-label">对应星座 <em>可选 · 仅公认传统花填写</em></span>
              <input type="text" class="field-input" data-species-edit="zodiac" value="${escapeAttr(sp.zodiac || '')}" placeholder="留空自动隐藏，如 金牛座 · 天秤座">
            </label>
            <label class="field">
              <span class="field-label">传统诞生月 <em>可选 · 仅公认传统花填写</em></span>
              <input type="text" class="field-input" data-species-edit="birthMonth" value="${escapeAttr(sp.birthMonth || '')}" placeholder="留空自动隐藏，如 六月诞生花">
            </label>
            <label class="field field-span2">
              <span class="field-label">适合送谁 <em>顿号或逗号分隔</em></span>
              <input type="text" class="field-input" data-species-edit="giftFor" value="${escapeAttr(giftText)}" placeholder="如 恋人告白、纪念日、重要偏爱">
            </label>
            <label class="field field-span2">
              <span class="field-label">挑花建议 <em>每行一条</em></span>
              <textarea class="field-input field-textarea" rows="2" data-species-edit="buyingTips" placeholder="怎么挑新鲜…">${escapeHtml(buyingText)}</textarea>
            </label>
            <label class="field field-span2">
              <span class="field-label">养护 3 步 <em>每行一步，至少 3 步</em></span>
              <textarea class="field-input field-textarea" rows="3" data-species-edit="careSteps" placeholder="醒花、换水、摆放要点…">${escapeHtml(careText)}</textarea>
            </label>
          </div>
        </div>
      </div>
    </section>`;
}

function renderSpeciesRelatedBouquets() {
  const mount = $('#relatedBouquetsMount');
  if (!mount) return;
  if (state.mode !== 'species') {
    mount.innerHTML = '';
    return;
  }
  const sp = activeSpecies();
  if (!sp) {
    mount.innerHTML = '';
    return;
  }
  const total = Number(sp.relatedBouquetTotal ?? sp.bouquetCount ?? 0);
  const list = Array.isArray(sp.relatedBouquets) ? sp.relatedBouquets : [];
  if (!sp._hasFullDetail && total > 0 && list.length === 0) {
    mount.innerHTML = `
      <section class="related-bouquets-section" aria-label="单花关联花束反查">
        <div class="related-bouquets-head">
          <h2 class="section-kicker">出现在 <span class="tabular">${total}</span> 束花束中</h2>
          <span class="section-hint">正在加载关联花束…</span>
        </div>
      </section>`;
    return;
  }
  const cardsHtml = list.length
    ? `<div class="related-bouquets-grid">${list
        .map((item) => {
          const name = item.shortName || item.name || item.id;
          const formLabel = item.displayFormLabel || resolvePreviewTaxonomy(item).displayFormLabel;
          const pub = isPublishedStatus(item.status);
          return `<button type="button" class="related-bouquet-card" data-action="open-related-bouquet" data-job-id="${escapeAttr(item.id)}" data-status="${escapeAttr(item.status || '')}" title="点击直跳花束「${escapeAttr(name)}」精修">
            <span class="related-bouquet-thumb">${
              item.thumbUrl
                ? `<img src="${escapeAttr(item.thumbUrl)}" alt="${escapeAttr(name)}" loading="lazy" decoding="async" draggable="false">`
                : `<span class="gallery-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
            }</span>
            <span class="related-bouquet-meta">
              <span class="related-bouquet-name">${escapeHtml(name)}</span>
              <span class="related-bouquet-tags">
                <span class="gallery-tag is-taxonomy">${escapeHtml(formLabel)}</span>
                <span class="gallery-tag ${pub ? 'is-lime' : 'is-warn'}">${pub ? '已发布' : '待终审'}</span>
              </span>
            </span>
          </button>`;
        })
        .join('')}</div>`
    : '<div class="related-bouquets-empty">当前花束库中暂无引用该单花的非仿真花束。</div>';
  mount.innerHTML = `
    <section class="related-bouquets-section" aria-label="单花关联花束反查">
      <div class="related-bouquets-head">
        <div class="related-bouquets-title-group">
          <h2 class="section-kicker">出现在 <span class="tabular">${total}</span> 束花束中</h2>
          <span class="section-hint">${list.length < total ? `展示前 ${list.length} 束 · 点击卡片直跳花束精修` : '点击任意卡片直跳花束精修'}</span>
        </div>
        ${
          total > 0
            ? `<button type="button" class="btn-ghost related-bouquets-all-btn" data-action="view-species-bouquets" data-species-id="${escapeAttr(sp.id)}" data-species-name="${escapeAttr(sp.name || sp.id)}">在花束库查看全部 <span class="tabular">${total}</span> 束 →</button>`
            : ''
        }
      </div>
      ${cardsHtml}
    </section>`;
}

/* ───────────────────────── 签核动作条 ─────────────────────── */

function saveStatusText(record, saveState) {
  if (record && saveState && saveState.id && saveState.id !== record.id) {
    return record.updatedAt ? `已保存 ${formatTimeLabel(record.updatedAt)}` : '所有修改已保存';
  }
  if (saveState?.status === 'pending') return '有修改待保存…';
  if (saveState?.status === 'saving') return '正在保存修改…';
  if (saveState?.status === 'error') return `保存失败：${saveState.message || '请重试'}`;
  if (saveState?.status === 'saved') return `已自动保存 ${formatTimeLabel(saveState.at)}`;
  return record?.updatedAt ? `已保存 ${formatTimeLabel(record.updatedAt)}` : '所有修改已保存';
}

function saveDotClass(saveState) {
  const status = saveState?.status;
  if (status === 'pending' || status === 'saving') return 'is-pending';
  if (status === 'error') return 'is-error';
  return '';
}

function updateSaveStatusUI() {
  const isSpecies = state.mode === 'species';
  const record = isSpecies ? activeSpecies() : activeJob();
  const saveState = isSpecies ? state.speciesSaveState : state.saveState;
  const el = $('#saveStatus');
  if (el) el.textContent = saveStatusText(record, saveState);
  const dot = $('#saveDot');
  if (dot) dot.className = `save-dot ${saveDotClass(saveState)}`;
}

function renderActionBar() {
  const bar = $('#actionBar');
  if (!bar) return;
  if (isGalleryView()) {
    bar.innerHTML = '';
    return;
  }
  if (state.mode === 'species') {
    renderSpeciesActionBar(bar);
    return;
  }
  const job = activeJob();
  if (!job) {
    bar.innerHTML = '';
    return;
  }
  if (isPublishedJob(job)) {
    renderPublishedJobActionBar(bar, job);
    return;
  }
  renderStandardActionBar(bar, {
    item: job,
    summary: job.qa?.summary,
    exportPathId: job.id,
    saveState: state.saveState,
    approveAction: 'approve-export',
    approveBusyKey: 'approve',
    openExportAction: 'open-export',
    openExportBusyKey: 'open-export',
    published: false,
    fixVerb: '修复',
    readyText: '机器预审通过，可发布并生成标准资产包',
    waitingText: '等待机器预审结果…',
    approveReadyTitle: '通过终审并发布标准资产包',
  });
}

function renderStandardActionBar(bar, config) {
  const {
    item,
    summary,
    exportPathId,
    saveState,
    approveAction,
    approveBusyKey,
    openExportAction,
    openExportBusyKey,
    published,
    fixVerb,
    readyText,
    waitingText,
    approveReadyTitle,
    rejectTitle = '',
    includeWarnInTitle = true,
  } = config;
  const blocked = Number(summary?.blocked) || 0;
  const warned = Number(summary?.warned) || 0;
  const canApprove = item.canApprove === true;
  const exportsList = Array.isArray(item.exports) ? item.exports : [];
  const lastExport = item.latestExport || exportsList[exportsList.length - 1] || null;
  const busyApprove = Boolean(state.busy[approveBusyKey]);
  let exportLine = '';
  if (lastExport) {
    const relative = exportPathLabel(lastExport.packageDir, exportPathId, lastExport.version);
    const fullPath = exportPathFull(lastExport.packageDir, exportPathId, lastExport.version);
    const finderBtn = !published && openExportAction
      ? `\n      <button type="button" class="inline-link finder-link" data-action="${openExportAction}" ${state.busy[openExportBusyKey] ? 'disabled' : ''}>${state.busy[openExportBusyKey] ? '打开中…' : '在 Finder 打开'}</button>`
      : '';
    exportLine = `<span class="export-path" title="${escapeAttr(fullPath)}">最近导出 <strong class="tabular">v${escapeAttr(lastExport.version)}</strong> · <code>${escapeHtml(relative)}</code></span>${finderBtn}`;
  } else if (item.qaStale) {
    exportLine = '<span class="action-hint is-warn">预审缓存已过期，请点击上方「重跑预审」刷新后再发布</span>';
  } else if (blocked > 0) {
    exportLine = `<span class="action-hint is-danger">存在 ${blocked} 项红灯拦截，需先${fixVerb}后再${published ? '更新发布' : '发布'}</span>`;
  } else if (warned > 0) {
    exportLine = `<span class="action-hint is-warn">存在 ${warned} 项待确认提醒，处理后即可${published ? '更新发布' : '发布'}</span>`;
  } else if (published) {
    const publishInfo = detailPublishInfo(item);
    exportLine = publishInfo.kind === 'base'
      ? '<span class="action-hint is-ok">Flora 线上基准 · 可继续编辑后更新发布为新版本</span>'
      : '<span class="action-hint is-ok">已发布 · 可继续编辑后更新发布</span>';
  } else if (canApprove) {
    exportLine = `<span class="action-hint is-ok">${readyText}</span>`;
  } else {
    exportLine = `<span class="action-hint">${waitingText}</span>`;
  }
  const suffix = published ? '更新发布' : '发布';
  const approveTitle = !canApprove
    ? blocked > 0
      ? `存在红灯拦截项，请先${fixVerb}后再${suffix}`
      : includeWarnInTitle && warned > 0
        ? `存在待确认提醒，请先处理后再${suffix}`
        : `机器预审尚未通过，暂不可${suffix}`
    : approveReadyTitle;
  const busyUnpublish = Boolean(state.busy['unpublish']);
  const leftBtn = published
    ? `<button type="button" class="btn-ghost unpublish-btn" data-action="unpublish-item" ${busyUnpublish ? 'disabled' : ''}>${busyUnpublish ? '撤回中…' : '撤回待审'}</button>`
    : `<button type="button" class="btn-ghost reject-btn" data-action="reject-open"${rejectTitle ? ` title="${escapeAttr(rejectTitle)}"` : ''}>驳回退修</button>`;
  const approveText = published
    ? (busyApprove ? '正在更新发布…' : '更新发布')
    : (busyApprove ? '发布中…' : '发布');
  bar.innerHTML = `
    <div class="action-left">
      ${leftBtn}
    </div>
    <div class="action-mid">
      <div class="action-line save-line">
        <span class="save-dot ${saveDotClass(saveState)}" id="saveDot" aria-hidden="true"></span>
        <span id="saveStatus">${escapeHtml(saveStatusText(item, saveState))}</span>
      </div>
      <div class="action-line export-line">${exportLine}</div>
    </div>
    <div class="action-right">
      <button type="button" class="btn-primary approve-btn" data-action="${approveAction}" ${!canApprove || busyApprove ? 'disabled' : ''} title="${escapeAttr(approveTitle)}">${approveText}</button>
    </div>`;
}

function renderPublishedJobActionBar(bar, job) {
  renderStandardActionBar(bar, {
    item: job,
    summary: job.qa?.summary,
    exportPathId: job.id,
    saveState: state.saveState,
    approveAction: 'approve-export',
    approveBusyKey: 'approve',
    published: true,
    fixVerb: '修复',
    approveReadyTitle: '导出新版本并保持已发布状态',
  });
}

function renderSpeciesActionBar(bar) {
  const sp = activeSpecies();
  if (!sp) {
    bar.innerHTML = '';
    return;
  }
  if (isPublishedSpecies(sp)) {
    renderPublishedSpeciesActionBar(bar, sp);
    return;
  }
  renderStandardActionBar(bar, {
    item: sp,
    summary: sp.qaReport?.summary,
    exportPathId: `species/${sp.id}`,
    saveState: state.speciesSaveState,
    approveAction: 'species-approve',
    approveBusyKey: 'species-approve',
    openExportAction: 'species-open-export',
    openExportBusyKey: 'species-open-export',
    published: false,
    fixVerb: '修正',
    readyText: '单花预审通过，可发布并导出单花标准包',
    waitingText: '等待单花机器预审结果…',
    approveReadyTitle: '通过终审并发布单花标准包',
    rejectTitle: '驳回到待退修状态',
    includeWarnInTitle: false,
  });
}

function renderPublishedSpeciesActionBar(bar, sp) {
  renderStandardActionBar(bar, {
    item: sp,
    summary: sp.qaReport?.summary,
    exportPathId: `species/${sp.id}`,
    saveState: state.speciesSaveState,
    approveAction: 'species-approve',
    approveBusyKey: 'species-approve',
    published: true,
    fixVerb: '修正',
    approveReadyTitle: '导出新版本并保持已发布状态',
  });
}

function renderReviewHead() {
  const backBtn = $('#publishedBackBtn');
  const badge = $('#publishedDetailBadge');
  const finderBtn = $('#publishedFinderBtn');
  const viewSwitch = $('#reviewViewSwitch');
  const navBar = $('#reviewNavBar');
  const shortcutBar = $('#reviewShortcutBar');
  const titleEl = $('#reviewTitle');
  const publishedDetail = state.leftTab === 'published' && state.publishedView === 'detail';
  const pendingBouquetDetail = state.mode === 'bouquet' && state.leftTab === 'pending' && state.pendingView === 'detail';
  const bouquetDetail = state.mode === 'bouquet' && (pendingBouquetDetail || publishedDetail);
  if (viewSwitch) {
    viewSwitch.hidden = !pendingBouquetDetail;
  }
  if (navBar) {
    if (bouquetDetail) {
      const list = filteredQueueJobs();
      const idx = list.findIndex((j) => j && j.id === state.activeJobId);
      const total = list.length;
      const posText = idx >= 0 ? `第 ${idx + 1} / ${total} 束` : `共 ${total} 束`;
      const prevDisabled = idx <= 0;
      const nextDisabled = idx < 0 || idx >= total - 1;
      navBar.hidden = false;
      navBar.innerHTML = `
        <button type="button" class="review-nav-btn" data-action="review-prev" ${prevDisabled ? 'disabled' : ''} title="上一束（← 或 K）">← 上一束</button>
        <span class="review-nav-pos tabular">${posText}</span>
        <button type="button" class="review-nav-btn" data-action="review-next" ${nextDisabled ? 'disabled' : ''} title="下一束（→ 或 J）">下一束 →</button>
        <button type="button" class="review-shortcut-toggle ${state.shortcutHintOpen ? 'active' : ''}" data-action="toggle-shortcut-hint" aria-expanded="${Boolean(state.shortcutHintOpen)}" title="展开或折叠键盘快捷键提示">⌨ 快捷键</button>`;
    } else {
      navBar.hidden = true;
      navBar.innerHTML = '';
    }
  }
  if (shortcutBar) {
    if (bouquetDetail && state.shortcutHintOpen) {
      shortcutBar.hidden = false;
      shortcutBar.innerHTML = `
        <span class="shortcut-chip"><kbd>←</kbd>/<kbd>→</kbd> 切束</span>
        <span class="shortcut-chip"><kbd>Space</kbd> 切原图</span>
        <span class="shortcut-chip"><kbd>A</kbd> 签核跳下束</span>
        <span class="shortcut-chip"><kbd>R</kbd> 驳回</span>
        <span class="shortcut-note">输入框聚焦或弹窗打开时自动静默 · 仿真花硬锁禁快捷签核</span>`;
    } else {
      shortcutBar.hidden = true;
      shortcutBar.innerHTML = '';
    }
  }
  if (pendingBouquetDetail) {
    if (backBtn) {
      backBtn.hidden = false;
      backBtn.textContent = '← 返回待终审网格';
    }
    if (badge) badge.hidden = true;
    if (finderBtn) finderBtn.hidden = true;
    if (titleEl) titleEl.textContent = '审片与配方精修';
    return;
  }
  if (!publishedDetail) {
    if (backBtn) backBtn.hidden = true;
    if (badge) badge.hidden = true;
    if (finderBtn) finderBtn.hidden = true;
    if (titleEl) titleEl.textContent = state.mode === 'species' ? '花材母库与百科精修' : '审片与配方精修';
    return;
  }
  const record = state.mode === 'species' ? activeSpecies() : activeJob();
  if (backBtn) {
    backBtn.hidden = false;
    backBtn.textContent = '← 返回已发布';
  }
  if (!record) {
    if (titleEl) titleEl.textContent = state.mode === 'species' ? '已发布花材' : '已发布花束';
    if (badge) badge.hidden = true;
    if (finderBtn) finderBtn.hidden = true;
    return;
  }
  if (titleEl) {
    titleEl.textContent =
      state.mode === 'species'
        ? record.name || '未命名花材'
        : record.bouquet?.shortName || record.bouquet?.name || '未命名花束';
  }
  if (badge) {
    const info = detailPublishInfo(record);
    badge.hidden = false;
    badge.textContent = info.label;
    badge.classList.toggle('is-base', info.kind === 'base');
    badge.classList.toggle('is-version', info.kind === 'version');
  }
  if (finderBtn) finderBtn.hidden = !hasExportRecord(record);
}

function renderCenter() {
  renderReviewHead();
  renderIsolationBanner();
  renderStage();
  renderQA();
  renderRejectionNote();
  renderEditor();
  renderNewSpecies();
  renderSpeciesRelatedBouquets();
  renderActionBar();
}

/* ───────────────────────── 右栏：手机实时预览 ─────────────── */

function renderPreviewTabs() {
  const mount = $('#previewTabs');
  const hint = $('#previewHint');
  if (state.mode === 'species') {
    if (mount) {
      mount.innerHTML = `<button type="button" class="pill-tab active" role="tab" aria-selected="true" data-action="preview-tab" data-tab="species">单花</button>`;
    }
    if (hint) hint.hidden = false;
    return;
  }
  if (hint) hint.hidden = true;
  if (!mount) return;
  mount.innerHTML = PREVIEW_TAB_DEFS.map(
    ([key, label]) =>
      `<button type="button" class="pill-tab ${state.previewTab === key ? 'active' : ''}" role="tab" aria-selected="${state.previewTab === key}" data-action="preview-tab" data-tab="${key}">${escapeHtml(label)}</button>`,
  ).join('');
}

function renderRight({ resetScroll = false } = {}) {
  renderPreviewTabs();
  const zoom = $('#phoneZoom');
  const bottom = $('#phoneBottom');
  const scroller = $('#phoneScroll');
  if (!zoom || !bottom || !scroller) return;
  const model = currentPreviewModel();
  if (!model) {
    zoom.innerHTML = `<div class="empty-workbench" style="margin:16px;padding:26px 14px;"><h2>暂无预览</h2><p>${
      state.mode === 'species'
        ? '创建或选择花材后，这里会实时同步 Flora 单花图鉴百科。'
        : '创建任务后，这里会实时同步 Flora 手机界面。'
    }</p></div>`;
    bottom.innerHTML = '';
    scroller.scrollTop = 0;
    return;
  }
  const html = renderPhoneHTML(model, {
    tab: state.mode === 'species' ? 'species' : state.previewTab,
    detailTab: state.previewDetailTab,
    speciesTab: state.previewSpeciesTab,
    saved: state.previewSaved,
  });
  const previousTop = scroller.scrollTop;
  zoom.innerHTML = html.content;
  bottom.innerHTML = html.bottom ? `<div class="phone-bottom-zoom">${html.bottom}</div>` : '';
  scroller.scrollTop = resetScroll ? 0 : previousTop;
}

function renderWorkspace({ resetPreviewScroll = false } = {}) {
  const workspace = document.querySelector('.workspace');
  const overview = state.mode === 'overview';
  const feedback = state.mode === 'feedback';
  const gallery = !overview && !feedback && isGalleryView();
  if (workspace) {
    workspace.classList.toggle('is-overview', overview);
    workspace.classList.toggle('is-feedback', feedback);
    workspace.classList.toggle('is-gallery', gallery);
  }
  const overviewView = $('#overviewView');
  if (overviewView) overviewView.hidden = !overview;
  const feedbackView = $('#feedbackView');
  if (feedbackView) feedbackView.hidden = !feedback;
  const galleryView = $('#galleryView');
  if (galleryView) galleryView.hidden = !gallery;
  if (overview) {
    if (typeof renderOverview === 'function') renderOverview();
    return;
  }
  if (feedback) {
    renderFeedbackView();
    return;
  }
  if (gallery) {
    renderGallery();
    return;
  }
  renderCenter();
  renderRight({ resetScroll: resetPreviewScroll });
}

function renderAll({ resetPreviewScroll = false } = {}) {
  renderTopbar();
  renderLeft();
  renderWorkspace({ resetPreviewScroll });
}

function refreshJobViews(jobId) {
  renderLeft();
  if (isGalleryView()) {
    renderGallery();
    return;
  }
  if (state.mode === 'bouquet' && state.activeJobId === jobId) {
    renderCenter();
    renderRight();
  }
}

function refreshSpeciesViews(speciesId) {
  renderLeft();
  if (isGalleryView()) {
    renderGallery();
    return;
  }
  if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
    renderCenter();
    renderRight();
  }
}

/* ───────────────────────── 用户来信收件箱（第 4 视图） ─────── */

const FEEDBACK_CATEGORY_LABELS = Object.freeze({
  feature: '想要新功能',
  flower: '找花建议',
  bug: '体验问题',
  other: '其他',
});

const FEEDBACK_STATUS_LABELS = Object.freeze({
  unread: '未读',
  read: '已读',
  archived: '已归档',
});

const FEEDBACK_STATUS_PILLS = Object.freeze([
  ['unread', '未读'],
  ['all', '全部'],
  ['read', '已读'],
  ['archived', '已归档'],
]);

function formatFeedbackDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function normalizeFeedbackNoteForPatch(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 200);
}

function renderFeedbackBadge() {
  const unread = Math.max(0, Number(state.feedback?.unreadBadge || 0));
  const dot = $('#feedbackUnreadDot');
  const count = $('#feedbackUnreadCount');
  if (dot) dot.hidden = unread <= 0;
  if (count) {
    count.hidden = unread <= 0;
    count.textContent = unread > 99 ? '99+' : String(unread);
  }
}

async function probeFeedbackUnreadCount() {
  if (!state.csrfToken || !state.feedback?.configured) return;
  try {
    const res = await apiFetch('/api/feedback?status=unread&limit=1', {
      method: 'GET',
      requireCsrf: true,
      headers: { Accept: 'application/json' },
    });
    if (res && res.ok !== false) {
      state.feedback.reachable = true;
      state.feedback.counts = res.counts || state.feedback.counts;
      state.feedback.unreadBadge = Number(res.counts?.unread || 0);
      renderFeedbackBadge();
    }
  } catch {
    // 启动静默探测失败时不弹窗、不报错，切入「用户来信」再柔和提示
  }
}

async function loadFeedbackList({ silent = false, refreshStatus = false } = {}) {
  const fb = state.feedback;
  fb.loading = true;
  if (!silent) fb.error = '';
  if (state.mode === 'feedback') renderFeedbackView();

  try {
    if (refreshStatus) {
      const latestStatus = await apiGet('/api/status');
      state.status = latestStatus;
      if (typeof latestStatus?.csrfToken === 'string') state.csrfToken = latestStatus.csrfToken;
      fb.configured = Boolean(latestStatus?.feedbackConfigured);
    }
    if (!fb.configured) {
      fb.loading = false;
      fb.loaded = true;
      fb.reachable = false;
      fb.items = [];
      fb.total = 0;
      fb.hasMore = false;
      fb.error = '';
      if (state.mode === 'feedback') renderFeedbackView();
      return;
    }

    const params = new URLSearchParams({
      status: fb.statusFilter || 'unread',
      category: fb.categoryFilter || 'all',
      limit: '50',
      offset: '0',
    });
    const res = await apiFetch(`/api/feedback?${params.toString()}`, {
      method: 'GET',
      requireCsrf: true,
      headers: { Accept: 'application/json' },
    });
    fb.configured = true;
    fb.reachable = true;
    fb.loaded = true;
    fb.loading = false;
    fb.error = '';
    fb.items = Array.isArray(res?.items) ? res.items : [];
    fb.total = Number(res?.total ?? fb.items.length);
    fb.hasMore = Boolean(res?.hasMore);
    fb.counts = res?.counts || { all: 0, unread: 0, read: 0, archived: 0 };
    if ((fb.categoryFilter || 'all') === 'all') {
      fb.unreadBadge = Number(fb.counts.unread || 0);
      renderFeedbackBadge();
    }
    if (!fb.items.some((item) => item.id === fb.selectedId)) {
      fb.selectedId = fb.items[0]?.id || null;
    }
    for (const item of fb.items) {
      if (!(item.id in fb.noteDrafts)) {
        fb.noteDrafts[item.id] = item.devNote || '';
      }
    }
  } catch (error) {
    fb.loading = false;
    fb.loaded = true;
    if (error?.data && error.data.configured === false) {
      fb.configured = false;
      fb.reachable = false;
      fb.error = '';
    } else {
      fb.reachable = false;
      fb.error = error?.message || '暂时无法连接云端收件箱，请稍后重试';
    }
  }
  if (state.mode === 'feedback') renderFeedbackView();
}

function setFeedbackStatusFilter(nextStatus) {
  const allowed = ['unread', 'all', 'read', 'archived'];
  const normalized = allowed.includes(nextStatus) ? nextStatus : 'unread';
  if (state.feedback.statusFilter === normalized) return;
  state.feedback.statusFilter = normalized;
  loadFeedbackList({ silent: false });
}

function setFeedbackCategoryFilter(nextCategory) {
  const allowed = ['all', 'feature', 'flower', 'bug', 'other'];
  const normalized = allowed.includes(nextCategory) ? nextCategory : 'all';
  if (state.feedback.categoryFilter === normalized) return;
  state.feedback.categoryFilter = normalized;
  loadFeedbackList({ silent: false });
}

function selectFeedbackItem(id) {
  if (!id || state.feedback.selectedId === id) return;
  state.feedback.selectedId = id;
  renderFeedbackView();
}

async function copyFeedbackContact(contact) {
  const value = String(contact || '').trim();
  if (!value) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
    } else {
      const helper = document.createElement('textarea');
      helper.value = value;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      document.body.removeChild(helper);
    }
    toast('已复制联系方式', 'success');
  } catch {
    toast('复制失败，请手动选中复制', 'error');
  }
}

async function patchFeedbackItem(id, patch, successMessage) {
  const fb = state.feedback;
  if (!id || fb.saving) return;
  fb.saving = true;
  renderFeedbackView();
  try {
    const res = await apiFetch(`/api/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      requireCsrf: true,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(patch),
    });
    const updated = res?.item;
    if (updated) {
      const idx = fb.items.findIndex((item) => item.id === updated.id);
      const prevStatus = idx >= 0 ? fb.items[idx].status : null;
      if (idx >= 0) fb.items[idx] = updated;
      fb.noteDrafts[updated.id] = updated.devNote || '';
      if (prevStatus && prevStatus !== updated.status) {
        if (prevStatus === 'unread') fb.unreadBadge = Math.max(0, fb.unreadBadge - 1);
        if (updated.status === 'unread') fb.unreadBadge += 1;
        renderFeedbackBadge();
      }
    }
    fb.saving = false;
    toast(successMessage, 'success');
    await loadFeedbackList({ silent: true });
    if ((fb.categoryFilter || 'all') !== 'all') {
      probeFeedbackUnreadCount();
    }
  } catch (error) {
    fb.saving = false;
    toast(error?.message || '更新来信失败，请重试', 'error');
    renderFeedbackView();
  }
}

function saveFeedbackNote(id) {
  if (!id) return;
  const draft = normalizeFeedbackNoteForPatch(state.feedback.noteDrafts[id] ?? '');
  state.feedback.noteDrafts[id] = draft;
  return patchFeedbackItem(id, { devNote: draft }, '备注已保存');
}

function updateFeedbackStatus(id, nextStatus) {
  if (!id || !['unread', 'read', 'archived'].includes(nextStatus)) return;
  const msg = nextStatus === 'read' ? '已标为已读' : nextStatus === 'archived' ? '已归档来信' : '已恢复未读';
  return patchFeedbackItem(id, { status: nextStatus }, msg);
}

function renderFeedbackMetaChips(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const chips = [];
  if (meta.appVersion || meta.envVersion) {
    const ver = [meta.appVersion, meta.envVersion].filter(Boolean).join(' · ');
    chips.push(`小程序 ${ver}`);
  }
  if (meta.platform) chips.push(`平台 ${meta.platform}`);
  if (meta.brand || meta.model) {
    chips.push([meta.brand, meta.model].filter(Boolean).join(' '));
  }
  if (meta.system) chips.push(meta.system);
  if (meta.wechatVersion) chips.push(`微信 ${meta.wechatVersion}`);
  if (typeof meta.recEnabled === 'boolean') {
    chips.push(`个性化排序：${meta.recEnabled ? '开' : '关'}`);
  }
  if (!chips.length) return '';
  return `<div class="fb-meta-chips">${chips
    .map((label) => `<span class="fb-meta-chip">${escapeHtml(label)}</span>`)
    .join('')}</div>`;
}

function renderFeedbackView() {
  const mount = $('#feedbackView');
  if (!mount) return;
  const fb = state.feedback;
  const counts = fb.counts || { all: 0, unread: 0, read: 0, archived: 0 };

  const statusPillsHtml = FEEDBACK_STATUS_PILLS.map(([key, label]) => {
    const active = fb.statusFilter === key;
    const n = Number(counts[key] || 0);
    return `<button type="button" class="fb-pill ${active ? 'active' : ''}" data-action="feedback-status" data-status="${key}">
      <span>${label}</span><span class="fb-pill-count tabular">${n}</span>
    </button>`;
  }).join('');

  const categoryOptionsHtml = [
    ['all', '全部分类'],
    ['feature', '想要新功能'],
    ['flower', '找花建议'],
    ['bug', '体验问题'],
    ['other', '其他'],
  ]
    .map(([key, label]) => `<option value="${key}" ${fb.categoryFilter === key ? 'selected' : ''}>${label}</option>`)
    .join('');

  let bodyHtml = '';
  if (!fb.configured) {
    bodyHtml = `
      <div class="fb-state-card">
        <h2 class="fb-state-title">未连接云端收件箱</h2>
        <p class="fb-state-sub">当前环境未配置云端反馈管理员凭据，花束与花材工作台仍可正常使用。配妥凭据后可随时点击下方按钮重新检测。</p>
        <button type="button" class="fb-refresh-btn" data-action="feedback-refresh" ${fb.loading ? 'disabled' : ''}>${fb.loading ? '检测中…' : '轻点重试'}</button>
      </div>`;
  } else if (!fb.reachable && fb.error) {
    bodyHtml = `
      <div class="fb-state-card">
        <h2 class="fb-state-title">暂时无法连接云端收件箱</h2>
        <p class="fb-state-sub">${escapeHtml(fb.error)}</p>
        <button type="button" class="fb-refresh-btn" data-action="feedback-refresh" ${fb.loading ? 'disabled' : ''}>${fb.loading ? '重连中…' : '轻点重试'}</button>
      </div>`;
  } else if (fb.loading && !fb.loaded) {
    bodyHtml = `<div class="fb-state-card"><p class="fb-state-sub">正在拉取用户来信…</p></div>`;
  } else if (!fb.items.length) {
    bodyHtml = `
      <div class="fb-state-card">
        <h2 class="fb-state-title">当前筛选下暂无来信</h2>
        <p class="fb-state-sub">小程序用户通过「写信给 Flora」提交的建议会直接送达这里。</p>
      </div>`;
  } else {
    const activeItem = fb.items.find((item) => item.id === fb.selectedId) || fb.items[0];
    if (activeItem && fb.selectedId !== activeItem.id) fb.selectedId = activeItem.id;
    const noteDraft = activeItem ? (fb.noteDrafts[activeItem.id] ?? activeItem.devNote ?? '') : '';

    const listHtml = fb.items
      .map((item) => {
        const active = activeItem && item.id === activeItem.id;
        const catLabel = FEEDBACK_CATEGORY_LABELS[item.category] || '其他';
        return `<button type="button" class="fb-item ${active ? 'is-active' : ''} ${item.status === 'unread' ? 'is-unread' : ''}" data-action="feedback-select" data-id="${escapeHtml(item.id)}">
          <div class="fb-item-top">
            <span class="fb-item-badges">
              ${item.status === 'unread' ? '<span class="fb-dot-unread" aria-hidden="true"></span>' : ''}
              <span class="fb-cat-tag">${escapeHtml(catLabel)}</span>
            </span>
            <span class="fb-time tabular">${escapeHtml(formatFeedbackDate(item.createdAt))}</span>
          </div>
          <div class="fb-item-excerpt">${escapeHtml(item.content)}</div>
          <div class="fb-item-foot">
            <span class="fb-sender-code">${escapeHtml(item.senderTag || '匿名')}</span>
            <span class="fb-item-flags">
              ${item.contact ? '<span class="fb-flag-chip">留有联系</span>' : ''}
              ${item.devNote ? '<span class="fb-flag-chip">已备注</span>' : ''}
            </span>
          </div>
        </button>`;
      })
      .join('');

    const detailStatusLabel = FEEDBACK_STATUS_LABELS[activeItem.status] || activeItem.status;
    const detailCatLabel = FEEDBACK_CATEGORY_LABELS[activeItem.category] || '其他';
    const statusActionsHtml = activeItem.status === 'unread'
      ? `<button type="button" class="btn-primary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="read" ${fb.saving ? 'disabled' : ''}>标为已读</button>
         <button type="button" class="fb-btn-secondary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="archived" ${fb.saving ? 'disabled' : ''}>归档</button>`
      : activeItem.status === 'read'
        ? `<button type="button" class="fb-btn-secondary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="unread" ${fb.saving ? 'disabled' : ''}>恢复未读</button>
           <button type="button" class="btn-primary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="archived" ${fb.saving ? 'disabled' : ''}>归档</button>`
        : `<button type="button" class="fb-btn-secondary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="unread" ${fb.saving ? 'disabled' : ''}>恢复未读</button>
           <button type="button" class="fb-btn-secondary" data-action="feedback-set-status" data-id="${escapeHtml(activeItem.id)}" data-status="read" ${fb.saving ? 'disabled' : ''}>恢复已读</button>`;

    bodyHtml = `
      <div class="fb-layout">
        <div class="fb-list-col" role="list" aria-label="用户来信列表">${listHtml}</div>
        <div class="fb-detail-col">
          <div class="fb-detail-head">
            <div class="fb-detail-meta-left">
              <div class="fb-detail-badges">
                <span class="fb-cat-tag">${escapeHtml(detailCatLabel)}</span>
                <span class="fb-status-tag is-${escapeHtml(activeItem.status)}">${escapeHtml(detailStatusLabel)}</span>
                <span class="fb-sender-code">${escapeHtml(activeItem.senderTag || '匿名')}</span>
              </div>
              <div class="fb-detail-sub tabular">收到时间 ${escapeHtml(formatFeedbackDate(activeItem.createdAt))} · 更新时间 ${escapeHtml(formatFeedbackDate(activeItem.updatedAt))}</div>
            </div>
          </div>

          <div class="fb-detail-content">${escapeHtml(activeItem.content)}</div>

          ${activeItem.contact ? `
            <div class="fb-contact-box">
              <div class="fb-contact-copy">
                <span class="fb-contact-label">用户留下的联系方式</span>
                <span class="fb-contact-value">${escapeHtml(activeItem.contact)}</span>
              </div>
              <button type="button" class="fb-copy-btn" data-action="feedback-copy-contact" data-contact="${escapeHtml(activeItem.contact)}">一键复制</button>
            </div>` : ''}

          ${renderFeedbackMetaChips(activeItem.clientMeta)}

          <div class="fb-note-section">
            <div class="fb-note-head">
              <label class="fb-note-label" for="feedbackNoteInput">内部处理备注</label>
              <span class="fb-note-count tabular" id="feedbackNoteCount">${noteDraft.length} / 200</span>
            </div>
            <textarea
              id="feedbackNoteInput"
              class="fb-note-textarea"
              maxlength="200"
              placeholder="记录处理进展、跟进结果或排查备注（仅管理员内部可见，限 200 字）…"
              data-feedback-note="${escapeHtml(activeItem.id)}"
              ${fb.saving ? 'disabled' : ''}
            >${escapeHtml(noteDraft)}</textarea>
            <div class="fb-actions-row">
              <button type="button" class="fb-btn-secondary" data-action="feedback-save-note" data-id="${escapeHtml(activeItem.id)}" ${fb.saving ? 'disabled' : ''}>${fb.saving ? '保存中…' : '保存备注'}</button>
              <div class="fb-actions-group">${statusActionsHtml}</div>
            </div>
          </div>
        </div>
      </div>`;
  }

  mount.innerHTML = `
    <div class="fb-shell">
      <div class="fb-head">
        <div class="fb-head-copy">
          <h1 class="fb-title">用户来信</h1>
          <span class="fb-sub">1 对 1 私密收件箱 · 仅本地 Studio 管理员可见</span>
        </div>
      </div>
      <div class="fb-toolbar">
        <div class="fb-status-pills" role="tablist" aria-label="来信状态筛选">${statusPillsHtml}</div>
        <div class="fb-toolbar-right">
          <select class="fb-cat-select" data-feedback-category aria-label="按来信分类筛选">${categoryOptionsHtml}</select>
          <button type="button" class="fb-refresh-btn" data-action="feedback-refresh" ${fb.loading ? 'disabled' : ''}>${fb.loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>
      ${bodyHtml}
    </div>`;
}

/* ───────────────────────── 总览与选源缺口指挥看板 ─────────── */

async function loadDashboard({ force = false } = {}) {
  if (state.dashboard.loading) return null;
  if (state.dashboard.data && !force) return state.dashboard.data;
  state.dashboard.loading = true;
  state.dashboard.error = '';
  if (state.mode === 'overview') renderOverview();
  try {
    const data = await apiGet('/api/dashboard');
    state.dashboard.data = data && data.ok !== false ? data : null;
    state.dashboard.error = '';
    return state.dashboard.data;
  } catch (error) {
    state.dashboard.error = error?.message || '加载总览看板失败';
    return null;
  } finally {
    state.dashboard.loading = false;
    if (state.mode === 'overview') renderOverview();
  }
}

async function runDashboardBatchQa() {
  if (state.dashboard.batchQaBusy) return;
  state.dashboard.batchQaBusy = true;
  if (state.mode === 'overview') renderOverview();
  try {
    const result = await apiFetch('/api/jobs/batch-qa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staleOnly: true, limit: 200 }),
    });
    const processed = Number(result?.processedCount) || 0;
    const remaining = Number(result?.remainingStaleCount) || 0;
    toast(
      remaining > 0
        ? `已刷新 ${processed} 束过期预审（仅更新 QA 缓存，未签核），剩余 ${remaining} 束可再次点击续跑`
        : `已全部刷新 ${processed} 束过期预审（仅更新 QA 缓存，未自动签核）`,
      'success',
    );
    await Promise.all([
      loadDashboard({ force: true }),
      loadJobsSummary({ append: false, autoSelectFirst: false, tab: state.leftTab }).catch(() => {}),
    ]);
  } catch (error) {
    toast(`批量重跑过期预审失败：${error?.message || '请稍后重试'}`, 'error');
  } finally {
    state.dashboard.batchQaBusy = false;
    if (state.mode === 'overview') renderOverview();
  }
}

function jumpFromDashboard(filterQuery = {}) {
  const query = filterQuery && typeof filterQuery === 'object' ? filterQuery : {};
  const targetTab = query.status === 'pending' ? 'pending' : 'published';
  state.mode = 'bouquet';
  state.leftTab = targetTab;
  state.modeTabs.bouquet = targetTab;
  state.pendingView = 'grid';
  state.publishedView = 'grid';
  state.pendingGridScrollTop = 0;
  state.publishedGridScrollTop = 0;
  state.selectedJobs.clear();
  if (state.selectedJobMeta) state.selectedJobMeta.clear();
  state.queueCuration = {
    shop: String(query.shop || ''),
    form: String(query.form || ''),
    primaryForm: String(query.primaryForm || ''),
    subForm: String(query.subForm || ''),
    status: targetTab === 'pending' && query.jobStatus ? String(query.jobStatus) : '',
    materialType: String(query.materialType || ''),
    topic: String(query.topic || ''),
    colorFamily: String(query.colorFamily || ''),
    petSafe: query.petSafe === true || query.petSafe === 'true' ? 'true' : query.petSafe === false || query.petSafe === 'false' ? 'false' : '',
    petBucket: String(query.petBucket || ''),
    qaHealth: String(query.qaHealth || ''),
    editorialBoost: String(query.editorialBoost || ''),
    speciesId: String(query.speciesId || ''),
    speciesName: String(query.speciesName || (query.speciesId ? speciesNameById(query.speciesId) : '')),
    dailyLightOnly: Boolean(query.dailyLight === true || query.dailyLight === 'true'),
    multiClusterOnly: false,
    plushieOnly: false,
    clusterKey: '',
    query: String(query.q || ''),
  };
  state.bouquetGallery = {
    filter: 'all',
    query: state.queueCuration.query,
    multiClusterOnly: false,
    plushieOnly: false,
    clusterKey: '',
  };
  loadJobsSummary({ append: false, autoSelectFirst: false, tab: targetTab })
    .then(() => {
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
    })
    .catch(() => {
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
    });
}

function heatmapCellClass(count) {
  const n = Number(count) || 0;
  if (n === 0) return 'is-zero';
  if (n <= 4) return 'is-scarce';
  if (n <= 19) return 'is-mid';
  return 'is-rich';
}

function renderOverview() {
  const mount = $('#overviewView');
  if (!mount) return;
  if (state.mode !== 'overview') {
    mount.hidden = true;
    return;
  }
  mount.hidden = false;
  const dash = state.dashboard;
  if (dash.loading && !dash.data) {
    mount.innerHTML = `
      <div class="ov-shell">
        <div class="ov-loading">正在汇总全库资产、养宠毒理与选源缺口数据…</div>
      </div>`;
    return;
  }
  if (dash.error && !dash.data) {
    mount.innerHTML = `
      <div class="ov-shell">
        <div class="empty-workbench">
          <h2>总览看板加载失败</h2>
          <p>${escapeHtml(dash.error)}</p>
          <button type="button" class="btn-primary" data-action="dashboard-refresh">重试加载</button>
        </div>
      </div>`;
    return;
  }
  const data = dash.data;
  if (!data) {
    mount.innerHTML = '';
    return;
  }
  const rr = data.releaseReadiness || {};
  const es = data.editorialSummary || {};
  const edTotal = Number(es.totalTagged) || 0;
  const edActive = Number(es.activeCount) || 0;
  const edScheduled = Number(es.scheduledCount) || 0;
  const edExpired = Number(es.expiredCount) || 0;
  const edBoost1 = Number(es.boost1Count) || 0;
  const edBoost2 = Number(es.boost2Count) || 0;
  const heatmapMode = dash.heatmapMode === 'pet' ? 'pet' : 'all';
  const matrix = heatmapMode === 'pet' ? data.gapMatrix?.petSafeOnly : data.gapMatrix?.allNonArtificial;
  const allTotal = Number(data.gapMatrix?.allNonArtificial?.total) || 0;
  const petTotal = Number(data.gapMatrix?.petSafeOnly?.total) || 0;
  const pendingNonArt = Number(rr.pendingNonArtificial) || 0;
  const isolatedArt = Number(rr.isolatedArtificialPending) || 0;
  const qaPass = Number(rr.qaPassCount) || 0;
  const qaWarn = Number(rr.qaWarnCount) || 0;
  const qaFail = Number(rr.qaFailCount) || 0;
  const qaStale = Number(rr.qaStaleCount) || 0;
  const digestMismatch = Number(rr.petDigestMismatchCount) || 0;
  const forms = Array.isArray(matrix?.forms) && matrix.forms.length ? matrix.forms : PRIMARY_FORMS;

  const jumpAttr = (obj) => escapeAttr(JSON.stringify(obj));

  const heatmapRowsHtml = forms
    .map((formKey) => {
      const formLabel = matrix?.formLabels?.[formKey] || PRIMARY_FORM_LABELS[formKey] || FORM_LABELS[formKey] || formKey;
      const rowTotal = Number(matrix?.byPrimaryForm?.[formKey] ?? matrix?.byForm?.[formKey]) || 0;
      const rowFilter = {
        status: 'published',
        materialType: 'non-artificial',
        primaryForm: formKey,
        ...(heatmapMode === 'pet' ? { petBucket: 'safe' } : {}),
      };
      const cellsHtml = COLOR_FAMILIES.map((colorKey) => {
        const count = Number(matrix?.cells?.[formKey]?.[colorKey]) || 0;
        const cellFilter = {
          status: 'published',
          materialType: 'non-artificial',
          primaryForm: formKey,
          colorFamily: colorKey,
          ...(heatmapMode === 'pet' ? { petBucket: 'safe' } : {}),
        };
        return `<td><button type="button" class="hm-cell ${heatmapCellClass(count)} tabular" data-action="dashboard-jump" data-jump="${jumpAttr(cellFilter)}" title="点击筛查：${escapeAttr(formLabel)} × ${escapeAttr(COLOR_FAMILY_LABELS[colorKey])}（${count} 束）">${count}</button></td>`;
      }).join('');
      return `<tr>
        <th><button type="button" class="hm-row-btn" data-action="dashboard-jump" data-jump="${jumpAttr(rowFilter)}">${escapeHtml(formLabel)}</button></th>
        ${cellsHtml}
        <td class="hm-total-cell"><button type="button" class="hm-total-btn tabular" data-action="dashboard-jump" data-jump="${jumpAttr(rowFilter)}">${rowTotal}</button></td>
      </tr>`;
    })
    .join('');

  const subFormGroups = Array.isArray(data.subFormBreakdown?.groups)
    ? data.subFormBreakdown.groups.filter((g) => Array.isArray(g.items) && g.items.length > 0)
    : [];
  const minSubBucket = Number(data.subFormBreakdown?.minVisibleBucket) || 4;
  const subFormStripHtml = subFormGroups.length
    ? `<section class="ov-card ov-subform-card" aria-label="二级细分实时存量与缺口条">
        <div class="ov-card-head">
          <div>
            <h2 class="ov-card-title">二级细分实时存量与缺口条</h2>
            <p class="ov-card-sub">小程序统一防空桶线：同级 ≥ 2 个子类各自 ≥ ${minSubBucket} 束自动点亮二级栏 · 点击任一细分直接跳入画廊筛查</p>
          </div>
        </div>
        <div class="ov-subform-groups">
          ${subFormGroups
            .map((group) => {
              const stateCls = group.subTabsActive ? 'is-live' : 'is-hidden';
              const stateText = group.subTabsActive ? '二级栏已点亮' : `待补满 ${minSubBucket} 束点亮`;
              const pills = group.items
                .map((item) => {
                  const sevCls = item.severity === 'critical' ? 'is-critical' : item.severity === 'low' ? 'is-low' : 'is-ok';
                  const sevTag = item.severity === 'critical'
                    ? '<span class="ov-subform-badge is-critical">极缺</span>'
                    : item.severity === 'low'
                      ? '<span class="ov-subform-badge is-low">偏少</span>'
                      : '';
                  return `<button type="button" class="ov-subform-pill ${sevCls}" data-action="dashboard-jump" data-jump="${jumpAttr(item.filterQuery || { status: 'published', materialType: 'non-artificial', primaryForm: group.primaryForm, subForm: item.id })}" title="点击筛查：${escapeAttr(group.label)} · ${escapeAttr(item.label)}（${Number(item.count) || 0} 束，养宠友好 ${Number(item.petSafe) || 0} 束）"><span>${escapeHtml(item.label)}</span><strong class="tabular">${Number(item.count) || 0}</strong>${sevTag}</button>`;
                })
                .join('');
              return `<div class="ov-subform-group">
                <div class="ov-subform-head">
                  <button type="button" class="ov-subform-title" data-action="dashboard-jump" data-jump="${jumpAttr(group.filterQuery || { status: 'published', materialType: 'non-artificial', primaryForm: group.primaryForm })}">${escapeHtml(group.label)} <span class="tabular">(${Number(group.total) || 0})</span></button>
                  <span class="ov-subform-state ${stateCls}">${stateText}</span>
                </div>
                <div class="ov-subform-pills">${pills}</div>
              </div>`;
            })
            .join('')}
        </div>
      </section>`
    : '';

  const heatmapColTotalsHtml = COLOR_FAMILIES.map((colorKey) => {
    const colTotal = Number(matrix?.byColor?.[colorKey]) || 0;
    const colFilter = {
      status: 'published',
      materialType: 'non-artificial',
      colorFamily: colorKey,
      ...(heatmapMode === 'pet' ? { petBucket: 'safe' } : {}),
    };
    return `<td class="hm-total-cell"><button type="button" class="hm-total-btn tabular" data-action="dashboard-jump" data-jump="${jumpAttr(colFilter)}">${colTotal}</button></td>`;
  }).join('');

  const topGaps = Array.isArray(data.topGaps) ? data.topGaps : [];
  const topGapsHtml = topGaps.length
    ? topGaps
        .map((gap) => {
          const sevCls = gap.severity === 'critical' ? 'is-critical' : gap.severity === 'high' ? 'is-high' : 'is-medium';
          const sevLabel = gap.severity === 'critical' ? '紧急补货' : gap.severity === 'high' ? '优先补齐' : '建议扩充';
          return `<button type="button" class="ov-gap-card ${sevCls}" data-action="dashboard-jump" data-jump="${jumpAttr(gap.filterQuery || {})}">
            <div class="ov-gap-head">
              <span class="ov-gap-badge ${sevCls}">${sevLabel}</span>
              <span class="ov-gap-title">${escapeHtml(gap.title || '')}</span>
              <span class="ov-gap-count tabular">${Number(gap.count) || 0} 束 →</span>
            </div>
            <p class="ov-gap-reason">${escapeHtml(gap.reason || '')}</p>
          </button>`;
        })
        .join('')
    : '<div class="ov-empty">当前全库各形态与色系覆盖均衡，无紧急缺口。</div>';

  const shopMatrix = Array.isArray(data.shopMatrix) ? data.shopMatrix : [];
  const maxShopTotal = Math.max(1, ...shopMatrix.map((s) => Number(s.total) || 0));
  const shopRowsHtml = shopMatrix
    .map((entry) => {
      const formCounts = entry.primaryForms && Object.keys(entry.primaryForms).length ? entry.primaryForms : entry.forms || {};
      const topForms = Object.entries(formCounts)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, n]) => `${PRIMARY_FORM_LABELS[k] || FORM_LABELS[k] || k} ${n}`)
        .join(' · ');
      const barWidth = Math.max(3, Math.round(((Number(entry.total) || 0) / maxShopTotal) * 100));
      const shopFilter = {
        status: Number(entry.published) > 0 ? 'published' : 'pending',
        shop: entry.shop,
      };
      return `<button type="button" class="ov-shop-row" data-action="dashboard-jump" data-jump="${jumpAttr(shopFilter)}" title="点击查看 ${escapeAttr(entry.shop)} 全部花束">
        <div class="ov-shop-main">
          <div class="ov-shop-name-row">
            <span class="ov-shop-name">${escapeHtml(entry.shop)}</span>
            <span class="ov-shop-share tabular">${Number(entry.total) || 0} 束 · ${Number(entry.sharePct || 0).toFixed(1)}%</span>
          </div>
          <div class="ov-bar-track"><span class="ov-bar-fill" style="width:${barWidth}%"></span></div>
          <div class="ov-shop-sub">${escapeHtml(topForms || '—')}</div>
        </div>
        <div class="ov-shop-pills tabular">
          <span class="ov-mini-pill is-ok">养宠 ${Number(entry.petSafe) || 0}</span>
          ${Number(entry.pendingArtificial) > 0 ? `<span class="ov-mini-pill is-art">仿真隔离 ${Number(entry.pendingArtificial)}</span>` : ''}
        </div>
      </button>`;
    })
    .join('');

  const topics = Array.isArray(data.topicCoverage) ? data.topicCoverage : [];
  const topicRowsHtml = topics
    .map((topic) => {
      const pct = Math.max(0, Math.min(100, Number(topic.sharePct) || 0));
      const seasonNote = topic.bySeason
        ? `<span class="ov-topic-season tabular">${Object.entries(topic.bySeason).map(([s, n]) => `${SEASON_LABELS[s] || s} ${n}`).join(' / ')}</span>`
        : '';
      return `<button type="button" class="ov-topic-row" data-action="dashboard-jump" data-jump="${jumpAttr(topic.filterQuery || {})}">
        <div class="ov-topic-head">
          <span class="ov-topic-label">${escapeHtml(topic.label)}</span>
          ${seasonNote}
          <span class="ov-topic-stat tabular"><strong>${Number(topic.count) || 0}</strong> 束 (${pct.toFixed(1)}%)</span>
        </div>
        <div class="ov-bar-track is-topic"><span class="ov-bar-fill ${topic.key === 'pet' ? 'is-ok' : ''}" style="width:${Math.max(2, pct)}%"></span></div>
      </button>`;
    })
    .join('');

  mount.innerHTML = `
    <div class="ov-shell">
      <div class="ov-head">
        <div>
          <h1 class="ov-title">Flora Studio · 资产指挥总览</h1>
          <p class="ov-sub">发版前兆监控、5×6 选源缺口热力表与花店贡献全景 · 更新于 <span class="tabular">${escapeHtml(formatTimeLabel(data.generatedAt) || '刚刚')}</span></p>
        </div>
        <div class="ov-head-actions">
          <button type="button" class="btn-ghost" data-action="dashboard-refresh" ${dash.loading ? 'disabled' : ''}>${dash.loading ? '刷新中…' : '刷新数据'}</button>
          <button type="button" class="btn-primary" data-action="workbench-mode" data-mode="bouquet">进入花束库 →</button>
        </div>
      </div>

      <section class="ov-lamps" aria-label="发版前兆指示灯带">
        <button type="button" class="ov-lamp is-ok" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', materialType: 'non-artificial' })}">
          <span class="ov-lamp-k"><span class="ov-dot is-ok"></span>已发布非仿真</span>
          <span class="ov-lamp-v tabular">${Number(rr.publishedNonArtificial) || 0}</span>
          <span class="ov-lamp-sub">小程序主池可上架花束</span>
        </button>

        <button type="button" class="ov-lamp ${pendingNonArt === 0 ? 'is-ok' : 'is-warn'}" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'pending', materialType: 'non-artificial' })}">
          <span class="ov-lamp-k"><span class="ov-dot ${pendingNonArt === 0 ? 'is-ok' : 'is-warn'}"></span>待审非仿真</span>
          <span class="ov-lamp-v tabular">${pendingNonArt}</span>
          <span class="ov-lamp-sub">${pendingNonArt === 0 ? '绿灯 · 已清零' : '有鲜花/干花待人工终审'}</span>
        </button>

        <button type="button" class="ov-lamp ${isolatedArt > 0 ? 'is-art' : 'is-ok'}" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'pending', materialType: 'artificial' })}">
          <span class="ov-lamp-k"><span class="ov-dot is-art"></span>隔离仿真待审</span>
          <span class="ov-lamp-v tabular">${isolatedArt}</span>
          <span class="ov-lamp-sub">后端硬锁禁批签 · 不入花鉴</span>
        </button>

        <div class="ov-lamp ov-lamp-qa ${qaFail > 0 ? 'is-danger' : qaStale > 0 || qaWarn > 0 ? 'is-warn' : 'is-ok'}">
          <span class="ov-lamp-k"><span class="ov-dot ${qaFail > 0 ? 'is-danger' : qaStale > 0 || qaWarn > 0 ? 'is-warn' : 'is-ok'}"></span>预审健康态</span>
          <div class="ov-qa-counts tabular">
            <span class="ov-qa-tag is-ok">通过 ${qaPass}</span>
            <button type="button" class="ov-qa-tag is-warn" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', qaHealth: 'warn' })}">有警 ${qaWarn}</button>
            <button type="button" class="ov-qa-tag is-danger" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', qaHealth: 'fail' })}">失败 ${qaFail}</button>
            <button type="button" class="ov-qa-tag is-stale" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', qaHealth: 'stale' })}">过期 ${qaStale}</button>
          </div>
          ${
            qaStale > 0
              ? `<button type="button" class="ov-batch-qa-btn" data-action="dashboard-batch-qa" ${dash.batchQaBusy ? 'disabled' : ''}>${dash.batchQaBusy ? '刷新 QA 缓存中…' : `批量重跑过期预审 (${Math.min(qaStale, 200)})`}</button>`
              : '<span class="ov-lamp-sub">全库 QA 缓存均为最新</span>'
          }
        </div>

        <div class="ov-lamp ${digestMismatch === 0 ? 'is-ok' : 'is-warn'}">
          <span class="ov-lamp-k"><span class="ov-dot ${digestMismatch === 0 ? 'is-ok' : 'is-warn'}"></span>ASPCA 毒理库</span>
          <span class="ov-lamp-v tabular">${Number(rr.petDbRecordCount) || 308}</span>
          <span class="ov-lamp-sub tabular">${digestMismatch === 0 ? `摘要已对齐 · ${String(rr.currentPetDbDigest || '').slice(0, 8)}` : `${digestMismatch} 束需刷新毒理摘要`}</span>
        </div>

        <button type="button" class="ov-lamp is-ok" data-action="workbench-mode" data-mode="species">
          <span class="ov-lamp-k"><span class="ov-dot is-ok"></span>单花母库健康</span>
          <span class="ov-lamp-v tabular">${Number(rr.publishedSpecies) || 0} <small>/ ${Number(rr.totalSpecies) || 0}</small></span>
          <span class="ov-lamp-sub">${Number(rr.pendingSpecies) > 0 ? `${rr.pendingSpecies} 种待终审` : '全部已发布 · 点击查看'}</span>
        </button>
      </section>

      <section class="ov-editorial-card" aria-label="首页主推排期摘要">
        <div class="ov-editorial-main">
          <span class="ov-editorial-star" aria-hidden="true">★</span>
          <div>
            <div class="ov-editorial-title">首页主推排期 <span class="ov-editorial-total tabular">${edTotal} 束已标</span></div>
            <p class="ov-editorial-sub">点击任一状态直接跳入花束库对应主推筛选视图（免重审即时生效）</p>
          </div>
        </div>
        <div class="ov-editorial-pills tabular">
          <button type="button" class="ov-editorial-pill is-active" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', editorialBoost: 'active' })}">生效中 <strong>${edActive}</strong></button>
          <button type="button" class="ov-editorial-pill is-scheduled" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', editorialBoost: 'scheduled' })}">排期待生效 <strong>${edScheduled}</strong></button>
          <button type="button" class="ov-editorial-pill is-expired" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', editorialBoost: 'expired' })}">已过期 <strong>${edExpired}</strong></button>
          <button type="button" class="ov-editorial-pill is-tier" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', editorialBoost: '2' })}">+2 强推 <strong>${edBoost2}</strong></button>
          <button type="button" class="ov-editorial-pill is-tier" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', editorialBoost: '1' })}">+1 主推 <strong>${edBoost1}</strong></button>
        </div>
      </section>

      <section class="ov-card ov-heatmap-card" aria-label="5 物理形态 × 6 主花色系缺口热力表">
        <div class="ov-card-head">
          <div>
            <h2 class="ov-card-title">5 物理形态 × 6 主花色系缺口热力表</h2>
            <p class="ov-card-sub">0 束红底标空洞 · 1–4 束琥珀标稀缺 · 点击任意格子直接跳入花束库对应组合筛选</p>
          </div>
          <div class="view-mode-switch" role="tablist" aria-label="热力表视角切换">
            <button type="button" class="view-mode-btn ${heatmapMode === 'all' ? 'active' : ''}" role="tab" aria-selected="${heatmapMode === 'all'}" data-action="dashboard-heatmap-mode" data-heatmap-mode="all">全库非仿真 (${allTotal})</button>
            <button type="button" class="view-mode-btn ${heatmapMode === 'pet' ? 'active' : ''}" role="tab" aria-selected="${heatmapMode === 'pet'}" data-action="dashboard-heatmap-mode" data-heatmap-mode="pet">养宠友好 (${petTotal})</button>
          </div>
        </div>
        <div class="ov-heatmap-wrap">
          <table class="ov-heatmap-table">
            <thead>
              <tr>
                <th>一级物理形态</th>
                ${COLOR_FAMILIES.map((c) => `<th><button type="button" class="hm-col-btn" data-action="dashboard-jump" data-jump="${jumpAttr({ status: 'published', materialType: 'non-artificial', colorFamily: c, ...(heatmapMode === 'pet' ? { petBucket: 'safe' } : {}) })}">${escapeHtml(COLOR_FAMILY_LABELS[c])}</button></th>`).join('')}
                <th>形态合计</th>
              </tr>
            </thead>
            <tbody>${heatmapRowsHtml}</tbody>
            <tfoot>
              <tr>
                <th>色系合计</th>
                ${heatmapColTotalsHtml}
                <td class="hm-total-cell"><strong class="tabular">${Number(matrix?.total) || 0}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      ${subFormStripHtml}

      <div class="ov-lower-grid">
        <section class="ov-card" aria-label="Top 选源补货缺口雷达">
          <div class="ov-card-head">
            <div>
              <h2 class="ov-card-title">Top 选源补货缺口雷达</h2>
              <p class="ov-card-sub">按空白与稀缺严重度自动排序，点击直查对应花束库存</p>
            </div>
            <span class="ov-count-pill tabular">${topGaps.length} 项</span>
          </div>
          <div class="ov-gap-list">${topGapsHtml}</div>
        </section>

        <div class="ov-right-stack">
          <section class="ov-card" aria-label="花店占比与形态贡献">
            <div class="ov-card-head">
              <div>
                <h2 class="ov-card-title">花店贡献矩阵</h2>
                <p class="ov-card-sub">含 sourceNote 回退恢复的全部来源花店 · 点击直筛店铺</p>
              </div>
              <span class="ov-count-pill tabular">${shopMatrix.length} 家</span>
            </div>
            <div class="ov-shop-list">${shopRowsHtml}</div>
          </section>

          <section class="ov-card" aria-label="5 大专题覆盖条">
            <div class="ov-card-head">
              <div>
                <h2 class="ov-card-title">5 大专题覆盖度</h2>
                <p class="ov-card-sub">与小程序首页专题同源算法 · 点击进入专题花束列表</p>
              </div>
            </div>
            <div class="ov-topic-list">${topicRowsHtml}</div>
          </section>
        </div>
      </div>
    </div>`;
}

/* ───────────────────────── 统一花束筛选条 & 宽幅画廊 ───────── */

function renderBouquetUnifiedFilterBarHTML() {
  const q = state.queueCuration || {};
  const facets = state.jobsSummary.facets || {};
  const counts = state.jobsSummary.counts || {};
  const isPending = state.leftTab !== 'published';
  const shopEntries = facets.shops && Object.keys(facets.shops).length > 0
    ? Object.entries(facets.shops)
    : Object.entries(counts.byShop || {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shopOptions = [
    `<option value="">全部花店 (${shopEntries.length})</option>`,
    ...shopEntries.map(([name, cnt]) => `<option value="${escapeAttr(name)}" ${q.shop === name ? 'selected' : ''}>${escapeHtml(name)} (${Number(cnt) || 0})</option>`),
  ].join('');

  const matMap = facets.materials || counts.byMaterial || {};
  const materialOptions = UNIFIED_MATERIAL_OPTIONS.map(([val, label]) => {
    const cnt = val ? Number(matMap[val] ?? 0) : null;
    const text = cnt !== null && facets.materials ? `${label} (${cnt})` : label;
    return `<option value="${escapeAttr(val)}" ${q.materialType === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  }).join('');

  const topicMap = facets.topics || {};
  const topicOptions = TOPIC_FILTER_OPTIONS.map(([val, label]) => {
    const text = val && facets.topics ? `${label} (${Number(topicMap[val]) || 0})` : label;
    return `<option value="${escapeAttr(val)}" ${q.topic === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  }).join('');

  const colorMap = facets.colorFamilies || {};
  const colorOptions = COLOR_FILTER_OPTIONS.map(([val, label]) => {
    const text = val && facets.colorFamilies ? `${label} (${Number(colorMap[val]) || 0})` : label;
    return `<option value="${escapeAttr(val)}" ${q.colorFamily === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  }).join('');

  const petMap = facets.petBuckets || {};
  const petOptions = PET_BUCKET_OPTIONS.map(([val, label]) => {
    const text = val && facets.petBuckets ? `${label} (${Number(petMap[val]) || 0})` : label;
    return `<option value="${escapeAttr(val)}" ${q.petBucket === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  }).join('');

  const qaMap = facets.qaHealth || {};
  const qaOptions = QA_HEALTH_OPTIONS.map(([val, label]) => {
    const text = val && facets.qaHealth ? `${label} (${Number(qaMap[val]) || 0})` : label;
    return `<option value="${escapeAttr(val)}" ${q.qaHealth === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  }).join('');

  const editorialOptsList = typeof EDITORIAL_FILTER_OPTIONS !== 'undefined'
    ? EDITORIAL_FILTER_OPTIONS
    : [['', '全部主推'], ['any', '已标主推'], ['active', '生效中'], ['scheduled', '排期待生效'], ['expired', '已过期'], ['1', '+1 主推'], ['2', '+2 强推']];
  const editorialOptions = editorialOptsList
    .map(([val, label]) => `<option value="${escapeAttr(val)}" ${q.editorialBoost === val ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');

  const totalInQueue = Number(facets.totalInQueue ?? (isPending ? counts.pending : counts.published) ?? state.jobsSummary.total ?? 0);
  const primaryMap = facets.primaryForms || counts.byPrimaryForm || {};
  const subMap = facets.subForms || counts.bySubForm || {};
  const primaryOptions = [
    `<option value="">全部形态 (${totalInQueue})</option>`,
    ...PRIMARY_FORMS.map((key) => {
      const label = PRIMARY_FORM_LABELS[key] || key;
      const cnt = facets.primaryForms || counts.byPrimaryForm ? Number(primaryMap[key] || 0) : null;
      return `<option value="${escapeAttr(key)}" ${q.primaryForm === key ? 'selected' : ''}>${escapeHtml(cnt !== null ? `${label} (${cnt})` : label)}</option>`;
    }),
  ].join('');
  const subDefs = q.primaryForm ? SUB_FORM_OPTIONS_BY_PRIMARY[q.primaryForm] || [] : [];
  const subSelectHtml = subDefs.length
    ? `<select class="unified-select" data-bouquet-filter="subForm" aria-label="按二级细分筛选">${[
        `<option value="">全部${escapeHtml(PRIMARY_FORM_LABELS[q.primaryForm] || '')}细分</option>`,
        ...subDefs.map(([id, label]) => {
          const cnt = facets.subForms || counts.bySubForm ? Number(subMap[id] || 0) : null;
          return `<option value="${escapeAttr(id)}" ${q.subForm === id ? 'selected' : ''}>${escapeHtml(cnt !== null ? `${label} (${cnt})` : label)}</option>`;
        }),
      ].join('')}</select>`
    : '';

  const formPills = [
    `<button type="button" class="gallery-filter ${!q.primaryForm && !q.form && !q.dailyLightOnly && q.petSafe !== 'true' ? 'active' : ''}" role="tab" aria-selected="${!q.primaryForm && !q.form && !q.dailyLightOnly && q.petSafe !== 'true'}" data-action="gallery-filter" data-filter="all">全部 <span class="gallery-filter-count tabular">${totalInQueue}</span></button>`,
    ...PRIMARY_FORMS.map((key) => {
      const label = PRIMARY_FORM_LABELS[key] || key;
      const active = q.primaryForm === key;
      const cnt = facets.primaryForms || counts.byPrimaryForm ? Number(primaryMap[key] || 0) : null;
      return `<button type="button" class="gallery-filter ${active ? 'active' : ''}" role="tab" aria-selected="${active}" data-action="gallery-filter" data-filter="${escapeAttr(key)}">${escapeHtml(label)}${cnt !== null ? ` <span class="gallery-filter-count tabular">${cnt}</span>` : ''}</button>`;
    }),
  ].join('');

  const subPillsHtml = subDefs.length
    ? `<span class="gallery-filter-sep" aria-hidden="true"></span>${subDefs
        .map(([id, label]) => {
          const active = q.subForm === id;
          const cnt = facets.subForms || counts.bySubForm ? Number(subMap[id] || 0) : null;
          return `<button type="button" class="gallery-filter is-subform ${active ? 'active' : ''}" aria-pressed="${active}" data-action="gallery-subform" data-subform="${escapeAttr(id)}">${escapeHtml(label)}${cnt !== null ? ` <span class="gallery-filter-count tabular">${cnt}</span>` : ''}</button>`;
        })
        .join('')}`
    : '';

  const dailyCount = facets.dailyLightCount !== undefined ? Number(facets.dailyLightCount) : null;
  const multiCount = facets.multiClusterCount !== undefined ? Number(facets.multiClusterCount) : null;
  const plushieCount = facets.plushieCount !== undefined ? Number(facets.plushieCount) : null;
  const hasFilter = hasPendingCurationFilter();
  const speciesChip = q.speciesId
    ? `<span class="active-species-chip">单花反查：<strong>${escapeHtml(q.speciesName || speciesNameById(q.speciesId))}</strong><button type="button" class="active-species-clear" data-action="clear-species-filter" aria-label="取消单花反查筛选">×</button></span>`
    : '';

  return `
    <div class="unified-filter-bar" id="unifiedFilterBar" role="region" aria-label="花束全库多维筛选栏">
      <div class="unified-select-row">
        <select class="unified-select" data-bouquet-filter="primaryForm" aria-label="按一级物理形态筛选">${primaryOptions}</select>
        ${subSelectHtml}
        <select class="unified-select" data-bouquet-filter="shop" aria-label="按花店筛选">${shopOptions}</select>
        <select class="unified-select" data-bouquet-filter="materialType" aria-label="按材质筛选">${materialOptions}</select>
        <select class="unified-select" data-bouquet-filter="topic" aria-label="按专题筛选">${topicOptions}</select>
        <select class="unified-select" data-bouquet-filter="colorFamily" aria-label="按色系筛选">${colorOptions}</select>
        <select class="unified-select" data-bouquet-filter="petBucket" aria-label="按养宠安全分桶筛选">${petOptions}</select>
        <select class="unified-select" data-bouquet-filter="qaHealth" aria-label="按预审状态筛选">${qaOptions}</select>
        <select class="unified-select" data-bouquet-filter="editorialBoost" aria-label="按首页主推筛选">${editorialOptions}</select>
        ${hasFilter ? '<button type="button" class="unified-reset-btn" data-action="reset-queue-curation">清空筛选</button>' : ''}
      </div>
      <div class="gallery-filters unified-pills-row" id="galleryFilters" role="tablist" aria-label="花束形态与策展筛选">
        ${formPills}
        ${subPillsHtml}
        <span class="gallery-filter-sep" aria-hidden="true"></span>
        <button type="button" class="gallery-filter is-curation ${q.dailyLightOnly ? 'active' : ''}" aria-pressed="${Boolean(q.dailyLightOnly)}" data-action="gallery-filter" data-filter="dailyLight">日常轻束${dailyCount !== null ? ` <span class="gallery-filter-count tabular">${dailyCount}</span>` : ''}</button>
        <button type="button" class="gallery-filter is-curation ${q.multiClusterOnly ? 'active' : ''}" aria-pressed="${Boolean(q.multiClusterOnly)}" data-action="toggle-curation-filter" data-scope="queue" data-filter="multiClusterOnly">相似簇${multiCount !== null ? ` <span class="gallery-filter-count tabular">${multiCount}</span>` : ''}</button>
        <button type="button" class="gallery-filter is-curation ${q.plushieOnly ? 'active' : ''}" aria-pressed="${Boolean(q.plushieOnly)}" data-action="toggle-curation-filter" data-scope="queue" data-filter="plushieOnly">玩偶款${plushieCount !== null ? ` <span class="gallery-filter-count tabular">${plushieCount}</span>` : ''}</button>
        ${speciesChip}
      </div>
    </div>`;
}

function bouquetStemsSummary(job) {
  const stored = job?.bouquet?.stemsSummary;
  if (typeof stored === 'string' && stored.trim()) return stored.trim();
  const names = [];
  for (const ingredient of job?.ingredients || []) {
    const name = typeof ingredient?.name === 'string' ? ingredient.name.trim() : '';
    if (ingredient?.role !== 'wrapping' && name && !names.includes(name)) names.push(name);
  }
  return names.join(' · ') || '—';
}

function seasonShortLabel(sp) {
  const season = typeof sp?.season === 'string' ? sp.season.trim() : '';
  if (!season) return '';
  const cleaned = season.replace(/[（(][^）)]*[）)]/g, '').trim();
  return cleaned.split(/[·•|]/)[0].trim() || cleaned || season;
}

function matchesBouquetGalleryFilter(job, key) {
  const bouquet = job?.bouquet || {};
  if (key === 'all') return true;
  if (key === 'dailyLight') return bouquet.dailyLight === true;
  if (key === 'petSafe') return bouquet.petSafe === true;
  const actual = normalizeFormValue(bouquet.form, bouquet.wrappingStyle);
  if (key === 'bouquet') {
    return actual === 'korean-bouquet'
      || actual === 'french-bouquet' || actual === 'creative-bouquet';
  }
  return actual === normalizeFormValue(key);
}

function matchesSpeciesGalleryFilter(sp, key) {
  if (key === 'all') return true;
  if (key === 'cut-flower') return sp.category !== 'foliage';
  if (key === 'foliage') return sp.category === 'foliage';
  if (key === 'rose' || key === 'main' || key === 'filler' || key === 'foliage-branch') {
    return speciesSubGroupOf(sp) === key;
  }
  if (key === 'petSafe') return sp.petSafe === true;
  if (key === 'petDanger') return sp.petSeverity === 'danger';
  if (key === 'petWarn') return sp.petSeverity === 'warn';
  if (key === 'miniprogram') return sp.syncScope === 'miniprogram';
  return true;
}

function bouquetMatchesQuery(job, query) {
  if (!query) return true;
  const parts = [
    job?.id,
    job?.shop,
    job?.draftId,
    job?.sourceMeta?.shopId,
    job?.sourceMeta?.handle,
    job?.bouquet?.shortName,
    job?.bouquet?.name,
    job?.bouquet?.stemsSummary,
    ...(job?.ingredients || []).flatMap((item) => [item?.name, item?.latin, item?.speciesId]),
    ...(job?.newSpecies || []).flatMap((item) => [item?.name, item?.latin]),
  ];
  return parts.filter(Boolean).join(' ').toLowerCase().includes(query);
}

function speciesMatchesGalleryQuery(sp, query) {
  if (!query) return true;
  const subLabel = SPECIES_SUBGROUP_LABELS[speciesSubGroupOf(sp)] || '';
  const parts = [
    sp?.name,
    sp?.latin,
    sp?.meaningShort,
    sp?.vibe,
    sp?.season,
    sp?.category,
    subLabel,
    sp?.id,
  ];
  return parts.filter(Boolean).join(' ').toLowerCase().includes(query);
}

function galleryFilteredItems() {
  if (state.mode === 'species') {
    const gallery = currentGalleryState();
    const query = String(gallery.query || '').trim().toLowerCase();
    return publishedSpeciesList().filter(
      (sp) => matchesSpeciesGalleryFilter(sp, gallery.filter) && speciesMatchesGalleryQuery(sp, query),
    );
  }
  // 花束已发布列表走后端全库精确组合筛选（GET /api/jobs?view=summary&status=published&...）
  return publishedJobs();
}

function renderBouquetGalleryCard(job) {
  const assets = buildAssets(job);
  const name = job.bouquet?.shortName || job.bouquet?.name || '未命名花束';
  const stems = bouquetStemsSummary(job);
  const image = assets.coverThumb || assets.cover;
  const clusterKey = jobClusterKey(job);
  const clusterSize = jobClusterSize(job);
  const placement = jobPlushiePlacement(job);
  const hasPlushie = isPlushieJob(job);
  const materialType = jobMaterialType(job);
  const tags = [];
  tags.push(renderTaxonomyTagHTML(job));
  if (materialType === 'artificial') tags.push('<span class="gallery-tag is-artificial">仿真工艺·不入花鉴</span>');
  else if (materialType === 'dried-preserved') tags.push('<span class="gallery-tag is-dried">干花·永生</span>');
  if (job.bouquet?.dailyLight === true) tags.push('<span class="gallery-tag is-blush">日常轻束</span>');
  if (job.bouquet?.petSafe === true) tags.push('<span class="gallery-tag is-lime">养宠友好</span>');
  if (hasPlushie) {
    tags.push(
      placement === 'detached'
        ? '<span class="gallery-tag is-danger">⚠ 外置玩偶</span>'
        : '<span class="gallery-tag is-iris">内嵌玩偶</span>',
    );
  }
  const clusterBadge = clusterSize >= 2 && clusterKey
    ? `<button type="button" class="gallery-cluster-badge ${state.bouquetGallery.clusterKey === clusterKey ? 'is-active' : ''}" data-action="focus-cluster" data-scope="gallery" data-cluster-key="${escapeAttr(clusterKey)}" title="点击聚焦同主花簇进行对比挑款">同主花 ×${clusterSize}</button>`
    : '';
  const sizeTierBarHtml = renderSizeTierQuickBarHTML(job, { compact: true });
  return `
    <div class="gallery-card" role="button" tabindex="0" data-action="open-published" data-kind="bouquet" data-id="${escapeAttr(job.id)}" aria-label="查看已发布花束 ${escapeAttr(name)} 详情">
      <span class="gallery-media gallery-media-cover">
        ${
          image
            ? `<img src="${escapeAttr(image)}" alt="${escapeAttr(name)}" loading="lazy" decoding="async" draggable="false">`
            : `<span class="gallery-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
        }
        <span class="gallery-badge">${escapeHtml(galleryBadgeLabel(job))}</span>
        ${clusterBadge}
        ${renderEditorialBadgeHTML(job)}
      </span>
      <span class="gallery-body">
        <span class="gallery-name">${escapeHtml(name)}</span>
        <span class="gallery-subline">${escapeHtml(stems)}</span>
        <span class="gallery-tags">${tags.join('')}</span>
        ${sizeTierBarHtml}
      </span>
    </div>`;
}

function renderSpeciesGalleryCard(sp) {
  const image = speciesSpecimenUrl(sp);
  const name = sp.name || '未命名花材';
  const meaning = sp.meaningShort || sp.shortMeta || sp.vibe || '清雅温柔';
  const subGroup = speciesSubGroupOf(sp);
  const categoryLabel = SPECIES_SUBGROUP_LABELS[subGroup] || (sp.category === 'foliage' ? '叶枝果材' : '主花');
  const season = seasonShortLabel(sp);
  const isDanger = sp.petSeverity === 'danger';
  const petTagClass = sp.petSafe === true ? 'is-lime' : isDanger ? 'is-danger' : 'is-warn';
  const petLabel = sp.petSafe === true ? '养宠友好' : isDanger ? '对猫剧毒' : '有毒慎用';
  const bouquetCount = Number(sp.bouquetCount) || 0;
  const badgeClass = sp.syncScope === 'studio-master' && !publishedVersionOf(sp) ? 'gallery-badge is-studio' : 'gallery-badge';
  return `
    <button type="button" class="gallery-card" data-action="open-published" data-kind="species" data-id="${escapeAttr(sp.id)}" aria-label="查看已发布花材 ${escapeAttr(name)} 详情">
      <span class="gallery-media gallery-media-specimen">
        ${
          image
            ? `<img src="${escapeAttr(image)}" alt="${escapeAttr(name)}" loading="lazy" decoding="async" draggable="false">`
            : `<span class="gallery-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
        }
        <span class="${badgeClass}">${escapeHtml(galleryBadgeLabel(sp))}</span>
        ${bouquetCount > 0 ? `<span class="species-bouquet-count-badge tabular" title="关联花束数">${bouquetCount} 束</span>` : ''}
      </span>
      <span class="gallery-body">
        <span class="gallery-name">${escapeHtml(name)}</span>
        <span class="gallery-meaning">${escapeHtml(meaning)}</span>
        <span class="gallery-tags">
          <span class="gallery-tag is-form">${escapeHtml(categoryLabel)}</span>
          <span class="gallery-tag ${petTagClass}">${petLabel}</span>
          ${season ? `<span class="gallery-tag is-form">${escapeHtml(season)}</span>` : ''}
        </span>
      </span>
    </button>`;
}

function isPendingMainFilterActive(key) {
  const q = state.queueCuration;
  if (key === 'all') return !q.primaryForm && !q.subForm && !q.form && !q.dailyLightOnly && q.petSafe !== 'true';
  if (key === 'dailyLight') return Boolean(q.dailyLightOnly);
  if (key === 'petSafe') return q.petSafe === 'true';
  if (PRIMARY_FORMS.includes(key)) return q.primaryForm === key;
  return q.form === key;
}

function renderPendingGalleryCard(job) {
  const assets = buildAssets(job);
  const shortName = job.bouquet?.shortName || job.bouquet?.name || '未命名花束';
  const fullName = job.bouquet?.name || shortName;
  const stems = bouquetStemsSummary(job);
  const image = assets.coverThumb || assets.cover;
  const pill = jobStatusPill(job);
  const checkable = isJobCheckableForBatch(job);
  const checked = checkable && state.selectedJobs.has(job.id);
  const checkTitle = checkable
    ? '勾选加入批量签核（默认不勾选，人工逐项核验）'
    : jobUncheckableReason(job);
  const clusterKey = jobClusterKey(job);
  const clusterSize = jobClusterSize(job);
  const placement = jobPlushiePlacement(job);
  const hasPlushie = isPlushieJob(job);
  const materialType = jobMaterialType(job);
  const shopLabel = job.shop || job.sourceMeta?.shopId || job.sourceMeta?.handle || (job.origin === 'flora-base' ? 'Flora 基准' : '');
  const materialOverlay =
    materialType === 'artificial'
      ? '<span class="pending-overlay-pill is-artificial" title="仿真工艺花束，不入花鉴单花母库">仿真工艺</span>'
      : materialType === 'dried-preserved'
        ? '<span class="pending-overlay-pill is-dried" title="干花·永生花束">干花·永生</span>'
        : '';
  const clusterBadge = clusterSize >= 2 && clusterKey
    ? `<button type="button" class="pending-cluster-badge ${state.queueCuration.clusterKey === clusterKey ? 'is-active' : ''}" data-action="focus-cluster" data-scope="queue" data-cluster-key="${escapeAttr(clusterKey)}" title="点击只看同主花簇（共 ${clusterSize} 款）">同主花 ×${clusterSize}</button>`
    : '';
  const tags = [];
  tags.push(renderTaxonomyTagHTML(job));
  tags.push(
    job.bouquet?.petSafe === true
      ? '<span class="gallery-tag is-lime">养宠友好</span>'
      : '<span class="gallery-tag is-warn">需高处摆放</span>',
  );
  if (job.bouquet?.dailyLight === true) tags.push('<span class="gallery-tag is-blush">日常轻束</span>');
  if (hasPlushie) {
    tags.push(
      placement === 'detached'
        ? '<span class="gallery-tag is-danger">⚠ 外置玩偶</span>'
        : '<span class="gallery-tag is-iris">内嵌玩偶</span>',
    );
  }
  const sizeTierBarHtml = renderSizeTierQuickBarHTML(job, { compact: true });
  const footHint = materialType === 'artificial'
    ? '<span class="pending-card-hint is-artificial" title="仿真花处于隔离保护态，禁止批量签核">仿真隔离禁批签</span>'
    : !checkable
      ? `<span class="pending-card-hint is-warn" title="${escapeAttr(checkTitle)}">${job.qaStale ? '预审过期' : '需精修'}</span>`
      : '';
  return `
    <div class="gallery-card is-pending-card ${checked ? 'is-batch-checked' : ''} ${checkable ? '' : 'is-unapprovable'}" role="button" tabindex="0" data-action="open-pending" data-job-id="${escapeAttr(job.id)}" aria-label="精修待终审花束 ${escapeAttr(shortName)}">
      <span class="gallery-media gallery-media-cover gallery-media-pending">
        ${
          image
            ? `<img src="${escapeAttr(image)}" alt="${escapeAttr(shortName)}" loading="lazy" decoding="async" draggable="false">`
            : `<span class="gallery-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
        }
        <label class="pending-card-check ${checked ? 'is-checked' : ''} ${checkable ? '' : 'is-disabled'}" data-stop-card="1" title="${escapeAttr(checkTitle)}">
          <input type="checkbox" class="pending-check-input" data-batch-check="${escapeAttr(job.id)}" data-revision="${escapeAttr(job.updatedAt || job.revision || '')}" ${checked ? 'checked' : ''} ${checkable ? '' : 'disabled'} aria-label="勾选花束 ${escapeAttr(shortName)}">
          <span class="pending-check-box" aria-hidden="true">${CHECK_SVG}</span>
          ${checked ? '<span class="pending-check-tag">已选</span>' : ''}
        </label>
        <span class="pending-card-overlays">
          <span class="pending-overlay-pill ${pill.cls}">${escapeHtml(pill.label)}</span>
          ${materialOverlay}
        </span>
        ${clusterBadge}
      </span>
      <span class="gallery-body pending-card-body">
        <span class="gallery-name" title="${escapeAttr(fullName)}">${escapeHtml(shortName)}</span>
        <span class="gallery-subline" title="${escapeAttr(stems)}">${escapeHtml(stems)}</span>
        <span class="gallery-tags">${tags.join('')}</span>
        ${sizeTierBarHtml}
        <span class="pending-card-foot">
          <span class="pending-card-foot-meta">
            <span class="pending-card-shop" title="${escapeAttr(shopLabel || '本地花束')}">${escapeHtml(shopLabel || '本地花束')}</span>
            ${footHint}
          </span>
          <button type="button" class="pending-card-refine-btn" data-action="open-pending" data-job-id="${escapeAttr(job.id)}">精修 →</button>
        </span>
      </span>
    </div>`;
}

function renderPendingBatchBarHTML() {
  const selectedCount = state.selectedJobs.size;
  const visibleIds = new Set(filteredQueueJobs().map((j) => j.id));
  let crossPageCount = 0;
  for (const id of state.selectedJobs.keys()) {
    if (!visibleIds.has(id)) crossPageCount += 1;
  }
  const counts = state.jobsSummary.counts;
  const loadedCount = filteredQueueJobs().length;
  const filteredTotal = Number(state.jobsSummary.total ?? loadedCount);
  const approvableTotal = counts && Number.isFinite(Number(counts.approvable)) ? Number(counts.approvable) : null;
  const busy = Boolean(state.busy['batch-approve']);
  return `
    <div class="pending-batch-left">
      <span class="pending-batch-selected">已人工勾选 <strong class="tabular" id="pendingBatchCount">${selectedCount}</strong> 束</span>
      ${
        crossPageCount > 0
          ? `<span class="pending-batch-cross tabular" title="切换筛选或翻页时已保留跨页人工勾选项">含跨页/其他筛选 ${crossPageCount} 束</span>`
          : ''
      }
      <span class="pending-batch-stat tabular">已显示 ${loadedCount} / ${filteredTotal} 束${approvableTotal !== null ? ` · 全库可签核 ${approvableTotal} 束` : ''}</span>
    </div>
    <div class="pending-batch-right">
      <button type="button" class="btn-ghost pending-batch-clear" data-action="clear-batch-selection" ${selectedCount === 0 || busy ? 'disabled' : ''}>清空勾选</button>
      <button type="button" class="btn-primary pending-batch-submit" data-action="open-batch-approve" ${selectedCount === 0 || busy ? 'disabled' : ''}>${
        busy ? '签核中…' : `批量签核所选 (${selectedCount} 束)`
      }</button>
    </div>`;
}

function renderPendingActiveFilterChipsHTML() {
  const q = state.queueCuration || {};
  const chips = [];
  if (q.primaryForm) chips.push(`形态：${PRIMARY_FORM_LABELS[q.primaryForm] || q.primaryForm}`);
  if (q.subForm) chips.push(`细分：${SUB_FORM_LABELS[q.subForm] || q.subForm}`);
  if (q.form) chips.push(`束形：${FORM_LABELS[q.form] || q.form}`);
  if (q.shop) chips.push(`店铺：${q.shop}`);
  if (q.materialType) {
    const label = q.materialType === 'non-artificial'
      ? '排除仿真'
      : QUEUE_MATERIAL_FILTERS.find(([v]) => v === q.materialType)?.[1] || q.materialType;
    chips.push(`材质：${label}`);
  }
  if (q.topic && typeof TOPIC_FILTER_OPTIONS !== 'undefined') {
    const label = TOPIC_FILTER_OPTIONS.find(([v]) => v === q.topic)?.[1] || q.topic;
    chips.push(`专题：${label}`);
  }
  if (q.colorFamily && typeof COLOR_FAMILY_LABELS !== 'undefined') {
    chips.push(`色系：${COLOR_FAMILY_LABELS[q.colorFamily] || q.colorFamily}`);
  }
  if (q.petBucket && typeof PET_BUCKET_OPTIONS !== 'undefined') {
    const label = PET_BUCKET_OPTIONS.find(([v]) => v === q.petBucket)?.[1] || q.petBucket;
    chips.push(`养宠：${label}`);
  }
  if (q.qaHealth && typeof QA_HEALTH_OPTIONS !== 'undefined') {
    const label = QA_HEALTH_OPTIONS.find(([v]) => v === q.qaHealth)?.[1] || q.qaHealth;
    chips.push(`预审：${label}`);
  }
  if (q.editorialBoost) {
    const list = typeof EDITORIAL_FILTER_OPTIONS !== 'undefined' ? EDITORIAL_FILTER_OPTIONS : [];
    const label = list.find(([v]) => v === q.editorialBoost)?.[1] || q.editorialBoost;
    chips.push(`主推：${label}`);
  }
  if (q.status) {
    const label = QUEUE_STATUS_FILTERS.find(([v]) => v === q.status)?.[1] || q.status;
    chips.push(`状态：${label}`);
  }
  if (q.petSafe === 'false') chips.push('养宠：需高处摆放');
  if (q.speciesId) chips.push(`单花反查：${q.speciesName || q.speciesId}`);
  if (String(q.query || '').trim()) chips.push(`关键词：“${q.query.trim()}”`);
  if (!chips.length) return '';
  return `
    <div class="pending-active-filters">
      <span class="pending-active-label">已叠加筛选：</span>
      ${chips.map((text) => `<span class="pending-active-chip">${escapeHtml(text)}</span>`).join('')}
      <button type="button" class="inline-link pending-active-reset" data-action="reset-queue-curation">清除全部筛选</button>
    </div>`;
}

function syncPendingGridSelectionUI() {
  if (!isPendingGridView()) return;
  const batchBar = $('#pendingBatchBar');
  if (batchBar) batchBar.innerHTML = renderPendingBatchBarHTML();
  const grid = $('#galleryGrid');
  if (!grid) return;
  $$('.gallery-card.is-pending-card', grid).forEach((card) => {
    const id = card.dataset.jobId;
    if (!id) return;
    const checked = state.selectedJobs.has(id);
    card.classList.toggle('is-batch-checked', checked);
    const label = card.querySelector('.pending-card-check');
    if (label) {
      label.classList.toggle('is-checked', checked);
      const input = label.querySelector('input[data-batch-check]');
      if (input && input.checked !== checked) input.checked = checked;
      let tag = label.querySelector('.pending-check-tag');
      if (checked && !tag) {
        tag = document.createElement('span');
        tag.className = 'pending-check-tag';
        tag.textContent = '已选';
        label.appendChild(tag);
      } else if (!checked && tag) {
        tag.remove();
      }
    }
  });
}

function renderPendingFilterState() {
  $$('#galleryFilters .gallery-filter[data-action="gallery-filter"]').forEach((btn) => {
    const active = isPendingMainFilterActive(btn.dataset.filter || 'all');
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $$('#galleryFilters .gallery-filter[data-action="toggle-curation-filter"]').forEach((btn) => {
    const key = btn.dataset.filter;
    const active = Boolean(state.queueCuration[key]);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const chipsHost = $('#pendingActiveFilters');
  if (chipsHost) {
    const html = renderPendingActiveFilterChipsHTML();
    chipsHost.hidden = !html;
    chipsHost.innerHTML = html;
  }
}

function renderPendingClusterBanner() {
  const host = $('#galleryClusterBanner');
  if (!host) return;
  const key = state.queueCuration.clusterKey;
  if (!key) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  const matched = Number(state.jobsSummary.total ?? filteredQueueJobs().length);
  host.hidden = false;
  host.innerHTML = `
    <div class="gallery-cluster-bar">
      <span class="gallery-cluster-bar-text">当前聚焦同主花簇：<strong>${escapeHtml(formatClusterLabel(key))}</strong> <code class="gallery-cluster-code">${escapeHtml(key)}</code> <span class="tabular">（待终审 ${matched} 款）</span></span>
      <button type="button" class="btn-ghost gallery-cluster-clear" data-action="clear-cluster-filter" data-scope="queue">清除同簇筛选</button>
    </div>`;
}

function renderPendingGalleryGrid() {
  const grid = $('#galleryGrid');
  if (!grid) return;
  const items = filteredQueueJobs();
  const counts = state.jobsSummary.counts;
  const totalPending = Number(counts?.pending ?? pendingJobs().length);
  const filteredTotal = Number(state.jobsSummary.total ?? items.length);
  const countEl = $('#galleryCount');
  if (countEl) {
    countEl.textContent = `${filteredTotal} / ${totalPending}`;
  }
  const batchBar = $('#pendingBatchBar');
  if (batchBar) batchBar.innerHTML = renderPendingBatchBarHTML();
  if (!items.length) {
    const hasFilter = hasPendingCurationFilter();
    grid.innerHTML = `<div class="gallery-empty">
      <h2>${hasFilter ? '没有符合筛选条件的待终审花束' : '待终审队列已清空'}</h2>
      <p>${
        hasFilter
          ? '试试放宽形态/材质/店铺筛选或清空搜索关键词。'
          : '点击右上角「+ 创建新花束」或把花束参考图拖入窗口任意位置开始。'
      }</p>
      ${hasFilter ? '<button type="button" class="btn-ghost" data-action="reset-queue-curation">清除全部筛选</button>' : ''}
    </div>`;
    return;
  }
  const remaining = Math.max(0, filteredTotal - state.jobsSummary.rows.length);
  const footerParts = [];
  if (state.jobsSummary.nextCursor) {
    footerParts.push(
      `<button type="button" class="gallery-load-more tabular" data-action="load-more-jobs" ${state.jobsSummary.loading ? 'disabled' : ''}>${
        state.jobsSummary.loading
          ? '加载中…'
          : `加载更多（已显示 ${state.jobsSummary.rows.length} / ${filteredTotal} 束 · 剩余 ${remaining} 束）`
      }</button>`,
    );
  } else if (items.length > SUMMARY_PAGE_LIMIT) {
    footerParts.push(`<span class="gallery-end-note tabular">已加载全部 ${items.length} 束</span>`);
  }
  if (items.length > SUMMARY_PAGE_LIMIT) {
    footerParts.push('<button type="button" class="btn-ghost gallery-back-top" data-action="gallery-scroll-top">回到顶部 ↑</button>');
  }
  const footerHtml = footerParts.length ? `<div class="gallery-grid-footer">${footerParts.join('')}</div>` : '';
  grid.innerHTML = items.map((job) => renderPendingGalleryCard(job)).join('') + footerHtml;
}

function renderPendingGallery() {
  const mount = $('#galleryView');
  if (!mount) return;
  mount.setAttribute('aria-label', '待终审花束网格');
  const q = state.queueCuration;
  const counts = state.jobsSummary.counts;
  const totalPending = Number(counts?.pending ?? pendingJobs().length);
  const filteredTotal = Number(state.jobsSummary.total ?? filteredQueueJobs().length);
  const unifiedToolbarHtml = typeof renderBouquetUnifiedFilterBarHTML === 'function'
    ? renderBouquetUnifiedFilterBarHTML()
    : (() => {
        const filters = BOUQUET_GALLERY_FILTERS.map(([key, label]) => {
          const active = isPendingMainFilterActive(key);
          return `<button type="button" class="gallery-filter ${active ? 'active' : ''}" role="tab" aria-selected="${active}" data-action="gallery-filter" data-filter="${escapeAttr(key)}">${escapeHtml(label)}</button>`;
        }).join('');
        const curationFilters = `
          <span class="gallery-filter-sep" aria-hidden="true"></span>
          <button type="button" class="gallery-filter is-curation ${q.multiClusterOnly ? 'active' : ''}" aria-pressed="${Boolean(q.multiClusterOnly)}" data-action="toggle-curation-filter" data-scope="queue" data-filter="multiClusterOnly">仅看相似簇</button>
          <button type="button" class="gallery-filter is-curation ${q.plushieOnly ? 'active' : ''}" aria-pressed="${Boolean(q.plushieOnly)}" data-action="toggle-curation-filter" data-scope="queue" data-filter="plushieOnly">仅看玩偶款</button>`;
        return `<div class="gallery-filters" id="galleryFilters" role="tablist" aria-label="待终审花束筛选">${filters}${curationFilters}</div>`;
      })();
  const activeChipsHtml = renderPendingActiveFilterChipsHTML();
  mount.hidden = false;
  mount.innerHTML = `
    <div class="gallery-top is-pending-top">
      <div class="gallery-head">
        <div class="gallery-head-text">
          <h1 class="gallery-title">待终审花束 <span class="gallery-count tabular" id="galleryCount">${filteredTotal} / ${totalPending}</span></h1>
          <p class="gallery-sub">人工逐束核验高清大图与配方；勾选预审通过项即可批量签核，点击卡片进入单束精修（仿真花已隔离禁批签）</p>
        </div>
        <div class="gallery-head-actions">
          <label class="gallery-search">
            <span class="gallery-search-ico" aria-hidden="true">⌕</span>
            <input type="search" id="gallerySearchInput" class="gallery-search-input" value="${escapeAttr(q.query || '')}" placeholder="搜花名 / 短名 / 花材 / 店铺…" aria-label="搜花名、短名、花材或店铺" autocomplete="off">
          </label>
          <div class="view-mode-switch" role="tablist" aria-label="待终审视图切换">
            <button type="button" class="view-mode-btn active" role="tab" aria-selected="true" data-action="pending-view" data-view="grid">网格总览</button>
            <button type="button" class="view-mode-btn" role="tab" aria-selected="false" data-action="pending-view" data-view="detail">单束精修</button>
          </div>
        </div>
      </div>
      ${unifiedToolbarHtml}
      <div id="pendingActiveFilters" ${activeChipsHtml ? '' : 'hidden'}>${activeChipsHtml}</div>
      <div id="galleryClusterBanner" hidden></div>
      <div class="pending-batch-bar" id="pendingBatchBar" role="region" aria-label="待终审批量签核操作条">${renderPendingBatchBarHTML()}</div>
    </div>
    <div class="gallery-scroll" id="galleryScroll">
      <div class="gallery-grid is-pending-grid" id="galleryGrid"></div>
    </div>`;
  renderPendingClusterBanner();
  renderPendingGalleryGrid();
  restoreGalleryScrollTop();
}

function renderGalleryGrid() {
  if (isPendingGridView()) {
    renderPendingGalleryGrid();
    return;
  }
  const grid = $('#galleryGrid');
  if (!grid) return;
  const items = galleryFilteredItems();
  const isSpecies = state.mode === 'species';
  const totalInQueue = isSpecies
    ? publishedSpeciesList().length
    : Number(state.jobsSummary.facets?.totalInQueue ?? state.jobsSummary.counts?.published ?? items.length);
  const filteredTotal = isSpecies
    ? items.length
    : Number(state.jobsSummary.total ?? items.length);
  const countEl = $('#galleryCount');
  if (countEl) {
    countEl.textContent = filteredTotal === totalInQueue ? String(totalInQueue) : `${filteredTotal} / ${totalInQueue}`;
  }
  if (!items.length) {
    const gallery = currentGalleryState();
    const hasActiveFilter = isSpecies
      ? Boolean(gallery.filter !== 'all' || String(gallery.query || '').trim())
      : hasPendingCurationFilter();
    grid.innerHTML = `<div class="gallery-empty">
      <h2>${hasActiveFilter ? '没有符合条件的已发布' + (isSpecies ? '花材' : '花束') : `还没有已发布${isSpecies ? '花材' : '花束'}`}</h2>
      <p>${
        hasActiveFilter
          ? '试试调整筛选条件或清空搜索关键词。'
          : isSpecies
            ? '在「待终审」中完成发布后，已发布花材会自动出现在这里。'
            : '在「待终审」中发布后，Flora 线上基准与工作台发布都会出现在这里。'
      }</p>
      ${hasActiveFilter && totalInQueue > 0 ? '<button type="button" class="btn-ghost" data-action="gallery-reset">查看全部已发布</button>' : ''}
    </div>`;
    return;
  }
  if (isSpecies) {
    const limit = Number(state.speciesGalleryLimit) || (typeof SPECIES_PAGE_LIMIT !== 'undefined' ? SPECIES_PAGE_LIMIT : 48);
    const visible = items.slice(0, limit);
    const remaining = Math.max(0, items.length - visible.length);
    const footerParts = [];
    if (remaining > 0) {
      footerParts.push(`<button type="button" class="gallery-load-more tabular" data-action="load-more-species-gallery">加载更多（已显示 ${visible.length} / ${items.length} 种 · 剩余 ${remaining} 种）</button>`);
    } else if (items.length > 48) {
      footerParts.push(`<span class="gallery-end-note tabular">已加载全部 ${items.length} 种花材</span>`);
    }
    if (visible.length > 48) {
      footerParts.push('<button type="button" class="btn-ghost gallery-back-top" data-action="gallery-scroll-top">回到顶部 ↑</button>');
    }
    const footerHtml = footerParts.length ? `<div class="gallery-grid-footer">${footerParts.join('')}</div>` : '';
    grid.innerHTML = visible.map((item) => renderSpeciesGalleryCard(item)).join('') + footerHtml;
    return;
  }
  const remaining = Math.max(0, filteredTotal - state.jobsSummary.rows.length);
  const footerParts = [];
  if (state.jobsSummary.nextCursor) {
    footerParts.push(
      `<button type="button" class="gallery-load-more tabular" data-action="load-more-jobs" ${state.jobsSummary.loading ? 'disabled' : ''}>${
        state.jobsSummary.loading
          ? '加载中…'
          : `加载更多（已显示 ${state.jobsSummary.rows.length} / ${filteredTotal} 束 · 剩余 ${remaining} 束）`
      }</button>`,
    );
  } else if (items.length > SUMMARY_PAGE_LIMIT) {
    footerParts.push(`<span class="gallery-end-note tabular">已加载全部 ${items.length} 束</span>`);
  }
  if (items.length > SUMMARY_PAGE_LIMIT) {
    footerParts.push('<button type="button" class="btn-ghost gallery-back-top" data-action="gallery-scroll-top">回到顶部 ↑</button>');
  }
  const footerHtml = footerParts.length ? `<div class="gallery-grid-footer">${footerParts.join('')}</div>` : '';
  grid.innerHTML = items.map((item) => renderBouquetGalleryCard(item)).join('') + footerHtml;
}

function renderGalleryFilterState() {
  if (isPendingGridView() || state.mode === 'bouquet') {
    renderPendingFilterState();
    return;
  }
  const gallery = currentGalleryState();
  $$('#galleryFilters .gallery-filter[data-action="gallery-filter"]').forEach((btn) => {
    const active = btn.dataset.filter === gallery.filter;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function renderGalleryClusterBanner() {
  if (isPendingGridView() || state.mode === 'bouquet') {
    renderPendingClusterBanner();
    return;
  }
  const host = $('#galleryClusterBanner');
  if (!host) return;
  host.hidden = true;
  host.innerHTML = '';
}

function renderGallery() {
  if (isPendingGridView()) {
    renderPendingGallery();
    return;
  }
  const mount = $('#galleryView');
  if (!mount) return;
  mount.setAttribute('aria-label', '已发布画廊');
  const isSpecies = state.mode === 'species';
  if (isSpecies) {
    const gallery = currentGalleryState();
    const published = publishedSpeciesList();
    const filters = SPECIES_GALLERY_FILTERS.map(([key, label]) => {
      const count = published.filter((sp) => matchesSpeciesGalleryFilter(sp, key)).length;
      const badge = key === 'all' ? '' : ` <span class="gallery-filter-count tabular">${count}</span>`;
      const extraCls = key === 'petDanger' ? ' is-danger-pill' : '';
      return `<button type="button" class="gallery-filter${extraCls} ${gallery.filter === key ? 'active' : ''}" role="tab" aria-selected="${gallery.filter === key}" data-action="gallery-filter" data-filter="${escapeAttr(key)}">${escapeHtml(label)}${badge}</button>`;
    }).join('');
    mount.hidden = false;
    mount.innerHTML = `
      <div class="gallery-top">
        <div class="gallery-head">
          <div class="gallery-head-text">
            <h1 class="gallery-title">已发布花材 <span class="gallery-count tabular" id="galleryCount">${published.length}</span></h1>
            <p class="gallery-sub">含小程序已同步与花材母库全量单花标本，点击任意卡片查看详情与关联花束</p>
          </div>
          <label class="gallery-search">
            <span class="gallery-search-ico" aria-hidden="true">⌕</span>
            <input type="search" id="gallerySearchInput" class="gallery-search-input" value="${escapeAttr(gallery.query || '')}" placeholder="搜花名 / 学名 / 花语…" aria-label="搜花名 / 学名 / 花语…" autocomplete="off">
          </label>
        </div>
        <div class="gallery-filters" id="galleryFilters" role="tablist" aria-label="已发布花材筛选">${filters}</div>
        <div id="galleryClusterBanner" hidden></div>
      </div>
      <div class="gallery-scroll" id="galleryScroll">
        <div class="gallery-grid" id="galleryGrid"></div>
      </div>`;
    renderGalleryClusterBanner();
    renderGalleryGrid();
    restoreGalleryScrollTop();
    return;
  }

  const q = state.queueCuration || {};
  const totalPublished = Number(state.jobsSummary.facets?.totalInQueue ?? state.jobsSummary.counts?.published ?? publishedJobs().length);
  const filteredTotal = Number(state.jobsSummary.total ?? publishedJobs().length);
  const unifiedToolbarHtml = typeof renderBouquetUnifiedFilterBarHTML === 'function'
    ? renderBouquetUnifiedFilterBarHTML()
    : '';
  const activeChipsHtml = renderPendingActiveFilterChipsHTML();
  mount.hidden = false;
  mount.innerHTML = `
    <div class="gallery-top">
      <div class="gallery-head">
        <div class="gallery-head-text">
          <h1 class="gallery-title">已发布花束 <span class="gallery-count tabular" id="galleryCount">${filteredTotal === totalPublished ? totalPublished : `${filteredTotal} / ${totalPublished}`}</span></h1>
          <p class="gallery-sub">全库精确组合筛选与真实计数（含 Flora 线上基准与工作台发布），点击任意卡片进入精修或更新发布</p>
        </div>
        <label class="gallery-search">
          <span class="gallery-search-ico" aria-hidden="true">⌕</span>
          <input type="search" id="gallerySearchInput" class="gallery-search-input" value="${escapeAttr(q.query || '')}" placeholder="搜花名 / 短名 / 花材 / 店铺…" aria-label="搜花名、短名、花材或店铺" autocomplete="off">
        </label>
      </div>
      ${unifiedToolbarHtml}
      <div id="pendingActiveFilters" ${activeChipsHtml ? '' : 'hidden'}>${activeChipsHtml}</div>
      <div id="galleryClusterBanner" hidden></div>
    </div>
    <div class="gallery-scroll" id="galleryScroll">
      <div class="gallery-grid" id="galleryGrid"></div>
    </div>`;
  renderGalleryClusterBanner();
  renderGalleryGrid();
  restoreGalleryScrollTop();
}

function captureGalleryScrollTop() {
  const scroller = $('#galleryScroll') || document.querySelector('#galleryView .gallery-scroll');
  if (!scroller) return;
  if (isPendingGridView()) state.pendingGridScrollTop = scroller.scrollTop;
  else if (isPublishedGalleryView()) state.publishedGridScrollTop = scroller.scrollTop;
}

function restoreGalleryScrollTop() {
  const scroller = $('#galleryScroll') || document.querySelector('#galleryView .gallery-scroll');
  if (!scroller) return;
  const targetTop = isPendingGridView()
    ? Number(state.pendingGridScrollTop) || 0
    : isPublishedGalleryView()
      ? Number(state.publishedGridScrollTop) || 0
      : 0;
  if (targetTop > 0) scroller.scrollTop = targetTop;
}

function resetWorkspaceScroll() {
  const reviewScrollEl = document.getElementById('reviewScroll');
  if (reviewScrollEl) reviewScrollEl.scrollTop = 0;
  const galleryScrollEl = document.getElementById('galleryScroll');
  if (galleryScrollEl) galleryScrollEl.scrollTop = 0;
}

/* ───────────────────────── 工作台切换与选择 ───────────────── */

function applyJobSelection(jobId) {
  if (!jobId) {
    state.activeJobId = null;
    return false;
  }
  const job = findJob(jobId);
  if (!job) {
    state.activeJobId = null;
    return false;
  }
  state.activeJobId = jobId;
  ensureVersions(job);
  state.stageTab = 'cover';
  state.qaExpanded = false;
  state.compareRefIndex = 0;
  state.saveState = { id: jobId, status: 'idle', at: null, message: '' };
  state.previewDetailTab = 'cover';
  state.previewSpeciesTab = 'story';
  state.previewSaved = true;
  return true;
}

function applySpeciesSelection(speciesId) {
  if (!speciesId) {
    state.activeSpeciesId = null;
    return false;
  }
  const sp = findSpecies(speciesId);
  if (!sp) {
    state.activeSpeciesId = null;
    return false;
  }
  state.activeSpeciesId = speciesId;
  state.stageTab = 'specimen';
  state.qaSpeciesExpanded = false;
  state.compareSpeciesRefIndex = 0;
  state.speciesSaveState = { id: speciesId, status: 'idle', at: null, message: '' };
  state.previewSpeciesTab = 'story';
  state.previewTab = 'species';
  return true;
}

function openPendingJob(jobId) {
  if (!jobId) return;
  if (isPendingGridView()) captureGalleryScrollTop();
  if (!applyJobSelection(jobId)) return;
  state.mode = 'bouquet';
  state.leftTab = 'pending';
  state.modeTabs.bouquet = 'pending';
  state.pendingView = 'detail';
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureJobDetail(jobId);
}

function setPendingView(view) {
  if (state.mode !== 'bouquet' || state.leftTab !== 'pending') return;
  const next = view === 'detail' ? 'detail' : 'grid';
  if (state.pendingView === next) return;
  if (next === 'detail') {
    captureGalleryScrollTop();
    const list = filteredQueueJobs();
    const candidateId =
      (state.activeJobId && findJob(state.activeJobId) && isPendingJob(findJob(state.activeJobId)) ? state.activeJobId : null) ||
      list[0]?.id ||
      pendingJobs()[0]?.id ||
      null;
    if (candidateId) applyJobSelection(candidateId);
    else state.activeJobId = null;
    state.pendingView = 'detail';
    resetWorkspaceScroll();
    renderAll({ resetPreviewScroll: true });
    if (state.activeJobId) ensureJobDetail(state.activeJobId);
    return;
  }
  state.pendingView = 'grid';
  state.qaExpanded = false;
  renderAll();
}

function selectJob(jobId) {
  if (!jobId) return;
  if (state.leftTab === 'pending' && state.pendingView === 'grid') {
    openPendingJob(jobId);
    return;
  }
  if (state.activeJobId === jobId && state.leftTab === 'pending') return;
  if (!applyJobSelection(jobId)) return;
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureJobDetail(jobId);
}

function selectSpecies(speciesId) {
  if (!speciesId) return;
  if (state.activeSpeciesId === speciesId && state.leftTab === 'pending') return;
  if (!applySpeciesSelection(speciesId)) return;
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureSpeciesDetail(speciesId);
}

function openPublishedJob(jobId) {
  if (isPublishedGalleryView()) captureGalleryScrollTop();
  if (!applyJobSelection(jobId)) return;
  state.leftTab = 'published';
  state.modeTabs.bouquet = 'published';
  state.publishedView = 'detail';
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureJobDetail(jobId);
}

function openPublishedSpecies(speciesId) {
  if (isPublishedGalleryView()) captureGalleryScrollTop();
  if (!applySpeciesSelection(speciesId)) return;
  state.leftTab = 'published';
  state.modeTabs.species = 'published';
  state.publishedView = 'detail';
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureSpeciesDetail(speciesId);
}

function backToGallery() {
  if (state.mode === 'bouquet' && state.leftTab === 'pending') {
    state.pendingView = 'grid';
    state.qaExpanded = false;
    renderAll();
    return;
  }
  if (state.leftTab !== 'published') return;
  state.publishedView = 'grid';
  state.qaExpanded = false;
  state.qaSpeciesExpanded = false;
  renderAll();
}

function viewPublishedGallery() {
  const mode = state.mode;
  state.modeTabs[mode] = 'published';
  state.leftTab = 'published';
  state.publishedView = 'grid';
  state.publishedGridScrollTop = 0;
  state.qaExpanded = false;
  state.qaSpeciesExpanded = false;
  state.selectedJobs.clear();
  if (state.selectedJobMeta) state.selectedJobMeta.clear();
  if (mode === 'bouquet') {
    loadJobsSummary({ append: false, autoSelectFirst: false, tab: 'published' })
      .then(() => {
        resetWorkspaceScroll();
        renderAll({ resetPreviewScroll: true });
      })
      .catch(() => {
        resetWorkspaceScroll();
        renderAll({ resetPreviewScroll: true });
      });
    return;
  }
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
}

function setLeftTab(tab) {
  const next = tab === 'published' ? 'published' : 'pending';
  state.modeTabs[state.mode] = next;
  state.leftTab = next;
  state.pendingView = 'grid';
  state.publishedView = 'grid';
  state.pendingGridScrollTop = 0;
  state.publishedGridScrollTop = 0;
  state.qaExpanded = false;
  state.qaSpeciesExpanded = false;
  state.selectedJobs.clear();
  if (state.selectedJobMeta) state.selectedJobMeta.clear();
  if (state.mode === 'species') {
    state.speciesQueueLimit = SPECIES_PAGE_LIMIT;
    state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
    if (next === 'pending') {
      const first = pendingSpeciesList()[0] || null;
      if (first) applySpeciesSelection(first.id);
      else state.activeSpeciesId = null;
    } else if (!activeSpecies() || !isPublishedSpecies(activeSpecies())) {
      state.activeSpeciesId = null;
    }
    resetWorkspaceScroll();
    renderAll({ resetPreviewScroll: true });
    if (next === 'pending' && state.activeSpeciesId) ensureSpeciesDetail(state.activeSpeciesId);
    return;
  }
  if (next === 'published' && state.queueCuration) {
    state.queueCuration.status = '';
  }
  loadJobsSummary({ append: false, autoSelectFirst: false, tab: next })
    .then(() => {
      if (next === 'published') state.activeJobId = null;
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
    })
    .catch(() => {
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
    });
}

function setWorkbenchMode(mode) {
  const next = mode === 'overview'
    ? 'overview'
    : mode === 'feedback'
      ? 'feedback'
      : mode === 'species'
        ? 'species'
        : 'bouquet';
  if (state.mode === next) {
    if (next === 'overview') loadDashboard({ force: true });
    if (next === 'feedback') loadFeedbackList({ silent: false });
    return;
  }
  if (state.mode === 'bouquet' || state.mode === 'species') {
    state.modeTabs[state.mode] = state.leftTab;
  }
  state.mode = next;
  if (next === 'overview') {
    state.qaExpanded = false;
    state.qaSpeciesExpanded = false;
    renderAll({ resetPreviewScroll: true });
    loadDashboard({ force: !state.dashboard.data });
    return;
  }
  if (next === 'feedback') {
    state.qaExpanded = false;
    state.qaSpeciesExpanded = false;
    renderAll({ resetPreviewScroll: true });
    loadFeedbackList({ silent: false });
    return;
  }
  state.leftTab = state.modeTabs[next] || 'pending';
  state.publishedView = 'grid';
  if (next === 'species') {
    state.speciesQueueLimit = SPECIES_PAGE_LIMIT;
    state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
    // 切入花材工作台时，若待终审花材为 0，自动落入「已发布」画廊，免多点一次
    if (state.leftTab === 'pending' && pendingSpeciesList().length === 0) {
      state.leftTab = 'published';
      state.modeTabs.species = 'published';
    }
    state.speciesModeVisited = true;
    state.stageTab = 'specimen';
    state.previewTab = 'species';
    state.previewSpeciesTab = 'story';
    if (state.leftTab === 'pending') {
      const first = pendingSpeciesList()[0] || null;
      if (first) applySpeciesSelection(first.id);
      else state.activeSpeciesId = null;
    } else if (!activeSpecies() || !isPublishedSpecies(activeSpecies())) {
      state.activeSpeciesId = null;
    }
  } else {
    state.pendingView = 'grid';
    state.stageTab = 'cover';
    state.previewTab = 'detail';
    state.previewDetailTab = 'cover';
    if (state.leftTab === 'pending') {
      const first = pendingJobs()[0] || null;
      if (first) applyJobSelection(first.id);
      else state.activeJobId = null;
    } else if (!activeJob() || !isPublishedJob(activeJob())) {
      state.activeJobId = null;
    }
  }
  state.qaExpanded = false;
  state.qaSpeciesExpanded = false;
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  if (next === 'species' && state.leftTab === 'pending' && state.activeSpeciesId) {
    ensureSpeciesDetail(state.activeSpeciesId);
  }
}

async function ensureSpeciesDetail(speciesId, { force = false } = {}) {
  if (!speciesId) return null;
  const sp = findSpecies(speciesId);
  if (sp && sp._hasFullDetail && sp.qaReport && !force) return sp;
  try {
    const response = await apiGet(`/api/species/${encodeURIComponent(speciesId)}`);
    const record = response?.species || response?.item || response;
    if (!record || !record.id) return null;
    const relatedBouquets = Array.isArray(response?.relatedBouquets) ? response.relatedBouquets : [];
    const relatedBouquetTotal = Number(response?.relatedBouquetTotal ?? relatedBouquets.length);
    const index = indexOfSpecies(record.id);
    const current = index >= 0 ? state.species[index] : {};
    const merged = {
      ...current,
      ...record,
      relatedBouquets,
      relatedBouquetTotal,
      bouquetCount: Number(current?.bouquetCount ?? relatedBouquetTotal),
      _hasFullDetail: true,
    };
    if (index >= 0 && speciesRevisionOf(speciesId) !== speciesSavedRevisionOf(speciesId)) {
      applySpeciesDraft(merged, captureSpeciesDraft(current));
    }
    if (index >= 0) state.species[index] = merged;
    else state.species.unshift(merged);
    if (state.mode === 'species' && state.activeSpeciesId === speciesId && !isGalleryView()) {
      renderLeft();
      renderCenter();
      renderRight();
    }
    return merged;
  } catch {
    return null;
  }
}

async function jumpToSpeciesDetail(speciesId) {
  if (!speciesId) return;
  let sp = findSpecies(speciesId);
  if (!sp) {
    await loadSpeciesList().catch(() => {});
    sp = findSpecies(speciesId);
  }
  if (!sp) {
    toast(`花材母库中未找到单花：${speciesId}`, 'error');
    return;
  }
  const targetTab = isPublishedSpecies(sp) ? 'published' : 'pending';
  state.mode = 'species';
  state.leftTab = targetTab;
  state.modeTabs.species = targetTab;
  state.publishedView = 'detail';
  applySpeciesSelection(sp.id);
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureSpeciesDetail(sp.id, { force: true });
}

async function openRelatedBouquet(jobId, statusHint = '') {
  if (!jobId) return;
  const targetTab = isPublishedStatus(statusHint) ? 'published' : 'pending';
  state.mode = 'bouquet';
  state.leftTab = targetTab;
  state.modeTabs.bouquet = targetTab;
  if (targetTab === 'pending') state.pendingView = 'detail';
  else state.publishedView = 'detail';
  state.activeJobId = jobId;
  const full = await ensureJobDetail(jobId, { force: true });
  if (!full) {
    toast(`未找到花束 ${jobId}`, 'error');
    return;
  }
  const realTab = isPublishedJob(full) ? 'published' : 'pending';
  state.leftTab = realTab;
  state.modeTabs.bouquet = realTab;
  if (realTab === 'pending') state.pendingView = 'detail';
  else state.publishedView = 'detail';
  applyJobSelection(full.id);
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  loadJobsSummary({ append: false, autoSelectFirst: false, tab: realTab })
    .then(() => {
      renderLeft();
      renderReviewHead();
    })
    .catch(() => {});
}

function navigateReviewJob(delta) {
  if (state.mode !== 'bouquet' || isGalleryView()) return;
  const list = filteredQueueJobs();
  if (!list.length) return;
  const idx = list.findIndex((j) => j && j.id === state.activeJobId);
  const nextIdx = idx < 0 ? 0 : idx + delta;
  if (nextIdx < 0 || nextIdx >= list.length) {
    toast(delta < 0 ? '已经是当前队列第一束' : '已经是当前队列最后一束', 'info');
    return;
  }
  const nextJob = list[nextIdx];
  if (!nextJob || !nextJob.id) return;
  applyJobSelection(nextJob.id);
  resetWorkspaceScroll();
  renderAll({ resetPreviewScroll: true });
  ensureJobDetail(nextJob.id);
}

function cycleReferenceImage() {
  if (state.mode !== 'bouquet' || isGalleryView()) return;
  const job = activeJob();
  if (!job) return;
  const refs = buildAssets(job).references || [];
  if (refs.length <= 1) return;
  state.compareRefIndex = (Number(state.compareRefIndex || 0) + 1) % refs.length;
  renderStage();
}

function quickApproveActiveJob() {
  if (state.mode !== 'bouquet' || isGalleryView()) return;
  const job = activeJob();
  if (!job) return;
  if (jobMaterialType(job) === 'artificial') {
    toast('仿真花处于隔离保护态，禁止快捷签核', 'error');
    return;
  }
  if (isPublishedJob(job)) {
    toast('当前花束已发布，如需更新请点击底部「更新发布」按钮', 'info');
    return;
  }
  if (job.qaStale || job.canApprove !== true) {
    toast('当前花束预审过期或未通过，请先点击「重跑预审」核验后再签核', 'error');
    return;
  }
  approveJob();
}

function setStageTab(stage) {
  const allowed = state.mode === 'species' ? ['specimen', 'compare'] : ['cover', 'compare'];
  if (!allowed.includes(stage) || state.stageTab === stage) return;
  state.stageTab = stage;
  renderStage();
}

function setPreviewTab(tab) {
  if (state.mode === 'species') {
    if (tab !== 'species') return;
    state.previewTab = 'species';
    renderPreviewTabs();
    return;
  }
  if (!PREVIEW_TAB_DEFS.some(([key]) => key === tab)) return;
  if (state.previewTab === tab) return;
  state.previewTab = tab;
  renderPreviewTabs();
  renderRight({ resetScroll: true });
}

/* ───────────────────────── 花束本地编辑与自动保存 ─────────── */

function mapBouquetCoreFields(bouquet) {
  return {
    name: bouquet.name ?? '',
    shortName: bouquet.shortName ?? '',
    form: bouquet.form,
    dailyLight: bouquet.dailyLight === true,
    petSafe: bouquet.petSafe === true,
    defaultGreeting: bouquet.defaultGreeting ?? '',
    aiReason: bouquet.aiReason ?? '',
  };
}

function mapIngredientsPayload(ingredients) {
  return (ingredients || []).map((ingredient) => ({
    id: ingredient.id,
    role: ingredient.role,
    speciesId: ingredient.speciesId ?? null,
    name: ingredient.name ?? '',
    latin: ingredient.latin ?? '',
    isNewSpecies: ingredient.isNewSpecies === true,
    imagePath: ingredient.imagePath ?? '',
    ...(ingredient.petSafe !== undefined ? { petSafe: ingredient.petSafe } : {}),
    ...(ingredient.petLabel !== undefined ? { petLabel: ingredient.petLabel } : {}),
  }));
}

function mapNewSpeciesPayload(newSpecies, { trimCareSteps = false } = {}) {
  return (newSpecies || []).map((sp) => ({
    id: sp.id,
    name: sp.name ?? '',
    latin: sp.latin ?? '',
    meaningShort: sp.meaningShort ?? '',
    petLabel: sp.petLabel ?? '',
    petSafe: sp.petSafe === true,
    careSteps: Array.isArray(sp.careSteps)
      ? trimCareSteps
        ? sp.careSteps.filter((step) => typeof step === 'string' && step.trim()).map((step) => step.trim())
        : [...sp.careSteps]
      : [],
    reviewStatus: sp.reviewStatus === 'pending' ? 'pending' : 'confirmed',
    needsReview: sp.reviewStatus === 'pending' || sp.needsReview === true,
  }));
}

function captureDraft(job) {
  const bouquet = job.bouquet || {};
  return {
    userPrompt: job.userPrompt ?? '',
    bouquet: {
      ...mapBouquetCoreFields(bouquet),
      materialType: bouquet.materialType ?? job.materialType ?? null,
      plushiePlacement: bouquet.plushiePlacement ?? null,
      wrappingPalette: bouquet.wrappingPalette ?? null,
      wrappingStyle: bouquet.wrappingStyle ?? null,
      shelfTier: bouquet.shelfTier ?? null,
    },
    card: { greeting: job.card?.greeting ?? bouquet.defaultGreeting ?? '' },
    ingredients: mapIngredientsPayload(job.ingredients),
    newSpecies: mapNewSpeciesPayload(job.newSpecies),
  };
}

function applyDraft(job, draft) {
  if (!job || !draft) return;
  if (draft.userPrompt !== undefined) job.userPrompt = draft.userPrompt;
  job.bouquet = { ...(job.bouquet || {}), ...draft.bouquet };
  job.card = { ...(job.card || {}), greeting: draft.card.greeting };
  if (Array.isArray(draft.ingredients)) {
    job.ingredients = draft.ingredients.map((draftIngredient, index) => {
      const serverIngredient = Array.isArray(job.ingredients) ? job.ingredients[index] : null;
      if (!serverIngredient) return { ...draftIngredient };
      const merged = { ...serverIngredient, ...draftIngredient };
      if (!draftIngredient.speciesId && serverIngredient.speciesId) {
        merged.speciesId = serverIngredient.speciesId;
        merged.isNewSpecies = serverIngredient.isNewSpecies;
        merged.imagePath = serverIngredient.imagePath || draftIngredient.imagePath;
        merged.imageUrl = serverIngredient.imageUrl;
      }
      return merged;
    });
  }
  if (Array.isArray(draft.newSpecies) && Array.isArray(job.newSpecies)) {
    job.newSpecies = job.newSpecies.map((sp) => {
      const draftSpecies = draft.newSpecies.find((item) => item.id === sp.id);
      return draftSpecies ? { ...sp, ...draftSpecies } : sp;
    });
  }
}

function replaceJob(jobId, serverJob) {
  if (!serverJob || !serverJob.id) return null;
  const replaced = { ...serverJob };
  delete replaced._isSummaryStub;
  state.jobDetails.set(replaced.id, replaced);
  const index = state.jobs.findIndex((job) => job && job.id === jobId);
  if (index >= 0) state.jobs[index] = replaced;
  else state.jobs.unshift(replaced);
  ensureVersions(replaced);
  return replaced;
}

function acceptServerJob(serverJob) {
  if (!serverJob || !serverJob.id) return null;
  const server = { ...serverJob };
  delete server._isSummaryStub;
  const current = state.jobDetails.get(server.id) || state.jobs.find((job) => job && job.id === server.id);
  if (current && !current._isSummaryStub) {
    const draft = captureDraft(current);
    applyDraft(server, draft);
  }
  state.jobDetails.set(server.id, server);
  const index = state.jobs.findIndex((job) => job && job.id === server.id);
  if (index >= 0) state.jobs[index] = server;
  else state.jobs.unshift(server);
  ensureVersions(server);
  return server;
}

function buildPatchPayload(job) {
  const bouquet = job.bouquet || {};
  const curationPatch = {};
  for (const key of CURATION_FIELD_KEYS) {
    if (bouquet[key] !== undefined) curationPatch[key] = bouquet[key] || null;
  }
  return {
    userPrompt: job.userPrompt ?? '',
    authorCaption: job.authorCaption ?? '',
    bouquet: {
      ...mapBouquetCoreFields(bouquet),
      ...curationPatch,
    },
    card: { greeting: job.card?.greeting ?? bouquet.defaultGreeting ?? '' },
    ingredients: mapIngredientsPayload(job.ingredients),
    newSpecies: mapNewSpeciesPayload(job.newSpecies, { trimCareSteps: true }),
  };
}

function setSaveState(jobId, status, message = '') {
  const previous = state.saveState || {};
  state.saveState = {
    id: jobId,
    status,
    at: status === 'saved' ? Date.now() : previous.id === jobId ? previous.at : null,
    message,
  };
  if (state.mode === 'bouquet' && state.activeJobId === jobId) updateSaveStatusUI();
}

function markDirty(jobId) {
  state.editRevisions.set(jobId, revisionOf(jobId) + 1);
  setSaveState(jobId, 'pending');
  scheduleSave(jobId);
}

function scheduleSave(jobId) {
  const existing = state.saveTimers.get(jobId);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    state.saveTimers.delete(jobId);
    enqueueSave(jobId);
  }, AUTOSAVE_DEBOUNCE_MS);
  state.saveTimers.set(jobId, timer);
}

function enqueueSave(jobId) {
  const previous = state.saveChains.get(jobId) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => performSave(jobId));
  state.saveChains.set(jobId, next);
  const cleanup = () => {
    if (state.saveChains.get(jobId) === next) state.saveChains.delete(jobId);
  };
  next.then(cleanup, cleanup);
  return next;
}

async function flushPendingSave(jobId = state.activeJobId) {
  if (!jobId) return;
  let guard = 0;
  while (guard < 6) {
    guard += 1;
    const timer = state.saveTimers.get(jobId);
    if (timer) {
      window.clearTimeout(timer);
      state.saveTimers.delete(jobId);
      await enqueueSave(jobId);
    }
    const chain = state.saveChains.get(jobId);
    if (chain) await chain.catch(() => {});
    const dirty = revisionOf(jobId) !== savedRevisionOf(jobId);
    const hasTimer = state.saveTimers.has(jobId);
    const hasChain = state.saveChains.has(jobId);
    if (!dirty && !hasTimer && !hasChain) break;
    if (!hasTimer && !hasChain) break;
  }
}

async function performSave(jobId) {
  const job = findJob(jobId);
  if (!job) return;
  const revision = revisionOf(jobId);
  if (revision === savedRevisionOf(jobId) && !state.saveTimers.has(jobId)) return;
  setSaveState(jobId, 'saving');
  try {
    const payload = buildPatchPayload(job);
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const current = findJob(jobId);
    if (!current) return;
    const latestRevision = revisionOf(jobId);
    if (latestRevision === revision) {
      replaceJob(jobId, response);
      state.savedRevisions.set(jobId, revision);
      setSaveState(jobId, 'saved');
      if (state.mode === 'bouquet' && state.activeJobId === jobId) {
        updateCurationReadonlyUI(findJob(jobId));
        renderLeft();
        renderQA();
        renderRejectionNote();
        renderNewSpecies();
        renderActionBar();
        syncPhoneLive();
      } else {
        renderLeft();
      }
      refreshClusters();
    } else {
      const draft = captureDraft(current);
      replaceJob(jobId, response);
      applyDraft(findJob(jobId), draft);
      state.savedRevisions.set(jobId, revision);
      setSaveState(jobId, 'pending');
      if (state.mode === 'bouquet' && state.activeJobId === jobId) {
        updateCurationReadonlyUI(findJob(jobId));
        renderLeft();
        renderQA();
        renderRejectionNote();
        renderNewSpecies();
        renderActionBar();
        syncPhoneLive();
      } else {
        renderLeft();
      }
      scheduleSave(jobId);
    }
  } catch (error) {
    setSaveState(jobId, 'error', error?.message || '保存失败');
    if (state.mode === 'bouquet' && state.activeJobId === jobId) updateSaveStatusUI();
    toast(`自动保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

function applyEdit(job, path, value) {
  const parts = String(path || '').split('.');
  if (parts[0] === 'job') {
    if (parts[1] === 'userPrompt') {
      job.userPrompt = value;
      return true;
    }
    if (parts[1] === 'authorCaption') {
      job.authorCaption = value;
      return true;
    }
    return false;
  }
  if (parts[0] === 'bouquet') {
    const key = parts[1];
    job.bouquet = job.bouquet || {};
    const bouquet = job.bouquet;
    if (key === 'petSafe' || key === 'dailyLight') {
      bouquet[key] = Boolean(value);
      return true;
    }
    if (key === 'defaultGreeting') {
      bouquet.defaultGreeting = value;
      job.card = { ...(job.card || {}), greeting: value };
      return true;
    }
    if (['name', 'shortName', 'form', 'aiReason'].includes(key)) {
      bouquet[key] = value;
      return true;
    }
    if (CURATION_FIELD_KEYS.includes(key)) {
      const normalized = typeof value === 'string' && value.trim() ? value.trim() : null;
      bouquet[key] = normalized;
      job[key] = normalized;
      if (key === 'materialType' && normalized === 'artificial') {
        bouquet.petSafe = false;
        job.newSpecies = [];
      }
      return true;
    }
    return false;
  }
  if (parts[0] === 'ingredient') {
    const index = Number(parts[1]);
    const key = parts[2];
    const ingredient = Array.isArray(job.ingredients) ? job.ingredients[index] : null;
    if (!ingredient) return false;
    if (key === 'name') {
      const previousName = String(ingredient.name || '');
      ingredient.name = value;
      const trimmed = String(value || '').trim();
      if (trimmed && trimmed !== previousName.trim()) {
        const newSpeciesMatch = (job.newSpecies || []).find((sp) => sp && sp.name === trimmed);
        const catalogMatch = (state.status?.catalog || []).find((item) => item && item.name === trimmed);
        const libraryMatch = (state.species || []).find((sp) => sp && sp.name === trimmed);
        if (newSpeciesMatch) {
          ingredient.speciesId = newSpeciesMatch.id;
          ingredient.isNewSpecies = true;
          ingredient.latin = newSpeciesMatch.latin || ingredient.latin || '';
        } else if (catalogMatch) {
          ingredient.speciesId = catalogMatch.id;
          ingredient.isNewSpecies = false;
          ingredient.latin = catalogMatch.latin || ingredient.latin || '';
        } else if (libraryMatch) {
          ingredient.speciesId = libraryMatch.id;
          ingredient.isNewSpecies = false;
          ingredient.latin = libraryMatch.latin || ingredient.latin || '';
        }
      }
      return true;
    }
    return false;
  }
  if (parts[0] === 'species') {
    const index = Number(parts[1]);
    const key = parts[2];
    const species = Array.isArray(job.newSpecies) ? job.newSpecies[index] : null;
    if (!species) return false;
    if (key === 'careSteps') {
      species.careSteps = String(value || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      return true;
    }
    if (key === 'petSafe') {
      species.petSafe = Boolean(value);
      return true;
    }
    if (['name', 'latin', 'meaningShort', 'petLabel'].includes(key)) {
      species[key] = value;
      return true;
    }
    return false;
  }
  return false;
}

function updateFieldCounter(el, path) {
  const wrap = el.closest('.field, .mini-field');
  const counter = wrap ? wrap.querySelector('.counter') : null;
  if (!counter) return;
  if (path === 'bouquet.shortName') counter.textContent = `${Array.from(String(el.value || '')).length}/10`;
  else if (path.endsWith('.meaningShort') || path.endsWith('meaningShort')) counter.textContent = `${Array.from(String(el.value || '')).length}/6`;
}

function updateSpeciesNamePreview(el, path, value) {
  if (!/^species\.\d+\.name$/.test(path)) return;
  const card = el.closest('.ns-card');
  const target = card ? card.querySelector('.ns-name-preview') : null;
  if (target) target.textContent = String(value || '').trim() || '未命名';
}

function updatePetSuggestionUI(job) {
  const textEl = $('#petSwitchText');
  if (textEl) textEl.textContent = job?.bouquet?.petSafe ? '已标为友好' : '需高处摆放';
  const box = $('#petSuggestionBox');
  if (box) {
    const petSafe = job?.bouquet?.petSafe === true;
    const mismatch = typeof job?.suggestedPetSafe === 'boolean' && (job.suggestedPetSafe === true) !== petSafe;
    box.classList.toggle('is-mismatch', mismatch);
    box.innerHTML = renderPetSuggestionHTML(job);
  }
}

function updateCurationReadonlyUI(job) {
  if (!job) return;
  const keyEl = $('#curationClusterKey');
  const sizeEl = $('#curationClusterSize');
  if (keyEl) keyEl.textContent = jobClusterKey(job) || '—';
  if (sizeEl) sizeEl.textContent = `${jobClusterSize(job)} 款`;
}

async function refreshClusters() {
  try {
    const response = await apiGet('/api/clusters');
    applyClustersResponse(response);
    if (state.mode === 'bouquet') {
      renderLeft();
      updateCurationReadonlyUI(activeJob());
      if (isGalleryView()) {
        renderGalleryClusterBanner();
        renderGalleryGrid();
      }
    }
  } catch {
    // 聚类汇总刷新失败不打断当前操作
  }
}

function syncQueueJobsFromApi({ preserveSearchFocus = false } = {}) {
  const shouldAutoSelect = state.leftTab === 'pending' && !isPendingGridView();
  state.pendingGridScrollTop = 0;
  state.publishedGridScrollTop = 0;
  return loadJobsSummary({ append: false, autoSelectFirst: shouldAutoSelect, tab: state.leftTab })
    .then(() => {
      renderLeft();
      if (isGalleryView()) {
        if (preserveSearchFocus && $('#galleryGrid')) {
          const toolbar = $('#unifiedFilterBar');
          if (toolbar && typeof renderBouquetUnifiedFilterBarHTML === 'function') {
            toolbar.outerHTML = renderBouquetUnifiedFilterBarHTML();
          } else {
            renderGalleryFilterState();
          }
          const chipsHost = $('#pendingActiveFilters');
          if (chipsHost) {
            const html = renderPendingActiveFilterChipsHTML();
            chipsHost.hidden = !html;
            chipsHost.innerHTML = html;
          }
          renderGalleryClusterBanner();
          renderGalleryGrid();
          const scroller = $('#galleryScroll');
          if (scroller) scroller.scrollTop = 0;
        } else {
          renderGallery();
        }
      }
    })
    .catch(() => {});
}

function schedulePendingSearchSync() {
  if (pendingSearchTimer) window.clearTimeout(pendingSearchTimer);
  pendingSearchTimer = window.setTimeout(() => {
    pendingSearchTimer = null;
    syncQueueJobsFromApi({ preserveSearchFocus: true });
  }, 220);
}

function applyPendingMainFilter(key) {
  const q = state.queueCuration;
  if (key === 'all') {
    q.primaryForm = '';
    q.subForm = '';
    q.form = '';
    q.dailyLightOnly = false;
    q.petSafe = '';
  } else if (key === 'dailyLight') {
    q.dailyLightOnly = !q.dailyLightOnly;
  } else if (key === 'petSafe') {
    q.primaryForm = '';
    q.subForm = '';
    q.form = '';
    q.dailyLightOnly = false;
    q.petSafe = 'true';
  } else if (PRIMARY_FORMS.includes(key)) {
    q.primaryForm = q.primaryForm === key ? '' : key;
    q.subForm = '';
    q.form = '';
  } else {
    q.form = q.form === key ? '' : key;
    q.primaryForm = '';
    q.subForm = '';
  }
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function setMaterialFilter(scope, material) {
  const valid = ['', 'non-artificial', 'fresh', 'dried-preserved', 'artificial'];
  const next = valid.includes(material) ? material : '';
  state.queueCuration.materialType = next;
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function toggleCurationFilter(scope, key) {
  if (key !== 'multiClusterOnly' && key !== 'plushieOnly') return Promise.resolve();
  state.queueCuration[key] = !state.queueCuration[key];
  state.bouquetGallery[key] = state.queueCuration[key];
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function focusClusterFilter(clusterKey, scope = 'queue') {
  const key = String(clusterKey || '').trim();
  if (!key) return Promise.resolve();
  state.queueCuration.clusterKey = state.queueCuration.clusterKey === key ? '' : key;
  state.bouquetGallery.clusterKey = state.queueCuration.clusterKey;
  if (state.queueCuration.clusterKey) {
    state.queueCuration.multiClusterOnly = false;
    state.queueCuration.plushieOnly = false;
    state.bouquetGallery.multiClusterOnly = false;
    state.bouquetGallery.plushieOnly = false;
  }
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function clearClusterFilter(scope = 'queue') {
  state.queueCuration.clusterKey = '';
  state.bouquetGallery.clusterKey = '';
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function resetQueueCuration() {
  state.queueCuration = {
    shop: '',
    form: '',
    primaryForm: '',
    subForm: '',
    status: '',
    materialType: '',
    topic: '',
    colorFamily: '',
    petSafe: '',
    petBucket: '',
    qaHealth: '',
    editorialBoost: '',
    speciesId: '',
    speciesName: '',
    dailyLightOnly: false,
    multiClusterOnly: false,
    plushieOnly: false,
    clusterKey: '',
    query: '',
  };
  state.bouquetGallery = { filter: 'all', query: '', multiClusterOnly: false, plushieOnly: false, clusterKey: '' };
  const input = $('#gallerySearchInput');
  if (input && state.mode === 'bouquet') input.value = '';
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

function setQueueFilter(key, value) {
  if (!['shop', 'form', 'primaryForm', 'subForm', 'status', 'materialType', 'topic', 'colorFamily', 'petSafe', 'petBucket', 'qaHealth', 'editorialBoost', 'speciesId'].includes(key)) {
    return Promise.resolve();
  }
  state.queueCuration[key] = String(value || '');
  if (key === 'primaryForm') {
    state.queueCuration.subForm = '';
    state.queueCuration.form = '';
  }
  if (key === 'subForm') {
    state.queueCuration.form = '';
  }
  if (key === 'speciesId' && !value) state.queueCuration.speciesName = '';
  return syncQueueJobsFromApi({ preserveSearchFocus: true });
}

async function setJobSizeTier(jobId, rawTier) {
  const id = String(jobId || '').trim();
  if (!id) return;
  const nextOverride = ['handheld', 'standard', 'grand'].includes(rawTier) ? rawTier : null;
  const existing =
    (state.jobDetails && state.jobDetails.get(id)) ||
    (state.jobs || []).find((j) => j && j.id === id) ||
    (state.jobsSummary?.rows || []).find((r) => r && r.id === id) ||
    null;
  if (!existing) return;
  const prevTax = resolveJobTaxonomyClient(existing);
  if (prevTax.primaryForm !== 'bouquet') {
    toast('仅花束容器支持切换小/中/大束分档', 'error');
    return;
  }
  if ((prevTax.sizeTierOverride || null) === nextOverride) return;
  const busyKey = `size-tier:${id}`;
  if (state.busy[busyKey]) return;
  state.busy[busyKey] = true;
  const safeSelId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(id)
    : id.replace(/"/g, '\\"');
  const toggleBarsBusy = (isBusy) => {
    $$(`[data-size-tier-bar="${safeSelId}"]`).forEach((bar) => {
      bar.classList.toggle('is-busy', isBusy);
      bar.querySelectorAll('button[data-action="set-size-tier"]').forEach((btn) => {
        btn.disabled = isBusy;
      });
    });
  };
  toggleBarsBusy(true);
  try {
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(id)}/size-tier`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sizeTierOverride: nextOverride }),
    });
    const updated = replaceJob(id, response) || response;
    const nextTax = resolveJobTaxonomyClient(updated);
    const prevSubForm = prevTax.subForm;
    const nextSubForm = nextTax.subForm;
    if (Array.isArray(state.jobsSummary?.rows)) {
      const row = state.jobsSummary.rows.find((r) => r && r.id === id);
      if (row) {
        row.sizeTier = nextTax.sizeTier;
        row.autoSizeTier = nextTax.autoSizeTier;
        row.sizeTierOverride = nextTax.sizeTierOverride;
        row.subForm = nextTax.subForm;
        row.displayFormLabel = nextTax.displayFormLabel;
        if (updated.updatedAt) row.updatedAt = updated.updatedAt;
        if (row.bouquet) {
          if (nextTax.sizeTierOverride) row.bouquet.sizeTierOverride = nextTax.sizeTierOverride;
          else delete row.bouquet.sizeTierOverride;
        }
      }
    }
    if (prevSubForm && nextSubForm && prevSubForm !== nextSubForm) {
      for (const map of [state.jobsSummary?.facets?.subForms, state.jobsSummary?.counts?.bySubForm]) {
        if (!map || typeof map !== 'object') continue;
        if (typeof map[prevSubForm] === 'number' && map[prevSubForm] > 0) map[prevSubForm] -= 1;
        map[nextSubForm] = (Number(map[nextSubForm]) || 0) + 1;
      }
    }
    delete state.busy[busyKey];
    if (isGalleryView()) {
      const toolbar = $('#unifiedFilterBar');
      if (toolbar && typeof renderBouquetUnifiedFilterBarHTML === 'function') {
        toolbar.outerHTML = renderBouquetUnifiedFilterBarHTML();
      }
      const grid = $('#galleryGrid');
      const cardRow = (state.jobsSummary?.rows || []).find((r) => r && r.id === id) || updated;
      const cardSel = isPendingGridView()
        ? `.gallery-card[data-job-id="${id.replace(/"/g, '\\"')}"]`
        : `.gallery-card[data-id="${id.replace(/"/g, '\\"')}"]`;
      const existingCard = grid && typeof grid.querySelector === 'function' ? grid.querySelector(cardSel) : null;
      if (existingCard) {
        existingCard.outerHTML = isPendingGridView()
          ? renderPendingGalleryCard(cardRow)
          : renderBouquetGalleryCard(cardRow);
      } else {
        const scroller = $('#galleryScroll');
        const prevTop = scroller ? scroller.scrollTop : 0;
        renderGalleryGrid();
        if (scroller) scroller.scrollTop = prevTop;
      }
    }
    if (activeJob()?.id === id) {
      const wrap = $('#editorTaxonomyWrap');
      if (wrap) wrap.outerHTML = renderEditorTaxonomyHTML(updated);
      syncPhoneLive();
    }
    const label = SIZE_TIER_LABELS[nextTax.sizeTier] || nextTax.subLabel || '中束';
    toast(
      nextTax.sizeTierOverride
        ? `已切为「${label}」（免重审）`
        : `已恢复自动推荐「${label}」（免重审）`,
      'success',
    );
    loadDashboard({ force: true }).catch(() => {});
  } catch (error) {
    toast(error?.message || '切换花束档位失败，请重试', 'error');
  } finally {
    delete state.busy[busyKey];
    toggleBarsBusy(false);
  }
}

async function saveActiveJobEditorial() {
  const job = activeJob();
  if (!job) return;
  if (jobMaterialType(job) === 'artificial') {
    toast('仿真花不可设为首页主推', 'error');
    return;
  }
  const panel = $('#editorialSchedulePanel');
  if (!panel) return;
  const boostEl = panel.querySelector('[data-editorial-input="editorialBoost"]');
  const startEl = panel.querySelector('[data-editorial-input="editorialStartDate"]');
  const endEl = panel.querySelector('[data-editorial-input="editorialEndDate"]');
  const boost = Number(boostEl?.value || 0);
  const startDate = boost > 0 ? String(startEl?.value || '').trim() : '';
  const endDate = boost > 0 ? String(endEl?.value || '').trim() : '';
  if (boost > 0 && startDate && endDate && startDate > endDate) {
    toast('生效开始日不能晚于生效截止日', 'error');
    return;
  }
  const busyKey = `editorial:${job.id}`;
  if (state.busy[busyKey]) return;
  state.busy[busyKey] = true;
  renderEditor();
  try {
    const payload = {
      editorialBoost: boost,
      ...(boost > 0 && startDate ? { editorialStartDate: startDate } : {}),
      ...(boost > 0 && endDate ? { editorialEndDate: endDate } : {}),
    };
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(job.id)}/editorial`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const updated = replaceJob(job.id, response) || response;
    const edMeta = jobEditorialMeta(updated);
    if (Array.isArray(state.jobsSummary?.rows)) {
      const row = state.jobsSummary.rows.find((r) => r && r.id === job.id);
      if (row) {
        row.editorialBoost = edMeta.boost;
        row.editorialStartDate = edMeta.startDate;
        row.editorialEndDate = edMeta.endDate;
        row.editorialStatus = edMeta.status;
        if (updated.updatedAt) row.updatedAt = updated.updatedAt;
      }
    }
    toast(boost > 0 ? '已保存首页主推排期（免重审）' : '已恢复常规排序（免重审）', 'success');
    loadDashboard({ force: true }).catch(() => {});
  } catch (error) {
    toast(error?.message || '保存主推失败，请重试', 'error');
  } finally {
    delete state.busy[busyKey];
    renderEditor();
    renderLeft();
    if (isGalleryView()) renderGalleryGrid();
  }
}

function toggleSelectJobForBatch(jobId, checked, expectedUpdatedAt) {
  if (!jobId) return;
  if (checked && expectedUpdatedAt) {
    const candidate =
      (state.jobDetails && state.jobDetails.get(jobId)) ||
      (state.jobs || []).find((j) => j && j.id === jobId) ||
      (state.jobsSummary?.rows || []).find((r) => r && r.id === jobId) ||
      null;
    if (candidate && (candidate.canApprove !== true || (typeof jobMaterialType === 'function' && jobMaterialType(candidate) === 'artificial'))) return;
    state.selectedJobs.set(jobId, { id: jobId, expectedUpdatedAt });
    if (state.selectedJobMeta && candidate) {
      state.selectedJobMeta.set(jobId, {
        id: jobId,
        shortName: candidate.shortName || candidate.bouquet?.shortName || '',
        name: candidate.name || candidate.bouquet?.name || '',
        shop: candidate.shop || candidate.sourceMeta?.shopId || '',
        canApprove: candidate.canApprove === true,
      });
    }
  } else {
    state.selectedJobs.delete(jobId);
    if (state.selectedJobMeta) state.selectedJobMeta.delete(jobId);
  }
  renderBatchReviewBar();
  renderQueueList();
  if (typeof syncPendingGridSelectionUI === 'function') syncPendingGridSelectionUI();
}

function openBatchApproveModal() {
  const ids = Array.from(state.selectedJobs.keys());
  if (ids.length === 0) {
    toast('请先手动勾选需要签核的花束卡片', 'error');
    return;
  }
  state.modal = {
    type: 'batch-approve',
    reviewer: 'Flora Studio 审校员',
    note: '',
    submitting: false,
    result: null,
  };
  renderModal();
  focusModal();
}

function renderBatchApproveModalHTML() {
  const modal = state.modal;
  const ids = Array.from(state.selectedJobs.keys());
  const selectedRows = ids.map((id) => {
    const row =
      state.jobsSummary.rows.find((r) => r.id === id) ||
      findJob(id) ||
      state.selectedJobMeta?.get(id) || { id, shortName: id, canApprove: true };
    return row;
  });
  const listHtml = selectedRows
    .map((row) => {
      const name = row.shortName || row.bouquet?.shortName || row.name || row.id;
      const can = row.canApprove === true;
      const shop = row.shop || row.sourceMeta?.shopId || '';
      return `<div class="batch-modal-item">
        <div class="batch-modal-item-main">
          <div class="batch-modal-item-name">${escapeHtml(name)}</div>
          <div class="batch-modal-item-sub">${escapeHtml(shop || row.id)} · rev ${escapeHtml(state.selectedJobs.get(row.id).expectedUpdatedAt)}</div>
        </div>
        <span class="job-pill ${can ? 'is-lime' : 'is-warn'}">${can ? '当前预审通过' : '服务端将复核'}</span>
      </div>`;
    })
    .join('');
  const result = modal.result;
  const resultHtml = result
    ? `<div class="batch-modal-result">
        <div><strong>签核完成：</strong>通过 <span class="tabular">${result.approvedCount}</span> 束 · 拒绝 <span class="tabular">${result.rejectedCount}</span> 束</div>
        ${
          Array.isArray(result.rejected) && result.rejected.length > 0
            ? `<ul class="batch-modal-rejected">${result.rejected
                .map((r) => `<li><strong>${escapeHtml(r.id)}</strong>：${escapeHtml(r.reason || r.code || '未通过校验')}</li>`)
                .join('')}</ul>`
            : ''
        }
      </div>`
    : '';
  return `
    <div class="modal-backdrop" role="presentation">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="batchApproveTitle">
        <div class="modal-head">
          <h2 class="modal-title" id="batchApproveTitle">批量签核所选（${selectedRows.length} 束）</h2>
          <button type="button" class="modal-close" data-action="close-modal" aria-label="关闭弹窗" ${modal.submitting ? 'disabled' : ''}>✕</button>
        </div>
        <div class="modal-body">
          <p class="modal-desc">仅提交您人工显式勾选的花束；服务端将逐条重算最新机器预审与 pet-safety-db 毒理摘要，任一不达标或已过期项将明示拒绝原因，绝不静默放行。</p>
          <div class="batch-modal-list">${listHtml || '<div class="batch-modal-item-sub">当前无待签核项</div>'}</div>
          <label class="field" style="margin-top:12px;">
            <span class="field-label">审校人</span>
            <input type="text" class="field-input" id="batchReviewerInput" value="${escapeAttr(modal.reviewer || 'Flora Studio 审校员')}" ${modal.submitting ? 'disabled' : ''}>
          </label>
          <label class="field" style="margin-top:10px;">
            <span class="field-label">审阅说明（可选）</span>
            <input type="text" class="field-input" id="batchNoteInput" value="${escapeAttr(modal.note || '')}" placeholder="如：人工逐束核对画质、配方与毒理无误" ${modal.submitting ? 'disabled' : ''}>
          </label>
          ${resultHtml}
        </div>
        <div class="modal-foot">
          <button type="button" class="btn-ghost" data-action="close-modal" ${modal.submitting ? 'disabled' : ''}>${result ? '关闭' : '取消'}</button>
          ${
            !result
              ? `<button type="button" class="btn-primary" data-action="batch-approve-submit" ${modal.submitting || selectedRows.length === 0 ? 'disabled' : ''}>${
                  modal.submitting ? '服务端校验并签核中…' : `确认签核 ${selectedRows.length} 束`
                }</button>`
              : ''
          }
        </div>
      </div>
    </div>`;
}

async function submitBatchApprove() {
  if (!state.modal || state.modal.type !== 'batch-approve' || state.modal.submitting) return;
  const items = Array.from(state.selectedJobs.values());
  if (!items.length) return;
  const reviewer = String($('#batchReviewerInput')?.value || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const note = String($('#batchNoteInput')?.value || '').trim();
  state.modal.reviewer = reviewer;
  state.modal.note = note;
  state.modal.submitting = true;
  state.busy['batch-approve'] = true;
  renderModal();
  renderBatchReviewBar();
  if (typeof syncPendingGridSelectionUI === 'function') syncPendingGridSelectionUI();
  try {
    const result = await apiFetch('/api/jobs/batch-approve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reviewer, note, items }),
    });
    state.modal.result = result;
    for (const rejected of result.rejected || []) {
      if (rejected.code === 'STALE_REVISION') {
        state.selectedJobs.delete(rejected.id);
        if (state.selectedJobMeta) state.selectedJobMeta.delete(rejected.id);
        state.jobDetails.delete(rejected.id);
      }
    }
    for (const okItem of result.approved || []) {
      state.selectedJobs.delete(okItem.id);
      if (state.selectedJobMeta) state.selectedJobMeta.delete(okItem.id);
      state.jobDetails.delete(okItem.id);
    }
    const autoSelectFirst = !(typeof isPendingGridView === 'function' && isPendingGridView());
    await Promise.all([
      loadJobsSummary({ append: false, autoSelectFirst, tab: state.leftTab }).catch(() => {}),
      refreshClusters().catch(() => {}),
      loadSpeciesList().catch(() => {}),
    ]);
    renderAll();
    if (result.approvedCount > 0 && result.rejectedCount === 0) {
      toast(`批量签核成功：已发布 ${result.approvedCount} 束`, 'success');
    } else if (result.approvedCount > 0 && result.rejectedCount > 0) {
      toast(`已签核 ${result.approvedCount} 束，另有 ${result.rejectedCount} 束被服务端拦截（详见弹窗）`, 'info');
    } else {
      toast(`0 束通过，${result.rejectedCount} 束被服务端拦截（详见弹窗）`, 'error');
    }
  } catch (error) {
    toast(`批量签核失败：${error?.message || '请稍后重试'}`, 'error');
  } finally {
    state.busy['batch-approve'] = false;
    if (state.modal?.type === 'batch-approve') {
      state.modal.submitting = false;
      renderModal();
    }
    renderBatchReviewBar();
    if (typeof syncPendingGridSelectionUI === 'function') syncPendingGridSelectionUI();
  }
}

function handleFieldEdit(el) {
  const job = activeJob();
  if (!job) return;
  const path = el.dataset.edit;
  if (!path) return;
  const isCheckbox = el.type === 'checkbox';
  const value = isCheckbox ? el.checked : el.value;
  if (!applyEdit(job, path, value)) return;
  updateFieldCounter(el, path);
  updateSpeciesNamePreview(el, path, value);
  if (path === 'bouquet.petSafe') updatePetSuggestionUI(job);
  if (path === 'bouquet.dailyLight') {
    const text = $('#dailyLightText');
    if (text) text.textContent = value ? '日常轻束' : '常规花束';
  }
  if (path.startsWith('species.') && path.endsWith('.petSafe')) {
    const wrap = el.closest('.field-switch');
    const text = wrap ? wrap.querySelector('.switch-text') : null;
    if (text) text.textContent = value ? '对猫狗友好' : '需高处摆放 / 避免误食';
  }
  markDirty(job.id);
  if (path === 'bouquet.materialType') {
    state.curationDetailsOpen = true;
    renderLeft();
    renderEditor();
    renderNewSpecies();
  }
  if (path === 'bouquet.form' || path === 'bouquet.shortName' || path === 'bouquet.name' || path === 'bouquet.wrappingStyle' || path === 'bouquet.sizeSpec') {
    const taxWrap = $('#editorTaxonomyWrap');
    if (taxWrap) taxWrap.outerHTML = renderEditorTaxonomyHTML(job);
    else {
      const taxBadge = $('#editorTaxonomyBadge');
      if (taxBadge) taxBadge.innerHTML = `小程序归属：<strong>${escapeHtml(resolvePreviewTaxonomy(job).displayFormLabel)}</strong>`;
    }
  }
  if (path === 'bouquet.shortName' || path === 'bouquet.name') {
    renderLeft();
    renderReviewHead();
  }
  syncPhoneLive();
}

function addIngredient() {
  const job = activeJob();
  if (!job) return;
  const roleSelect = $('#addIngredientRole');
  const role = roleSelect && ROLE_ORDER.includes(roleSelect.value) ? roleSelect.value : 'secondary';
  job.ingredients = Array.isArray(job.ingredients) ? job.ingredients : [];
  const index = job.ingredients.length;
  job.ingredients.push({
    role,
    speciesId: null,
    name: '',
    latin: '',
    isNewSpecies: false,
    imagePath: '',
  });
  markDirty(job.id);
  renderEditor();
  syncPhoneLive();
  window.setTimeout(() => {
    const input = document.querySelector(`[data-edit="ingredient.${index}.name"]`);
    if (input) input.focus();
  }, 0);
}

function removeIngredient(index) {
  const job = activeJob();
  if (!job || !Array.isArray(job.ingredients)) return;
  if (!Number.isInteger(index) || index < 0 || index >= job.ingredients.length) return;
  job.ingredients.splice(index, 1);
  markDirty(job.id);
  renderEditor();
  syncPhoneLive();
}

function applySuggestedPetSafe() {
  const job = activeJob();
  if (!job || typeof job.suggestedPetSafe !== 'boolean') return;
  job.bouquet = job.bouquet || {};
  job.bouquet.petSafe = job.suggestedPetSafe === true;
  markDirty(job.id);
  renderEditor();
  syncPhoneLive();
  toast(`已将整束猫狗安全标记为「${job.bouquet.petSafe ? '对猫狗友好' : '需高处摆放'}」（采用系统 ASPCA 建议）`, 'success');
}

/* ───────────────────────── 花材本地编辑与自动保存 ─────────── */

function captureSpeciesDraft(sp) {
  const draft = {};
  for (const key of SPECIES_EDIT_KEYS) {
    const value = sp[key];
    draft[key] = Array.isArray(value) ? [...value] : value;
  }
  return draft;
}

function applySpeciesDraft(sp, draft) {
  if (!sp || !draft) return;
  for (const key of SPECIES_EDIT_KEYS) {
    if (draft[key] !== undefined) sp[key] = Array.isArray(draft[key]) ? [...draft[key]] : draft[key];
  }
}

function buildSpeciesPayload(sp) {
  return {
    category: sp.category === 'foliage' ? 'foliage' : 'cut-flower',
    name: String(sp.name || ''),
    latin: String(sp.latin || ''),
    season: String(sp.season || ''),
    peakMonths: Array.isArray(sp.peakMonths)
      ? sp.peakMonths.map(Number).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12).sort((a, b) => a - b)
      : [],
    vaseLife: String(sp.vaseLife || ''),
    careDifficulty: String(sp.careDifficulty || ''),
    scent: String(sp.scent || ''),
    petSafe: sp.petSafe === true,
    petLabel: String(sp.petLabel || ''),
    meaningShort: String(sp.meaningShort || ''),
    story: String(sp.story || ''),
    zodiac: String(sp.zodiac || ''),
    birthMonth: String(sp.birthMonth || ''),
    giftFor: Array.isArray(sp.giftFor) ? sp.giftFor.map((s) => String(s)) : [],
    buyingTips: Array.isArray(sp.buyingTips) ? sp.buyingTips.map((s) => String(s)) : [],
    careSteps: Array.isArray(sp.careSteps) ? sp.careSteps.map((s) => String(s)) : [],
    userPrompt: String(sp.userPrompt || ''),
  };
}

function setSpeciesSaveState(speciesId, status, message = '') {
  const previous = state.speciesSaveState || {};
  state.speciesSaveState = {
    id: speciesId,
    status,
    at: status === 'saved' ? Date.now() : previous.id === speciesId ? previous.at : null,
    message,
  };
  if (state.mode === 'species' && state.activeSpeciesId === speciesId) updateSaveStatusUI();
}

function markSpeciesDirty(speciesId) {
  state.speciesEditRevisions.set(speciesId, speciesRevisionOf(speciesId) + 1);
  setSpeciesSaveState(speciesId, 'pending');
  scheduleSpeciesSave(speciesId);
}

function scheduleSpeciesSave(speciesId) {
  const existing = state.speciesSaveTimers.get(speciesId);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    state.speciesSaveTimers.delete(speciesId);
    enqueueSpeciesSave(speciesId);
  }, AUTOSAVE_DEBOUNCE_MS);
  state.speciesSaveTimers.set(speciesId, timer);
}

function enqueueSpeciesSave(speciesId) {
  const previous = state.speciesSaveChains.get(speciesId) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => performSpeciesSave(speciesId));
  state.speciesSaveChains.set(speciesId, next);
  const cleanup = () => {
    if (state.speciesSaveChains.get(speciesId) === next) state.speciesSaveChains.delete(speciesId);
  };
  next.then(cleanup, cleanup);
  return next;
}

async function flushPendingSpeciesSave(speciesId = state.activeSpeciesId) {
  if (!speciesId) return;
  let guard = 0;
  while (guard < 6) {
    guard += 1;
    const timer = state.speciesSaveTimers.get(speciesId);
    if (timer) {
      window.clearTimeout(timer);
      state.speciesSaveTimers.delete(speciesId);
      await enqueueSpeciesSave(speciesId);
    }
    const chain = state.speciesSaveChains.get(speciesId);
    if (chain) await chain.catch(() => {});
    const dirty = speciesRevisionOf(speciesId) !== speciesSavedRevisionOf(speciesId);
    const hasTimer = state.speciesSaveTimers.has(speciesId);
    const hasChain = state.speciesSaveChains.has(speciesId);
    if (!dirty && !hasTimer && !hasChain) break;
    if (!hasTimer && !hasChain) break;
  }
}

function upsertSpeciesRecord(record) {
  if (!record || !record.id) return null;
  const index = state.species.findIndex((sp) => sp && sp.id === record.id);
  if (index >= 0) state.species[index] = record;
  else state.species.unshift(record);
  return record;
}

function acceptServerSpecies(serverRecord) {
  if (!serverRecord || !serverRecord.id) return null;
  const index = state.species.findIndex((sp) => sp && sp.id === serverRecord.id);
  if (index < 0) {
    state.species.unshift(serverRecord);
    return serverRecord;
  }
  const current = state.species[index];
  const draft = captureSpeciesDraft(current);
  const merged = { ...current, ...serverRecord };
  applySpeciesDraft(merged, draft);
  state.species[index] = merged;
  return merged;
}

async function performSpeciesSave(speciesId) {
  const sp = findSpecies(speciesId);
  if (!sp) return;
  const revision = speciesRevisionOf(speciesId);
  if (revision === speciesSavedRevisionOf(speciesId) && !state.speciesSaveTimers.has(speciesId)) return;
  setSpeciesSaveState(speciesId, 'saving');
  try {
    const payload = buildSpeciesPayload(sp);
    const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const record = response?.species || response?.item || response;
    const current = findSpecies(speciesId);
    if (!current || !record) return;
    const latestRevision = speciesRevisionOf(speciesId);
    if (latestRevision === revision) {
      upsertSpeciesRecord(record);
      state.speciesSavedRevisions.set(speciesId, revision);
      setSpeciesSaveState(speciesId, 'saved');
      if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
        renderLeft();
        renderQA();
        renderRejectionNote();
        renderActionBar();
        syncPhoneLive();
      } else {
        renderLeft();
      }
    } else {
      const draft = captureSpeciesDraft(current);
      state.species[indexOfSpecies(speciesId)] = { ...record };
      applySpeciesDraft(findSpecies(speciesId), draft);
      state.speciesSavedRevisions.set(speciesId, revision);
      setSpeciesSaveState(speciesId, 'pending');
      if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
        renderLeft();
        renderQA();
        renderRejectionNote();
        renderActionBar();
        syncPhoneLive();
      } else {
        renderLeft();
      }
      scheduleSpeciesSave(speciesId);
    }
  } catch (error) {
    setSpeciesSaveState(speciesId, 'error', error?.message || '保存失败');
    if (state.mode === 'species' && state.activeSpeciesId === speciesId) updateSaveStatusUI();
    toast(`花材自动保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

function indexOfSpecies(speciesId) {
  return state.species.findIndex((sp) => sp && sp.id === speciesId);
}

function applySpeciesEdit(sp, key, value) {
  if (!sp || !key) return false;
  if (key === 'petSafe') {
    sp.petSafe = Boolean(value);
    return true;
  }
  if (key === 'category') {
    sp.category = value === 'foliage' ? 'foliage' : 'cut-flower';
    return true;
  }
  if (key === 'careDifficulty') {
    sp.careDifficulty = CARE_DIFFICULTIES.includes(value) ? value : '日常照料';
    return true;
  }
  if (key === 'giftFor') {
    sp.giftFor = String(value || '')
      .split(/[,，、\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
    return true;
  }
  if (key === 'buyingTips' || key === 'careSteps') {
    sp[key] = String(value || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return true;
  }
  if (
    ['name', 'latin', 'season', 'vaseLife', 'scent', 'petLabel', 'meaningShort', 'story', 'zodiac', 'birthMonth', 'userPrompt'].includes(key)
  ) {
    sp[key] = String(value ?? '');
    return true;
  }
  return false;
}

function handleSpeciesFieldEdit(el) {
  const sp = activeSpecies();
  if (!sp) return;
  const key = el.dataset.speciesEdit;
  if (!key) return;
  const isCheckbox = el.type === 'checkbox';
  const value = isCheckbox ? el.checked : el.value;
  if (!applySpeciesEdit(sp, key, value)) return;
  updateFieldCounter(el, key);
  if (key === 'petSafe') {
    const text = $('#speciesPetSwitchText');
    if (text) text.textContent = speciesPetSwitchText(sp.petSafe === true);
  }
  markSpeciesDirty(sp.id);
  if (['name', 'latin', 'category', 'petSafe', 'careDifficulty'].includes(key)) {
    renderLeft();
    if (key === 'name') renderReviewHead();
  }
  if (key === 'category') renderRight();
  else syncPhoneLive();
}

function togglePeakMonth(month) {
  const sp = activeSpecies();
  if (!sp) return;
  const value = Number(month);
  if (!Number.isInteger(value) || value < 1 || value > 12) return;
  const set = new Set(Array.isArray(sp.peakMonths) ? sp.peakMonths.map(Number) : []);
  if (set.has(value)) set.delete(value);
  else set.add(value);
  sp.peakMonths = Array.from(set).sort((a, b) => a - b);
  markSpeciesDirty(sp.id);
  $$(`[data-action="toggle-peak-month"][data-month="${value}"]`).forEach((btn) => {
    const active = sp.peakMonths.includes(value);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  syncPhoneLive();
}

/* ───────────────────────── 服务端动作（花束） ─────────────── */

async function runRegenerate(target, speciesId, busyKey) {
  const job = activeJob();
  if (!job || state.busy[busyKey]) return;
  const jobId = job.id;
  await flushPendingSave(jobId);
  if (!findJob(jobId)) return;
  state.busy[busyKey] = true;
  if (state.mode === 'bouquet' && state.activeJobId === jobId) renderCenter();
  const revisionBefore = revisionOf(jobId);
  try {
    const payload = { target };
    if (speciesId) payload.speciesId = speciesId;
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (target === 'specimen') bumpVersion(jobId, 'specimen', speciesId);
    acceptServerJob(response);
    if (revisionOf(jobId) !== revisionBefore) scheduleSave(jobId);
    const messages = {
      specimen: '已重抽单花 960×960 白底标本图',
    };
    toast(messages[target] || '操作完成', 'success');
  } catch (error) {
    toast(error?.message || '操作失败，请稍后重试', 'error');
  } finally {
    state.busy[busyKey] = false;
    if (findJob(jobId)) refreshJobViews(jobId);
  }
}

async function replaceImage(kind, file, speciesId, busyKey) {
  const job = activeJob();
  if (!job || state.busy[busyKey]) return;
  const jobId = job.id;
  await flushPendingSave(jobId);
  if (!findJob(jobId)) return;
  state.busy[busyKey] = true;
  if (state.mode === 'bouquet' && state.activeJobId === jobId) renderCenter();
  const revisionBefore = revisionOf(jobId);
  try {
    const form = new FormData();
    form.append('target', kind);
    if (kind === 'specimen' && speciesId) form.append('speciesId', speciesId);
    form.append(kind, file, file.name || `${kind}.jpg`);
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/replace-image`, {
      method: 'POST',
      body: form,
    });
    if (kind === 'cover') bumpVersion(jobId, 'cover');
    else if (kind === 'specimen') bumpVersion(jobId, 'specimen', speciesId);
    acceptServerJob(response);
    if (revisionOf(jobId) !== revisionBefore) scheduleSave(jobId);
    const messages = {
      cover: '已本地替换花束正面成品图并标准化为 1200×1200',
      specimen: '已替换单花标本图并标准化为 960×960',
    };
    toast(messages[kind] || '图片已替换', 'success');
  } catch (error) {
    toast(error?.message || '替换图片失败', 'error');
  } finally {
    state.busy[busyKey] = false;
    if (findJob(jobId)) refreshJobViews(jobId);
  }
}

async function runQa() {
  if (state.mode === 'species') {
    const sp = activeSpecies();
    if (!sp || state.busy['species-qa']) return;
    const speciesId = sp.id;
    await flushPendingSpeciesSave(speciesId);
    if (!findSpecies(speciesId)) return;
    state.busy['species-qa'] = true;
    if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
      renderQA();
      renderActionBar();
    }
    try {
      const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}/qa`, { method: 'POST' });
      const record = response?.species || response?.item || response;
      if (record && record.id) upsertSpeciesRecord(record);
      const summary = record?.qaReport?.summary || response?.qaReport?.summary || {};
      const blocked = Number(summary.blocked) || 0;
      const suffix = blocked > 0 ? `，${blocked} 项红灯待修复` : '';
      toast(
        `已重跑单花预审：${Number(summary.passed) || 0}/${Number(summary.total) || 0} 通过${suffix}`,
        blocked > 0 ? 'error' : 'success',
      );
    } catch (error) {
      toast(error?.message || '重跑单花预审失败', 'error');
    } finally {
      state.busy['species-qa'] = false;
      if (findSpecies(speciesId)) refreshSpeciesViews(speciesId);
    }
    return;
  }
  const job = activeJob();
  if (!job || state.busy['qa']) return;
  const jobId = job.id;
  await flushPendingSave(jobId);
  if (!findJob(jobId)) return;
  state.busy['qa'] = true;
  if (state.mode === 'bouquet' && state.activeJobId === jobId) {
    renderQA();
    renderActionBar();
  }
  const revisionBefore = revisionOf(jobId);
  try {
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/qa`, { method: 'POST' });
    acceptServerJob(response);
    if (revisionOf(jobId) !== revisionBefore) scheduleSave(jobId);
    const summary = response.qa?.summary || {};
    const blocked = Number(summary.blocked) || 0;
    const warned = Number(summary.warned) || 0;
    const suffix = blocked > 0 ? `，${blocked} 项红灯待修复` : warned > 0 ? `，${warned} 项待确认` : '';
    toast(
      `已重跑机器预审：${Number(summary.passed) || 0}/${Number(summary.total) || 0} 通过${suffix}`,
      blocked > 0 ? 'error' : 'success',
    );
  } catch (error) {
    toast(error?.message || '重跑预审失败', 'error');
  } finally {
    state.busy['qa'] = false;
    if (findJob(jobId)) refreshJobViews(jobId);
  }
}

async function confirmSpecies(speciesId) {
  const job = activeJob();
  if (!job || !speciesId) return;
  const busyKey = `species-confirm:${speciesId}`;
  if (state.busy[busyKey]) return;
  const jobId = job.id;
  await flushPendingSave(jobId);
  const current = findJob(jobId);
  const species = (current?.newSpecies || []).find((sp) => sp && sp.id === speciesId);
  if (!current || !species) return;
  state.busy[busyKey] = true;
  species.reviewStatus = 'confirmed';
  species.needsReview = false;
  markDirty(jobId);
  if (state.mode === 'bouquet' && state.activeJobId === jobId) renderCenter();
  try {
    await flushPendingSave(jobId);
    const saved = savedRevisionOf(jobId) === revisionOf(jobId);
    if (saved) {
      toast('已确认新花材词条，人工审定状态已更新', 'success');
    } else {
      const fallback = (findJob(jobId)?.newSpecies || []).find((sp) => sp && sp.id === speciesId);
      if (fallback) {
        fallback.reviewStatus = 'pending';
        fallback.needsReview = true;
      }
      toast('确认词条保存失败，请重试', 'error');
    }
  } catch (error) {
    toast(error?.message || '确认失败，请稍后重试', 'error');
  } finally {
    state.busy[busyKey] = false;
    if (findJob(jobId)) refreshJobViews(jobId);
  }
}

async function approveJob() {
  const job = activeJob();
  if (!job || state.busy['approve']) return;
  const jobId = job.id;
  const wasPublished = isPublishedJob(job);
  const initialSummary = job.qa?.summary || {};
  if (job.canApprove !== true) {
    toast(
      Number(initialSummary.blocked) > 0
        ? '存在红灯拦截项，请先修复后再发布'
        : '存在待确认提醒，请处理后再发布',
      'error',
    );
    return;
  }
  state.busy['approve'] = true;
  renderActionBar();
  try {
    await flushPendingSave(jobId);
    const fresh = findJob(jobId);
    if (!fresh || fresh.canApprove !== true) {
      toast('机器预审未通过，请先处理红灯或待确认项', 'error');
      return;
    }
    const revisionBefore = revisionOf(jobId);
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        approver: 'Flora Studio 审校员',
        note: 'Flora Studio 工作台终审签核通过',
      }),
    });
    acceptServerJob(response);
    state.selectedJobs.delete(jobId);
    if (state.selectedJobMeta) state.selectedJobMeta.delete(jobId);
    if (revisionOf(jobId) !== revisionBefore) scheduleSave(jobId);
    // 花束终审通过后，新花材会自动沉淀进花材库，同步摘要计数、队列与花材母库
    await Promise.all([
      loadSpeciesList().catch(() => {}),
      loadJobsSummary({ append: false, autoSelectFirst: false, tab: wasPublished ? 'published' : 'pending' }).catch(() => {}),
    ]);
    if (state.activeSpeciesId && !findSpecies(state.activeSpeciesId)) {
      state.activeSpeciesId = state.species[0]?.id || null;
    }
    state.busy['approve'] = false;
    const updated = findJob(jobId);
    const version = response.version || response.export?.version || latestExportVersion(updated) || publishedVersionOf(updated) || 1;
    const packageDir = response.export?.packageDir || updated?.latestExport?.packageDir || '';
    const pathLabel = exportPathLabel(packageDir, jobId, version);
    if (wasPublished) {
      state.leftTab = 'published';
      state.modeTabs.bouquet = 'published';
      state.publishedView = 'detail';
      state.activeJobId = jobId;
      resetWorkspaceScroll();
      renderAll();
      toast(`发布成功 · 已更新至 v${version} · ${pathLabel}`, 'success', {
        action: { label: '查看已发布', action: 'view-published' },
      });
    } else {
      const nextPending = pendingJobs()[0] || null;
      state.leftTab = 'pending';
      state.modeTabs.bouquet = 'pending';
      state.publishedView = 'grid';
      if (nextPending && state.pendingView === 'detail') {
        applyJobSelection(nextPending.id);
        ensureJobDetail(nextPending.id);
      } else {
        state.pendingView = 'grid';
        state.activeJobId = nextPending ? nextPending.id : null;
      }
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
      toast(`发布成功 · 已生成标准包 v${version} · ${pathLabel}`, 'success', {
        action: { label: '查看已发布', action: 'view-published' },
      });
    }
  } catch (error) {
    if (error?.data?.qa) {
      const current = findJob(jobId);
      if (current) {
        current.qa = error.data.qa;
        current.qaSummary = error.data.qa.summary || null;
        current.canApprove = Boolean(error.data.qa.summary?.canApprove);
        current.status = 'needs_attention';
      }
    }
    toast(`发布失败：${error?.message || '请检查机器预审'}`, 'error');
    if (state.mode === 'bouquet' && state.activeJobId === jobId) {
      const current = findJob(jobId);
      if (current && !isPublishedJob(current) && state.leftTab === 'published') {
        state.leftTab = 'pending';
        state.modeTabs.bouquet = 'pending';
        state.publishedView = 'grid';
      }
      renderAll();
    } else {
      renderLeft();
    }
  } finally {
    state.busy['approve'] = false;
    if (state.mode === 'bouquet' && state.activeJobId === jobId) {
      renderActionBar();
      renderQA();
      renderLeft();
    }
  }
}

async function openExport() {
  const job = activeJob();
  if (!job || state.busy['open-export']) return;
  const exportsList = Array.isArray(job.exports) ? job.exports : [];
  const last = job.latestExport || exportsList[exportsList.length - 1];
  if (!last) {
    toast('该任务尚未导出任何版本', 'error');
    return;
  }
  const jobId = job.id;
  state.busy['open-export'] = true;
  renderActionBar();
  try {
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/open-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: publishedVersionOf(job) || last.version }),
    });
    if (response && response.ok === false) toast(response.error || '无法打开导出目录', 'error');
    else toast('已在 Finder 中打开导出目录', 'success');
  } catch (error) {
    toast(error?.message || '打开 Finder 失败', 'error');
  } finally {
    state.busy['open-export'] = false;
    if (state.mode === 'bouquet' && state.activeJobId === jobId) renderActionBar();
  }
}

/* ───────────────────────── 服务端动作（花材） ─────────────── */

async function regenerateSpeciesWithPrompt(speciesId, promptValue) {
  const sp = findSpecies(speciesId);
  if (!sp) throw new Error('花材不存在');
  sp.userPrompt = String(promptValue ?? '');
  state.speciesEditRevisions.set(speciesId, speciesRevisionOf(speciesId) + 1);
  setSpeciesSaveState(speciesId, 'pending');
  await flushPendingSpeciesSave(speciesId);
  if (!findSpecies(speciesId)) throw new Error('花材不存在');
  const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}/regenerate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userPrompt: promptValue }),
  });
  const record = response?.species || response?.item || response;
  acceptServerSpecies(record);
  bumpSpeciesVersion(speciesId);
}

async function replaceSpeciesImage(file, speciesId, busyKey, variant) {
  const sp = findSpecies(speciesId);
  if (!sp || state.busy[busyKey]) return;
  await flushPendingSpeciesSave(speciesId);
  if (!findSpecies(speciesId)) return;
  state.busy[busyKey] = true;
  if (state.mode === 'species' && state.activeSpeciesId === speciesId) renderCenter();
  try {
    const form = new FormData();
    form.append('speciesId', speciesId);
    form.append('specimen', file, file.name || 'specimen.jpg');
    const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}/replace-image`, {
      method: 'POST',
      body: form,
    });
    const record = response?.species || response?.item || response;
    acceptServerSpecies(record);
    bumpSpeciesVersion(speciesId);
    toast(
      variant === 'species-remake'
        ? '已按上传参考图重制并标准化为 960×960 纯白标本图'
        : '已本地替换为 960×960 纯白标本图',
      'success',
    );
  } catch (error) {
    toast(error?.message || '替换单花图失败', 'error');
  } finally {
    state.busy[busyKey] = false;
    if (findSpecies(speciesId)) refreshSpeciesViews(speciesId);
  }
}

async function approveSpecies() {
  const sp = activeSpecies();
  if (!sp || state.busy['species-approve']) return;
  const speciesId = sp.id;
  const wasPublished = isPublishedSpecies(sp);
  if (sp.canApprove !== true) {
    const summary = sp.qaReport?.summary || {};
    toast(
      Number(summary.blocked) > 0
        ? '存在红灯拦截项，请先修正后再发布'
        : '单花预审尚未通过，暂不可发布',
      'error',
    );
    return;
  }
  state.busy['species-approve'] = true;
  renderActionBar();
  try {
    await flushPendingSpeciesSave(speciesId);
    const fresh = findSpecies(speciesId);
    if (!fresh || fresh.canApprove !== true) {
      toast('单花预审未通过，请先处理红灯项', 'error');
      return;
    }
    const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        approver: 'Flora Studio 审校员',
        note: 'Flora Studio 花材库终审入库并导出单花标准包',
      }),
    });
    const record = response?.species || response?.item || response;
    if (record && record.id) acceptServerSpecies(record);
    const version =
      response?.version || response?.export?.version || latestExportVersion(findSpecies(speciesId)) || publishedVersionOf(findSpecies(speciesId)) || 1;
    const packageDir = response?.export?.packageDir || findSpecies(speciesId)?.latestExport?.packageDir || '';
    state.busy['species-approve'] = false;
    if (wasPublished) {
      state.leftTab = 'published';
      state.modeTabs.species = 'published';
      state.publishedView = 'detail';
      state.activeSpeciesId = speciesId;
      resetWorkspaceScroll();
      renderAll();
      toast(`发布成功 · 已更新至 v${version}`, 'success', {
        action: { label: '查看已发布', action: 'view-published' },
      });
    } else {
      const nextPending = pendingSpeciesList()[0] || null;
      state.leftTab = 'pending';
      state.modeTabs.species = 'pending';
      state.publishedView = 'grid';
      if (nextPending) {
        applySpeciesSelection(nextPending.id);
      } else {
        state.activeSpeciesId = null;
      }
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
      if (nextPending) ensureSpeciesDetail(nextPending.id);
      toast(
        `发布成功 · 单花标准包 v${version} · ${exportPathLabel(packageDir, `species/${speciesId}`, version)}`,
        'success',
        { action: { label: '查看已发布', action: 'view-published' } },
      );
    }
  } catch (error) {
    if (error?.data?.qa) {
      const current = findSpecies(speciesId);
      if (current) {
        current.qaReport = error.data.qa;
        current.canApprove = Boolean(error.data.qa.summary?.canApprove);
        current.status = 'needs_attention';
      }
    }
    toast(`发布失败：${error?.message || '请检查单花预审'}`, 'error');
    if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
      const current = findSpecies(speciesId);
      if (current && !isPublishedSpecies(current) && state.leftTab === 'published') {
        state.leftTab = 'pending';
        state.modeTabs.species = 'pending';
        state.publishedView = 'grid';
      }
      renderAll();
    } else {
      renderLeft();
    }
  } finally {
    state.busy['species-approve'] = false;
    if (state.mode === 'species' && state.activeSpeciesId === speciesId) {
      renderActionBar();
      renderQA();
      renderLeft();
    }
  }
}

async function openSpeciesExport() {
  const sp = activeSpecies();
  if (!sp || state.busy['species-open-export']) return;
  const exportsList = Array.isArray(sp.exports) ? sp.exports : [];
  const last = sp.latestExport || exportsList[exportsList.length - 1];
  if (!last) {
    toast('该花材尚未导出任何版本', 'error');
    return;
  }
  const speciesId = sp.id;
  state.busy['species-open-export'] = true;
  renderActionBar();
  try {
    const response = await apiFetch(`/api/species/${encodeURIComponent(speciesId)}/open-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: publishedVersionOf(sp) || last.version }),
    });
    if (response && response.ok === false) toast(response.error || '无法打开导出目录', 'error');
    else toast('已在 Finder 中打开单花标准包目录', 'success');
  } catch (error) {
    toast(error?.message || '打开 Finder 失败', 'error');
  } finally {
    state.busy['species-open-export'] = false;
    if (state.mode === 'species' && state.activeSpeciesId === speciesId) renderActionBar();
  }
}

async function unpublishCurrent() {
  const isSpecies = state.mode === 'species';
  const record = isSpecies ? activeSpecies() : activeJob();
  if (!record || !record.id || state.busy['unpublish']) return;
  const id = record.id;
  state.busy['unpublish'] = true;
  renderActionBar();
  try {
    if (isSpecies) {
      await flushPendingSpeciesSave(id);
      const response = await apiFetch(`/api/species/${encodeURIComponent(id)}/unpublish`, { method: 'POST' });
      const updated = response?.species || response?.item || response;
      if (updated && updated.id) acceptServerSpecies(updated);
      state.busy['unpublish'] = false;
      state.modeTabs.species = 'pending';
      state.leftTab = 'pending';
      state.publishedView = 'grid';
      state.activeSpeciesId = id;
      if (findSpecies(id)) applySpeciesSelection(id);
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
      if (findSpecies(id)) ensureSpeciesDetail(id);
      toast('已撤回待审，可在待终审队列继续编辑后重新发布', 'success');
    } else {
      await flushPendingSave(id);
      const response = await apiFetch(`/api/jobs/${encodeURIComponent(id)}/unpublish`, { method: 'POST' });
      acceptServerJob(response);
      state.busy['unpublish'] = false;
      state.modeTabs.bouquet = 'pending';
      state.leftTab = 'pending';
      state.pendingView = 'detail';
      state.publishedView = 'grid';
      state.activeJobId = id;
      if (findJob(id)) applyJobSelection(id);
      resetWorkspaceScroll();
      renderAll({ resetPreviewScroll: true });
      loadJobsSummary({ append: false, autoSelectFirst: false, tab: 'pending' })
        .then(() => renderLeft())
        .catch(() => {});
      toast('已撤回待审，可在待终审队列继续编辑后重新发布', 'success');
    }
  } catch (error) {
    state.busy['unpublish'] = false;
    toast(`撤回失败：${error?.message || '请稍后重试'}`, 'error');
    renderActionBar();
  }
}

/* ───────────────────────── 弹窗系统 ───────────────────────── */

function focusModal() {
  window.requestAnimationFrame(() => {
    const modal = $('#modalRoot .modal');
    if (modal && typeof modal.focus === 'function') modal.focus({ preventScroll: true });
  });
}

function isNewJobModalLocked() {
  return (
    state.modal?.type === 'new-job' &&
    (state.newJob.submitting || state.newJob.phase === 'progress' || state.newJob.phase === 'done')
  );
}

function renderModal() {
  const root = $('#modalRoot');
  if (!root) return;
  const modal = state.modal;
  if (!modal) {
    root.innerHTML = '';
    return;
  }
  let html = '';
  if (modal.type === 'status') html = renderStatusModalHTML();
  else if (modal.type === 'new-job') {
    html = state.newJob.phase === 'form' ? renderNewJobFormHTML() : renderNewJobProgressWrapHTML();
  } else if (modal.type === 'reject') html = renderRejectModalHTML();
  else if (modal.type === 'prompt') html = renderRegenPromptModalHTML();
  else if (modal.type === 'batch-approve') html = renderBatchApproveModalHTML();
  root.innerHTML = html;
}

function closeModal() {
  if (!state.modal) return;
  if (state.modal.type === 'new-job') {
    if (isNewJobModalLocked()) return;
    const hadError = state.newJob.phase === 'error';
    resetNewJobState();
    state.modal = null;
    renderModal();
    if (hadError) refreshJobs().catch(() => {});
    return;
  }
  if (state.modal.type === 'prompt' && state.modal.submitting) return;
  if (state.modal.type === 'reject' && state.busy['reject']) return;
  if (state.modal.type === 'batch-approve' && state.modal.submitting) return;
  state.modal = null;
  renderModal();
}

function openStatusModal() {
  state.modal = { type: 'status' };
  renderModal();
  focusModal();
}

async function refreshStatus() {
  try {
    state.status = await apiGet('/api/status');
    initCatalogDatalist();
    renderTopbar();
    if (state.modal?.type === 'status') renderModal();
    renderRight();
    toast('模型驱动状态已刷新', 'success');
  } catch (error) {
    toast(error?.message || '刷新状态失败', 'error');
  }
}

function renderStatusModalHTML() {
  const status = state.status || {};
  const live = status.mode === 'live';
  const visionProvider = status.visionProvider || 'demo';
  const imageProvider = status.imageProvider || 'demo';
  const workspace = status.workspace || {};
  return `
    <div class="modal-backdrop">
      <div class="modal modal-narrow" role="dialog" aria-modal="true" aria-labelledby="statusModalTitle" tabindex="-1">
        <div class="modal-head">
          <div>
            <h2 id="statusModalTitle">模型驱动状态</h2>
            <p class="modal-sub">工作台仅展示驱动与连通状态；任何 API Key 只保留在本地 Node 服务中，绝不会下发到浏览器或写入导出包。</p>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭模型驱动状态弹窗">×</button>
        </div>
        <div class="modal-body">
          <div class="status-grid">
            <div class="status-card">
              <span class="status-card-k">VISION · 视觉识花与草稿</span>
              <span class="status-card-v">${escapeHtml(visionProvider)}<span>${escapeHtml(status.visionModel || '—')}</span></span>
              <span class="status-key ${status.hasVisionKey ? 'ok' : ''}">${status.hasVisionKey ? 'Key 已在本地配置' : '未配置 Key · 使用 Demo 回退'}</span>
            </div>
            <div class="status-card">
              <span class="status-card-k">IMAGE · 影棚正面成品与单花标本图</span>
              <span class="status-card-v">${escapeHtml(imageProvider)}<span>${escapeHtml(status.imageModel || '—')}</span></span>
              <span class="status-key ${status.hasImageKey ? 'ok' : ''}">${status.hasImageKey ? 'Key 已在本地配置' : '未配置 Key · 使用 Demo 回退'}</span>
            </div>
          </div>
          <div class="status-meta">
            当前模式：<strong>${live ? 'live · 模型已连' : 'demo · 演示模式'}</strong> · 花鉴词表 ${Number(status.catalogCount) || 0} 种 · 花材库 ${Number(status.speciesCount) || state.species.length} 种 · 可离线跑通完整审片流程
          </div>
          <div class="status-meta">
            数据目录：<code>${escapeHtml(workspace.dataDir || status.dataDir || '~/Library/Application Support/Flora-Studio/data')}</code><br>
            导出目录：<code>${escapeHtml(workspace.distDir || status.distDir || 'workbench/dist-packages')}</code>
          </div>
          <div class="env-guide">
            <h3>.env.local 配置指引</h3>
            <p>复制 <code>workbench/.env.example</code> 为 <code>workbench/.env.local</code>（已被 .gitignore 忽略），按需填写以下字段后重启 <code>npm run studio</code>：</p>
            <pre>STUDIO_PORT=4321
VISION_PROVIDER=demo        # demo | openai-compat
VISION_API_BASE=
VISION_API_KEY=
VISION_MODEL=
IMAGE_PROVIDER=demo         # demo | openai-image | gemini-image | custom-http
IMAGE_API_BASE=
IMAGE_API_KEY=
IMAGE_MODEL=</pre>
            <p class="env-note">未填写 Key 或通道保持 demo 时自动回退演示模式，可完整跑通多图上传、识花建档、正面影棚标准化、预审与导出。密钥只由本地服务读取，页面与标准包均不会包含 Key 原文。</p>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn-ghost" data-action="refresh-status">刷新状态</button>
          <button type="button" class="btn-primary" data-action="close-modal">知道了</button>
        </div>
      </div>
    </div>`;
}

/* ───────────────────────── 重抽提示词弹窗 ─────────────────── */

function openRegenPrompt(target, id) {
  if (state.modal) return;
  let title = '';
  let sub = '';
  let value = '';
  let placeholder = '';
  if (target === 'cover') {
    const job = findJob(id) || activeJob();
    if (!job) return;
    title = '重抽花束成品图';
    sub = '可先微调提示词再确认重抽；提示词会随任务自动保存，并用于本次 1200×1200 影棚成品图生成。';
    value = job.userPrompt || '';
    placeholder = '如：保留浅粉荔枝玫瑰与奶白雾面纸包装，去掉画面里的手和杂乱桌面，不要加未出现的花材';
  } else {
    const sp = findSpecies(id) || activeSpecies();
    if (!sp) return;
    title = '重抽单花标本图';
    sub = '可先微调提示词再确认重抽；提示词会随花材词条自动保存，生成 960×960 纯白无影影棚底标本图。';
    value = sp.userPrompt || '';
    placeholder = '如：完整单枝带 2–3 片自然绿叶，保留真实花瓣褶皱，纯白无影影棚底';
  }
  state.modal = {
    type: 'prompt',
    target,
    id,
    title,
    sub,
    value,
    placeholder,
    submitting: false,
    error: '',
  };
  renderModal();
  window.setTimeout(() => {
    const input = $('#regenPromptInput');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, 0);
}

function renderRegenPromptModalHTML() {
  const modal = state.modal;
  if (!modal) return '';
  return `
    <div class="modal-backdrop">
      <div class="modal modal-narrow" role="dialog" aria-modal="true" aria-labelledby="regenPromptTitle" tabindex="-1">
        <div class="modal-head">
          <div>
            <h2 id="regenPromptTitle">${escapeHtml(modal.title)}</h2>
            <p class="modal-sub">${escapeHtml(modal.sub)}</p>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭重抽提示词弹窗">×</button>
        </div>
        <div class="modal-body">
          <label class="form-field">
            <span class="field-label">给模型的提示词 / 补充要求</span>
            <textarea id="regenPromptInput" class="field-input field-textarea prompt-textarea" rows="4" placeholder="${escapeAttr(modal.placeholder || '')}" ${modal.submitting ? 'disabled' : ''}>${escapeHtml(modal.value || '')}</textarea>
          </label>
          <p class="prompt-note">提示词将与生成结果一起记录到任务溯源中，便于后续复现与审美统一。</p>
          ${modal.error ? `<div class="form-error" role="alert">${escapeHtml(modal.error)}</div>` : ''}
        </div>
        <div class="modal-foot">
          <button type="button" class="btn-ghost" data-action="close-modal" ${modal.submitting ? 'disabled' : ''}>取消</button>
          <button type="button" class="btn-primary" data-action="prompt-submit" ${modal.submitting ? 'disabled' : ''}>${modal.submitting ? '正在重抽…' : '用该提示词重抽'}</button>
        </div>
      </div>
    </div>`;
}

async function submitRegenPrompt() {
  const modal = state.modal;
  if (!modal || modal.type !== 'prompt' || modal.submitting) return;
  const input = $('#regenPromptInput');
  const promptValue = String(input ? input.value : modal.value || '').trim();
  modal.value = promptValue;
  modal.submitting = true;
  modal.error = '';
  renderModal();
  try {
    if (modal.target === 'cover') {
      const jobId = modal.id;
      const job = findJob(jobId);
      if (!job) throw new Error('任务不存在');
      job.userPrompt = promptValue;
      state.editRevisions.set(jobId, revisionOf(jobId) + 1);
      setSaveState(jobId, 'pending');
      await flushPendingSave(jobId);
      if (!findJob(jobId)) throw new Error('任务不存在');
      const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/regenerate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'cover', userPrompt: promptValue }),
      });
      bumpVersion(jobId, 'cover');
      acceptServerJob(response);
      state.modal = null;
      renderModal();
      refreshJobViews(jobId);
      toast('已按确认后的提示词重抽花束成品图（1200×1200）', 'success');
    } else {
      const speciesId = modal.id;
      await regenerateSpeciesWithPrompt(speciesId, promptValue);
      state.modal = null;
      renderModal();
      refreshSpeciesViews(speciesId);
      toast('已按确认后的提示词重抽单花 960×960 白底标本图', 'success');
    }
  } catch (error) {
    modal.submitting = false;
    modal.error = error?.message || '重抽失败，请稍后重试';
    renderModal();
  }
}

/* ───────────────────────── 驳回退修弹窗 ───────────────────── */

function openRejectModal() {
  const isSpecies = state.mode === 'species';
  const record = isSpecies ? activeSpecies() : activeJob();
  if (!record) return;
  if (isSpecies && isPublishedSpecies(record)) {
    toast('已发布花材请先撤回待审后再驳回退修', 'info');
    return;
  }
  state.modal = { type: 'reject', target: isSpecies ? 'species' : 'job', id: record.id };
  renderModal();
  window.setTimeout(() => {
    const textarea = $('#rejectReason');
    if (textarea) textarea.focus();
  }, 0);
}

function renderRejectModalHTML() {
  const modal = state.modal;
  const isSpecies = modal?.target === 'species';
  const record = isSpecies ? findSpecies(modal?.id) : findJob(modal?.id);
  const previous = record?.lastRejection;
  const title = isSpecies ? '驳回退修 · 花材词条' : '驳回退修';
  const sub = isSpecies
    ? '请写明单花标本图 / 花鉴词条需要修改的问题；审校记录会保存在花材历史中，修改后可重新入库。'
    : '请写明需要修改的问题；审校记录会保存在任务历史中，修改后可重新送审。';
  const placeholder = isSpecies
    ? '例如：请按 ASPCA 修正猫狗安全说明，并重新拍摄纯白底标本图。'
    : '例如：请确认银叶菊新花材词条，并核对花材数量后再送审。';
  return `
    <div class="modal-backdrop">
      <div class="modal modal-narrow" role="dialog" aria-modal="true" aria-labelledby="rejectModalTitle" tabindex="-1">
        <div class="modal-head">
          <div>
            <h2 id="rejectModalTitle">${title}</h2>
            <p class="modal-sub">${sub}</p>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭驳回退修弹窗">×</button>
        </div>
        <div class="modal-body">
          ${
            previous
              ? `<div class="form-notice">上次驳回：${escapeHtml(previous.reason || '')}（${escapeHtml(previous.rejectedBy || '')}）</div>`
              : ''
          }
          <label class="form-field">
            <span class="field-label">退修原因 <em>必填</em></span>
            <textarea id="rejectReason" class="field-input field-textarea" rows="4" placeholder="${escapeAttr(placeholder)}"></textarea>
          </label>
          <label class="form-field">
            <span class="field-label">审校人</span>
            <input id="rejectReviewer" type="text" class="field-input" value="Flora Studio 审校员">
          </label>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn-ghost" data-action="close-modal">取消</button>
          <button type="button" class="btn-danger" data-action="reject-submit" ${state.busy['reject'] ? 'disabled' : ''}>${state.busy['reject'] ? '提交中…' : '确认驳回退修'}</button>
        </div>
      </div>
    </div>`;
}

async function submitReject() {
  if (!state.modal || state.modal.type !== 'reject' || state.busy['reject']) return;
  const isSpecies = state.modal.target === 'species';
  const targetId = state.modal.id || (isSpecies ? state.activeSpeciesId : state.activeJobId);
  const reasonEl = $('#rejectReason');
  const reviewerEl = $('#rejectReviewer');
  const reason = String(reasonEl?.value || '').trim();
  const reviewer = String(reviewerEl?.value || '').trim() || 'Flora Studio 审校员';
  if (!reason) {
    toast('请填写退修原因', 'error');
    if (reasonEl) reasonEl.focus();
    return;
  }
  state.busy['reject'] = true;
  const button = $('[data-action="reject-submit"]');
  if (button) {
    button.disabled = true;
    button.textContent = '提交中…';
  }
  try {
    if (isSpecies) {
      await flushPendingSpeciesSave(targetId);
      const response = await apiFetch(`/api/species/${encodeURIComponent(targetId)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, reviewer }),
      });
      const record = response?.species || response?.item || response;
      if (record && record.id) acceptServerSpecies(record);
      state.busy['reject'] = false;
      state.modal = null;
      renderModal();
      if (state.mode === 'species' && state.activeSpeciesId === targetId) renderAll();
      else renderLeft();
      toast('已驳回退修，审校记录已保存', 'success');
      return;
    }
    const jobId = targetId;
    await flushPendingSave(jobId);
    const revisionBefore = revisionOf(jobId);
    const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason, reviewer }),
    });
    acceptServerJob(response);
    state.selectedJobs.delete(jobId);
    if (state.selectedJobMeta) state.selectedJobMeta.delete(jobId);
    if (revisionOf(jobId) !== revisionBefore) scheduleSave(jobId);
    await loadJobsSummary({ append: false, autoSelectFirst: false, tab: 'pending' }).catch(() => {});
    state.busy['reject'] = false;
    state.modal = null;
    renderModal();
    state.leftTab = 'pending';
    if (state.mode === 'bouquet' && state.activeJobId === jobId) renderAll();
    else renderLeft();
    toast('已驳回退修，审校记录已保存', 'success');
  } catch (error) {
    state.busy['reject'] = false;
    if (button && button.isConnected) {
      button.disabled = false;
      button.textContent = '确认驳回退修';
    }
    toast(error?.message || '驳回失败，请稍后重试', 'error');
  }
}

/* ───────────────────────── 创建弹窗 ───────────────────────── */

function stopNewJobTimer() {
  if (state.newJob?.timer) {
    window.clearInterval(state.newJob.timer);
    state.newJob.timer = null;
  }
}

function resetNewJobState(mode) {
  stopNewJobTimer();
  const previous = state.newJob;
  if (previous?.cover?.url) URL.revokeObjectURL(previous.cover.url);
  if (previous && Array.isArray(previous.images)) {
    for (const item of previous.images) {
      if (item && item.url) URL.revokeObjectURL(item.url);
    }
  }
  state.newJob = createEmptyNewJob(mode || state.mode);
}

function openNewTaskModal() {
  if (state.modal?.type === 'new-job') return;
  resetNewJobState(state.mode);
  state.modal = { type: 'new-job' };
  renderModal();
  focusModal();
}

function fileKind(file) {
  const type = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  if (type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|tiff?)$/.test(name)) return 'image';
  return 'other';
}

function isImageFile(file) {
  return fileKind(file) === 'image';
}

function newJobMaxImages(nj = state.newJob) {
  return nj.mode === 'species' ? MAX_SPECIES_IMAGES : MAX_BOUQUET_IMAGES;
}

function ingestNewJobCover(fileList) {
  const current = state.newJob;
  if (state.modal?.type !== 'new-job' || current.phase !== 'form' || current.submitting) return;
  const files = Array.from(fileList || []).filter(isImageFile);
  if (!files.length) {
    current.notice = '请上传 JPG / PNG / WebP 格式的成品图。';
    renderModal();
    return;
  }
  const file = files[0];
  if (current.cover?.url) URL.revokeObjectURL(current.cover.url);
  const url = URL.createObjectURL(file);
  const entry = { file, url, width: 0, height: 0 };
  current.cover = entry;
  current.notice = '';
  current.error = '';
  const probe = new Image();
  probe.onload = () => {
    if (state.newJob.cover === entry) {
      entry.width = probe.naturalWidth || 0;
      entry.height = probe.naturalHeight || 0;
      if (state.modal?.type === 'new-job' && state.newJob.phase === 'form') renderModal();
    }
  };
  probe.src = url;
  renderModal();
}

function removeNewJobCover() {
  const current = state.newJob;
  if (current.cover?.url) URL.revokeObjectURL(current.cover.url);
  current.cover = null;
  current.notice = '';
  renderModal();
}

function ingestNewJobFiles(fileList) {
  const current = state.newJob;
  if (state.modal?.type !== 'new-job' || current.phase !== 'form' || current.submitting) return;
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const maxImages = newJobMaxImages(current);
  let skipped = 0;
  for (const file of files) {
    const kind = fileKind(file);
    if (kind === 'image') {
      if (current.images.length >= maxImages) {
        skipped += 1;
        continue;
      }
      const duplicate = current.images.some(
        (item) =>
          item.file &&
          item.file.name === file.name &&
          item.file.size === file.size &&
          item.file.lastModified === file.lastModified,
      );
      if (duplicate) continue;
      current.images.push({ file, url: URL.createObjectURL(file) });
    } else {
      skipped += 1;
    }
  }
  current.notice = skipped > 0 ? `部分文件未加入：仅支持 JPG / PNG / WebP 图片，最多 ${maxImages} 张参考图。` : '';
  current.error = '';
  renderModal();
}

function handleQueueFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const images = files.filter(isImageFile);
  if (!images.length) {
    toast('仅支持拖入花束或单花成品图（JPG / PNG / WebP）', 'error');
    return;
  }
  if (state.modal?.type === 'new-job') {
    if (state.newJob.phase === 'form' && !state.newJob.submitting) {
      if (!state.newJob.cover) {
        ingestNewJobCover([images[0]]);
        if (images.length > 1) ingestNewJobFiles(images.slice(1));
      } else {
        ingestNewJobFiles(images);
      }
      return;
    }
    if (isNewJobModalLocked()) return;
  }
  resetNewJobState(state.mode);
  state.modal = { type: 'new-job' };
  ingestNewJobCover([images[0]]);
  if (images.length > 1) ingestNewJobFiles(images.slice(1));
  focusModal();
}

function removeNewJobImage(index) {
  const current = state.newJob;
  if (!Number.isInteger(index) || index < 0 || index >= current.images.length) return;
  const [removed] = current.images.splice(index, 1);
  if (removed && removed.url) URL.revokeObjectURL(removed.url);
  current.notice = '';
  renderModal();
}

function coverSpecHint(cover, isSpecies) {
  if (!cover || !cover.width || !cover.height) {
    return { text: isSpecies ? '输出 960×960 纯白底 sRGB JPEG（零白边）' : '输出 1200×1200 + 600×600 sRGB JPEG（零白边）', ok: true };
  }
  const ratio = cover.width / cover.height;
  const isSquare = Math.abs(ratio - 1) <= 0.025;
  if (isSquare) {
    return {
      text: `${cover.width}×${cover.height} · 1:1 比例匹配，将无损直出 ${isSpecies ? '960×960' : '1200×1200'}（零白边）`,
      ok: true,
    };
  }
  return {
    text: `${cover.width}×${cover.height} · 非 1:1，将居中满幅适配为 ${isSpecies ? '960×960 纯白标本' : '1200×1200 零白边主图'}`,
    ok: false,
  };
}

function renderNewJobFormHTML() {
  const nj = state.newJob;
  const isSpecies = nj.mode === 'species';
  const maxImages = newJobMaxImages(nj);
  const title = isSpecies ? '新增单花 / 叶材' : '创建新花束';
  const sub = isSpecies
    ? '直接上传在生图模型中做好的 960×960 纯白底单花成品图，原画幅无白边入库并自动完成单花预审。'
    : '直接上传做好的正面棚拍成品图（零白边输出 1200×1200 / 600×600），可选附带原帖多角度图与文案供审片对照。';
  const spec = coverSpecHint(nj.cover, isSpecies);
  const coverZoneHtml = nj.cover
    ? `<div class="cover-preview-wrap">
        <div class="cover-preview-thumb"><img src="${escapeAttr(nj.cover.url)}" alt="${escapeAttr(nj.cover.file.name || '成品图')}"></div>
        <div class="cover-preview-meta">
          <div class="cover-preview-name">${escapeHtml(nj.cover.file.name || '成品图')}</div>
          <div class="cover-preview-spec ${spec.ok ? 'is-ok' : 'is-warn'}">${escapeHtml(spec.text)}</div>
          <div class="cover-preview-actions">
            <label for="newJobCoverInput" class="mini-btn">更换成品图</label>
            <button type="button" class="mini-btn" data-action="new-job-remove-cover">移除</button>
          </div>
        </div>
      </div>`
    : `<label for="newJobCoverInput" class="dropzone-trigger">
        <span class="dropzone-icon" aria-hidden="true">${UPLOAD_SVG}</span>
        <span class="dropzone-title">${isSpecies ? '点击选择或拖入单花纯白成品图' : '点击选择或拖入做好的正面成品图'}</span>
        <span class="dropzone-sub">${isSpecies ? '推荐 960×960 或 1:1 纯白底 JPG / PNG / WebP（1 张，零白边直出）' : '推荐 1:1 棚拍成品图 JPG / PNG / WebP（1 张，零白边直出 1200×1200）'}</span>
      </label>`;
  const imagesHtml = nj.images
    .map(
      (item, index) => `
      <div class="newjob-thumb">
        <img src="${escapeAttr(item.url)}" alt="${escapeAttr(item.file.name || '参考图')}">
        <button type="button" class="thumb-remove" data-action="new-job-remove-image" data-index="${index}" aria-label="移除第 ${index + 1} 张参考图">×</button>
        <span class="thumb-name">${escapeHtml(item.file.name || '参考图')}</span>
      </div>`,
    )
    .join('');
  return `
    <div class="modal-backdrop">
      <div class="modal new-job-modal" role="dialog" aria-modal="true" aria-labelledby="newJobTitle" tabindex="-1">
        <div class="modal-head">
          <div>
            <h2 id="newJobTitle">${title}</h2>
            <p class="modal-sub">${sub}</p>
          </div>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭创建弹窗">×</button>
        </div>
        <div class="modal-body new-job-body">
          <div class="form-section">
            <div class="section-row">
              <span class="field-label">${isSpecies ? '单花纯白成品图 <em>1 张，必选</em>' : '正面成品图 <em>1 张，必选 · 零白边直出</em>'}</span>
              <span class="section-count tabular">${nj.cover ? '1/1' : '0/1'}</span>
            </div>
            <div class="newjob-cover-zone ${nj.cover ? 'has-cover' : ''}" data-drop="new-job-cover">
              <input type="file" id="newJobCoverInput" class="sr-only" accept="image/*,.jpg,.jpeg,.png,.webp" data-new-cover>
              ${coverZoneHtml}
            </div>
          </div>
          <div class="form-section">
            <div class="section-row">
              <span class="field-label">${isSpecies ? '原始实拍参考图 <em>可选 · 0–3 张对照用</em>' : '原帖多角度参考图 <em>可选 · 0–12 张审片对照用</em>'}</span>
              <span class="section-count tabular">${nj.images.length}/${maxImages}</span>
            </div>
            <div class="newjob-dropzone is-compact ${nj.images.length ? 'has-files' : ''}" data-drop="new-job">
              <input type="file" id="newJobImagesInput" class="sr-only" accept="image/*,.jpg,.jpeg,.png,.webp,.gif,.bmp" multiple data-new-images>
              <label for="newJobImagesInput" class="dropzone-trigger">
                <span class="dropzone-icon" aria-hidden="true">${UPLOAD_SVG}</span>
                <span class="dropzone-title">${nj.images.length ? '继续添加原帖对照图' : (isSpecies ? '可选：附带原图对照（不传也可直接入库）' : '可选：附带 Ins 原帖多图放右侧对照（不传也可直接入库）')}</span>
                <span class="dropzone-sub">支持 JPG / PNG / WebP，最多 ${maxImages} 张</span>
              </label>
              ${imagesHtml ? `<div class="newjob-thumbs">${imagesHtml}</div>` : ''}
            </div>
          </div>
          <div class="form-section">
            <div class="form-grid-2">
              <label class="form-field">
                <span class="field-label">${isSpecies ? '花材中文名 <em>推荐填写</em>' : '花束名称 <em>可选</em>'}</span>
                <input type="text" class="field-input" data-new-field="referenceName" value="${escapeAttr(nj.referenceName || '')}" placeholder="${isSpecies ? '如 重瓣粉玫瑰百合 / 银叶菊' : '如 重瓣粉百合小兔手捧'}">
              </label>
              ${
                isSpecies
                  ? `<label class="form-field">
                      <span class="field-label">拉丁学名 <em>可选</em></span>
                      <input type="text" class="field-input" data-new-field="latin" value="${escapeAttr(nj.latin || '')}" placeholder="如 Lilium 'Roselily'">
                    </label>`
                  : `<label class="form-field">
                      <span class="field-label">来源备注 <em>可选</em></span>
                      <input type="text" class="field-input" data-new-field="sourceNote" value="${escapeAttr(nj.sourceNote || '')}" placeholder="如 Ins @aliceflower.sg 原帖采集">
                    </label>`
              }
            </div>
            ${
              isSpecies
                ? `<label class="form-field" style="margin-top:10px;">
                    <span class="field-label">来源备注 <em>可选</em></span>
                    <input type="text" class="field-input" data-new-field="sourceNote" value="${escapeAttr(nj.sourceNote || '')}" placeholder="如 Nano Banana 3 标准棚拍直出">
                  </label>`
                : `<label class="form-field" style="margin-top:10px;">
                    <span class="field-label">原帖作者文案 <em>可选 · 仅内部参考</em></span>
                    <textarea class="field-input" rows="2" data-new-field="authorCaption" placeholder="粘贴原帖作者配文、花材说明或标签，帮助更准确补全中文花束信息…">${escapeHtml(nj.authorCaption || '')}</textarea>
                  </label>`
            }
          </div>
          ${nj.notice ? `<div class="form-notice" role="status">${escapeHtml(nj.notice)}</div>` : ''}
          ${nj.error ? `<div class="form-error" role="alert">${escapeHtml(nj.error)}</div>` : ''}
        </div>
        <div class="modal-foot">
          <span class="modal-foot-hint">提交后零白边标准化输出并自动跑通机器预审</span>
          <button type="button" class="btn-ghost" data-action="close-modal">取消</button>
          <button type="button" class="btn-primary" data-action="new-job-submit">${isSpecies ? '入库单花标本' : '开始入库预审'}</button>
        </div>
      </div>
    </div>`;
}

function toggleQuickTag(tag) {
  if (!tag) return;
  const nj = state.newJob;
  const current = String(nj.userPrompt || '');
  let next = current;
  if (current.includes(tag)) {
    next = current
      .replace(tag, '')
      .replace(/[；;]\s*[；;]/g, '；')
      .replace(/^[\s；;]+|[\s；;]+$/g, '')
      .trim();
  } else {
    const trimmed = current.trim().replace(/[；;\s]+$/g, '');
    next = trimmed ? `${trimmed}；${tag}` : tag;
  }
  nj.userPrompt = next;
  const textarea = $('#newJobPrompt');
  if (textarea) textarea.value = next;
  syncQuickTagStates();
}

function syncQuickTagStates() {
  const promptValue = String(state.newJob.userPrompt || '');
  $$('.quick-tag').forEach((btn) => {
    const tag = btn.dataset.tag || '';
    const active = Boolean(tag) && promptValue.includes(tag);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function stepsForMode(mode) {
  return mode === 'species' ? SPECIES_JOB_STEPS : BOUQUET_JOB_STEPS;
}

function newJobStepState(index, progress, phase) {
  const p = progress || {};
  if (phase === 'done') return 'done';
  if (p.completed && p.completed.has(index)) return 'done';
  if (p.stepIndex === index) return 'active';
  return 'pending';
}

function stepSubText(index, stateName, progress, nj) {
  const def = stepsForMode(nj.mode)[index];
  if (!def) return '';
  if (stateName === 'done') return typeof def.done === 'function' ? def.done(nj) : def.done;
  if (stateName === 'active') return typeof def.active === 'function' ? def.active(progress, nj) : def.active;
  return def.pending;
}

function renderStepListHTML(nj) {
  const progress = nj.progress;
  const steps = stepsForMode(nj.mode);
  return `<ol class="step-list" id="newJobSteps">${steps.map((step, index) => {
    const stateName = newJobStepState(index, progress, nj.phase);
    const icon =
      stateName === 'done' ? CHECK_SVG : stateName === 'active' ? '<span class="spinner"></span>' : String(index + 1);
    const width =
      stateName === 'done' || nj.phase === 'done'
        ? 100
        : Math.max(0, Math.min(100, Number(progress?.uploadPercent) || 0));
    return `<li class="step-item is-${stateName}" data-step="${index}" data-state="${stateName}">
      <span class="step-ico" aria-hidden="true">${icon}</span>
      <span class="step-body">
        <span class="step-title">${escapeHtml(step.title)}</span>
        <span class="step-sub">${escapeHtml(stepSubText(index, stateName, progress, nj))}</span>
        ${index === 0 ? `<span class="step-bar"><span class="step-bar-fill" style="width:${width}%"></span></span>` : ''}
      </span>
    </li>`;
  }).join('')}</ol>`;
}

function renderNewJobProgressWrapHTML() {
  const nj = state.newJob;
  const phase = nj.phase;
  const isDone = phase === 'done';
  const isError = phase === 'error';
  const isSpecies = nj.mode === 'species';
  const title = isDone
    ? (isSpecies ? '单花标本已生成' : '花束审片任务已生成')
    : isError
      ? '生成遇到问题'
      : (isSpecies ? '正在生成单花标本' : '正在生成花束审片任务');
  const sub = isDone
    ? '全部流程步骤已完成，即将自动选中新任务进入工作台。'
    : isError
      ? '任务未完成，请查看错误信息，可返回修改后重试。'
      : '正在调用本地服务完成素材处理与机器预审，请稍候…';
  const meta = `${isSpecies ? '新增单花 / 叶材' : '创建新花束'} · ${nj.images.length} 张参考图`;
  const drive = state.status?.mode === 'live' ? '模型已连' : '演示模式';
  return `
    <div class="modal-backdrop">
      <div class="modal modal-progress" role="dialog" aria-modal="true" aria-labelledby="newJobProgressTitle" tabindex="-1">
        <div class="modal-head">
          <div>
            <h2 id="newJobProgressTitle">${title}</h2>
            <p class="modal-sub">${sub}</p>
          </div>
        </div>
        <div class="newjob-progress">
          <div class="np-summary">
            <span class="np-summary-main">${escapeHtml(meta)}</span>
            <span class="np-summary-meta">${escapeHtml(drive)}</span>
          </div>
          ${renderStepListHTML(nj)}
          ${isError && nj.error ? `<div class="np-error" role="alert">${escapeHtml(nj.error)}</div>` : ''}
        </div>
        <div class="modal-foot">
          ${
            isError
              ? `<span class="modal-foot-hint">可返回修改素材、提示词或备注后重试</span>
                 <button type="button" class="btn-ghost" data-action="new-job-back">返回修改</button>
                 <button type="button" class="btn-primary" data-action="close-modal">关闭</button>`
              : `<span class="${isDone ? 'np-done-hint' : 'np-progress-hint'}">${
                  isDone ? '即将自动进入工作台…' : '请保持页面打开，本地服务正在处理中…'
                }</span>`
          }
        </div>
      </div>
    </div>`;
}

function paintNewJobProgress() {
  const nj = state.newJob;
  if (state.modal?.type !== 'new-job' || !nj.progress) return;
  const progress = nj.progress;
  $$('#newJobSteps .step-item').forEach((el) => {
    const index = Number(el.dataset.step);
    const stateName = newJobStepState(index, progress, nj.phase);
    el.dataset.state = stateName;
    el.className = `step-item is-${stateName}`;
    const icon = el.querySelector('.step-ico');
    if (icon) {
      icon.innerHTML =
        stateName === 'done' ? CHECK_SVG : stateName === 'active' ? '<span class="spinner"></span>' : String(index + 1);
    }
    const sub = el.querySelector('.step-sub');
    if (sub) sub.textContent = stepSubText(index, stateName, progress, nj);
    const bar = el.querySelector('.step-bar-fill');
    if (bar) {
      const width = stateName === 'done' || nj.phase === 'done' ? 100 : Math.max(0, Math.min(100, Number(progress.uploadPercent) || 0));
      bar.style.width = `${width}%`;
    }
  });
}

function startNewJobTimer() {
  stopNewJobTimer();
  const nj = state.newJob;
  nj.timer = window.setInterval(() => {
    const current = state.newJob;
    if (!current.progress || current.phase !== 'progress') return;
    const total = stepsForMode(current.mode).length;
    const order = Array.from({ length: total - 1 }, (_, i) => i + 1);
    const progress = current.progress;
    const position = order.indexOf(progress.stepIndex);
    if (position < 0) {
      progress.stepIndex = order[0];
    } else if (position < order.length - 1) {
      progress.completed.add(progress.stepIndex);
      progress.stepIndex = order[position + 1];
    }
    paintNewJobProgress();
  }, 760);
}

function finishNewJobError(message) {
  const nj = state.newJob;
  stopNewJobTimer();
  nj.submitting = false;
  nj.phase = 'error';
  nj.error = message || '生成失败，请稍后重试';
  if (nj.progress) nj.progress.stepIndex = -1;
  renderModal();
}

function submitNewJob() {
  const nj = state.newJob;
  if (nj.submitting || nj.phase !== 'form') return;
  const isSpecies = nj.mode === 'species';
  const maxImages = newJobMaxImages(nj);
  if (!nj.cover || !nj.cover.file) {
    nj.error = isSpecies
      ? '请先上传 1 张做好的单花纯白成品图（JPG / PNG / WebP）'
      : '请先上传 1 张做好的正面棚拍成品图（JPG / PNG / WebP）';
    renderModal();
    return;
  }
  if (nj.images.length > maxImages) {
    nj.error = `原帖参考图最多上传 ${maxImages} 张`;
    renderModal();
    return;
  }
  const referenceName = String(nj.referenceName || '').trim();
  const latin = String(nj.latin || '').trim();
  const sourceNote = String(nj.sourceNote || '').trim();
  const authorCaption = String(nj.authorCaption || '').trim();
  const form = new FormData();
  let endpoint = '/api/jobs';
  if (isSpecies) {
    endpoint = '/api/species';
    form.append('specimenImage', nj.cover.file, nj.cover.file.name || 'specimen.jpg');
    if (referenceName) form.append('nameHint', referenceName);
    if (latin) form.append('latin', latin);
    if (sourceNote) form.append('sourceNote', sourceNote);
    for (const item of nj.images) form.append('referenceImages', item.file, item.file.name || 'ref.jpg');
  } else {
    form.append('coverImage', nj.cover.file, nj.cover.file.name || 'cover.jpg');
    if (referenceName) form.append('nameHint', referenceName);
    if (authorCaption) form.append('authorCaption', authorCaption);
    if (sourceNote) form.append('sourceNote', sourceNote);
    for (const item of nj.images) form.append('referenceImages', item.file, item.file.name || 'ref.jpg');
  }

  nj.submitting = true;
  nj.error = '';
  nj.notice = '';
  nj.phase = 'progress';
  nj.progress = { stepIndex: 0, uploadPercent: 0, completed: new Set() };
  renderModal();

  const xhr = new XMLHttpRequest();
  let handled = false;
  xhr.open('POST', endpoint);
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable || !state.newJob.progress) return;
    const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
    state.newJob.progress.uploadPercent = percent;
    if (state.newJob.progress.stepIndex === 0) {
      const item = document.querySelector('#newJobSteps .step-item[data-step="0"]');
      if (item) {
        const sub = item.querySelector('.step-sub');
        if (sub) sub.textContent = `正在上传素材 ${percent}%`;
        const bar = item.querySelector('.step-bar-fill');
        if (bar) bar.style.width = `${percent}%`;
      }
    }
  };
  xhr.upload.onload = () => {
    const current = state.newJob;
    if (!current.progress || current.phase !== 'progress') return;
    current.progress.uploadPercent = 100;
    current.progress.completed.add(0);
    current.progress.stepIndex = 1;
    paintNewJobProgress();
    startNewJobTimer();
  };
  xhr.onload = () => {
    if (handled) return;
    let data = null;
    try {
      data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
    } catch {
      data = null;
    }
    if (xhr.status >= 200 && xhr.status < 300 && data && (data.id || data.species?.id || data.item?.id)) {
      handled = true;
      stopNewJobTimer();
      const current = state.newJob;
      const progress = current.progress || { completed: new Set() };
      progress.completed = new Set(stepsForMode(current.mode).map((_, index) => index));
      progress.stepIndex = -1;
      current.progress = progress;
      current.submitting = false;
      current.phase = 'done';
      renderModal();
      window.setTimeout(() => {
        if (state.modal?.type !== 'new-job' || state.newJob.phase !== 'done') return;
        if (current.mode === 'species') completeSpeciesSuccess(data);
        else completeNewJobSuccess(data);
      }, 700);
    } else {
      const message =
        (data && (data.error || data.message)) || `创建失败（HTTP ${xhr.status}），请检查素材、提示词或服务日志`;
      handled = true;
      finishNewJobError(message);
    }
  };
  xhr.onerror = () => {
    if (handled) return;
    handled = true;
    finishNewJobError('网络异常：无法连接本地 Flora Studio 服务，请确认 npm run studio 正在运行');
  };
  xhr.onabort = () => {
    if (handled) return;
    handled = true;
    finishNewJobError('上传已取消');
  };
  xhr.send(form);
}

function completeNewJobSuccess(createdJob) {
  if (!createdJob || !createdJob.id) {
    resetNewJobState();
    state.modal = null;
    renderModal();
    toast('新任务响应异常，请刷新任务列表查看', 'error');
    return;
  }
  const job = { ...createdJob };
  delete job._isSummaryStub;
  state.jobDetails.set(job.id, job);
  state.jobs = [job, ...state.jobs.filter((item) => item && item.id !== job.id)];
  ensureVersions(job);
  state.activeJobId = job.id;
  state.mode = 'bouquet';
  state.leftTab = 'pending';
  state.modeTabs.bouquet = 'pending';
  state.pendingView = 'detail';
  state.publishedView = 'grid';
  state.stageTab = 'cover';
  state.previewTab = 'detail';
  state.previewDetailTab = 'cover';
  state.previewSpeciesTab = 'story';
  state.previewSaved = true;
  state.qaExpanded = false;
  const reviewScrollEl = document.getElementById('reviewScroll');
  if (reviewScrollEl) reviewScrollEl.scrollTop = 0;
  state.compareRefIndex = 0;
  state.saveState = { id: job.id, status: 'idle', at: null, message: '' };
  resetNewJobState('bouquet');
  state.modal = null;
  renderModal();
  renderAll({ resetPreviewScroll: true });
  loadJobsSummary({ append: false, autoSelectFirst: false, tab: 'pending' })
    .then(() => renderLeft())
    .catch(() => {});
  toast(`新花束已生成并选中：${job.bouquet?.shortName || job.id}`, 'success');
}

function completeSpeciesSuccess(data) {
  const createdId = data?.id || data?.species?.id || data?.item?.id || '';
  resetNewJobState('species');
  state.modal = null;
  renderModal();
  if (!createdId) {
    toast('新花材响应异常，请刷新花材库查看', 'error');
    return;
  }
  const inlineRecord = data?.species && data.species.id ? data.species : data;
  if (inlineRecord && inlineRecord.id) upsertSpeciesRecord(inlineRecord);
  loadSpeciesList()
    .then(() => {
      state.mode = 'species';
      if (findSpecies(createdId)) state.activeSpeciesId = createdId;
      else state.activeSpeciesId = state.species[0]?.id || null;
      state.leftTab = 'pending';
      state.modeTabs.species = 'pending';
      state.publishedView = 'grid';
      state.stageTab = 'specimen';
      state.qaSpeciesExpanded = false;
      state.compareSpeciesRefIndex = 0;
      state.speciesSaveState = { id: state.activeSpeciesId, status: 'idle', at: null, message: '' };
      state.previewTab = 'species';
      state.previewSpeciesTab = 'story';
      renderAll({ resetPreviewScroll: true });
      const sp = activeSpecies();
      toast(`已新增花材「${sp?.name || createdId}」，请核对花鉴词条并入库。`, 'success');
    })
    .catch(() => {
      state.mode = 'species';
      state.activeSpeciesId = createdId;
      state.leftTab = 'pending';
      state.modeTabs.species = 'pending';
      state.publishedView = 'grid';
      state.stageTab = 'specimen';
      state.previewTab = 'species';
      state.previewSpeciesTab = 'story';
      renderAll({ resetPreviewScroll: true });
      const sp = activeSpecies();
      toast(`已新增花材「${sp?.name || createdId}」，请核对花鉴词条并入库。`, 'success');
    });
}

/* ───────────────────────── 上传输入 ───────────────────────── */

function handleUploadInput(input) {
  const kind = input.dataset.upload;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  if (!isImageFile(file)) {
    toast('请选择图片文件（JPG / PNG / WebP 等）', 'error');
    return;
  }
  if (kind === 'species-specimen' || kind === 'species-remake') {
    const speciesId = input.dataset.speciesId || state.activeSpeciesId;
    if (!speciesId) return;
    const busyKey = kind === 'species-remake' ? `species-remake:${speciesId}` : `species-replace:${speciesId}`;
    replaceSpeciesImage(file, speciesId, busyKey, kind);
    return;
  }
  if (!activeJob()) return;
  if (kind === 'cover') replaceImage('cover', file, null, 'replace-cover');
  else if (kind === 'specimen') {
    const speciesId = input.dataset.speciesId;
    if (speciesId) replaceImage('specimen', file, speciesId, `replace-specimen:${speciesId}`);
  }
}

/* ───────────────────────── 事件绑定 ───────────────────────── */

function handleAction(action, el) {
  switch (action) {
    case 'reload-data':
      loadData();
      break;
    case 'workbench-mode':
      setWorkbenchMode(el.dataset.mode || el.dataset.view || 'bouquet');
      break;
    case 'feedback-refresh':
      loadFeedbackList({ silent: false, refreshStatus: true });
      break;
    case 'feedback-status':
      setFeedbackStatusFilter(el.dataset.status || 'unread');
      break;
    case 'feedback-select':
      selectFeedbackItem(el.dataset.id || '');
      break;
    case 'feedback-copy-contact':
      copyFeedbackContact(el.dataset.contact || '');
      break;
    case 'feedback-save-note':
      saveFeedbackNote(el.dataset.id || '');
      break;
    case 'feedback-set-status':
      updateFeedbackStatus(el.dataset.id || '', el.dataset.status || 'read');
      break;
    case 'dashboard-refresh':
      loadDashboard({ force: true });
      break;
    case 'dashboard-heatmap-mode':
      state.dashboard.heatmapMode = el.dataset.heatmapMode === 'pet' ? 'pet' : 'all';
      renderOverview();
      break;
    case 'dashboard-jump': {
      let parsed = {};
      try {
        parsed = el.dataset.jump ? JSON.parse(el.dataset.jump) : {};
      } catch {
        parsed = {};
      }
      jumpFromDashboard(parsed);
      break;
    }
    case 'dashboard-batch-qa':
      runDashboardBatchQa();
      break;
    case 'clear-species-filter':
      state.queueCuration.speciesId = '';
      state.queueCuration.speciesName = '';
      syncQueueJobsFromApi({ preserveSearchFocus: true });
      break;
    case 'review-prev':
      navigateReviewJob(-1);
      break;
    case 'review-next':
      navigateReviewJob(1);
      break;
    case 'toggle-shortcut-hint':
      state.shortcutHintOpen = !state.shortcutHintOpen;
      renderReviewHead();
      break;
    case 'jump-to-species':
      if (el.dataset.speciesId) jumpToSpeciesDetail(el.dataset.speciesId);
      break;
    case 'open-related-bouquet':
      if (el.dataset.jobId) openRelatedBouquet(el.dataset.jobId, el.dataset.status || '');
      break;
    case 'view-species-bouquets':
      if (el.dataset.speciesId) {
        jumpFromDashboard({
          status: 'published',
          speciesId: el.dataset.speciesId,
          speciesName: el.dataset.speciesName || speciesNameById(el.dataset.speciesId),
        });
      }
      break;
    case 'load-more-species-queue':
      state.speciesQueueLimit = (Number(state.speciesQueueLimit) || SPECIES_PAGE_LIMIT) + SPECIES_PAGE_LIMIT;
      renderQueueList();
      break;
    case 'load-more-species-gallery':
      state.speciesGalleryLimit = (Number(state.speciesGalleryLimit) || SPECIES_PAGE_LIMIT) + SPECIES_PAGE_LIMIT;
      renderGalleryGrid();
      break;
    case 'new-task':
      openNewTaskModal();
      break;
    case 'open-status':
      openStatusModal();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'refresh-status':
      refreshStatus();
      break;
    case 'left-tab':
      setLeftTab(el.dataset.tab === 'published' ? 'published' : 'pending');
      break;
    case 'back-to-gallery':
      backToGallery();
      break;
    case 'view-published':
      viewPublishedGallery();
      if (el.closest('.toast')) el.closest('.toast').remove();
      break;
    case 'open-pending': {
      const id = el.dataset.jobId || el.dataset.id;
      if (id) openPendingJob(id);
      break;
    }
    case 'pending-view':
      setPendingView(el.dataset.view === 'detail' ? 'detail' : 'grid');
      break;
    case 'gallery-scroll-top': {
      const scroller = $('#galleryScroll') || document.querySelector('#galleryView .gallery-scroll');
      if (scroller) scroller.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      break;
    }
    case 'open-published': {
      const id = el.dataset.id;
      if (!id) break;
      if (el.dataset.kind === 'species') openPublishedSpecies(id);
      else openPublishedJob(id);
      break;
    }
    case 'unpublish-item':
      unpublishCurrent();
      break;
    case 'open-published-export':
      if (state.mode === 'species') openSpeciesExport();
      else openExport();
      break;
    case 'gallery-subform': {
      const sub = el.dataset.subform || '';
      if (state.mode !== 'bouquet' || !sub) break;
      state.queueCuration.subForm = state.queueCuration.subForm === sub ? '' : sub;
      state.queueCuration.form = '';
      syncQueueJobsFromApi({ preserveSearchFocus: true });
      break;
    }
    case 'gallery-filter': {
      const key = el.dataset.filter || 'all';
      if (state.mode === 'bouquet') {
        if (!BOUQUET_GALLERY_FILTERS.some(([value]) => value === key)) break;
        applyPendingMainFilter(key);
        break;
      }
      if (!SPECIES_GALLERY_FILTERS.some(([value]) => value === key)) break;
      currentGalleryState().filter = key;
      state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
      renderGalleryFilterState();
      renderGalleryGrid();
      break;
    }
    case 'gallery-reset': {
      if (state.mode === 'bouquet') {
        resetQueueCuration();
        break;
      }
      const gallery = currentGalleryState();
      gallery.filter = 'all';
      gallery.query = '';
      state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
      const input = $('#gallerySearchInput');
      if (input) input.value = '';
      renderGalleryFilterState();
      renderGalleryClusterBanner();
      renderGalleryGrid();
      break;
    }
    case 'set-material-filter':
      setMaterialFilter(el.dataset.scope || 'queue', el.dataset.material || '');
      break;
    case 'toggle-curation-filter':
      toggleCurationFilter(el.dataset.scope || 'queue', el.dataset.filter || '');
      break;
    case 'focus-cluster':
      focusClusterFilter(el.dataset.clusterKey || '', el.dataset.scope || 'queue');
      break;
    case 'clear-cluster-filter':
      clearClusterFilter(el.dataset.scope || 'queue');
      break;
    case 'reset-queue-curation':
      resetQueueCuration();
      break;
    case 'save-editorial':
      saveActiveJobEditorial();
      break;
    case 'set-size-tier':
      setJobSizeTier(el.dataset.jobId || '', el.dataset.tier || '');
      break;
    case 'load-more-jobs':
      loadJobsSummary({ append: true, autoSelectFirst: false, tab: state.leftTab })
        .then(() => {
          renderLeft();
          if (isGalleryView()) renderGalleryGrid();
        })
        .catch(() => {});
      break;
    case 'clear-batch-selection':
      state.selectedJobs.clear();
      if (state.selectedJobMeta) state.selectedJobMeta.clear();
      renderBatchReviewBar();
      renderQueueList();
      syncPendingGridSelectionUI();
      break;
    case 'open-batch-approve':
      openBatchApproveModal();
      break;
    case 'batch-approve-submit':
      submitBatchApprove();
      break;
    case 'select-job':
      if (state.leftTab === 'published') openPublishedJob(el.dataset.jobId);
      else selectJob(el.dataset.jobId);
      break;
    case 'select-species':
      if (state.leftTab === 'published') openPublishedSpecies(el.dataset.speciesId);
      else selectSpecies(el.dataset.speciesId);
      break;
    case 'stage-tab':
      if (el.dataset.stage) setStageTab(el.dataset.stage);
      break;
    case 'preview-tab':
      if (el.dataset.tab) setPreviewTab(el.dataset.tab);
      break;
    case 'preview-species-tab':
      state.previewSpeciesTab = el.dataset.tab === 'care' ? 'care' : 'story';
      renderRight();
      break;
    case 'preview-toggle-save':
      state.previewSaved = !state.previewSaved;
      renderRight();
      break;
    case 'preview-open-card':
      setPreviewTab('card');
      break;
    case 'preview-back':
      if (state.mode === 'species') break;
      if (state.previewTab === 'detail') setPreviewTab('scan');
      else setPreviewTab('detail');
      break;
    case 'regen-cover':
      openRegenPrompt('cover', state.activeJobId);
      break;
    case 'compare-ref': {
      const index = Number(el.dataset.index);
      if (Number.isInteger(index)) {
        state.compareRefIndex = index;
        renderStage();
      }
      break;
    }
    case 'species-compare-ref': {
      const index = Number(el.dataset.index);
      if (Number.isInteger(index)) {
        state.compareSpeciesRefIndex = index;
        renderStage();
      }
      break;
    }
    case 'qa-toggle':
      if (state.mode === 'species') state.qaSpeciesExpanded = !state.qaSpeciesExpanded;
      else state.qaExpanded = !state.qaExpanded;
      renderQA();
      if (state.mode === 'species' ? state.qaSpeciesExpanded : state.qaExpanded) scrollQaDetailIntoView();
      break;
    case 'qa-pill': {
      const expanded = state.mode === 'species' ? state.qaSpeciesExpanded : state.qaExpanded;
      if (!expanded) {
        if (state.mode === 'species') state.qaSpeciesExpanded = true;
        else state.qaExpanded = true;
        renderQA();
        scrollQaDetailIntoView();
      }
      break;
    }
    case 'qa-rerun':
      runQa();
      break;
    case 'add-ingredient':
      addIngredient();
      break;
    case 'remove-ingredient':
      removeIngredient(Number(el.dataset.index));
      break;
    case 'use-suggested-petsafe':
      applySuggestedPetSafe();
      break;
    case 'species-confirm':
      confirmSpecies(el.dataset.speciesId);
      break;
    case 'new-species-regenerate': {
      const speciesId = el.dataset.speciesId;
      if (speciesId) runRegenerate('specimen', speciesId, `specimen-regen:${speciesId}`);
      break;
    }
    case 'species-regenerate': {
      const speciesId = el.dataset.speciesId || state.activeSpeciesId;
      if (speciesId) openRegenPrompt('species', speciesId);
      break;
    }
    case 'species-approve':
      approveSpecies();
      break;
    case 'species-open-export':
      openSpeciesExport();
      break;
    case 'toggle-peak-month':
      togglePeakMonth(Number(el.dataset.month));
      break;
    case 'prompt-submit':
      submitRegenPrompt();
      break;
    case 'reject-open':
      openRejectModal();
      break;
    case 'reject-submit':
      submitReject();
      break;
    case 'approve-export':
      approveJob();
      break;
    case 'open-export':
      openExport();
      break;
    case 'new-quick-tag':
      toggleQuickTag(el.dataset.tag || '');
      break;
    case 'new-job-submit':
      submitNewJob();
      break;
    case 'new-job-back':
      state.newJob.phase = 'form';
      state.newJob.error = '';
      state.newJob.progress = null;
      state.newJob.submitting = false;
      renderModal();
      break;
    case 'new-job-remove-cover':
      removeNewJobCover();
      break;
    case 'new-job-remove-image':
      removeNewJobImage(Number(el.dataset.index));
      break;
    default:
      break;
  }
}

function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const sizeTierBtn = target.closest('[data-action="set-size-tier"]');
  if (sizeTierBtn) {
    if (!sizeTierBtn.disabled && !sizeTierBtn.classList.contains('is-disabled')) {
      handleAction('set-size-tier', sizeTierBtn);
    }
    return;
  }
  if (target.closest('[data-stop-card]') || target.matches('[data-batch-check]')) {
    return;
  }
  if (target.classList.contains('modal-backdrop')) {
    if (!isNewJobModalLocked()) closeModal();
    return;
  }
  const el = target.closest('[data-action]');
  if (!el) return;
  if (el.disabled || el.classList.contains('is-disabled')) return;
  handleAction(el.dataset.action, el);
}

function onDocumentInput(event) {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  if (el.id === 'gallerySearchInput') {
    if (state.mode === 'bouquet') {
      state.queueCuration.query = el.value || '';
      state.bouquetGallery.query = el.value || '';
      renderPendingFilterState();
      schedulePendingSearchSync();
      return;
    }
    currentGalleryState().query = el.value || '';
    state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
    renderGalleryGrid();
    return;
  }
  if (el.id === 'speciesSearchInput') {
    state.speciesSearch = el.value || '';
    state.speciesQueueLimit = SPECIES_PAGE_LIMIT;
    renderQueueList();
    return;
  }
  if (el.matches('[data-feedback-note]')) {
    const id = el.dataset.feedbackNote || '';
    if (id) {
      const value = (el.value || '').slice(0, 200);
      state.feedback.noteDrafts[id] = value;
      const counter = $('#feedbackNoteCount');
      if (counter) counter.textContent = `${value.length} / 200`;
    }
    return;
  }
  if (el.matches('[data-new-field]')) {
    state.newJob[el.dataset.newField] = el.value;
    if (el.dataset.newField === 'userPrompt') syncQuickTagStates();
    return;
  }
  if (el.matches('[data-species-edit]')) {
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') return;
    handleSpeciesFieldEdit(el);
    return;
  }
  if (el.matches('[data-edit]')) {
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') return;
    handleFieldEdit(el);
  }
}

function onDocumentChange(event) {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  if (el.matches('[data-batch-check]')) {
    toggleSelectJobForBatch(el.dataset.batchCheck, Boolean(el.checked), el.dataset.revision);
    return;
  }
  if (el.matches('[data-editorial-input="editorialBoost"]')) {
    const panel = el.closest('#editorialSchedulePanel');
    if (panel) {
      const disabled = Number(el.value || 0) === 0;
      panel.querySelectorAll('[data-editorial-input="editorialStartDate"], [data-editorial-input="editorialEndDate"]').forEach((input) => {
        input.disabled = disabled;
        if (disabled) input.value = '';
      });
    }
    return;
  }
  if (el.matches('[data-feedback-category]')) {
    setFeedbackCategoryFilter(el.value || 'all');
    return;
  }
  if (el.matches('[data-bouquet-filter]') || el.matches('[data-queue-filter]')) {
    const key = el.dataset.bouquetFilter || el.dataset.queueFilter;
    setQueueFilter(key, el.value);
    return;
  }
  if (el.matches('[data-species-edit]')) {
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') handleSpeciesFieldEdit(el);
    return;
  }
  if (el.matches('[data-edit]')) {
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') handleFieldEdit(el);
    return;
  }
  if (el.matches('[data-upload]')) {
    handleUploadInput(el);
    return;
  }
  if (el.matches('[data-new-cover]')) {
    if (state.modal?.type === 'new-job' && state.newJob.phase === 'form' && !state.newJob.submitting) {
      ingestNewJobCover(el.files);
    }
    el.value = '';
    return;
  }
  if (el.matches('[data-new-images]')) {
    if (state.modal?.type === 'new-job' && state.newJob.phase === 'form' && !state.newJob.submitting) {
      ingestNewJobFiles(el.files);
    }
    el.value = '';
  }
}

function isTextInputFocused(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  return false;
}

function onDocumentKeydown(event) {
  const target = event.target || null;
  if (event.key === 'Escape') {
    if (!state.modal) return;
    if (isNewJobModalLocked()) return;
    closeModal();
    return;
  }
  if (target && typeof target.matches === 'function') {
    if ((event.key === 'Enter' || event.key === ' ') && target.matches('[role="button"][data-action]')) {
      event.preventDefault();
      handleAction(target.dataset.action, target);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && target.matches('input[data-edit]')) {
      event.preventDefault();
      target.blur();
      flushPendingSave(state.activeJobId);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && target.matches('input[data-species-edit]')) {
      event.preventDefault();
      target.blur();
      flushPendingSpeciesSave(state.activeSpeciesId);
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && target.id === 'rejectReason') {
      event.preventDefault();
      submitReject();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && target.id === 'regenPromptInput') {
      event.preventDefault();
      submitRegenPrompt();
      return;
    }
  }
  // 单束精修键盘极速审图流：输入框/选择框/富文本聚焦或任意弹窗打开时严格静默，绝不误触
  if (state.modal || isTextInputFocused(target) || event.metaKey || event.ctrlKey || event.altKey) {
    return;
  }
  if (state.mode !== 'bouquet' || isGalleryView()) {
    return;
  }
  const key = event.key;
  if (key === 'ArrowLeft' || key === 'k' || key === 'K') {
    event.preventDefault();
    navigateReviewJob(-1);
  } else if (key === 'ArrowRight' || key === 'j' || key === 'J') {
    event.preventDefault();
    navigateReviewJob(1);
  } else if (key === ' ' || key === 'Spacebar') {
    event.preventDefault();
    cycleReferenceImage();
  } else if (key === 'a' || key === 'A') {
    event.preventDefault();
    quickApproveActiveJob();
  } else if (key === 'r' || key === 'R') {
    event.preventDefault();
    openRejectModal();
  }
}

function closestDropZone(target) {
  if (!(target instanceof Element)) return null;
  return target.closest('[data-drop]');
}

function isFileDragEvent(event) {
  const dt = event?.dataTransfer;
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  return types.includes('Files');
}

function showGlobalDropOverlay() {
  const overlay = $('#globalDropOverlay');
  if (!overlay) return;
  const isSpecies = state.mode === 'species';
  const title = $('#globalDropTitle');
  if (title) title.textContent = isSpecies ? '松手新增单花 / 叶材' : '松手创建新花束';
  const sub = overlay.querySelector('.global-drop-sub');
  if (sub) {
    sub.textContent = isSpecies
      ? '自动打开新增弹窗并预填参考图 · 支持 JPG / PNG / WebP'
      : '自动打开创建弹窗并预填参考图 · 支持 JPG / PNG / WebP';
  }
  overlay.hidden = false;
}

function hideGlobalDropOverlay() {
  dragOverlayDepth = 0;
  const overlay = $('#globalDropOverlay');
  if (overlay) overlay.hidden = true;
}

function bindGlobalEvents() {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('input', onDocumentInput);
  document.addEventListener('change', onDocumentChange);
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener(
    'toggle',
    (event) => {
      if (event.target instanceof HTMLDetailsElement && event.target.id === 'curationDetails') {
        state.curationDetailsOpen = event.target.open;
      }
    },
    true,
  );

  document.addEventListener('dragenter', (event) => {
    if (!isFileDragEvent(event)) return;
    event.preventDefault();
    dragOverlayDepth += 1;
    showGlobalDropOverlay();
  });
  document.addEventListener('dragover', (event) => {
    const zone = closestDropZone(event.target);
    if (isFileDragEvent(event) || zone) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      if (zone) zone.classList.add('is-drag-over');
    }
  });
  document.addEventListener('dragleave', (event) => {
    const zone = closestDropZone(event.target);
    if (zone && (!event.relatedTarget || !zone.contains(event.relatedTarget))) {
      zone.classList.remove('is-drag-over');
    }
    if (!isFileDragEvent(event)) return;
    dragOverlayDepth = Math.max(0, dragOverlayDepth - 1);
    if (dragOverlayDepth === 0 || !event.relatedTarget) hideGlobalDropOverlay();
  });
  document.addEventListener('drop', (event) => {
    const zone = closestDropZone(event.target);
    const files = event.dataTransfer ? event.dataTransfer.files : null;
    if (isFileDragEvent(event) || zone) event.preventDefault();
    if (zone) zone.classList.remove('is-drag-over');
    hideGlobalDropOverlay();
    if (!files || !files.length) return;
    if (zone) {
      if (zone.dataset.drop === 'new-job-cover') ingestNewJobCover(files);
      else if (zone.dataset.drop === 'new-job') ingestNewJobFiles(files);
      return;
    }
    handleQueueFiles(files);
  });
  window.addEventListener('dragover', (event) => {
    if (isFileDragEvent(event)) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (isFileDragEvent(event)) event.preventDefault();
  });
  window.addEventListener('dragleave', (event) => {
    if (!isFileDragEvent(event)) return;
    if (!event.relatedTarget || event.target === document.documentElement || event.target === document.body) {
      hideGlobalDropOverlay();
    }
  });
  window.addEventListener('blur', hideGlobalDropOverlay);
}

/* ───────────────────────── 启动与数据加载 ─────────────────── */

function initCatalogDatalist() {
  const datalist = $('#catalog-names');
  if (!datalist) return;
  const catalog = Array.isArray(state.status?.catalog) ? state.status.catalog : [];
  datalist.innerHTML = catalog.map((item) => `<option value="${escapeAttr(item.name || '')}"></option>`).join('');
}

function parseSpeciesListResponse(response) {
  const items = Array.isArray(response?.rows)
    ? response.rows
    : Array.isArray(response?.species)
      ? response.species
      : Array.isArray(response?.items)
        ? response.items
        : [];
  return items.filter((item) => item && item.id).map((item) => ({
    ...item,
    origin: item.origin || item.source || 'workbench',
  }));
}

async function loadSpeciesList() {
  const response = await apiGet('/api/species?view=summary');
  const incoming = parseSpeciesListResponse(response);
  const existingMap = new Map((state.species || []).map((sp) => [sp.id, sp]));
  state.species = incoming.map((row) => {
    const prev = existingMap.get(row.id);
    if (prev && prev._hasFullDetail && prev.updatedAt === row.updatedAt) {
      return {
        ...prev,
        bouquetCount: row.bouquetCount ?? prev.bouquetCount,
        publishedBouquetCount: row.publishedBouquetCount ?? prev.publishedBouquetCount,
        petSeverity: row.petSeverity || prev.petSeverity,
      };
    }
    return row;
  });
  state.speciesSummaryCounts = response?.counts || null;
  return state.species;
}

function applyLoadedData(status, summaryResponse, speciesResponse, clustersResponse = null) {
  state.status = status || null;
  state.csrfToken = typeof status?.csrfToken === 'string' ? status.csrfToken : '';
  state.feedback = {
    configured: Boolean(status?.feedbackConfigured),
    reachable: true,
    loaded: false,
    loading: false,
    saving: false,
    error: '',
    statusFilter: 'unread',
    categoryFilter: 'all',
    items: [],
    total: 0,
    hasMore: false,
    counts: { all: 0, unread: 0, read: 0, archived: 0 },
    unreadBadge: 0,
    selectedId: null,
    noteDrafts: {},
  };
  const rows = Array.isArray(summaryResponse?.rows) ? summaryResponse.rows : [];
  state.jobsSummary = {
    rows,
    nextCursor: summaryResponse?.nextCursor || null,
    total: Number(summaryResponse?.total ?? rows.length),
    version: summaryResponse?.version || '',
    counts: summaryResponse?.counts || null,
    facets: summaryResponse?.facets || null,
    loading: false,
  };
  state.jobDetails.clear();
  state.selectedJobs.clear();
  if (state.selectedJobMeta) state.selectedJobMeta.clear();
  const jobs = rows.map(summaryRowToJobStub).filter(Boolean);
  for (const job of jobs) ensureVersions(job);
  state.jobs = jobs;
  applyClustersResponse(clustersResponse);
  state.species = parseSpeciesListResponse(speciesResponse);
  state.speciesSummaryCounts = speciesResponse?.counts || null;
  state.speciesQueueLimit = SPECIES_PAGE_LIMIT;
  state.speciesGalleryLimit = SPECIES_PAGE_LIMIT;
  initCatalogDatalist();
  const pending = pendingJobs();
  const preferred = pending.find((job) => job.id === 'lychee-spiraea') || pending[0] || null;
  state.activeJobId = preferred ? preferred.id : null;
  const pendingSpecies = pendingSpeciesList()[0] || null;
  state.activeSpeciesId = pendingSpecies ? pendingSpecies.id : null;
  state.mode = 'bouquet';
  state.modeTabs = { bouquet: 'pending', species: pendingSpecies ? 'pending' : 'published' };
  state.leftTab = 'pending';
  state.pendingView = 'grid';
  state.publishedView = 'grid';
  state.pendingGridScrollTop = 0;
  state.publishedGridScrollTop = 0;
  state.queueCuration = {
    shop: '',
    form: '',
    primaryForm: '',
    subForm: '',
    status: '',
    materialType: '',
    topic: '',
    colorFamily: '',
    petSafe: '',
    petBucket: '',
    qaHealth: '',
    editorialBoost: '',
    speciesId: '',
    speciesName: '',
    dailyLightOnly: false,
    multiClusterOnly: false,
    plushieOnly: false,
    clusterKey: '',
    query: '',
  };
  state.bouquetGallery = { filter: 'all', query: '', multiClusterOnly: false, plushieOnly: false, clusterKey: '' };
  state.speciesGallery = { filter: 'all', query: '' };
  state.speciesSearch = '';
  state.curationDetailsOpen = false;
  state.stageTab = 'cover';
  state.previewTab = 'detail';
  state.previewDetailTab = 'cover';
  state.previewSpeciesTab = 'story';
  state.saveState = { id: state.activeJobId, status: 'idle', at: null, message: '' };
  state.speciesSaveState = { id: state.activeSpeciesId, status: 'idle', at: null, message: '' };
  renderAll({ resetPreviewScroll: true });
  if (state.activeJobId && !isGalleryView()) ensureJobDetail(state.activeJobId);
  if (state.activeSpeciesId) ensureSpeciesDetail(state.activeSpeciesId);
  if (state.csrfToken && state.feedback.configured) {
    probeFeedbackUnreadCount();
  }
}

async function loadData() {
  try {
    const [status, summaryResponse, speciesResponse, clustersResponse] = await Promise.all([
      apiGet('/api/status'),
      apiGet(`/api/jobs?view=summary&limit=${SUMMARY_PAGE_LIMIT}&status=pending`),
      apiGet('/api/species?view=summary'),
      apiGet('/api/clusters').catch(() => null),
    ]);
    applyLoadedData(status, summaryResponse, speciesResponse, clustersResponse);
  } catch (error) {
    renderTopbar();
    const mount = $('#stageMount');
    if (mount) {
      mount.innerHTML = `
        <div class="empty-workbench">
          <h2>无法连接 Flora Studio 本地服务</h2>
          <p>${escapeHtml(error?.message || '请确认已通过 npm run studio 启动本地工作台服务，然后重试。')}</p>
          <button type="button" class="btn-primary" data-action="reload-data">重新加载</button>
        </div>`;
    }
    renderActionBar();
    toast(error?.message || '加载工作台数据失败', 'error');
  }
}

async function refreshJobs() {
  try {
    const [, clustersResponse] = await Promise.all([
      loadJobsSummary({ append: false, autoSelectFirst: state.leftTab === 'pending' && !isPendingGridView(), tab: state.leftTab }),
      apiGet('/api/clusters').catch(() => null),
    ]);
    if (clustersResponse) applyClustersResponse(clustersResponse);
    if (state.activeJobId && !isGalleryView()) await ensureJobDetail(state.activeJobId, { force: true });
    renderAll();
  } catch {
    // 静默刷新失败不打断当前编辑
  }
}

function init() {
  bindGlobalEvents();
  loadData();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
