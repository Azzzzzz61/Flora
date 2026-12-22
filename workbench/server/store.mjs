import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deriveBouquetFields, isSafeRelativeMediaKey, resolveMaterialType, stripQuantitySuffix } from '../shared/schema.mjs';
import { CATALOG_SPECIES, loadFloraBouquetCatalog } from './catalog.mjs';
import { PET_SAFETY_DB, runAutoQA } from './auto-qa.mjs';

export const JOB_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/;
export const JOBS_STORE_VERSION = 2;
export const STUDIO_PREFS_FILE = 'studio-prefs.json';

function isEnvFlagEnabled(env, key) {
  const raw = env && typeof env === 'object' ? env[key] : undefined;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/**
 * 读取 <dataDir>/studio-prefs.json 持久化偏好，并支持环境变量覆盖。
 * 文件不存在或字段缺失时默认 { skipSeedJobs: false, skipFloraBase: false }。
 */
export function readStudioPrefs(dataDir, env = process.env) {
  const prefs = {
    skipSeedJobs: false,
    skipFloraBase: false,
  };
  if (typeof dataDir === 'string' && dataDir.trim()) {
    const prefsPath = path.join(path.resolve(dataDir), STUDIO_PREFS_FILE);
    if (fs.existsSync(prefsPath)) {
      try {
        const raw = fs.readFileSync(prefsPath, 'utf8').trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if (parsed.skipSeedJobs === true) prefs.skipSeedJobs = true;
            if (parsed.skipFloraBase === true) prefs.skipFloraBase = true;
          }
        }
      } catch {
        // 配置文件异常时回退默认值，不阻断工作台启动
      }
    }
  }
  if (isEnvFlagEnabled(env, 'FLORA_SKIP_SEED_JOBS')) prefs.skipSeedJobs = true;
  if (isEnvFlagEnabled(env, 'FLORA_SKIP_FLORA_BASE')) prefs.skipFloraBase = true;
  return prefs;
}

const LEGACY_JOB_KEYS = new Set([
  'spin',
  'spinAsset',
  'spinFrames',
  'turntable',
  'turntableSource',
  'priceMax',
  'channel',
  'exploded',
  'explodedImageKey',
  'explodedMode',
  'explodedSource',
  'explodedUrl',
]);
const LEGACY_TURNTABLE_ACTIONS = new Set([
  'extract-turntable',
  'demo-spin',
  'upload-turntable',
  'compose-exploded',
]);
const LEGACY_FORM_REMAP = Object.freeze({
  cake: 'box',
  bag: 'mini',
});
const LEGACY_SEED_PROMPTS = Object.freeze({
  'lychee-spiraea': '保持浅粉荔枝玫瑰与奶白雾面纸，去掉原图手部与杂物，画面干净通透。',
  'cappuccino-bucket': '保留奶油卡布奇诺玫瑰与奶白抱抱桶，去掉背景杂物，保留复古暖调质感。',
  'blue-star-bouquet': '保持雾蓝清透蓝星花与白色包装，极简纯白背景，突出轻盈法式手捧线条。',
});

function stripLegacyKeys(value) {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const result = stripLegacyKeys(item);
      if (result.changed) changed = true;
      return result.value;
    });
    return { value: changed ? next : value, changed };
  }
  if (!value || typeof value !== 'object') return { value, changed: false };
  let changed = false;
  const next = {};
  for (const [key, child] of Object.entries(value)) {
    if (LEGACY_JOB_KEYS.has(key)) {
      changed = true;
      continue;
    }
    const result = stripLegacyKeys(child);
    if (result.changed) changed = true;
    next[key] = result.value;
  }
  return { value: changed ? next : value, changed };
}

// 仅迁移花材条目。历史统计中的 count、工艺文案和未识别的编辑内容原样保留。
function migrateStemFields(item, artificial) {
  if (!item || typeof item !== 'object') return item;
  const { count, countText, quantity, ...rest } = item;
  if (!artificial && typeof rest.name === 'string') rest.name = stripQuantitySuffix(rest.name);
  return count !== undefined || countText !== undefined || quantity !== undefined || rest.name !== item.name
    ? rest : item;
}

