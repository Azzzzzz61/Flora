import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  STEM_ROLES,
  curationFields,
  deriveJobCluster,
  deriveRecipeSummary,
  deriveSpeciesIds,
  deriveStemsSummary,
  hasPlantReferences,
  isSafeRelativeMediaKey,
  resolveMaterialType,
  resolvePlushiePlacement,
  validateBouquet,
  validateFlowerSpecies,
} from '../shared/schema.mjs';
import { ASSETS_MOCK_DIR, CATALOG_SPECIES, getFloraBouquetById, resolveMockAsset } from './catalog.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_TOOLS = path.resolve(THIS_DIR, 'media-tools.py');
const PET_DB_PATH = path.resolve(THIS_DIR, '..', 'shared', 'pet-safety-db.json');

export function loadPetSafetyDb() {
  return JSON.parse(fs.readFileSync(PET_DB_PATH, 'utf8'));
}

export const PET_SAFETY_DB = loadPetSafetyDb();

function petDbList(db) {
  if (Array.isArray(db)) return db;
  if (Array.isArray(db?.species)) return db.species;
  return [];
}

function normalizeLatinKey(value) {
  if (typeof value !== 'string') return '';
  return value
    .split('·')[0]
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function recordLatinKeys(record) {
  const keys = [];
  if (record && typeof record.latin === 'string') {
    const k = normalizeLatinKey(record.latin);
    if (k) keys.push(k);
  }
  if (record && Array.isArray(record.latinAliases)) {
    for (const alias of record.latinAliases) {
      const k = normalizeLatinKey(alias);
      if (k && !keys.includes(k)) keys.push(k);
    }
  }
  return keys;
}

function safetyTupleEqual(a, b) {
  const validA =
    a && typeof a.catSafe === 'boolean' && typeof a.dogSafe === 'boolean' && typeof a.petSafe === 'boolean';
  const validB =
    b && typeof b.catSafe === 'boolean' && typeof b.dogSafe === 'boolean' && typeof b.petSafe === 'boolean';
  if (!validA || !validB) return false;
  return a.catSafe === b.catSafe && a.dogSafe === b.dogSafe && a.petSafe === b.petSafe;
}

function recordIsSafe(record) {
  return Boolean(
    record && record.catSafe === true && record.dogSafe === true && record.petSafe === true,
  );
}

/**
 * 精确对齐 speciesId / name / latin 三个字段：
 * - 只接受精确物种 ID、登记中文别名或完整学名（去除 · 后缀后全等，含显式 latinAliases）；
 * - 允许同一植物种下的不同花色栽培款共享标准种名（如 Hydrangea macrophylla），前提是 speciesId / name
 *   命中的精确记录就在该学名的同种集合内且安全属性一致；
 * - 任一字段指向不同物种记录、安全结论存在分歧、或传入了非空/畸形/非字符串未登记学名即判定冲突，绝不回退到属名前缀模糊匹配。
 */
export function reconcilePetRecord(speciesId, name, latin, db = PET_SAFETY_DB) {
  const list = petDbList(db);
  const id = typeof speciesId === 'string' ? speciesId.trim() : '';
  const nm = typeof name === 'string' ? name.trim() : '';
  const latinIsNonString = latin !== undefined && latin !== null && typeof latin !== 'string';
  const lt = typeof latin === 'string' ? latin.trim() : '';
  const hasProvidedLatin = latinIsNonString || lt.length > 0;

  const idRecord = id ? list.find((item) => item && item.id === id) || null : null;
  const nameRecord = nm
    ? list.find(
        (item) =>
          item &&
          Array.isArray(item.names) &&
          item.names.some((alias) => typeof alias === 'string' && alias === nm),
      ) || null
    : null;
  const latinKey = !latinIsNonString && lt ? normalizeLatinKey(lt) : '';
  const latinRecords = latinKey
    ? list.filter((item) => item && recordLatinKeys(item).includes(latinKey))
    : [];

  const exactRecords = [];
  if (idRecord) exactRecords.push(idRecord);
  if (nameRecord && !exactRecords.includes(nameRecord)) exactRecords.push(nameRecord);

  let latinResolvedRecord = null;
  let latinSafetyConflict = false;
  let unverifiedLatinConflict = false;
  if (latinRecords.length > 0) {
    // 红线：同规范学名集合内必须先验证全组安全三元组完全一致，绝不允许同种记录存在安全分歧
    const first = latinRecords[0];
    const groupSafetyConsistent = latinRecords.every((rec) => safetyTupleEqual(rec, first));
    if (!groupSafetyConsistent) {
      latinSafetyConflict = true;
    } else if (exactRecords.length === 1 && latinRecords.includes(exactRecords[0])) {
      latinResolvedRecord = exactRecords[0];
    } else if (exactRecords.length === 0) {
      latinResolvedRecord = first;
    } else {
      // speciesId/name 精确命中与 latin 命中的集合不相交 → 保留首个 latin 记录以触发冲突明细
      latinResolvedRecord = first;
    }
  } else if (hasProvidedLatin && (exactRecords.length > 0 || latinIsNonString)) {
    // 红线 P0/P1：显式传入了非空、前导点号畸形（如 "· Lilium longiflorum"）或非字符串学名且未收录于 ASPCA 毒理库，
    // 绝不允许仅凭 speciesId / name 放行，必须拦截阻断！
    unverifiedLatinConflict = true;
  }

  const latinDisplayValue = latinIsNonString ? JSON.stringify(latin) : lt;
  const fieldMatches = [];
  if (id) fieldMatches.push({ field: 'speciesId', value: id, record: idRecord });
  if (nm) fieldMatches.push({ field: 'name', value: nm, record: nameRecord });
  if (hasProvidedLatin) fieldMatches.push({ field: 'latin', value: latinDisplayValue, record: latinResolvedRecord });

  const records = [];
  for (const match of fieldMatches) {
    if (match.record && !records.includes(match.record)) records.push(match.record);
  }
  if (latinSafetyConflict) {
    for (const rec of latinRecords) {
      if (!records.includes(rec)) records.push(rec);
    }
  }

  const conflict = records.length > 1 || latinSafetyConflict || unverifiedLatinConflict;
  const matchedFields = fieldMatches
    .filter((match) => match.record)
    .map((match) => ({ field: match.field, value: match.value, recordId: match.record.id }));
  if (latinSafetyConflict && hasProvidedLatin) {
    for (const rec of latinRecords) {
      matchedFields.push({ field: 'latin', value: latinDisplayValue, recordId: rec.id });
    }
  }
  if (unverifiedLatinConflict && hasProvidedLatin) {
    matchedFields.push({ field: 'latin', value: latinDisplayValue, recordId: 'UNKNOWN_UNVERIFIED_LATIN' });
  }

  return {
    record: conflict ? null : records[0] || null,
    records,
    conflict,
    unverifiedLatin: unverifiedLatinConflict,
    matchedFields,
    unmatchedFields: fieldMatches
      .filter((match) => match.value && !match.record && !(match.field === 'latin' && latinSafetyConflict))
      .map((match) => ({ field: match.field, value: match.value })),
  };
}

export function findPetRecord(speciesId, name, latin, db = PET_SAFETY_DB) {
  const result = reconcilePetRecord(speciesId, name, latin, db);
  return result.conflict ? null : result.record;
}

/**
 * 逐一核对非包装植物在 ASPCA 毒理库中的记录，并给出系统建议 computedPetSafe。
 * 所有非包装植物均有记录且 catSafe && dogSafe 时 computedPetSafe 才为 true。
 */
export function computePetSafety(ingredients = [], db = PET_SAFETY_DB, newSpecies = []) {
  const list = Array.isArray(ingredients) ? ingredients : [];
  const speciesList = Array.isArray(newSpecies) ? newSpecies : [];
  const records = [];
  const riskySpecies = [];
  const unknownSpecies = [];
  const conflicts = [];
  for (const ingredient of list) {
    if (!ingredient || ingredient.role === 'wrapping') continue;
    const speciesId = ingredient.speciesId || '';
    const newSpeciesEntry = speciesList.find(
      (sp) => sp && (sp.id === speciesId || (ingredient.name && sp.name === ingredient.name)),
    );
    const latin = ingredient.latin || newSpeciesEntry?.latin || '';
    const identity = reconcilePetRecord(speciesId, ingredient.name, latin, db);
    const record = identity.record;
    const entry = {
      speciesId: speciesId || null,
      name: ingredient.name || record?.names?.[0] || speciesId || '未知花材',
      latin: latin || record?.latin || '',
      isNewSpecies: Boolean(ingredient.isNewSpecies),
      recordFound: Boolean(record),
      conflict: identity.conflict,
      conflictFields: identity.conflict ? identity.matchedFields : [],
      catSafe: record ? Boolean(record.catSafe) : null,
      dogSafe: record ? Boolean(record.dogSafe) : null,
      petSafe: record ? Boolean(record.petSafe) : null,
      petLabel: record?.petLabel || '',
      riskNote: record?.riskNote || '',
      source: record?.source || '',
      declaredSpeciesPetSafe: newSpeciesEntry ? newSpeciesEntry.petSafe : undefined,
      declaredIngredientPetSafe: ingredient.petSafe,
    };
    records.push(entry);
    if (identity.conflict) {
      const conflictEntry = {
        ...entry,
        reason: `speciesId / name / latin 指向不同物种记录：${identity.matchedFields
          .map((item) => `${item.field}「${item.value}」→ ${item.recordId}`)
          .join('、')}`,
      };
      conflicts.push(conflictEntry);
      riskySpecies.push({ ...conflictEntry, riskLevel: 'conflict' });
    } else if (!record) {
      const unknown = {
        speciesId: speciesId || null,
        name: entry.name,
        latin: entry.latin,
        reason: 'ASPCA 毒理库中未找到精确对应记录（未知物种一律按不安全处理）',
      };
      unknownSpecies.push(unknown);
      riskySpecies.push({ ...entry, riskLevel: 'unknown' });
    } else if (!recordIsSafe(record)) {
      riskySpecies.push({ ...entry, riskLevel: 'toxic' });
    }
  }
  const computedPetSafe =
    records.length > 0 &&
    records.every(
      (item) =>
        item.recordFound &&
        item.conflict !== true &&
        item.catSafe === true &&
        item.dogSafe === true &&
        item.petSafe === true,
    );
  return { computedPetSafe, records, riskySpecies, unknownSpecies, conflicts };
}

function safeResolve(baseDir, relativePath) {
  if (!isSafeRelativeMediaKey(relativePath)) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, ...relativePath.split('/'));
  if (!resolved.startsWith(resolvedBase + path.sep)) return null;
  if (!fs.existsSync(resolved)) return resolved;
  let baseReal;
  let real;
  try {
    baseReal = fs.realpathSync(resolvedBase);
    real = fs.realpathSync(resolved);
  } catch {
    return null;
  }
  return real === baseReal || real.startsWith(baseReal + path.sep) ? real : null;
}

