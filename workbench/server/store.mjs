import crypto from 'node:crypto';
import { withFileTransaction } from './file-transaction.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { currentPetRevision } from '../shared/pet-revision.mjs';
import { deriveBouquetFields, deriveJobCluster, EDITORIAL_FIELDS, LEGACY_FORM_REMAP, isSafeRelativeMediaKey, resolveMaterialType, sizeTierOverrideError, stripQuantitySuffix } from '../shared/schema.mjs';
import { normalizeSizeTierOverride, resolveBouquetTaxonomy } from '../shared/catalog-algo.mjs';
import { CATALOG_SPECIES, loadFloraBouquetCatalog } from './catalog.mjs';
import {
  PET_DB_DIGEST,
  PET_SAFETY_DB,
  QA_CACHE_VERSION,
  QA_RULES_DIGEST,
  computeQaDigest,
  runAutoQA,
} from './auto-qa.mjs';
import { assertStudioLockHeld, withStudioLock } from './studio-lock.mjs';

export const JOB_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/;
export const JOBS_STORE_VERSION = 2;
export const QA_CACHE_FILE = 'qa-cache.json';
export const IMPORT_LEDGER_FILE = 'import-ledger.json';
export const STUDIO_PREFS_FILE = 'studio-prefs.json';

export function nextRevision(previous) {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}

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

function projectBouquetForm(job) {
  const { form, clusterKey } = deriveJobCluster(job);
  return { ...job, bouquet: { ...job.bouquet, form, clusterKey } };
}

/**
 * 无痛迁移旧版任务记录：清除已下线的 360° 转盘、实拍通道与价格字段。
 * 迁移失败时保留原记录结构，绝不抛出异常阻断启动。
 */
