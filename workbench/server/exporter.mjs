import { currentPetRevision } from '../shared/pet-revision.mjs';
import { PET_SAFETY_DB, computePetSafety, findPetRecord, petIssues, processingConflict } from '../shared/pet-safety.mjs';
import { walk } from '../shared/compliance.mjs';
import crypto from 'node:crypto';
import { withFileTransaction } from './file-transaction.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURATION_ENUMS,
  deriveRecipeSummary,
  deriveJobCluster,
  normalizeBouquetForm,
  hasPlantReferences,
  isHexOrb,
  isSafeRelativeMediaKey,
  resolveMaterialType,
  resolvePlushiePlacement,
  stripQuantitySuffix,
  validateBouquet,
  validateFlowerSpecies,
} from '../shared/schema.mjs';
import { ASSETS_MOCK_DIR, CATALOG_SPECIES, getCatalogSpeciesById, resolveMockAsset } from './catalog.mjs';

const SAFE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_TOOLS = path.resolve(THIS_DIR, 'media-tools.py');

function exporterError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function safeBouquetId(value) {
  const id = String(value || '');
  if (!SAFE_ID_REGEX.test(id)) throw exporterError('花束 ID 不合法，无法导出');
  return id;
}

/** 校验 QA 报告是否可导出；任何 block 或 canApprove !== true 都拒绝 */
const SPECIES_CHECKS = ['schema.species', 'media.specimen', 'pet-safety.aspca', 'compliance.content'];