function runAuditBatch(items) {
  if (items.length === 0) return { ok: true, results: [] };
  const proc = spawnSync('python3', [MEDIA_TOOLS, 'audit-batch', '--spec-json', '-'], {
    encoding: 'utf8',
    input: JSON.stringify({ items }),
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    return {
      ok: false,
      error: (proc.stderr || proc.stdout || 'audit-batch 执行失败').trim().slice(-500),
      results: [],
    };
  }
  try {
    const parsed = JSON.parse(proc.stdout);
    return { ok: true, results: parsed.results || [] };
  } catch {
    return { ok: false, error: 'audit-batch 输出无法解析', results: [] };
  }
}

function resultSummary(result) {
  if (!result) return '缺少体检结果';
  if (!result.readable) return result.error || '文件缺失或不可读';
  return (result.issues || []).join('；') || '规格达标';
}

function realpathWithinRoot(rootDir, targetPath) {
  if (typeof targetPath !== 'string' || !targetPath) return null;
  let rootReal;
  let real;
  try {
    rootReal = fs.realpathSync(path.resolve(rootDir));
    real = fs.realpathSync(path.resolve(targetPath));
  } catch {
    return null;
  }
  if (real === rootReal || real.startsWith(rootReal + path.sep)) return real;
  return null;
}

/** 只读校验 Flora 基准图鉴素材：严格 realpath 边界 + 图片格式魔数校验 */
function inspectCatalogImageAsset(key) {
  const assetKey = typeof key === 'string' ? key.trim() : '';
  if (!assetKey) return { ok: false, error: '缺少基准图路径', key: '' };
  const abs = resolveMockAsset(assetKey);
  if (!abs) return { ok: false, error: `基准图路径不安全：${assetKey}`, key: assetKey };
  if (!fs.existsSync(abs)) return { ok: false, error: `基准图不存在：${assetKey}`, key: assetKey };
  const real = realpathWithinRoot(ASSETS_MOCK_DIR, abs);
  if (!real) {
    return {
      ok: false,
      error: `基准图越出 miniprogram/assets/mock（符号链接逃逸已拒绝）：${assetKey}`,
      key: assetKey,
    };
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    return { ok: false, error: `基准图无法读取：${assetKey}`, key: assetKey };
  }
  if (!stat.isFile()) return { ok: false, error: `基准图不是文件：${assetKey}`, key: assetKey };
  let header = Buffer.alloc(0);
  try {
    const fd = fs.openSync(real, 'r');
    try {
      header = Buffer.alloc(12);
      fs.readSync(fd, header, 0, 12, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { ok: false, error: `基准图无法读取：${assetKey}`, key: assetKey };
  }
  let format = '';
  if (header.length >= 2 && header[0] === 0xff && header[1] === 0xd8) format = 'JPEG';
  else if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47
  ) {
    format = 'PNG';
  } else if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    format = 'WebP';
  } else if (header.length >= 3 && header.subarray(0, 3).toString('ascii') === 'GIF') {
    format = 'GIF';
  }
  if (!format) {
    return { ok: false, error: `基准图不是受支持的图片格式（JPEG / PNG / WebP / GIF）：${assetKey}`, key: assetKey };
  }
  let sha256 = '';
  try {
    sha256 = crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex');
  } catch {
    sha256 = '';
  }
  return {
    ok: true,
    key: assetKey,
    path: real,
    format,
    bytes: stat.size,
    sha256,
  };
}

function collectMediaChecks(job, options, checks) {
  const rawJobDir = options.jobDir || job?.jobDir || job?._jobDir || '';
  const jobDir = rawJobDir ? path.resolve(rawJobDir) : '';
  const media = job.media || {};
  const newSpecies = Array.isArray(job.newSpecies) ? job.newSpecies : [];
  const isFloraBase = job?.origin === 'flora-base';
  const catalogAssets =
    job?.catalogAssets && typeof job.catalogAssets === 'object' && !Array.isArray(job.catalogAssets)
      ? job.catalogAssets
      : {};
  const auditItems = [];
  const preIssues = {};
  const addPreIssue = (key, message) => {
    if (!preIssues[key]) preIssues[key] = [];
    preIssues[key].push(message);
  };
  const addFileAudit = (id, relPath, kind, expectedWidth, expectedHeight, key) => {
    if (!isSafeRelativeMediaKey(relPath)) {
      addPreIssue(key, `媒体路径不安全或缺失：${relPath || '(空)'}`);
      return;
    }
    if (!jobDir) {
      addPreIssue(key, '未提供任务工作目录，无法体检媒体文件');
      return;
    }
    const abs = safeResolve(jobDir, relPath);
    if (!abs) {
      addPreIssue(key, `媒体路径存在路径穿越风险：${relPath}`);
      return;
    }
    auditItems.push({
      id,
      path: abs,
      kind,
      expectedWidth,
      expectedHeight,
      relPath,
    });
  };
  const jobFilePathExists = (relPath) => {
    if (!jobDir || !isSafeRelativeMediaKey(relPath)) return false;
    const abs = safeResolve(jobDir, relPath);
    if (!abs) return false;
    try {
      return fs.existsSync(abs) && fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  };

  // 1) 成品图 + 缩略图（Flora 基准花束可来自受控只读图鉴素材）
  const coverRel = media.cover || job.bouquet?.coverImageKey;
  const coverLocalExists = jobFilePathExists(coverRel);
  let coverBase = null;
  if (isFloraBase && !coverLocalExists) {
    const baseCoverKey =
      (typeof catalogAssets.cover === 'string' && catalogAssets.cover) ||
      (typeof job.bouquet?.coverImageKey === 'string' && !job.bouquet.coverImageKey.startsWith('media/')
        ? job.bouquet.coverImageKey
        : '');
    coverBase = inspectCatalogImageAsset(baseCoverKey);
  } else {
    addFileAudit('cover', coverRel, 'cover', 1200, 1200, 'cover');
    addFileAudit('coverThumb', media.coverThumb, 'cover', 600, 600, 'cover');
  }

  // 2) 新单花标本图（已记入「待补单花池」且 specimenPending=true 的新花材不阻塞主流程，仅作 warn 提醒）
  const pendingSpecimens = [];
  for (const sp of newSpecies) {
    const relPath = media.species?.[sp.id] || sp.imageKey;
    if (sp?.specimenPending === true && !jobFilePathExists(relPath)) {
      pendingSpecimens.push(sp);
      continue;
    }
    addFileAudit(`specimen:${sp.id}`, relPath, 'specimen', 960, 960, 'specimen');
  }

  const batch = runAuditBatch(auditItems);
  const resultById = new Map((batch.results || []).map((item) => [item.id, item]));
  if (!batch.ok) {
    checks.push({
      id: 'media.audit',
      category: 'media',
      group: '画质与规格',
      title: '媒体体检',
      level: 'block',
      message: `媒体体检引擎执行失败：${batch.error}`,
      issues: [batch.error],
    });
  }

  // 成品图检查
  {
    const issues = [...(preIssues.cover || [])];
    const coverResult = resultById.get('cover');
    const thumbResult = resultById.get('coverThumb');
    if (coverBase) {
      if (!coverBase.ok) issues.push(`基准封面：${coverBase.error}`);
    } else {
      if (auditItems.some((item) => item.id === 'cover') && !coverResult) issues.push('成品图缺少体检结果');
      if (coverResult && !coverResult.ok) issues.push(`成品图：${resultSummary(coverResult)}`);
      if (auditItems.some((item) => item.id === 'coverThumb') && !thumbResult) issues.push('缩略图缺少体检结果');
      if (thumbResult && !thumbResult.ok) issues.push(`缩略图：${resultSummary(thumbResult)}`);
    }
    let message;
    if (issues.length > 0) message = issues.join('；');
    else if (coverBase) {
      message = `Flora 基准封面来自受控图鉴素材 ${coverBase.key}（${coverBase.format} ${coverBase.bytes} bytes，realpath 已校验位于 miniprogram/assets/mock 之下）；重新发布导出时自动标准化为 1200×1200 影棚主图与 600×600 缩略图`;
    } else {
      message = `成品图 ${coverResult.width}×${coverResult.height} RGB，缩略图 ${thumbResult.width}×${thumbResult.height}，影棚边纯净度达标`;
    }
    checks.push({
      id: 'media.cover',
      category: 'media',
      group: '画质与规格',
      title: '成品图与缩略图规格',
      level: issues.length === 0 ? 'pass' : 'block',
      message,
      issues,
      cover: coverBase
        ? {
            source: 'catalog-files',
            key: coverBase.key,
            format: coverBase.format || null,
            bytes: coverBase.bytes ?? null,
            sha256: coverBase.sha256 || null,
            ...(coverBase.ok ? {} : { error: coverBase.error }),
          }
        : coverResult
          ? { width: coverResult.width, height: coverResult.height, mode: coverResult.mode, bytes: coverResult.bytes, sha256: coverResult.sha256, edgePurity: coverResult.edgePurity }
          : null,
      thumb: coverBase
        ? { derivedOnExport: true, width: 600, height: 600 }
        : thumbResult
          ? { width: thumbResult.width, height: thumbResult.height, mode: thumbResult.mode, bytes: thumbResult.bytes, sha256: thumbResult.sha256 }
          : null,
    });
  }

  // 新单花标本图检查
  {
    const issues = [...(preIssues.specimen || [])];
    const speciesResults = [];
    for (const sp of newSpecies) {
      if (pendingSpecimens.includes(sp)) continue;
      const result = resultById.get(`specimen:${sp.id}`);
      if (auditItems.some((item) => item.id === `specimen:${sp.id}`) && !result) {
        issues.push(`${sp.name || sp.id} 标本图缺少体检结果`);
      }
      if (result) {
        if (!result.ok) issues.push(`${sp.name || sp.id} 标本图：${resultSummary(result)}`);
        speciesResults.push({
          speciesId: sp.id,
          name: sp.name,
          width: result.width,
          height: result.height,
          mode: result.mode,
          bytes: result.bytes,
          sha256: result.sha256,
          edgePurity: result.edgePurity,
        });
      }
    }
    const level = issues.length > 0 ? 'block' : pendingSpecimens.length > 0 ? 'warn' : 'pass';
    const message =
      issues.length > 0
        ? issues.join('；')
        : pendingSpecimens.length > 0
          ? `${pendingSpecimens.length} 种新花材已记入「待补单花池」（${pendingSpecimens.map((s) => s.name || s.id).join('、')}），整店收完后集中补拍 960×960 纯白标本`
          : newSpecies.length === 0
            ? '本任务无新单花，跳过新单花标本图检查'
            : `${newSpecies.length} 张新单花标本图均为 960×960 RGB 纯白底`;
    checks.push({
      id: 'media.specimen',
      category: 'media',
      group: '画质与规格',
      title: '新单花 960×960 纯白标本图规格',
      level,
      message,
      issues,
      pendingSpecies: pendingSpecimens.map((s) => ({ id: s.id, name: s.name })),
      species: speciesResults,
    });
  }

  return { auditItems, resultById };
}

function scanComplianceTexts(job) {
  const entries = [];
  const seen = new Set();
  const skipKeys = new Set([
    'id',
    'speciesId',
    'imageKey',
    'imagePath',
    'coverImageKey',
    'orb',
    'hex',
    'sha256',
    'manifestPath',
    'path',
    'fileName',
    'miniPath',
    'miniFileName',
    'apiKey',
    'visionApiKey',
    'imageApiKey',
  ]);
  const walk = (value, pathParts, depth) => {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      const field = pathParts.join('.');
      if (seen.has(field) || value.length === 0) return;
      seen.add(field);
      entries.push({ field, text: value });
      return;
    }
    if (typeof value === 'number' || typeof value === 'boolean') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, [...pathParts, index], depth + 1));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (skipKeys.has(key)) continue;
        if (key === 'qa' || key === 'exports' || key === 'rejections' || key === 'approvals') continue;
        walk(child, [...pathParts, key], depth + 1);
      }
    }
  };
  const bouquet = job.bouquet || {};
  walk(
    {
      shortName: bouquet.shortName,
      name: bouquet.name,
      stemsSummary: bouquet.stemsSummary,
      toneLabel: bouquet.toneLabel,
      badgeText: bouquet.badgeText,
      sizeSpec: bouquet.sizeSpec,
      vaseLife: bouquet.vaseLife,
      recipeSummary: bouquet.recipeSummary,
      defaultGreeting: bouquet.defaultGreeting,
      aiReason: bouquet.aiReason,
      stems: bouquet.stems,
    },
    ['bouquet'],
    0,
  );
  walk(job.card || {}, ['card'], 0);
  walk(job.sourceNote || '', ['sourceNote'], 0);
  walk(job.copyrightNote || '', ['copyrightNote'], 0);
  walk(job.provenance?.sourceNote || '', ['provenance', 'sourceNote'], 0);
  walk(job.newSpecies || [], ['newSpecies'], 0);
  walk(
    (job.ingredients || []).map((item) => ({
      name: item?.name,
      latin: item?.latin,
      vibe: item?.vibe,
      quantity: item?.quantity,
      countText: item?.countText,
    })),
    ['ingredients'],
    0,
  );
  return entries;
}