export function migrateLegacyJob(rawJob, { projectForm = true } = {}) {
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
      if (projectForm && Object.hasOwn(LEGACY_FORM_REMAP, job.bouquet.form)) {
        job = projectBouquetForm(job);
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
    qaStale: false,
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
    job.qaStale = false;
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
      rulesDigest: QA_RULES_DIGEST,
      petDbDigest: PET_DB_DIGEST,
      computedPetSafe: catalogItem.petSafe === true,
      generatedAt: timestamp,
    };
    job.qaStale = false;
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

export function atomicWriteJson(filePath, payload, { compact = true } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const text = compact ? JSON.stringify(payload) + '\n' : JSON.stringify(payload, null, 2) + '\n';
  try {
    fs.writeFileSync(tempPath, text, { encoding: 'utf8', flag: 'wx', flush: true });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

/** 从主记录剥离可重算的派生 QA，严格保留 approvals / exports / history 等全部不可变审计字段 */
function stripDerivedQaForDisk(job) {
  if (!job || typeof job !== 'object') return job;
  const {
    qa: _qa,
    qaReport: _qaReport,
    qaSummary: _qaSummary,
    qaStale: _qaStale,
    qaStaleReason: _qaStaleReason,
    qaDigest: _qaDigest,
    canApprove: _canApprove,
    ...rest
  } = job;
  return rest;
}

export function isJobQaFresh(job, qa = job?.qa) {
  if (!job || !qa || typeof qa !== 'object') return false;
  if (job.qaStale === true) return false;
  if (qa.rulesDigest && qa.rulesDigest !== QA_RULES_DIGEST) return false;
  if (qa.petDbDigest && qa.petDbDigest !== PET_DB_DIGEST) return false;
  if (!currentPetRevision(job, qa, PET_SAFETY_DB)) return false;
  return true;
}

const qaStaleReasons = new WeakMap();

export function getJobQaStaleReason(job) {
  return (job && typeof job === 'object' ? qaStaleReasons.get(job) : '') || '';
}

function setJobQaStaleState(job, stale, reason = '') {
  if (!job || typeof job !== 'object') return;
  job.qaStale = Boolean(stale);
  delete job.qaStaleReason;
  delete job.qaDigest;
  if (stale && reason) qaStaleReasons.set(job, reason);
  else qaStaleReasons.delete(job);
}

function normalizeJobQaFreshness(job) {
  if (!job || typeof job !== 'object') return job;
  if (!job.qa || typeof job.qa !== 'object') {
    job.qa = null;
    setJobQaStaleState(job, true, getJobQaStaleReason(job) || '缺少最新机器预审结果，批准前需重算预审');
    return job;
  }
  const rulesOk = !job.qa.rulesDigest || job.qa.rulesDigest === QA_RULES_DIGEST;
  const petDbOk = !job.qa.petDbDigest || job.qa.petDbDigest === PET_DB_DIGEST;
  const revOk = currentPetRevision(job, job.qa, PET_SAFETY_DB);
  if (rulesOk && petDbOk && revOk) {
    setJobQaStaleState(job, false, '');
  } else {
    setJobQaStaleState(
      job,
      true,
      !rulesOk || !petDbOk
        ? 'QA 规则或毒理库摘要已变更，批准前需重算预审'
        : '花束配方或毒理版本已变更，批准前需重算预审',
    );
    if (job.qa.summary && typeof job.qa.summary === 'object') {
      job.qa = { ...job.qa, summary: { ...job.qa.summary, canApprove: false } };
    }
  }
  return job;
}

function readQaCacheFile(qaCacheFile) {
  if (!fs.existsSync(qaCacheFile)) return { exists: false, data: null, error: 'missing' };
  try {
    const raw = fs.readFileSync(qaCacheFile, 'utf8').trim();
    if (!raw) return { exists: true, data: null, error: 'empty' };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: null, error: 'invalid' };
    }
    return { exists: true, data: parsed, error: null };
  } catch {
    return { exists: true, data: null, error: 'corrupt' };
  }
}

function readImportLedgerFile(ledgerFile, generation, jobs) {
  if (!fs.existsSync(ledgerFile)) return {};
  try {
    const raw = fs.readFileSync(ledgerFile, 'utf8').trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (generation && parsed?.version === 1 && parsed.generation === generation &&
        parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
      const ids = new Set(jobs.map((job) => job.id));
      return Object.fromEntries(Object.entries(parsed.entries).filter(([, entry]) =>
        ids.has(entry?.jobId) && entry.result?.jobId === entry.jobId && typeof entry.requestDigest === 'string'));
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * 本地紧凑 JSON 持久化与任务工作区路径安全解析：
 * - jobs.json 使用紧凑 JSON，剥离派生 qa（保留 approvals/exports/history 等审计字段）；
 * - qa-cache.json 与 jobs.json 同代 generation + rulesDigest + petDbDigest 绑定；
 * - 强制经由 .studio.lock 独占锁保护写入，并提供单进程串行写队列与 copy-on-write 批量提交。
 */
export function createStore(options = {}) {
  if (!options.dataDir) throw new Error('createStore 需要 dataDir');
  const dataDir = path.resolve(options.dataDir);
  const distDir = path.resolve(options.distDir || path.join(dataDir, 'dist-packages'));
  const env = options.env;
  const externalLock = options.lock || null;
  const jobsFile = path.join(dataDir, 'jobs.json');
  const qaCacheFile = path.join(dataDir, QA_CACHE_FILE);
  const importLedgerFile = path.join(dataDir, IMPORT_LEDGER_FILE);
  const jobsRoot = path.join(dataDir, 'jobs');
  // 兼容视图不触发全库持久化，也不能在保存其他任务时改写原审批绑定的旧形态。
  const legacyViews = new Map();
  let jobs = [];
  let importLedger = {};
  let generation = '';
  let genSeq = 0;
  let initialized = false;
  let writeChain = Promise.resolve();

  function runWithLock(owner, fn) {
    if (externalLock) {
      assertStudioLockHeld(externalLock, dataDir);
      return fn();
    }
    return withStudioLock(dataDir, { owner }, fn);
  }

  function nextGeneration() {
    genSeq += 1;
    return `g-${Date.now().toString(36)}-${genSeq}-${crypto.randomBytes(3).toString('hex')}`;
  }

  function buildQaCache(nextJobs) {
    const entries = {};
    for (const job of nextJobs) {
      if (!job || !job.id || !job.qa || typeof job.qa !== 'object') continue;
      if (job.qaStale === true) continue;
      const qaDigest = job.qa.qaDigest || computeQaDigest(job.qa);
      entries[job.id] = {
        jobUpdatedAt: job.updatedAt || '',
        petRevision: job.qa.petRevision || null,
        rulesDigest: job.qa.rulesDigest || QA_RULES_DIGEST,
        petDbDigest: job.qa.petDbDigest || PET_DB_DIGEST,
        qaDigest,
        qa: job.qa,
      };
    }
    return { version: QA_CACHE_VERSION, rulesDigest: QA_RULES_DIGEST, petDbDigest: PET_DB_DIGEST, entries };
  }

  function writeStateFiles(nextJobs, nextLedger, nextGen, displayUpdate = null) {
    const now = new Date().toISOString();
    const diskJobs = nextJobs.map(job => {
      const record = stripDerivedQaForDisk(job);
      const original = legacyViews.get(job?.id);
      const revision = job === displayUpdate?.job ? displayUpdate.previous.updatedAt : job.updatedAt;
      if (original && revision === original.updatedAt && job.bouquet.form === original.form) {
        const bouquet = { ...record.bouquet, form: original.bouquet.form };
        if (original.bouquet.clusterKey === undefined) delete bouquet.clusterKey;
        else bouquet.clusterKey = original.bouquet.clusterKey;
        return { ...record, bouquet };
      }
      return record;
    });
    const cache = displayUpdate?.cache ?? buildQaCache(nextJobs);
    // 先切换索引与主库，最后才允许发布同代回执。任一 rename 失败恢复旧快照。
    withFileTransaction((tx) => {
      tx.snapshot(qaCacheFile);
      tx.snapshot(jobsFile);
      atomicWriteJson(qaCacheFile, { ...cache, generation: nextGen, updatedAt: now }, { compact: true });
      atomicWriteJson(jobsFile, {
        version: JOBS_STORE_VERSION,
        generation: nextGen,
        updatedAt: now,
        jobs: diskJobs,
      }, { compact: true });
      if (nextLedger && Object.keys(nextLedger).length > 0) {
        atomicWriteJson(importLedgerFile, {
          version: 1,
          generation: nextGen,
          updatedAt: now,
          entries: nextLedger,
        }, { compact: true });
      }
    });
  }

  function persist(nextJobs = jobs) {
    runWithLock('store-persist', () => {
      const nextGen = nextGeneration();
      writeStateFiles(nextJobs, importLedger, nextGen);
      jobs = nextJobs;
      generation = nextGen;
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

  function validCacheHeader(cache, parsedGeneration) {
    return Boolean(
      cache &&
        cache.version === QA_CACHE_VERSION &&
        typeof parsedGeneration === 'string' &&
        parsedGeneration.length > 0 &&
        cache.generation === parsedGeneration &&
        cache.rulesDigest === QA_RULES_DIGEST &&
        cache.petDbDigest === PET_DB_DIGEST &&
        cache.entries &&
        typeof cache.entries === 'object' &&
        !Array.isArray(cache.entries),
    );
  }

  function hydrateQaFromSplitCache(loadedJobs, parsedGeneration, hadLegacyInlineQa) {
    if (hadLegacyInlineQa && !parsedGeneration) {
      // 旧版带内嵌 qa 的 jobs.json：向后兼容保留可检视 checks，若摘要过期则强置 canApprove=false
      for (const job of loadedJobs) {
        if (!job || typeof job !== 'object') continue;
        normalizeJobQaFreshness(job);
      }
      return;
    }
    const cacheRead = readQaCacheFile(qaCacheFile);
    const cache = cacheRead.data;
    const cacheValid = validCacheHeader(cache, parsedGeneration);
    const staleReason = !cacheRead.exists
      ? '缺少 qa-cache.json，批准前必须重算预审'
      : cacheRead.error
        ? 'qa-cache.json 损坏或无法解析，批准前必须重算预审'
        : cache?.generation !== parsedGeneration
          ? 'qa-cache.json 与 jobs.json 版本代际不一致，批准前必须重算预审'
          : 'qa-cache.json 规则或毒理库摘要已过期，批准前必须重算预审';

    for (const job of loadedJobs) {
      if (!job || typeof job !== 'object') continue;
      if (job.qa && typeof job.qa === 'object' && !cacheValid) {
        // 混合迁移场景：旧记录偶带内嵌 qa，仍按最新规则校验
        normalizeJobQaFreshness(job);
        continue;
      }
      if (!cacheValid) {
        job.qa = null;
        setJobQaStaleState(job, true, staleReason);
        continue;
      }
      const entry = cache.entries[job.id];
      if (
        !entry ||
        typeof entry !== 'object' ||
        !entry.qa ||
        typeof entry.qa !== 'object' ||
        entry.jobUpdatedAt !== (job.updatedAt || '') ||
        (entry.rulesDigest && entry.rulesDigest !== QA_RULES_DIGEST) ||
        (entry.petDbDigest && entry.petDbDigest !== PET_DB_DIGEST) ||
        !currentPetRevision(job, entry.qa, PET_SAFETY_DB)
      ) {
        job.qa = null;
        setJobQaStaleState(
          job,
          true,
          !entry
            ? '该任务缺少 qa-cache.json 缓存条目，批准前必须重算预审'
            : '该任务 QA 缓存已过期或与最新配方/毒理库不匹配，批准前必须重算预审',
        );
        continue;
      }
      job.qa = entry.qa;
      setJobQaStaleState(job, false, '');
    }
  }

  function init() {
    if (initialized) return store;
    runWithLock('store-init', () => {
      if (initialized) return;
      fs.mkdirSync(dataDir, { recursive: true });
      fs.mkdirSync(jobsRoot, { recursive: true });
      fs.mkdirSync(distDir, { recursive: true });
      let changed = false;
      let parsedGeneration = '';
      let hadLegacyInlineQa = false;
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
          if (Array.isArray(parsed)) {
            jobs = parsed;
            changed = true;
          } else if (parsed && Array.isArray(parsed.jobs)) {
            jobs = parsed.jobs;
            if (typeof parsed.generation === 'string' && parsed.generation.trim()) {
              parsedGeneration = parsed.generation.trim();
            }
          } else if (parsed && typeof parsed === 'object' && Object.keys(parsed).length === 0) {
            jobs = [];
            changed = true;
          } else {
            throw new Error('jobs.json 结构不合法');
          }
          let migrated = false;
          jobs = jobs.map((job) => {
            if (job && typeof job === 'object' && job.qa && typeof job.qa === 'object') {
              hadLegacyInlineQa = true;
            }
            const result = migrateLegacyJob(job, { projectForm: false });
            if (result.changed) migrated = true;
            if (Object.hasOwn(LEGACY_FORM_REMAP, result.job?.bouquet?.form)) {
              const view = projectBouquetForm(result.job);
              legacyViews.set(view.id, {
                updatedAt: view.updatedAt, form: view.bouquet.form, bouquet: result.job.bouquet,
              });
              return view;
            }
            return result.job;
          });
          if (migrated || hadLegacyInlineQa || !parsedGeneration) {
            changed = true;
          }
        }
      } else {
        jobs = [];
        changed = true;
      }
      hydrateQaFromSplitCache(jobs, parsedGeneration, hadLegacyInlineQa);
      importLedger = readImportLedgerFile(importLedgerFile, parsedGeneration, jobs);
      const timestamp = new Date().toISOString();
      if (ensureFloraBaseJobs(timestamp)) changed = true;
      if (changed) {
        const nextGen = nextGeneration();
        writeStateFiles(jobs, importLedger, nextGen);
        generation = nextGen;
      } else {
        generation = parsedGeneration || nextGeneration();
      }
      initialized = true;
    });
    return store;
  }

  function ensureInitialized() {
    if (!initialized) init();
  }

  function enqueueWrite(fn) {
    const next = writeChain.then(() => fn());
    writeChain = next.catch(() => {});
    return next;
  }

  function getVersion() {
    ensureInitialized();
    return generation;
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
    normalizeJobQaFreshness(job);
    jobs.push(job);
    persist();
    return job;
  }

  function saveJob(job) {
    ensureInitialized();
    assertSafeId(job?.id);
    normalizeJobQaFreshness(job);
    const index = jobs.findIndex((item) => item && item.id === job.id);
    const next = jobs.slice();
    if (index >= 0) next[index] = job;
    else next.push(job);
    persist(next);
    return job;
  }

  function saveJobEditorial(update) {
    return saveJobDisplayFields(update, EDITORIAL_FIELDS, 'store-editorial');
  }

  function saveJobSizeTier(id, sizeTierOverride) {
    const job = getJob(id);
    if (!job) throw Object.assign(new Error('任务不存在'), { statusCode: 404 });
    if (!job.bouquet?.form || resolveBouquetTaxonomy(job.bouquet).primaryForm !== 'bouquet') {
      throw Object.assign(new Error('仅花束可调整大小档位'), { statusCode: 400 });
    }
    const error = sizeTierOverrideError({ ...job.bouquet, sizeTierOverride });
    if (error) throw Object.assign(new Error(error), { statusCode: 400 });
    const before = normalizeSizeTierOverride(job.bouquet.sizeTierOverride);
    const after = normalizeSizeTierOverride(sizeTierOverride);
    const updatedAt = nextRevision(job.updatedAt);
    const event = { at: updatedAt, action: 'size_tier_updated', detail: JSON.stringify({ before, after }) };
    return saveJobDisplayFields({
      id, updatedAt, bouquet: after ? { sizeTierOverride: after } : {},
      history: [...(job.history || []), event].slice(-40),
    }, ['sizeTierOverride'], 'store-size-tier');
  }

  // 两条免审路径分别限定字段。常规 saveJob 会规范化 QA 并重建全量缓存。
  function saveJobDisplayFields({ id, bouquet, history, updatedAt }, keys, lockName) {
    const previous = getJob(id);
    const job = { ...previous, bouquet: { ...previous.bouquet }, history, updatedAt };
    for (const key of keys) {
      if (bouquet[key] === undefined) delete job.bouquet[key];
      else job.bouquet[key] = bouquet[key];
    }
    return runWithLock(lockName, () => {
      const existing = readQaCacheFile(qaCacheFile).data;
      // 同代旧规则缓存保留原始摘要和内容，绝不把跨代缓存挂到当前任务。
      const cache = existing?.generation === generation ? existing : buildQaCache([]);
      const entry = validCacheHeader(cache, generation) ? cache.entries[id] : null;
      if (entry?.qa && entry.jobUpdatedAt === previous.updatedAt &&
          entry.rulesDigest === QA_RULES_DIGEST && entry.petDbDigest === PET_DB_DIGEST &&
          isJobQaFresh(previous) && entry.qaDigest === previous.qa.qaDigest &&
          JSON.stringify(entry.qa) === JSON.stringify(previous.qa)) {
        entry.jobUpdatedAt = updatedAt;
      } else {
        setJobQaStaleState(job, true, getJobQaStaleReason(previous) || '展示字段调整前 QA 缓存已过期');
        if (entry?.jobUpdatedAt === updatedAt) delete cache.entries[id];
      }
      const next = jobs.map(item => item === previous ? job : item);
      const nextGen = nextGeneration();
      writeStateFiles(next, importLedger, nextGen, { job, previous, cache });
      const original = legacyViews.get(id);
      if (original && original.updatedAt === previous.updatedAt) original.updatedAt = updatedAt;
      jobs = next;
      generation = nextGen;
      return job;
    });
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

  /**
   * Copy-on-write 单次原子批量提交：先完整克隆/构建新快照并写入磁盘，
   * 仅当磁盘原子落盘全部成功后才切换内存引用，杜绝半提交状态。
   */
  function commitJobsBatch(mutator) {
    ensureInitialized();
    return runWithLock('store-batch-commit', () => {
      const draftJobs = cloneJson(jobs);
      const draftLedger = cloneJson(importLedger);
      const result = mutator({ jobs: draftJobs, importLedger: draftLedger });
      for (const job of draftJobs) {
        if (!job || typeof job !== 'object') continue;
        assertSafeId(job.id);
        normalizeJobQaFreshness(job);
      }
      const nextGen = nextGeneration();
      writeStateFiles(draftJobs, draftLedger, nextGen);
      jobs = draftJobs;
      importLedger = draftLedger;
      generation = nextGen;
      return { result, generation };
    });
  }

  function getImportLedgerEntry(key) {
    ensureInitialized();
    if (typeof key !== 'string' || !key) return null;
    const entry = importLedger[key];
    return entry && hasJob(entry.jobId) ? entry : null;
  }

  function getImportLedgerSnapshot() {
    ensureInitialized();
    return cloneJson(importLedger);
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
    qaCacheFile,
    importLedgerFile,
    jobsRoot,
    init,
    getVersion,
    enqueueWrite,
    commitJobsBatch,
    getImportLedgerEntry,
    getImportLedgerSnapshot,
    listJobs,
    getJob,
    hasJob,
    createJob,
    saveJob,
    saveJobEditorial,
    saveJobSizeTier,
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