export function validateQaForExport(qaReport, { species = false } = {}) {
  const reasons = [];
  if (!qaReport || typeof qaReport !== 'object') {
    reasons.push('缺少机器预审报告');
  } else {
    if (!qaReport.summary || qaReport.summary.canApprove !== true) {
      reasons.push('机器预审尚未通过（canApprove !== true）');
    }
    if (!Array.isArray(qaReport.checks) || !qaReport.checks.length) {
      reasons.push('机器预审报告缺少 checks 明细');
    } else if (qaReport.checks.some((check) => check && check.level === 'block')) {
      reasons.push('机器预审存在 block 拦截项');
      const detached = qaReport.checks.find((check) => check?.id === 'plushie.placement' && check.level === 'block');
      if (detached?.message) reasons.push(detached.message);
    }
    if (Array.isArray(qaReport.checks) && qaReport.checks.some((check) => check?.level !== 'pass')) {
      reasons.push('机器预审明细必须全部通过');
    }
    if (species && Array.isArray(qaReport.checks)) {
      for (const id of SPECIES_CHECKS) {
        if (!qaReport.checks.some((check) => check?.id === id && check.level === 'pass')) {
          reasons.push('单花核心预审缺失或未通过：' + id);
        }
      }
    }
    if (qaReport.summary && Number(qaReport.summary.blocked) > 0) {
      reasons.push(`机器预审存在 ${qaReport.summary.blocked} 项红灯阻塞`);
    }
    if (qaReport.summary && Number(qaReport.summary.warned) > 0) {
      reasons.push(`机器预审存在 ${qaReport.summary.warned} 项黄灯待确认`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

export function assertQaApprovable(qaReport, options) {
  const result = validateQaForExport(qaReport, options);
  if (!result.ok) {
    throw exporterError(`拒绝导出：${result.reasons.join('；')}`, 400);
  }
}

function resolveJobFile(jobDir, relativePath, label) {
  if (!isSafeRelativeMediaKey(relativePath)) {
    throw exporterError(`${label} 路径不安全或缺失：${relativePath || '(空)'}`, 400);
  }
  const base = path.resolve(jobDir);
  let baseReal;
  try {
    baseReal = fs.realpathSync(base);
  } catch {
    throw exporterError(`${label} 任务目录不存在`, 400);
  }
  const resolved = path.resolve(base, ...relativePath.split('/'));
  if (!resolved.startsWith(base + path.sep)) {
    throw exporterError(`${label} 路径越出任务目录`, 400);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw exporterError(`${label} 文件不存在：${relativePath}`, 400);
  }
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw exporterError(`${label} 文件无法解析：${relativePath}`, 400);
  }
  if (!(real === baseReal || real.startsWith(baseReal + path.sep))) {
    throw exporterError(`${label} 路径越出任务目录（符号链接逃逸已拒绝）`, 400);
  }
  return real;
}

/** 仅当任务目录内存在该安全相对路径文件时返回 realpath，否则返回 null */
function tryResolveJobFile(jobDir, relativePath) {
  if (!isSafeRelativeMediaKey(relativePath)) return null;
  const base = path.resolve(jobDir);
  const resolved = path.resolve(base, ...relativePath.split('/'));
  if (!resolved.startsWith(base + path.sep)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  let baseReal;
  let real;
  try {
    baseReal = fs.realpathSync(base);
    real = fs.realpathSync(resolved);
  } catch {
    return null;
  }
  if (!(real === baseReal || real.startsWith(baseReal + path.sep))) {
    throw exporterError('任务媒体路径越出任务目录（符号链接逃逸已拒绝）', 400);
  }
  return real;
}

/** 解析受控只读 Flora 基准图素材（miniprogram/assets/mock），严格 realpath 边界校验 */
function resolveCatalogAssetFile(key, label) {
  const assetKey = typeof key === 'string' ? key.trim() : '';
  if (!assetKey) throw exporterError(`${label}缺少基准图路径`, 400);
  const abs = resolveMockAsset(assetKey);
  if (!abs) throw exporterError(`${label}基准图路径不安全：${assetKey}`, 400);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw exporterError(`${label}基准图不存在：${assetKey}`, 400);
  }
  let rootReal;
  let real;
  try {
    rootReal = fs.realpathSync(path.resolve(ASSETS_MOCK_DIR));
    real = fs.realpathSync(abs);
  } catch {
    throw exporterError(`${label}基准图无法解析：${assetKey}`, 400);
  }
  if (!(real === rootReal || real.startsWith(rootReal + path.sep))) {
    throw exporterError(`${label}基准图越出 miniprogram/assets/mock（符号链接逃逸已拒绝）`, 400);
  }
  return real;
}

function runMediaToolSync(args, label) {
  const proc = spawnSync('python3', [MEDIA_TOOLS, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error || proc.status !== 0) {
    const detail = String(proc.stderr || proc.stdout || proc.error?.message || '未知错误')
      .trim()
      .slice(-300);
    throw exporterError(`${label}失败：${detail}`, 500);
  }
}

function exportBaseCoverAndThumb(job, jobDir, imagesDir) {
  const media = job.media || {};
  const bouquet = job.bouquet || {};
  const catalogAssets =
    job.catalogAssets && typeof job.catalogAssets === 'object' && !Array.isArray(job.catalogAssets)
      ? job.catalogAssets
      : {};
  const coverRel = media.cover || bouquet.coverImageKey || 'media/cover/cover.jpg';
  const thumbRel = media.coverThumb || 'media/cover/cover-600.jpg';
  const localCover = tryResolveJobFile(jobDir, coverRel);
  const localThumb = tryResolveJobFile(jobDir, thumbRel);
  const coverOut = path.join(imagesDir, 'cover.jpg');
  const thumbOut = path.join(imagesDir, 'cover-600.jpg');
  if (localCover && localThumb) {
    copyFileChecked(localCover, coverOut, '成品主图');
    copyFileChecked(localThumb, thumbOut, '主图缩略图');
    return;
  }
  if (localCover) {
    runMediaToolSync(
      ['normalize-cover', '--input', localCover, '--out-main', coverOut, '--out-thumb', thumbOut],
      'Flora 基准封面标准化',
    );
    return;
  }
  const catalogKey =
    (typeof catalogAssets.cover === 'string' && catalogAssets.cover) ||
    (isSafeRelativeMediaKey(bouquet.coverImageKey) && !String(bouquet.coverImageKey).startsWith('media/')
      ? bouquet.coverImageKey
      : '');
  if (!catalogKey) throw exporterError('成品主图文件不存在，且无可用的 Flora 基准封面素材', 400);
  const catalogFile = resolveCatalogAssetFile(catalogKey, '成品主图');
  runMediaToolSync(
    ['normalize-cover', '--input', catalogFile, '--out-main', coverOut, '--out-thumb', thumbOut],
    'Flora 基准封面标准化',
  );
}

function copyFileChecked(src, dest, label) {
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
    throw exporterError(`${label} 源文件不存在`, 400);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function assertSafeMediaKey(value, label) {
  if (!isSafeRelativeMediaKey(value)) {
    throw exporterError(`${label} 不是安全相对媒体路径：${value}`);
  }
  return value;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function scrubConfigSecrets(value, config) {
  const secrets = [config?.visionApiKey, config?.imageApiKey].filter(
    (secret) => typeof secret === 'string' && secret.length > 0,
  );
  if (secrets.length === 0) return value;
  let text = JSON.stringify(value);
  for (const secret of secrets) text = text.split(secret).join('[REDACTED]');
  return JSON.parse(text);
}

function assertSpeciesPet(sp) {
  const r = findPetRecord(sp.id, sp.name, sp.latin);
  if (!r || processingConflict(sp, r) || sp.petSafe !== r.petSafe || sp.petLabel !== r.petLabel) {
    throw exporterError('单花养宠判定已过期或身份冲突：' + sp.id);
  }
}

function assertNoPrivateAuthorCaption(data, label) {
  const stack = [data];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(current, 'authorCaption')) {
      throw exporterError(`导出内容 ${label} 严禁包含私有原帖 authorCaption`);
    }
    for (const child of Object.values(current)) stack.push(child);
  }
}

function assertContent(data, kind) {
  assertNoPrivateAuthorCaption(data, kind);
  const issues = walk(data, [], { kind });
  if (issues.length) throw exporterError('导出内容未通过合规复检：' + issues[0].field + ' ' + issues[0].label);
}

export function buildExportNewSpecies(newSpeciesList = []) {
  return newSpeciesList.map((sp) => {
    const id = safeBouquetId(sp.id);
    assertSpeciesPet(sp);
    const item = {
      id,
      category: sp.category,
      name: sp.name,
      latin: sp.latin,
      vibe: sp.vibe,
      imageKey: `images/species/${id}.jpg`,
      orb: Array.isArray(sp.orb) ? sp.orb.map((c) => String(c).toUpperCase()) : sp.orb,
      season: sp.season,
      peakMonths: cloneJson(sp.peakMonths),
      vaseLife: sp.vaseLife,
      careDifficulty: sp.careDifficulty,
      scent: sp.scent,
      petSafe: sp.petSafe,
      petLabel: sp.petLabel,
      tags: cloneJson(sp.tags),
      meaning: sp.meaning,
      meaningShort: sp.meaningShort,
      story: sp.story,
      giftFor: cloneJson(sp.giftFor),
      careSteps: cloneJson(sp.careSteps),
      buyingTips: cloneJson(sp.buyingTips),
      rescueTips: cloneJson(sp.rescueTips),
      vaseStyling: sp.vaseStyling,
      alternatives: cloneJson(sp.alternatives),
      relatedBouquetIds: cloneJson(sp.relatedBouquetIds),
    };
    if (typeof sp.zodiac === 'string' && sp.zodiac.trim()) item.zodiac = sp.zodiac.trim();
    if (typeof sp.birthMonth === 'string' && sp.birthMonth.trim()) item.birthMonth = sp.birthMonth.trim();
    if (typeof sp.longLasting === 'boolean') item.longLasting = sp.longLasting;
    if (typeof sp.shortMeta === 'string' && sp.shortMeta.trim()) item.shortMeta = sp.shortMeta.trim();
    assertContent(item, 'species');
    return item;
  });
}

function assertMaterialExport(job, newSpeciesIds) {
  if (resolveMaterialType(job) === 'artificial' &&
      (job.bouquet?.petSafe !== false || newSpeciesIds.length || hasPlantReferences(job))) {
    throw exporterError('仿真工艺花束必须 petSafe=false，禁止导出新物种或植物引用');
  }
}

export function buildExportBouquet(job, newSpeciesIds = [], options = {}) {
  assertMaterialExport(job, newSpeciesIds);
  const catalog = Array.isArray(options.catalog) ? options.catalog : CATALOG_SPECIES;
  const bouquet = job.bouquet || {};
  const material = resolveMaterialType(job);
  const normalized = { ...job, bouquet: { ...bouquet, stems: (bouquet.stems || []).map(stem => ({
    ...stem, name: stripQuantitySuffix(stem.name),
  })) } };
  const assessment = computePetSafety(job.ingredients, PET_SAFETY_DB, job.newSpecies, material);
  const errors = petIssues(normalized, PET_SAFETY_DB, catalog, assessment);
  if (material !== 'artificial' && !assessment.records.length) errors.push('缺少花材明细');
  if (errors.length) throw exporterError('拒绝导出：' + errors.join('；'));
  const newIdSet = new Set(newSpeciesIds);
  const stems = (Array.isArray(bouquet.stems) ? bouquet.stems : [])
    .filter((stem) => stem && stem.role !== 'wrapping')
    .map((stem) => {
    const item = {
      id: stem.id,
      stepIndex: stem.stepIndex,
      role: stem.role,
      roleLabel: stem.roleLabel,
      isMain: Boolean(stem.isMain),
      name: stripQuantitySuffix(stem.name),
      latin: stem.latin,
      imageKey: stem.imageKey,
      orb: Array.isArray(stem.orb) ? stem.orb.map((c) => String(c).toUpperCase()) : stem.orb,
      season: stem.season,
      vaseLife: stem.vaseLife,
      scent: stem.scent,
      meaning: stem.meaning,
      altText: stem.altText,
      alternatives: (stem.alternatives || []).map((alt) => ({ name: alt?.name, hex: alt?.hex })),
      careSteps: cloneJson(stem.careSteps || []),
      relatedBouquetIds: cloneJson(stem.relatedBouquetIds || []),
    };
    if (stem.speciesId) item.speciesId = stem.speciesId;
    if (stem.careDifficulty !== undefined) item.careDifficulty = stem.careDifficulty;
    if (typeof stem.petSafe === 'boolean') item.petSafe = stem.petSafe;
    if (typeof stem.petLabel === 'string') item.petLabel = stem.petLabel;
    if (stem.speciesId && newIdSet.has(stem.speciesId)) {
      item.imageKey = `images/species/${safeBouquetId(stem.speciesId)}.jpg`;
    } else {
      const catalogSpecies = stem.speciesId
        ? (catalog === CATALOG_SPECIES
            ? getCatalogSpeciesById(stem.speciesId)
            : catalog.find((sp) => sp && sp.id === stem.speciesId) || getCatalogSpeciesById(stem.speciesId))
        : null;
      if (catalogSpecies?.imageKey && isSafeRelativeMediaKey(catalogSpecies.imageKey)) item.imageKey = catalogSpecies.imageKey;
      else if (isSafeRelativeMediaKey(stem.imageKey)) item.imageKey = stem.imageKey;
      else throw exporterError(`花材条目「${stem.name || stem.id}」imageKey 不安全`);
    }
    assertSafeMediaKey(item.imageKey, `stems[${stem.id}].imageKey`);
    return item;
  });

  const exported = {
    id: safeBouquetId(bouquet.id || job.id),
    shortName: bouquet.shortName,
    name: bouquet.name,
    stemsSummary: bouquet.stemsSummary,
    coverImageKey: 'images/cover.jpg',
    form: normalizeBouquetForm(bouquet.form, bouquet.wrappingStyle),
    speciesIds: cloneJson(bouquet.speciesIds),
    subFilters: cloneJson(bouquet.subFilters),
    orb: Array.isArray(bouquet.orb) ? bouquet.orb.map((c) => String(c).toUpperCase()) : bouquet.orb,
    toneLabel: bouquet.toneLabel,
    badgeText: bouquet.badgeText,
    badgeTone: bouquet.badgeTone,
    sizeSpec: bouquet.sizeSpec,
    vaseLife: bouquet.vaseLife,
    dailyLight: bouquet.dailyLight === true,
    petSafe: bouquet.petSafe,
    // 旧任务可能保留带数量的摘要。植物配方从实际导出分卡重新派生。
    recipeSummary: resolveMaterialType(job) === 'artificial' ? {
      main: bouquet.recipeSummary?.main || '',
      secondary: bouquet.recipeSummary?.secondary || '',
      foliage: bouquet.recipeSummary?.foliage || '',
    } : deriveRecipeSummary(stems),
    defaultGreeting: bouquet.defaultGreeting,
    aiReason: bouquet.aiReason,
    stems,
  };
  if (typeof bouquet.clusterKey === 'string' && bouquet.clusterKey.trim()) exported.clusterKey = deriveJobCluster(job).clusterKey;
  for (const key of Object.keys(CURATION_ENUMS)) {
    const value = bouquet[key];
    if (value == null || value === '' || (key === 'plushiePlacement' && value === 'detached')) continue;
    exported[key] = value;
  }
  if (!exported.materialType && (job.materialType || job.sourceMeta?.materialType)) {
    exported.materialType = resolveMaterialType(job);
  }
  // 二次自检：导出前必须仍符合 BouquetItem Schema
  assertContent(exported, 'job');
  const validation = validateBouquet(exported);
  if (!validation.valid) {
    throw exporterError(`导出花束 Schema 校验失败：${validation.errors.join('；')}`, 400);
  }
  return exported;
}

function createProvenance(job, context) {
  const { version, bouquetId, approvedAt, approvedBy, newSpecies, config } = context;
  const prov = job.provenance || {};
  const sourceFiles = Array.isArray(job.sourceFiles) ? job.sourceFiles : [];
  const referenceFiles = sourceFiles.map((item) => ({
    name: item.name || item.originalName || path.basename(String(item.path || '')),
    role: item.role || 'reference',
    bytes: item.bytes ?? null,
    sha256: item.sha256 || null,
  }));
  let sanitizedSourceMeta = null;
  if (job.sourceMeta && typeof job.sourceMeta === 'object') {
    sanitizedSourceMeta = cloneJson(job.sourceMeta);
    delete sanitizedSourceMeta.authorCaption;
  }
  const payload = {
    schemaVersion: 1,
    bouquetId,
    exportVersion: version,
    exportedAt: approvedAt,
    approvedBy,
    userPrompt: typeof job.userPrompt === 'string' ? job.userPrompt : '',
    sourceMeta: sanitizedSourceMeta,
    sourceNote: job.sourceNote || '',
    copyrightNote: job.copyrightNote || '',
    modelProviders: {
      vision: {
        provider: prov.vision?.provider || prov.visionProvider || 'demo',
        model: prov.vision?.model || prov.visionModel || 'flora-vision-demo',
      },
      image: {
        provider: prov.image?.provider || prov.imageProvider || 'demo',
        model: prov.image?.model || prov.imageModel || 'flora-image-demo',
      },
      mode: prov.mode || 'demo',
    },
    referenceFiles,
    generatedNewSpecies: newSpecies.map((sp) => ({ id: sp.id, name: sp.name, latin: sp.latin })),
    secretPolicy: 'API keys are never written to logs, API responses or export packages.',
    secretsIncluded: false,
  };
  assertNoPrivateAuthorCaption(payload, 'provenance.json');
  // 防御式脱敏：即使来源备注意外包含当前进程密钥，也在导出前清除
  const secrets = [config?.visionApiKey, config?.imageApiKey].filter(
    (secret) => typeof secret === 'string' && secret.length > 0,
  );
  if (secrets.length > 0) {
    const json = JSON.stringify(payload);
    let redacted = json;
    for (const secret of secrets) redacted = redacted.split(secret).join('[REDACTED]');
    return JSON.parse(redacted);
  }
  return payload;
}

function listFilesRecursive(dir, base = dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFilesRecursive(full, base));
    else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      result.push({ rel, full });
    }
  }
  result.sort((a, b) => a.rel.localeCompare(b.rel));
  return result;
}

export function getNextExportVersion(distDir, bouquetId) {
  const safeId = safeBouquetId(bouquetId);
  const distRoot = path.resolve(distDir);
  const bouquetDist = path.join(distRoot, safeId);
  if (!fs.existsSync(bouquetDist)) return 1;
  const distReal = fs.realpathSync(distRoot);
  const bouquetReal = fs.realpathSync(bouquetDist);
  if (!(bouquetReal === distReal || bouquetReal.startsWith(distReal + path.sep))) {
    throw exporterError('导出目录越界（符号链接逃逸已拒绝）', 400);
  }
  let max = 0;
  for (const name of fs.readdirSync(bouquetReal)) {
    const match = /^v(\d+)$/.exec(name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

/**
 * 签核导出 Flora 标准资产包（自动递增版本号）
 * options: { distDir, jobDir, approver|approvedBy, note|approvalNote, approvedAt, config, qaReport? }
 */
export function exportBouquet(job, options = {}) {
  if (!options.transaction) {
    return withFileTransaction((transaction) => exportBouquet(job, { ...options, transaction }));
  }
  if (!job || typeof job !== 'object') throw exporterError('缺少可导出的任务对象', 400);
  if (resolvePlushiePlacement(job) === 'detached') {
    throw exporterError('检测到独立外置玩偶，须去玩偶重拍只保留花束后再终审');
  }
  const qaReport = options.qaReport || job.qa;
  assertQaApprovable(qaReport);
  if (!options.distDir) throw exporterError('缺少 distDir 导出目录', 400);
  if (!options.jobDir) throw exporterError('缺少 jobDir 任务工作目录', 400);
  const jobDir = path.resolve(options.jobDir);
  const distRoot = path.resolve(options.distDir);
  fs.mkdirSync(distRoot, { recursive: true });
  const distRootReal = fs.realpathSync(distRoot);
  const bouquetId = safeBouquetId(job.bouquet?.id || job.id);
  const version = getNextExportVersion(distRootReal, bouquetId);
  const bouquetDistDir = path.join(distRootReal, bouquetId);
  if (!bouquetDistDir.startsWith(distRootReal + path.sep)) throw exporterError('导出目录越界', 400);
  options.transaction.ensureDirectory(bouquetDistDir);
  const bouquetDistReal = fs.realpathSync(bouquetDistDir);
  if (!(bouquetDistReal === distRootReal || bouquetDistReal.startsWith(distRootReal + path.sep))) {
    throw exporterError('导出目录越界（符号链接逃逸已拒绝）', 400);
  }
  const finalDir = path.join(bouquetDistReal, `v${version}`);
  const stagingDir = path.join(
    bouquetDistReal,
    `.v${version}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  if (!finalDir.startsWith(bouquetDistReal + path.sep)) throw exporterError('导出目录越界', 400);
  const approvedBy =
    String(options.approver || options.approvedBy || job.approver || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const approvalNote = String(options.note || options.approvalNote || '').trim();
  const approvedAt = options.approvedAt || new Date().toISOString();
  const config = options.config || {};
  const media = job.media || {};
  const newSpeciesList = Array.isArray(job.newSpecies) ? job.newSpecies : [];
  const newSpeciesIds = newSpeciesList.map((sp) => safeBouquetId(sp.id));
  assertMaterialExport(job, newSpeciesIds);

  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const imagesDir = path.join(stagingDir, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });

    // 主图与缩略图（已移除爆炸拆解图）
    if (job.origin === 'flora-base') {
      exportBaseCoverAndThumb(job, jobDir, imagesDir);
    } else {
      const coverSrc = resolveJobFile(
        jobDir,
        media.cover || job.bouquet?.coverImageKey || 'media/cover/cover.jpg',
        '成品主图',
      );
      copyFileChecked(coverSrc, path.join(imagesDir, 'cover.jpg'), '成品主图');
      const thumbSrc = resolveJobFile(jobDir, media.coverThumb || 'media/cover/cover-600.jpg', '主图缩略图');
      copyFileChecked(thumbSrc, path.join(imagesDir, 'cover-600.jpg'), '主图缩略图');
    }

    if (!currentPetRevision(job, qaReport)) throw exporterError('养宠库或花束配方已变更，请重新预审');
    // 新单花标本图
    const exportedNewSpecies = buildExportNewSpecies(newSpeciesList);
    for (let i = 0; i < newSpeciesList.length; i += 1) {
      const sp = newSpeciesList[i];
      const id = newSpeciesIds[i];
      const rel = media.species?.[id] || sp.imageKey;
      const src = resolveJobFile(jobDir, rel, `新花材「${sp.name || id}」标本图`);
      copyFileChecked(src, path.join(imagesDir, 'species', `${id}.jpg`), `新花材「${sp.name || id}」标本图`);
      const validation = validateFlowerSpecies(exportedNewSpecies[i], { requireImageKey: true });
      if (!validation.valid) {
        throw exporterError(`新花材「${sp.name || id}」Schema 校验失败：${validation.errors.join('；')}`, 400);
      }
    }

    // bouquet.json
    const exportedBouquet = scrubConfigSecrets(
      buildExportBouquet(job, newSpeciesIds, { catalog: options.catalog }),
      config,
    );
    fs.writeFileSync(
      path.join(stagingDir, 'bouquet.json'),
      JSON.stringify(exportedBouquet, null, 2) + '\n',
      'utf8',
    );
    // new-species.json
    fs.writeFileSync(
      path.join(stagingDir, 'new-species.json'),
      JSON.stringify(scrubConfigSecrets(exportedNewSpecies, config), null, 2) + '\n',
      'utf8',
    );
    // provenance.json
    const provenance = createProvenance(job, {
      version,
      bouquetId,
      approvedAt,
      approvedBy,
      newSpecies: exportedNewSpecies,
      config,
    });
    fs.writeFileSync(
      path.join(stagingDir, 'provenance.json'),
      JSON.stringify(provenance, null, 2) + '\n',
      'utf8',
    );

    // 全部已导出文件 SHA-256（qa-report.json 自身排除，避免自引用哈希）
    const fileEntries = listFilesRecursive(stagingDir).map(({ rel, full }) => ({
      path: rel,
      bytes: fs.statSync(full).size,
      sha256: sha256File(full),
    }));
    const fileHashes = Object.fromEntries(fileEntries.map((entry) => [entry.path, entry.sha256]));

    const qaExport = scrubConfigSecrets({
      ...qaReport,
      summary: { ...(qaReport.summary || {}) },
      approvedBy,
      approvedAt,
      approvalNote,
      approval: {
        approvedBy,
        approvedAt,
        note: approvalNote,
      },
      export: {
        bouquetId,
        version,
        packageDir: `${bouquetId}/v${version}`,
        exportedAt: approvedAt,
        fileCount: fileEntries.length + 1,
      },
      files: fileEntries,
      fileHashes,
      hashAlgorithm: 'SHA-256',
      hashNote: '所有导出文件 SHA-256；qa-report.json 自身不写入自引用哈希',
    }, config);
    fs.writeFileSync(
      path.join(stagingDir, 'qa-report.json'),
      JSON.stringify(qaExport, null, 2) + '\n',
      'utf8',
    );

    if (fs.existsSync(finalDir)) {
      throw exporterError(`导出目标版本目录已存在：v${version}`, 409);
    }
    const exportedFiles = listFilesRecursive(stagingDir).map(({ rel, full }) => ({
      path: rel,
      bytes: fs.statSync(full).size,
      sha256: sha256File(full),
    }));
    options.transaction.install(stagingDir, finalDir);
    return {
      ok: true,
      bouquetId,
      version,
      packageDir: `${bouquetId}/v${version}`,
      dir: finalDir,
      files: exportedFiles,
      fileHashes,
      approvedBy,
      approvedAt,
      approvalNote,
      qaSummary: qaExport.summary,
    };
  } catch (error) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // 忽略清理失败
    }
    if (error && typeof error.statusCode === 'number') throw error;
    const wrapped = exporterError(`导出失败：${error.message}`, 500);
    throw wrapped;
  }
}

export const exportPackage = exportBouquet;
export const approveAndExport = exportBouquet;

const SAFE_SPECIES_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;

function safeSpeciesId(value) {
  const id = String(value || '');
  if (!SAFE_SPECIES_ID_REGEX.test(id)) throw exporterError('花材 ID 不合法，无法导出');
  return id;
}

function resolveSpeciesFile(speciesDir, relativePath, label) {
  if (!isSafeRelativeMediaKey(relativePath)) {
    throw exporterError(`${label} 路径不安全或缺失：${relativePath || '(空)'}`, 400);
  }
  const base = path.resolve(speciesDir);
  let baseReal;
  try {
    baseReal = fs.realpathSync(base);
  } catch {
    throw exporterError(`${label} 花材目录不存在`, 400);
  }
  const resolved = path.resolve(baseReal, ...relativePath.split('/'));
  if (!resolved.startsWith(baseReal + path.sep)) {
    throw exporterError(`${label} 路径越出花材目录`, 400);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw exporterError(`${label} 文件不存在：${relativePath}`, 400);
  }
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw exporterError(`${label} 文件无法解析：${relativePath}`, 400);
  }
  if (!(real === baseReal || real.startsWith(baseReal + path.sep))) {
    throw exporterError(`${label} 路径越出花材目录（符号链接逃逸已拒绝）`, 400);
  }
  return real;
}

export function getNextSpeciesExportVersion(distDir, speciesId) {
  const safeId = safeSpeciesId(speciesId);
  const distRoot = path.resolve(distDir);
  const speciesDist = path.join(distRoot, 'species', safeId);
  if (!fs.existsSync(speciesDist)) return 1;
  const distReal = fs.realpathSync(distRoot);
  const speciesReal = fs.realpathSync(speciesDist);
  if (!(speciesReal === distReal || speciesReal.startsWith(distReal + path.sep))) {
    throw exporterError('花材导出目录越界（符号链接逃逸已拒绝）', 400);
  }
  let max = 0;
  for (const name of fs.readdirSync(speciesReal)) {
    const match = /^v(\d+)$/.exec(name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

export function buildExportSpeciesRecord(species) {
  const id = safeSpeciesId(species?.id);
  assertSpeciesPet(species);
  const exported = {
    id,
    category: species.category,
    name: species.name,
    latin: species.latin,
    vibe: species.vibe,
    imageKey: 'images/specimen.jpg',
    orb: Array.isArray(species.orb) ? species.orb.map((c) => String(c).toUpperCase()) : species.orb,
    season: species.season,
    peakMonths: cloneJson(species.peakMonths),
    vaseLife: species.vaseLife,
    careDifficulty: species.careDifficulty,
    scent: species.scent,
    petSafe: species.petSafe,
    petLabel: species.petLabel,
    tags: cloneJson(species.tags),
    meaning: species.meaning,
    meaningShort: species.meaningShort,
    story: species.story,
    giftFor: cloneJson(species.giftFor),
    careSteps: cloneJson(species.careSteps),
    buyingTips: cloneJson(species.buyingTips),
    rescueTips: cloneJson(species.rescueTips),
    vaseStyling: species.vaseStyling,
    alternatives: cloneJson(species.alternatives),
    relatedBouquetIds: cloneJson(species.relatedBouquetIds),
    userPrompt: typeof species.userPrompt === 'string' ? species.userPrompt : '',
  };
  if (typeof species.zodiac === 'string' && species.zodiac.trim()) {
    exported.zodiac = species.zodiac.trim();
  }
  if (typeof species.birthMonth === 'string' && species.birthMonth.trim()) {
    exported.birthMonth = species.birthMonth.trim();
  }
  if (typeof species.longLasting === 'boolean') exported.longLasting = species.longLasting;
  if (typeof species.shortMeta === 'string' && species.shortMeta.trim()) {
    exported.shortMeta = species.shortMeta.trim();
  }
  assertContent(exported, 'species');
  const validation = validateFlowerSpecies(exported, { requireImageKey: true });
  if (!validation.valid) {
    throw exporterError(`单花 Schema 校验失败：${validation.errors.join('；')}`, 400);
  }
  return exported;
}

function createSpeciesProvenance(species, context) {
  const { version, speciesId, approvedAt, approvedBy, config } = context;
  const prov = species.provenance || {};
  const referenceImages = (Array.isArray(species.referenceImages) ? species.referenceImages : []).map(
    (item) => ({
      name: item.name || '',
      role: 'reference',
      mimeType: item.mimeType || '',
      bytes: item.bytes ?? null,
      sha256: item.sha256 || null,
    }),
  );
  const payload = {
    schemaVersion: 1,
    speciesId,
    exportVersion: version,
    exportedAt: approvedAt,
    approvedBy,
    origin: species.origin === 'flora-base' ? 'flora-base' : 'workbench',
    userPrompt: typeof species.userPrompt === 'string' ? species.userPrompt : '',
    modelProviders: {
      vision: {
        provider: prov.vision?.provider || 'demo',
        model: prov.vision?.model || 'flora-vision-demo',
      },
      image: {
        provider: prov.image?.provider || 'demo',
        model: prov.image?.model || 'flora-image-demo',
      },
      mode: prov.mode || 'demo',
    },
    referenceImages,
    secretPolicy: 'API keys are never written to logs, API responses or export packages.',
    secretsIncluded: false,
  };
  const secrets = [config?.visionApiKey, config?.imageApiKey].filter(
    (secret) => typeof secret === 'string' && secret.length > 0,
  );
  if (secrets.length > 0) {
    const json = JSON.stringify(payload);
    let redacted = json;
    for (const secret of secrets) redacted = redacted.split(secret).join('[REDACTED]');
    return JSON.parse(redacted);
  }
  return payload;
}

/**
 * 导出版本化单花标准资产包 dist-packages/species/<id>/v<N>/
 */
export function exportSpeciesPackage(species, options = {}) {
  if (!options.transaction) {
    return withFileTransaction((transaction) => exportSpeciesPackage(species, { ...options, transaction }));
  }
  if (!species || typeof species !== 'object') throw exporterError('缺少可导出的单花对象', 400);
  const qaReport = options.qaReport || species.qaReport;
  assertQaApprovable(qaReport, { species: true });
  if (!currentPetRevision(species, qaReport)) throw exporterError('养宠库或单花信息已变更，请重新预审');
  if (!options.distDir) throw exporterError('缺少 distDir 导出目录', 400);
  if (!options.speciesDir) throw exporterError('缺少 speciesDir 花材工作目录', 400);
  const speciesDir = path.resolve(options.speciesDir);
  const distRoot = path.resolve(options.distDir);
  fs.mkdirSync(distRoot, { recursive: true });
  const distRootReal = fs.realpathSync(distRoot);
  const speciesId = safeSpeciesId(species.id);
  const speciesBaseDir = path.join(distRootReal, 'species');
  if (!speciesBaseDir.startsWith(distRootReal + path.sep)) throw exporterError('导出目录越界', 400);
  options.transaction.ensureDirectory(speciesBaseDir);
  const speciesBaseReal = fs.realpathSync(speciesBaseDir);
  if (!(speciesBaseReal === distRootReal || speciesBaseReal.startsWith(distRootReal + path.sep))) {
    throw exporterError('导出目录越界（符号链接逃逸已拒绝）', 400);
  }
  const speciesDistDir = path.join(speciesBaseReal, speciesId);
  if (!speciesDistDir.startsWith(speciesBaseReal + path.sep)) throw exporterError('导出目录越界', 400);
  options.transaction.ensureDirectory(speciesDistDir);
  const speciesDistReal = fs.realpathSync(speciesDistDir);
  if (!(speciesDistReal === distRootReal || speciesDistReal.startsWith(distRootReal + path.sep))) {
    throw exporterError('导出目录越界（符号链接逃逸已拒绝）', 400);
  }
  const version = getNextSpeciesExportVersion(distRootReal, speciesId);
  const finalDir = path.join(speciesDistReal, `v${version}`);
  const stagingDir = path.join(
    speciesDistReal,
    `.v${version}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  if (!finalDir.startsWith(speciesDistReal + path.sep)) throw exporterError('导出目录越界', 400);
  const approvedBy =
    String(options.approver || options.approvedBy || species.approver || 'Flora Studio 审校员').trim() ||
    'Flora Studio 审校员';
  const approvalNote = String(options.note || options.approvalNote || '').trim();
  const approvedAt = options.approvedAt || new Date().toISOString();
  const config = options.config || {};

  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const imagesDir = path.join(stagingDir, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    const specimenRel = species.media?.specimen || species.imageKey || 'images/specimen.jpg';
    const specimenSrc = resolveSpeciesFile(speciesDir, specimenRel, '单花标本图');
    copyFileChecked(specimenSrc, path.join(imagesDir, 'specimen.jpg'), '单花标本图');

    const exportedSpecies = scrubConfigSecrets(buildExportSpeciesRecord(species), config);
    fs.writeFileSync(
      path.join(stagingDir, 'species.json'),
      JSON.stringify(exportedSpecies, null, 2) + '\n',
      'utf8',
    );
    const provenance = createSpeciesProvenance(species, {
      version,
      speciesId,
      approvedAt,
      approvedBy,
      config,
    });
    fs.writeFileSync(
      path.join(stagingDir, 'provenance.json'),
      JSON.stringify(provenance, null, 2) + '\n',
      'utf8',
    );

    const fileEntries = listFilesRecursive(stagingDir).map(({ rel, full }) => ({
      path: rel,
      bytes: fs.statSync(full).size,
      sha256: sha256File(full),
    }));
    const fileHashes = Object.fromEntries(fileEntries.map((entry) => [entry.path, entry.sha256]));
    const qaExport = scrubConfigSecrets(
      {
        ...qaReport,
        summary: { ...(qaReport.summary || {}) },
        approvedBy,
        approvedAt,
        approvalNote,
        approval: { approvedBy, approvedAt, note: approvalNote },
        export: {
          speciesId,
          version,
          packageDir: `species/${speciesId}/v${version}`,
          exportedAt: approvedAt,
          fileCount: fileEntries.length + 1,
        },
        files: fileEntries,
        fileHashes,
        hashAlgorithm: 'SHA-256',
        hashNote: '所有导出文件 SHA-256；qa-report.json 自身不写入自引用哈希',
      },
      config,
    );
    fs.writeFileSync(
      path.join(stagingDir, 'qa-report.json'),
      JSON.stringify(qaExport, null, 2) + '\n',
      'utf8',
    );
    if (fs.existsSync(finalDir)) {
      throw exporterError(`导出目标版本目录已存在：v${version}`, 409);
    }
    const exportedFiles = listFilesRecursive(stagingDir).map(({ rel, full }) => ({
      path: rel,
      bytes: fs.statSync(full).size,
      sha256: sha256File(full),
    }));
    options.transaction.install(stagingDir, finalDir);
    return {
      ok: true,
      speciesId,
      version,
      packageDir: `species/${speciesId}/v${version}`,
      dir: finalDir,
      files: exportedFiles,
      fileHashes,
      approvedBy,
      approvedAt,
      approvalNote,
      qaSummary: qaExport.summary,
    };
  } catch (error) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // 忽略清理失败
    }
    if (error && typeof error.statusCode === 'number') throw error;
    throw exporterError(`单花导出失败：${error.message}`, 500);
  }
}