function findSecretIssues(job, config) {
  const issues = [];
  let serialized = '';
  try {
    serialized = JSON.stringify(job);
  } catch {
    serialized = '';
  }
  for (const [label, secret] of [
    ['VISION_API_KEY', config?.visionApiKey],
    ['IMAGE_API_KEY', config?.imageApiKey],
  ]) {
    if (typeof secret === 'string' && secret.length > 0 && serialized.includes(secret)) {
      issues.push({ type: 'secret-leak', label, message: `任务数据中发现 ${label} 原文泄露` });
    }
  }
  if (/sk-[A-Za-z0-9_-]{12,}/.test(serialized)) {
    issues.push({ type: 'secret-leak', label: 'sk-pattern', message: '任务数据中发现疑似 API Key 原文' });
  }
  const keyFields = ['apiKey', 'api_key', 'visionApiKey', 'imageApiKey', 'secret', 'authorization'];
  const walk = (value, depth) => {
    if (depth > 8 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (keyFields.includes(key)) {
        issues.push({ type: 'secret-leak', label: key, message: `任务数据存在敏感字段 ${key}` });
      }
      walk(child, depth + 1);
    }
  };
  walk(job.provenance || {}, 0);
  walk(job.qa || {}, 0);
  return issues;
}

/**
 * 机器预审 Auto-QA
 * 返回 { summary: { passed, warned, blocked, canApprove }, checks: [...], computedPetSafe }
 */