/**
 * 无痛迁移旧版任务记录：清除已下线的 360° 转盘、实拍通道与价格字段。
 * 迁移失败时保留原记录结构，绝不抛出异常阻断启动。
 */
export function migrateLegacyJob(rawJob) {
  if (!rawJob || typeof rawJob !== 'object' || Array.isArray(rawJob)) {
    return { job: rawJob, changed: false };
  }
  let changed = false;
  let job;
  try {
    const stripped = stripLegacyKeys(rawJob);
    job = stripped.value;
    changed = stripped.changed;
    if (Array.isArray(job.sourceFiles)) {
      const filtered = job.sourceFiles.filter((item) => !(item && item.role === 'turntable'));
      if (filtered.length !== job.sourceFiles.length) {
        job.sourceFiles = filtered;
        changed = true;
      }
    }
    if (Array.isArray(job.history)) {
      const filtered = job.history.filter((item) => !(item && LEGACY_TURNTABLE_ACTIONS.has(item.action)));
      if (filtered.length !== job.history.length) {
        job.history = filtered;
        changed = true;
      }
    }
    if (job.qa && typeof job.qa === 'object' && Array.isArray(job.qa.checks)) {
      const checks = job.qa.checks.filter(
        (check) => check && check.id !== 'media.spin' && check.id !== 'media.exploded',
      );
      if (checks.length !== job.qa.checks.length) {
        job.qa = { ...job.qa, checks };
        const passed = checks.filter((item) => item && item.level === 'pass').length;
        const warned = checks.filter((item) => item && item.level === 'warn').length;
        const blocked = checks.filter((item) => item && item.level === 'block').length;
        job.qa.summary = {
          ...(job.qa.summary || {}),
          total: checks.length,
          passed,
          warned,
          blocked,
          canApprove: blocked === 0 && warned === 0,
        };
        changed = true;
      }
    }
    const artificial = resolveMaterialType(job) === 'artificial';
    const migrateRows = (rows) => rows.filter((item) => item && item.role !== 'wrapping')
      .map((item) => migrateStemFields(item, artificial));
    if (Array.isArray(job.ingredients)) {
      const filtered = migrateRows(job.ingredients);
      if (filtered.length !== job.ingredients.length || filtered.some((item, i) => item !== job.ingredients[i])) {
        job.ingredients = filtered;
        changed = true;
      }
    }
    if (job.bouquet && typeof job.bouquet === 'object') {
      if (job.bouquet.dailyLight === undefined) {
        job.bouquet = { ...job.bouquet, dailyLight: false };
        changed = true;
      }
      if (LEGACY_FORM_REMAP[job.bouquet.form]) {
        job.bouquet = { ...job.bouquet, form: LEGACY_FORM_REMAP[job.bouquet.form] };
        changed = true;
      }
      const summary = job.bouquet.recipeSummary;
      if (summary && typeof summary === 'object') {
        const nextSummary = { ...summary };
        delete nextSummary.wrapping;
        if (!artificial) {
          for (const key of ['main', 'secondary', 'foliage']) {
            if (typeof summary[key] !== 'string') continue;
            const tokens = summary[key].split(/\s+·\s+|、/);
            const names = tokens.map(stripQuantitySuffix);
            if (names.some((name, i) => name !== tokens[i])) nextSummary[key] = [...new Set(names)].join('、');
          }
        }
        if (JSON.stringify(summary) !== JSON.stringify(nextSummary)) {
          job.bouquet = { ...job.bouquet, recipeSummary: nextSummary };
          changed = true;
        }
      }
      if (Array.isArray(job.bouquet.stems)) {
        const filteredStems = migrateRows(job.bouquet.stems);
        if (filteredStems.length !== job.bouquet.stems.length || filteredStems.some((stem, i) => stem !== job.bouquet.stems[i])) {
          job.bouquet = { ...job.bouquet, stems: filteredStems };
          changed = true;
        }
      }
    }
    if (typeof job.userPrompt !== 'string') {
      job.userPrompt = LEGACY_SEED_PROMPTS[job.id] || '';
      changed = true;
    }
    if (job.status === 'exported') {
      job.status = 'published';
      if (typeof job.publishedAt !== 'string' || !job.publishedAt) {
        job.publishedAt = job.approvedAt || job.exportedAt || job.updatedAt || new Date().toISOString();
      }
      changed = true;
    }
  } catch {
    return { job: rawJob, changed: false };
  }
  return { job, changed };
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const FLORA_BASE_SOURCE_NOTE =
  'Flora 现有 PGC 标准化图鉴基准花束（miniprogram/mock/bouquets.ts 只读预加载），基准图来自受控图库素材。';
const FLORA_BASE_COPYRIGHT_NOTE =
  '仅用于 Flora Studio 工作台标准化花束建档与内部审阅展示，基准素材版权归 Flora 项目所有。';

function buildFloraBaseJobRecord(catalogItem, timestamp, jobDir) {
  const id = `flora-${catalogItem.id}`;
  const ingredients = cloneJson(catalogItem.ingredients || []);
  const context = {
    catalog: CATALOG_SPECIES,
    newSpecies: [],
    petSafetyDb: PET_SAFETY_DB,
    relatedBouquetIds: [id],
  };
  const derived = deriveBouquetFields(ingredients, context);
  const recipeSummary = cloneJson(catalogItem.recipeSummary || {});
  const stemsSummary = catalogItem.stemsSummary || derived.stemsSummary;
  const bouquet = {
    id,
    shortName: catalogItem.shortName,
    name: catalogItem.name,
    stemsSummary,
    form: catalogItem.form,
    subFilters: cloneJson(catalogItem.subFilters || []),
    orb: cloneJson(catalogItem.orb || []),
    toneLabel: catalogItem.toneLabel,
    badgeText: catalogItem.badgeText,
    badgeTone: catalogItem.badgeTone,
    sizeSpec: catalogItem.sizeSpec,
    vaseLife: catalogItem.vaseLife,
    dailyLight: catalogItem.dailyLight === true,
    petSafe: catalogItem.petSafe === true,
    recipeSummary,
    defaultGreeting: catalogItem.defaultGreeting,
    aiReason: catalogItem.aiReason,
    coverImageKey: catalogItem.coverImageKey,
    speciesIds: derived.speciesIds,
    stems: derived.stems,
  };
  const media = {
    cover: 'media/cover/cover.jpg',
    coverThumb: 'media/cover/cover-600.jpg',
    species: {},
    catalogSpecies: {},
  };
  const job = {
    id,
    origin: 'flora-base',
    baseBouquetId: catalogItem.id,
    floraBaseId: catalogItem.id,
    status: 'published',
    publishedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    sourceNote: FLORA_BASE_SOURCE_NOTE,
    copyrightNote: FLORA_BASE_COPYRIGHT_NOTE,
    userPrompt: '',
    authorCaption: '',
    sourceMeta: null,
    sourceFiles: [],
    referenceImages: [],
    ingredients,
    newSpecies: [],
    bouquet,
    media,
    catalogAssets: {
      cover: catalogItem.coverImageKey,
      coverThumb: catalogItem.coverImageKey,
    },
    coverUrl: catalogItem.coverUrl || '',
    card: { greeting: catalogItem.defaultGreeting },
    qa: null,
    suggestedPetSafe: catalogItem.petSafe === true,
    rejections: [],
    approvals: [],
    exports: [],
    provenance: {
      sourceNote: FLORA_BASE_SOURCE_NOTE,
      copyrightNote: FLORA_BASE_COPYRIGHT_NOTE,
      userPrompt: '',
      vision: { provider: 'demo', model: 'flora-vision-demo' },
      image: { provider: 'demo', model: 'flora-image-demo' },
      mode: 'demo',
      generatedNewSpecies: [],
      referenceFiles: [],
      history: [],
      catalogSource: { file: 'miniprogram/mock/bouquets.ts', bouquetId: catalogItem.id },
    },
    history: [{ at: timestamp, action: 'preload-flora-base', detail: catalogItem.id }],
  };
  try {
    const qa = runAutoQA(job, {
      jobDir,
      catalog: CATALOG_SPECIES,
      petSafetyDb: PET_SAFETY_DB,
      config: {},
    });
    job.qa = qa;
    job.suggestedPetSafe = qa.computedPetSafe;
  } catch (error) {
    // 初始预审异常不阻断启动；用户可在工作台手动重跑 QA
    job.qa = {
      summary: { total: 0, passed: 0, warned: 0, blocked: 1, canApprove: false },
      checks: [
        {
          id: 'preload.error',
          category: 'system',
          group: '预加载',
          title: '基准花束初始预审',
          level: 'block',
          message: `基准花束初始预审失败：${error?.message || error}`,
          issues: [String(error?.message || error)],
        },
      ],
      computedPetSafe: catalogItem.petSafe === true,
      generatedAt: timestamp,
    };
  }
  return job;
}

export function isValidJobId(id) {
  return typeof id === 'string' && JOB_ID_REGEX.test(id);
}

function assertSafeId(id) {
  if (!isValidJobId(id)) throw new Error(`非法任务 ID：${id}`);
  return id;
}

function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tempPath, filePath);
}