export function runAutoQA(job, options = {}) {
  const catalog = Array.isArray(options.catalog) ? options.catalog : CATALOG_SPECIES;
  const db = options.petSafetyDb || PET_SAFETY_DB;
  const checks = [];
  const safeJob = job && typeof job === 'object' ? job : {};
  const artificial = resolveMaterialType(safeJob) === 'artificial';
  const bouquet = safeJob.bouquet || {};
  const ingredients = Array.isArray(safeJob.ingredients) ? safeJob.ingredients : [];
  const newSpecies = Array.isArray(safeJob.newSpecies) ? safeJob.newSpecies : [];

  // ── 1. 画质与规格 ───────────────────────────────────────────
  collectMediaChecks(safeJob, { ...options, jobDir: options.jobDir }, checks);

  // ── 2. Flora Schema 与文案规范 ──────────────────────────────
  const placement = resolvePlushiePlacement(safeJob);
  checks.push({
    id: 'plushie.placement',
    category: 'curation',
    group: '内部策展',
    title: '玩偶位置',
    level: placement === 'detached' ? 'block' : 'pass',
    message: placement === 'detached'
      ? '检测到独立外置玩偶，须去玩偶重拍只保留花束后再终审'
      : `玩偶位置：${placement || '未标记'}`,
  });
  const { clusterKey } = deriveJobCluster(safeJob);
  const { wrappingPalette, wrappingStyle } = curationFields(bouquet);
  checks.push({
    id: 'curation.cluster',
    category: 'curation',
    group: '内部策展',
    title: '相似花束',
    level: 'pass',
    clusterKey,
    message: `相似簇：${clusterKey}，包装色：${wrappingPalette || '未填'}，包装风格：${wrappingStyle || '未填'}`,
  });
  {
    const validation = validateBouquet(artificial && !bouquet.materialType
      ? { ...bouquet, materialType: 'artificial' } : bouquet);
    checks.push({
      id: 'schema.bouquet',
      category: 'schema',
      group: 'Flora Schema 与文案规范',
      title: 'Flora BouquetItem Schema 与文案规范',
      level: validation.valid ? 'pass' : 'block',
      message: validation.valid
        ? `BouquetItem 字段完整、枚举合法、shortName ${Array.from(String(bouquet.shortName || '')).length} 字、orb 三色 Hex 合法、dailyLight=${Boolean(bouquet.dailyLight)}`
        : validation.errors.join('；'),
      errors: validation.errors,
      errorsDetailed: validation.details,
    });
  }
  {
    const errors = [];
    for (const sp of newSpecies) {
      const requireImageKey = sp?.specimenPending !== true;
      const validation = validateFlowerSpecies(sp, { requireImageKey });
      if (!validation.valid) errors.push(`${sp.name || sp.id || '新花材'}：${validation.errors.join('；')}`);
    }
    checks.push({
      id: 'schema.newSpecies',
      category: 'schema',
      group: 'Flora Schema 与文案规范',
      title: '新花材 FlowerSpecies 完整字段校验',
      level: errors.length === 0 ? 'pass' : 'block',
      message:
        errors.length === 0
          ? newSpecies.length === 0
            ? '无待入库新花材'
            : `${newSpecies.length} 个新花材词条字段完整并符合 FlowerSpecies 标准`
          : errors.join('；'),
      errors,
      count: newSpecies.length,
    });
  }
  {
    const pending = newSpecies.filter((sp) => sp && (sp.reviewStatus === 'pending' || sp.needsReview === true));
    checks.push({
      id: 'newSpecies.review',
      category: 'schema',
      group: 'Flora Schema 与文案规范',
      title: '新花材人工审定状态',
      level: pending.length === 0 ? 'pass' : 'warn',
      message:
        pending.length === 0
          ? '新花材词条无待人工确认项'
          : `待确认新花材：${pending.map((sp) => `${sp.name || sp.id}（${sp.id}）`).join('、')}，请人工核对百科与毒理字段后再签核`,
      pendingSpecies: pending.map((sp) => ({ id: sp.id, name: sp.name, reviewStatus: sp.reviewStatus || 'pending' })),
    });
  }

  // ── 3. 花鉴词表与引用一致性 ─────────────────────────────────
  if (artificial) {
    const errors = hasPlantReferences(safeJob) ? ['仿真工艺花束不得携带 newSpecies 或挂靠植物 speciesId'] : [];
    checks.push({
      id: 'catalog.references',
      category: 'catalog',
      group: '花鉴词表与引用一致性',
      title: '仿真工艺花束与花鉴隔离',
      level: errors.length ? 'block' : 'pass',
      message: errors[0] || '仿真工艺花束，不入花鉴单花母库',
      errors,
      derivedSpeciesIds: [],
      declaredSpeciesIds: bouquet.speciesIds || [],
    });
  } else {
    const errors = [];
    const catalogIds = new Set(catalog.map((item) => item.id));
    const newIds = new Set(newSpecies.map((item) => item.id));
    const wrappingItems = ingredients.filter((item) => item && item.role === 'wrapping');
    const nonWrapping = ingredients.filter((item) => item && item.role !== 'wrapping');
    if (wrappingItems.length > 0) errors.push('花材配方不再包含包装/丝带（role="wrapping" 已下线）');
    let baseRecipePreserved = false;
    if (safeJob.origin === 'flora-base') {
      const catalogId =
        (typeof safeJob.floraBaseId === 'string' && safeJob.floraBaseId) ||
        (typeof safeJob.id === 'string' && safeJob.id.startsWith('flora-') ? safeJob.id.slice(6) : '');
      const catalogBouquet = getFloraBouquetById(catalogId);
      if (catalogBouquet) {
        baseRecipePreserved =
          JSON.stringify(bouquet.recipeSummary || {}) === JSON.stringify(catalogBouquet.recipeSummary) &&
          bouquet.stemsSummary === catalogBouquet.stemsSummary;
      }
    }
    if (ingredients.length === 0) errors.push('ingredients 不能为空');
    if (nonWrapping.length === 0) errors.push('至少需要 1 种非包装花材');
    for (const ingredient of nonWrapping) {
      const id = ingredient.speciesId;
      if (!STEM_ROLES.includes(ingredient.role)) errors.push(`花材「${id}」角色无效`);
      if (typeof ingredient.name !== 'string' || !ingredient.name.trim()) errors.push(`花材「${id}」缺少品种名`);
      if (!id) {
        errors.push(`花材「${ingredient.name || '未命名'}」缺少 speciesId`);
        continue;
      }
      if (catalogIds.has(id)) {
        if (ingredient.isNewSpecies === true) {
          errors.push(`花材「${ingredient.name || id}」已在 Flora 词表中，不应标记 isNewSpecies=true`);
        }
      } else if (newIds.has(id)) {
        if (ingredient.isNewSpecies !== true) {
          errors.push(`新花材「${ingredient.name || id}」应标记 isNewSpecies=true`);
        }
      } else {
        errors.push(`花材「${ingredient.name || id}」（${id}）既不在 Flora 词表，也不在本任务新花材列表中`);
      }
    }
    const derivedSpeciesIds = deriveSpeciesIds(ingredients);
    const declared = Array.isArray(bouquet.speciesIds) ? bouquet.speciesIds : [];
    if (JSON.stringify(derivedSpeciesIds) !== JSON.stringify(declared)) {
      errors.push(`speciesIds 与明细不一致：期望 ${JSON.stringify(derivedSpeciesIds)}，实际 ${JSON.stringify(declared)}`);
    }
    if (!baseRecipePreserved) {
      const derivedSummary = deriveStemsSummary(ingredients);
      if (bouquet.stemsSummary !== derivedSummary) {
        errors.push(`stemsSummary 未与 ingredients 同步（期望「${derivedSummary}」）`);
      }
      const derivedRecipe = deriveRecipeSummary(ingredients);
      if (JSON.stringify(derivedRecipe) !== JSON.stringify(bouquet.recipeSummary || {})) {
        errors.push('recipeSummary 未与 ingredients 同步');
      }
    }
    const stems = Array.isArray(bouquet.stems) ? bouquet.stems : [];
    const stemSpecies = new Set(stems.map((stem) => stem?.speciesId).filter(Boolean));
    for (const stem of stems) {
      // 防止旧分卡夹带未参与本次 ASPCA 核验的花材。
      if (!nonWrapping.some((item) => item.speciesId === stem?.speciesId && item.role === stem?.role &&
          item.name === stem?.name && (!item.latin || item.latin === stem?.latin))) {
        errors.push(`单花分卡「${stem?.name || '未命名'}」与花材明细不一致`);
      }
    }
    for (const ingredient of nonWrapping) {
      if (ingredient.speciesId && !stemSpecies.has(ingredient.speciesId)) {
        errors.push(`stems 缺少花材「${ingredient.name || ingredient.speciesId}」的拆解分卡`);
      }
    }
    checks.push({
      id: 'catalog.references',
      category: 'catalog',
      group: '花鉴词表与引用一致性',
      title: '花鉴词表映射与 speciesIds / 明细一致性',
      level: errors.length === 0 ? 'pass' : 'block',
      message:
        errors.length === 0
          ? `全部 ${nonWrapping.length} 项非包装花材均可映射（Flora 既有 ${nonWrapping.filter((i) => catalogIds.has(i.speciesId)).length} 项 + 新花材 ${nonWrapping.filter((i) => newIds.has(i.speciesId)).length} 项），speciesIds 与明细一致`
          : errors.join('；'),
      errors,
      derivedSpeciesIds,
      declaredSpeciesIds: declared,
    });
  }

  // ── 4. ASPCA 养宠安全硬门禁 ─────────────────────────────────
  const petAssess = artificial ? computePetSafety([]) : computePetSafety(ingredients, db, newSpecies);
  if (artificial) {
    const issues = [];
    if (bouquet.petSafe !== false) issues.push('仿真花束可能含铁丝、胶水或织物小件，禁止标记植物无毒，petSafe 必须为 false');
    if (newSpecies.length) issues.push('仿真工艺花束不得携带 newSpecies');
    checks.push({
      id: 'pet-safety.aspca',
      category: 'pet-safety',
      group: 'ASPCA 养宠安全硬门禁',
      title: '仿真工艺材质安全标记',
      level: issues.length ? 'block' : 'pass',
      message: issues.length ? issues.join('；') : '非植物工艺材质 · 不适用 ASPCA 植物毒理评估（已拦截伪造安全标）',
      declaredPetSafe: bouquet.petSafe,
      ...petAssess,
      issues,
    });
  } else {
    const issues = [];
    const declaredPetSafe = bouquet.petSafe;
    for (const conflict of petAssess.conflicts) {
      issues.push(
        `花材「${conflict.name || conflict.speciesId || '未命名'}」字段冲突：${conflict.reason}`,
      );
    }
    for (const unknown of petAssess.unknownSpecies) {
      issues.push(
        `花材「${unknown.name || unknown.speciesId || '未命名'}」${
          unknown.latin ? `（${unknown.latin}）` : ''
        }未收录于 ASPCA 毒理库，按不安全/拦截处理`,
      );
    }
    const dangerousOrUnknown = petAssess.riskySpecies;
    if (declaredPetSafe === true && dangerousOrUnknown.length > 0) {
      issues.push(
        `将整束 petSafe 标为 true，但含 ${dangerousOrUnknown
          .map((item) => {
            const riskLabel =
              item.riskLevel === 'unknown'
                ? '未知毒理'
                : item.riskLevel === 'conflict'
                  ? '物种字段冲突'
                  : '未通过猫狗双安全核验';
            return `${item.name || item.speciesId}（${riskLabel}：${item.riskNote || item.reason || '无记录'}）`;
          })
          .join('；')}`,
      );
    }
    for (const sp of newSpecies) {
      if (!sp) continue;
      const identity = reconcilePetRecord(sp.id, sp.name, sp.latin, db);
      if (identity.conflict) {
        issues.push(
          `新花材「${sp.name || sp.id}」字段冲突：speciesId / name / latin 指向不同物种记录（${identity.matchedFields
            .map((item) => `${item.field}「${item.value}」→ ${item.recordId}`)
            .join('、')}）`,
        );
        continue;
      }
      const record = identity.record;
      if (!record) {
        issues.push(`新花材「${sp.name || sp.id}」未收录于 ASPCA 毒理库，按不安全/拦截处理`);
        continue;
      }
      if (sp.petSafe === true && !recordIsSafe(record)) {
        issues.push(
          `新花材「${sp.name || sp.id}」词条 petSafe 标为 true，但未通过猫狗双安全核验（${record.riskNote}）`,
        );
      }
    }
    for (const ingredient of ingredients) {
      if (!ingredient || ingredient.role === 'wrapping' || ingredient.petSafe !== true) continue;
      const identity = reconcilePetRecord(ingredient.speciesId, ingredient.name, ingredient.latin, db);
      if (identity.conflict) continue;
      const record = identity.record;
      if (!record || !recordIsSafe(record)) {
        issues.push(
          `花材明细「${ingredient.name || ingredient.speciesId}」petSafe 标为 true，但未通过猫狗双安全核验`,
        );
      }
    }
    const uniqueIssues = Array.from(new Set(issues));
    let level = 'pass';
    let message = `逐一核对 ${petAssess.records.length} 种非包装植物，均与 ASPCA 毒理库精确匹配，系统建议 computedPetSafe=${petAssess.computedPetSafe}`;
    if (uniqueIssues.length > 0) {
      level = 'block';
      message = `养宠安全红灯拦截：${uniqueIssues.join('｜')}；系统建议 computedPetSafe=${petAssess.computedPetSafe}`;
    }
    checks.push({
      id: 'pet-safety.aspca',
      category: 'pet-safety',
      group: 'ASPCA 养宠安全硬门禁',
      title: 'ASPCA 养宠安全硬门禁',
      level,
      message,
      declaredPetSafe,
      computedPetSafe: petAssess.computedPetSafe,
      riskySpecies: petAssess.riskySpecies.map((item) => ({
        speciesId: item.speciesId,
        name: item.name,
        latin: item.latin,
        riskLevel: item.riskLevel,
        catSafe: item.catSafe,
        dogSafe: item.dogSafe,
        petSafe: item.petSafe,
        petLabel: item.petLabel,
        riskNote: item.riskNote || item.reason || '',
        reason: item.reason || '',
        source: item.source || 'ASPCA',
      })),
      conflicts: petAssess.conflicts,
      unknownSpecies: petAssess.unknownSpecies,
      records: petAssess.records,
      issues: uniqueIssues,
    });
  }

  // ── 5. 内容合规基础扫描 ─────────────────────────────────────
  {
    const patterns = [
      {
        type: 'ad-law',
        label: '广告法极限词',
        regex: /全网最低|最便宜|最低价|第一品牌|销量第一|国家级|世界级|顶级|极品|最佳|最好|最强|包治|根治|药到病除/g,
      },
      {
        type: 'exaggeration',
        label: '夸大承诺/危险表述',
        regex: /绝对安全|绝对|100%|百分百|可食用|无毒无害|完全无毒|包治百病/g,
      },
      {
        type: 'contact',
        label: '联系方式/站外导流',
        regex: /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)|[\w.+-]+@[\w-]+\.[\w.-]+|微信|加V|vx|WeChat|QQ号|公众号|二维码|https?:\/\/|www\./gi,
      },
    ];
    const entries = scanComplianceTexts(safeJob);
    const issues = [];
    for (const entry of entries) {
      for (const pattern of patterns) {
        pattern.regex.lastIndex = 0;
        let match = pattern.regex.exec(entry.text);
        while (match) {
          issues.push({
            type: pattern.type,
            label: pattern.label,
            term: match[0],
            field: entry.field,
            excerpt: entry.text.slice(Math.max(0, match.index - 12), match.index + match[0].length + 18),
          });
          match = pattern.regex.exec(entry.text);
        }
      }
    }
    if (typeof safeJob.sourceNote !== 'string' || !safeJob.sourceNote.trim()) {
      issues.push({ type: 'provenance', label: '来源备注缺失', field: 'sourceNote', message: '缺少图片来源/授权备注' });
    }
    if (typeof safeJob.copyrightNote !== 'string' || !safeJob.copyrightNote.trim()) {
      issues.push({ type: 'provenance', label: '版权备注缺失', field: 'copyrightNote', message: '缺少版权/使用范围备注' });
    }
    issues.push(...findSecretIssues(safeJob, options.config));
    checks.push({
      id: 'compliance.content',
      category: 'compliance',
      group: '内容合规基础扫描',
      title: '内容合规与来源版权扫描',
      level: issues.length === 0 ? 'pass' : 'block',
      message:
        issues.length === 0
          ? '未发现广告极限词、联系方式、夸大承诺、危险食用表述；来源与版权备注完整，未检测到 API Key 泄露'
          : issues
              .slice(0, 8)
              .map((item) => `${item.label}${item.term ? `「${item.term}」` : ''}${item.field ? ` @ ${item.field}` : ''}`)
              .join('；'),
      issues,
      sourceNotePresent: typeof safeJob.sourceNote === 'string' && Boolean(safeJob.sourceNote.trim()),
      copyrightNotePresent: typeof safeJob.copyrightNote === 'string' && Boolean(safeJob.copyrightNote.trim()),
    });
  }

  const passed = checks.filter((item) => item.level === 'pass').length;
  const warned = checks.filter((item) => item.level === 'warn').length;
  const blocked = checks.filter((item) => item.level === 'block').length;
  return {
    summary: {
      total: checks.length,
      passed,
      warned,
      blocked,
      canApprove: blocked === 0 && warned === 0,
    },
    checks,
    computedPetSafe: petAssess.computedPetSafe,
    generatedAt: new Date().toISOString(),
  };
}

const SPECIES_QA_SKIP_KEYS = new Set([
  'id',
  'imageKey',
  'imagePath',
  'sourceImageKey',
  'media',
  'referenceImages',
  'provenance',
  'qaReport',
  'rejections',
  'approvals',
  'exports',
  'latestExport',
  'history',
  'fileHashes',
  'files',
  'orb',
  'hex',
  'sha256',
  'path',
  'mimeType',
  'createdAt',
  'updatedAt',
  'approvedAt',
  'approvedBy',
  'approvalNote',
  'userPrompt',
  'lastRejection',
  'origin',
  'status',
  'category',
  'tags',
  'peakMonths',
  'petSafe',
  'longLasting',
]);

function scanSpeciesComplianceTexts(species) {
  const entries = [];
  const seen = new Set();
  const walk = (value, pathParts, depth) => {
    if (depth > 7 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      const field = pathParts.join('.');
      if (seen.has(field) || value.length === 0) return;
      seen.add(field);
      entries.push({ field, text: value });
      return;
    }
    if (typeof value === 'number' || typeof value === 'boolean') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, [...pathParts, index], depth + 1));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (SPECIES_QA_SKIP_KEYS.has(key)) continue;
        walk(child, [...pathParts, key], depth + 1);
      }
    }
  };
  walk(species, ['species'], 0);
  return entries;
}