/**
 * 本地 JSON 持久化与任务工作区路径安全解析。
 * jobs.json 形如 { version: 1, updatedAt, jobs: [...] }，所有媒体路径均为任务工作区相对路径。
 */
export function createStore(options = {}) {
  if (!options.dataDir) throw new Error('createStore 需要 dataDir');
  const dataDir = path.resolve(options.dataDir);
  const distDir = path.resolve(options.distDir || path.join(dataDir, 'dist-packages'));
  const env = options.env;
  const jobsFile = path.join(dataDir, 'jobs.json');
  const jobsRoot = path.join(dataDir, 'jobs');
  let jobs = [];
  let initialized = false;

  function persist() {
    atomicWriteJson(jobsFile, {
      version: JOBS_STORE_VERSION,
      updatedAt: new Date().toISOString(),
      jobs,
    });
  }

  function ensureFloraBaseJobs(timestamp) {
    const prefs = readStudioPrefs(dataDir, env);
    if (prefs.skipFloraBase === true) return false;
    let added = false;
    const existingIds = new Set(jobs.map((job) => job && job.id).filter(Boolean));
    for (const catalogItem of loadFloraBouquetCatalog()) {
      const id = `flora-${catalogItem.id}`;
      if (existingIds.has(id)) continue; // 已有记录（含用户编辑/重新发布）绝不覆盖
      jobs.push(buildFloraBaseJobRecord(catalogItem, timestamp, path.join(jobsRoot, id)));
      existingIds.add(id);
      added = true;
    }
    return added;
  }

  function init() {
    if (initialized) return store;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(jobsRoot, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    let changed = false;
    if (fs.existsSync(jobsFile)) {
      const raw = fs.readFileSync(jobsFile, 'utf8').trim();
      if (!raw) {
        jobs = [];
      } else {
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (error) {
          throw new Error(`jobs.json 解析失败：${error.message}`);
        }
        if (Array.isArray(parsed)) jobs = parsed;
        else if (parsed && Array.isArray(parsed.jobs)) jobs = parsed.jobs;
        else if (parsed && typeof parsed === 'object' && Object.keys(parsed).length === 0) jobs = [];
        else throw new Error('jobs.json 结构不合法');
        let migrated = false;
        jobs = jobs.map((job) => {
          const result = migrateLegacyJob(job);
          if (result.changed) migrated = true;
          return result.job;
        });
        if (migrated) changed = true;
      }
    } else {
      jobs = [];
      changed = true;
    }
    const timestamp = new Date().toISOString();
    if (ensureFloraBaseJobs(timestamp)) changed = true;
    if (changed) {
      persist();
    }
    initialized = true;
    return store;
  }

  function ensureInitialized() {
    if (!initialized) init();
  }

  function listJobs() {
    ensureInitialized();
    return jobs;
  }

  function getJob(id) {
    ensureInitialized();
    if (!isValidJobId(id)) return null;
    return jobs.find((job) => job && job.id === id) || null;
  }

  function hasJob(id) {
    return Boolean(getJob(id));
  }

  function createJob(job) {
    ensureInitialized();
    assertSafeId(job?.id);
    if (hasJob(job.id)) throw new Error(`任务 ID 已存在：${job.id}`);
    jobs.push(job);
    persist();
    return job;
  }

  function saveJob(job) {
    ensureInitialized();
    assertSafeId(job?.id);
    const index = jobs.findIndex((item) => item && item.id === job.id);
    if (index >= 0) jobs[index] = job;
    else jobs.push(job);
    persist();
    return job;
  }

  function updateJob(id, updater) {
    ensureInitialized();
    const job = getJob(id);
    if (!job) return null;
    const next = typeof updater === 'function' ? updater(job) : { ...job, ...updater };
    if (!next || typeof next !== 'object') return null;
    next.id = id;
    next.updatedAt = new Date().toISOString();
    return saveJob(next);
  }

  function removeJob(id) {
    ensureInitialized();
    assertSafeId(id);
    const index = jobs.findIndex((job) => job && job.id === id);
    if (index < 0) return false;
    jobs.splice(index, 1);
    persist();
    return true;
  }

  /** 将已发布花束撤回为待终审（保留历史导出记录、latestExport 与已有图片，不删除硬盘包） */
  function unpublishJob(id) {
    ensureInitialized();
    if (!isValidJobId(id)) return null;
    const job = getJob(id);
    if (!job) return null;
    if (job.status === 'published' || job.status === 'exported') {
      const now = new Date().toISOString();
      job.status = 'ready_for_review';
      job.updatedAt = now;
      if (!Array.isArray(job.history)) job.history = [];
      job.history.push({ at: now, action: 'unpublish', detail: 'status=ready_for_review' });
      if (job.history.length > 40) job.history = job.history.slice(-40);
      persist();
    }
    return job;
  }

  function jobDir(id) {
    assertSafeId(id);
    return path.join(jobsRoot, id);
  }

  function ensureJobDir(id) {
    const dir = jobDir(id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function resolveJobPath(id, relativePath) {
    if (!isSafeRelativeMediaKey(relativePath)) {
      throw new Error(`不安全的相对路径：${relativePath}`);
    }
    const base = jobDir(id);
    const resolved = path.resolve(base, ...relativePath.split('/'));
    if (!resolved.startsWith(base + path.sep)) {
      throw new Error('路径越出任务工作区');
    }
    return resolved;
  }

  function resolveDistPath(relativePath) {
    if (!isSafeRelativeMediaKey(relativePath)) {
      throw new Error(`不安全的导出相对路径：${relativePath}`);
    }
    const base = distDir;
    const resolved = path.resolve(base, ...relativePath.split('/'));
    if (!resolved.startsWith(base + path.sep)) {
      throw new Error('路径越出导出目录');
    }
    return resolved;
  }

  function flush() {
    ensureInitialized();
    persist();
  }

  const store = {
    dataDir,
    distDir,
    jobsFile,
    jobsRoot,
    init,
    listJobs,
    getJob,
    hasJob,
    createJob,
    saveJob,
    updateJob,
    removeJob,
    unpublishJob,
    jobDir,
    ensureJobDir,
    resolveJobPath,
    resolveDistPath,
    flush,
    persist,
  };
  return store;
}

export default createStore;