function findSpeciesSecretIssues(species, config) {
  const issues = [];
  let serialized = '';
  try {
    serialized = JSON.stringify(species);
  } catch {
    serialized = '';
  }
  for (const [label, secret] of [
    ['VISION_API_KEY', config?.visionApiKey],
    ['IMAGE_API_KEY', config?.imageApiKey],
  ]) {
    if (typeof secret === 'string' && secret.length > 0 && serialized.includes(secret)) {
      issues.push({ type: 'secret-leak', label, message: `花材数据中发现 ${label} 原文泄露` });
    }
  }
  if (/sk-[A-Za-z0-9_-]{12,}/.test(serialized)) {
    issues.push({ type: 'secret-leak', label: 'sk-pattern', message: '花材数据中发现疑似 API Key 原文' });
  }
  const keyFields = ['apiKey', 'api_key', 'visionApiKey', 'imageApiKey', 'secret', 'authorization'];
  const walk = (value, depth) => {
    if (depth > 8 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (keyFields.includes(key)) {
        issues.push({ type: 'secret-leak', label: key, message: `花材数据存在敏感字段 ${key}` });
      }
      walk(child, depth + 1);
    }
  };
  walk(species?.provenance || {}, 0);
  walk(species?.qaReport || {}, 0);
  return issues;
}

/**
 * 单花/叶材机器预审（花鉴母库）
 * 覆盖 FlowerSpecies Schema、960×960 纯白标本图纯净度与 ASPCA 精确毒理硬门禁。
 */
export function runSpeciesAutoQa(species, options = {}) {
  const db = options.petSafetyDb || PET_SAFETY_DB;
  const checks = [];
  const safeSpecies = species && typeof species === 'object' ? species : {};

  // ── 1. FlowerSpecies Schema 与文案规范 ─────────────────────
  const validation = validateFlowerSpecies(safeSpecies, { requireImageKey: true });
  checks.push({
    id: 'schema.species',
    category: 'schema',
    group: '花鉴母库 Schema 与文案规范',
    title: 'FlowerSpecies 完整字段校验',
    level: validation.valid ? 'pass' : 'block',
    message: validation.valid
      ? `FlowerSpecies 字段完整、枚举合法、orb 三色 Hex 合法、故事与花语长度达标（petSafe=${Boolean(safeSpecies.petSafe)}）`
      : validation.errors.join('；'),
    errors: validation.errors,
    errorsDetailed: validation.details,
  });

  // ── 2. 960×960 纯白标本图体检 ─────────────────────────────
  {
    const issues = [];
    const rel = safeSpecies.media?.specimen || safeSpecies.imageKey || 'images/specimen.jpg';
    const speciesDir = options.speciesDir ? path.resolve(options.speciesDir) : '';
    let specimenResult = null;
    if (!isSafeRelativeMediaKey(rel)) {
      issues.push(`标本图路径不安全或缺失：${rel || '(空)'}`);
    } else if (!speciesDir) {
      issues.push('未提供花材工作目录，无法体检标本图');
    } else {
      const abs = safeResolve(speciesDir, rel);
      if (!abs) {
        issues.push(`标本图路径存在路径穿越或符号链接逃逸风险：${rel}`);
      } else {
        const batch = runAuditBatch([
          {
            id: 'specimen',
            path: abs,
            kind: 'specimen',
            expectedWidth: 960,
            expectedHeight: 960,
            relPath: rel,
          },
        ]);
        if (!batch.ok) {
          issues.push(`标本图体检引擎执行失败：${batch.error}`);
        } else {
          specimenResult = batch.results?.[0] || null;
          if (!specimenResult) issues.push('标本图缺少体检结果');
          else if (!specimenResult.ok) issues.push(`标本图：${resultSummary(specimenResult)}`);
        }
      }
    }
    checks.push({
      id: 'media.specimen',
      category: 'media',
      group: '画质与规格',
      title: '单花 960×960 纯白标本图规格',
      level: issues.length === 0 ? 'pass' : 'block',
      message:
        issues.length === 0
          ? `标本图 ${specimenResult.width}×${specimenResult.height} RGB，纯白底外缘纯净度 ${specimenResult.edgePurity}`
          : issues.join('；'),
      issues,
      specimen: specimenResult
        ? {
            width: specimenResult.width,
            height: specimenResult.height,
            mode: specimenResult.mode,
            bytes: specimenResult.bytes,
            sha256: specimenResult.sha256,
            edgePurity: specimenResult.edgePurity,
          }
        : null,
    });
  }

  // ── 3. ASPCA 养宠安全硬门禁（精确物种匹配） ─────────────────
  const identity = reconcilePetRecord(safeSpecies.id, safeSpecies.name, safeSpecies.latin, db);
  const record = identity.record;
  const computedPetSafe = Boolean(record && !identity.conflict && recordIsSafe(record));
  {
    const issues = [];
    if (identity.conflict) {
      issues.push(
        `speciesId / name / latin 指向不同物种记录：${identity.matchedFields
          .map((item) => `${item.field}「${item.value}」→ ${item.recordId}`)
          .join('、')}`,
      );
    } else if (!record) {
      issues.push(
        `花材「${safeSpecies.name || safeSpecies.id || '未命名'}」${
          safeSpecies.latin ? `（${safeSpecies.latin}）` : ''
        }未收录于 ASPCA 毒理库，按未知物种拦截处理`,
      );
    } else {
      if (!recordIsSafe(record) && safeSpecies.petSafe === true) {
        issues.push(
          `花材「${safeSpecies.name || safeSpecies.id}」petSafe 标为 true，但未通过猫狗双安全核验，按不安全处理（${record.riskNote}）`,
        );
      }
      if (
        !recordIsSafe(record) &&
        typeof safeSpecies.petLabel === 'string' &&
        /友好|无毒|安全/.test(safeSpecies.petLabel)
      ) {
        issues.push(
          `花材「${safeSpecies.name || safeSpecies.id}」petLabel 标为「${safeSpecies.petLabel}」，但未通过猫狗双安全核验，按不安全处理`,
        );
      }
    }
    const uniqueIssues = Array.from(new Set(issues));
    checks.push({
      id: 'pet-safety.aspca',
      category: 'pet-safety',
      group: 'ASPCA 养宠安全硬门禁',
      title: 'ASPCA 养宠安全硬门禁',
      level: uniqueIssues.length === 0 ? 'pass' : 'block',
      message:
        uniqueIssues.length === 0
          ? `精确匹配 ASPCA 记录 ${record?.id || ''}（catSafe=${record?.catSafe}, dogSafe=${record?.dogSafe}, petSafe=${record?.petSafe}），物种声明 petSafe=${Boolean(safeSpecies.petSafe)}`
          : `养宠安全红灯拦截：${uniqueIssues.join('｜')}`,
      declaredPetSafe: safeSpecies.petSafe,
      computedPetSafe,
      recordFound: Boolean(record),
      conflict: identity.conflict,
      matchedFields: identity.matchedFields,
      unknownSpecies: !record && !identity.conflict,
      record: record
        ? {
            id: record.id,
            names: record.names,
            latin: record.latin,
            catSafe: record.catSafe,
            dogSafe: record.dogSafe,
            petSafe: record.petSafe,
            petLabel: record.petLabel,
            riskNote: record.riskNote,
            source: record.source || 'ASPCA',
          }
        : null,
      issues: uniqueIssues,
    });
  }

  // ── 4. 内容合规基础扫描 ────────────────────────────────────
  {
    const patterns = [
      {
        type: 'ad-law',
        label: '广告法极限词',
        regex: /全网最低|最便宜|最低价|第一品牌|销量第一|国家级|世界级|顶级|极品|最佳|最好|最强|包治|根治|药到病除/g,
      },
      {
        type: 'exaggeration',
        label: '夸大承诺/危险表述',
        regex: /绝对安全|绝对|100%|百分百|可食用|无毒无害|完全无毒|包治百病/g,
      },
      {
        type: 'contact',
        label: '联系方式/站外导流',
        regex: /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)|[\w.+-]+@[\w-]+\.[\w.-]+|微信|加V|vx|WeChat|QQ号|公众号|二维码|https?:\/\/|www\./gi,
      },
    ];
    const entries = scanSpeciesComplianceTexts(safeSpecies);
    const issues = [];
    for (const entry of entries) {
      for (const pattern of patterns) {
        pattern.regex.lastIndex = 0;
        let match = pattern.regex.exec(entry.text);
        while (match) {
          issues.push({
            type: pattern.type,
            label: pattern.label,
            term: match[0],
            field: entry.field,
            excerpt: entry.text.slice(Math.max(0, match.index - 12), match.index + match[0].length + 18),
          });
          match = pattern.regex.exec(entry.text);
        }
      }
    }
    issues.push(...findSpeciesSecretIssues(safeSpecies, options.config));
    checks.push({
      id: 'compliance.content',
      category: 'compliance',
      group: '内容合规基础扫描',
      title: '内容合规与零密钥泄露扫描',
      level: issues.length === 0 ? 'pass' : 'block',
      message:
        issues.length === 0
          ? '未发现广告极限词、联系方式、夸大承诺、危险食用表述；未检测到 API Key 泄露'
          : issues
              .slice(0, 8)
              .map((item) => `${item.label}${item.term ? `「${item.term}」` : ''}${item.field ? ` @ ${item.field}` : ''}`)
              .join('；'),
      issues,
    });
  }

  const passed = checks.filter((item) => item.level === 'pass').length;
  const warned = checks.filter((item) => item.level === 'warn').length;
  const blocked = checks.filter((item) => item.level === 'block').length;
  return {
    summary: {
      total: checks.length,
      passed,
      warned,
      blocked,
      canApprove: blocked === 0 && warned === 0,
    },
    checks,
    computedPetSafe,
    generatedAt: new Date().toISOString(),
  };
}

export const runQA = runAutoQA;
export const autoQA = runAutoQA;
export const evaluateBouquetQA = runAutoQA;
export const runSpeciesQA = runSpeciesAutoQa;
export const autoSpeciesQA = runSpeciesAutoQa;
export const getSuggestedPetSafety = (ingredients, db = PET_SAFETY_DB, newSpecies = []) =>
  computePetSafety(ingredients, db, newSpecies).computedPetSafe;
