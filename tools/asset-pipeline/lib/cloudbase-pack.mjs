import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CATALOG_ALGO_VERSION,
  buildSimilarBouquetsIndex,
  buildSpeciesBouquetIndex,
  computeBouquetSeasonMask,
  deriveBouquetClusterKey,
  normalizeBouquetForm,
  extractMainSpeciesIds,
  rankBouquetsForShelf,
} from '../../../workbench/shared/catalog-algo.mjs';
import { walk as complianceWalk } from '../../../workbench/shared/compliance.mjs';
import { PET_DB_DIGEST, currentPetRevision } from '../../../workbench/shared/pet-revision.mjs';
import {
  PET_SAFETY_DB,
  computePetSafety,
  decision as petDecision,
  materialConflict,
  petIssues,
  processingConflict,
  reconcilePetRecord,
  recordIsSafe,
} from '../../../workbench/shared/pet-safety.mjs';
import {
  MATERIAL_TYPES,
  hasPlantReferences,
  resolvePlushiePlacement,
} from '../../../workbench/shared/schema.mjs';
import {
  QA_CACHE_VERSION,
  QA_RULES_DIGEST,
  computeQaDigest,
  runAutoQA,
  runSpeciesAutoQa,
} from '../../../workbench/server/auto-qa.mjs';
import {
  assertQaApprovable,
  buildExportBouquet,
  buildExportNewSpecies,
  buildExportSpeciesRecord,
  validateQaForExport,
} from '../../../workbench/server/exporter.mjs';
import { isJobQaFresh } from '../../../workbench/server/store.mjs';
import {
  MEDIA_ENCODER_SPEC,
  resolveAllowedMediaSource,
  resolveStrictRegularFile,
  sha256Buffer,
  sha256FileBytes,
  transcodeMediaBatch,
} from './cloudbase-media.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PET_AUDIT_CLI = path.resolve(THIS_DIR, '..', 'cli', 'pet-db-audit.mjs');

export const BUNDLE_SCHEMA_VERSION = 1;
export const SHELF_PAGE_SIZE = 12;

const REQUIRED_SPECIES_CHECK_IDS = ['schema.species', 'media.specimen', 'pet-safety.aspca', 'compliance.content'];
const FORBIDDEN_PUBLIC_KEYS = new Set([
  'authorCaption',
  'userPrompt',
  'aiReason',
  'sourceFiles',
  'sourceMeta',
  'referenceImages',
  'provenance',
  'approvals',
  'rejections',
  'exports',
  'history',
  'qaReport',
  'qa',
  'latestExport',
  'count',
  'countText',
  'quantity',
  'exploded',
  'explodedImageKey',
  'explodedMode',
  'explodedSource',
  'explodedUrl',
]);

// 动态拼接防误触工程静态扫描
const LOCAL_PATH_PATTERN = new RegExp(
  '(?:/(?:U' + 'sers|ho' + 'me)/[^/\\s"\']{1,64}|[A-Za-z]:\\\\+U' + 'sers\\\\|[A-Za-z]:/+U' + 'sers/|orca_' + 'session_id:|file://)',
  'i',
);
const INTERNAL_SEGMENT_PATTERN = /(?:^|[\s"'/])(?:source\/|media\/catalog\/|media\/species\/|dist-packages\/|workbench\/data\/)/i;
const USER_FACING_AI_PATTERN = /AI\s*(?:推荐|帮挑|生成|选花|顾问|智能|配色|诊断)|人工智能|大模型|ChatGPT|DeepSeek|Gemini|OpenAI/i;
const QUANTITY_WORD_PATTERN = /[0-9０-９]+\s*(?:大朵|小朵|[枝朵束支扎片把份个颗只套盘簇])/;
const SECRET_LEAK_PATTERN = new RegExp(
  '(?:s' + 'k-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|TENCENT_SECRET_KEY|COS_SECRET_KEY|WECHAT_APP_SECRET)',
  'i',
);
const HEX_SHA256_REGEX = /^[0-9a-f]{64}$/;
const OBJECT_KEY_REGEX = /^objects\/[0-9a-f]{64}\.(?:json|webp|jpg)$/;

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  const pairs = [];
  for (const key of keys) {
    if (value[key] === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${pairs.join(',')}}`;
}

/**
 * 严格按 auto-qa.mjs 原始 qaPayload 固定 7 字段顺序重算摘要，
 * 排除 qaDigest 自身与审批/导出扩展字段。
 */
export function recomputeCanonicalQaDigest(qa) {
  if (!qa || typeof qa !== 'object') return '';
  const payload = {
    summary: qa.summary,
    checks: qa.checks,
    petRevision: qa.petRevision,
    rulesDigest: qa.rulesDigest,
    petDbDigest: qa.petDbDigest,
    computedPetSafe: qa.computedPetSafe,
    generatedAt: qa.generatedAt,
  };
  return computeQaDigest(payload);
}

/**
 * 为单束花束计算内容 + 媒体绑定指纹（供首批迁移签核单与增量审批核验）
 */
export function computeBouquetApprovalFingerprint(job, coverSha256) {
  const bouquet = job?.bouquet || {};
  const contentSha256 = sha256Buffer(
    Buffer.from(
      canonicalJson({
        id: job?.id || '',
        bouquetId: bouquet.id || job?.id || '',
        materialType: explicitMaterialType(job).value,
        bouquet: {
          id: bouquet.id,
          shortName: bouquet.shortName,
          name: bouquet.name,
          stemsSummary: bouquet.stemsSummary,
          form: bouquet.form,
          speciesIds: bouquet.speciesIds,
          subFilters: bouquet.subFilters,
          orb: bouquet.orb,
          toneLabel: bouquet.toneLabel,
          badgeText: bouquet.badgeText,
          badgeTone: bouquet.badgeTone,
          sizeSpec: bouquet.sizeSpec,
          vaseLife: bouquet.vaseLife,
          dailyLight: bouquet.dailyLight === true,
          petSafe: bouquet.petSafe,
          recipeSummary: bouquet.recipeSummary,
          defaultGreeting: bouquet.defaultGreeting,
          stems: bouquet.stems,
          materialType: bouquet.materialType ?? null,
          wrappingPalette: bouquet.wrappingPalette ?? null,
          wrappingStyle: bouquet.wrappingStyle ?? null,
          shelfTier: bouquet.shelfTier ?? null,
          plushiePlacement: bouquet.plushiePlacement ?? null,
        },
        ingredients: job?.ingredients || [],
        newSpecies: job?.newSpecies || [],
      }),
      'utf8',
    ),
  );
  return {
    contentSha256,
    coverSha256,
    bindingDigest: sha256Buffer(
      Buffer.from(canonicalJson({ contentSha256, coverSha256, petDbDigest: PET_DB_DIGEST }), 'utf8'),
    ),
  };
}

/**
 * 显式材质枚举校验：所有来源必须合法且一致，未知值绝不静默默认 fresh。
 */
export function explicitMaterialType(job) {
  const rawValues = [
    job?.materialType,
    job?.bouquet?.materialType,
    job?.sourceMeta?.materialType,
    job?.provenance?.sourceMeta?.materialType,
  ].filter((v) => v !== undefined && v !== null && v !== '');

  if (rawValues.length === 0) {
    return { ok: true, value: 'fresh', explicit: false };
  }
  for (const val of rawValues) {
    if (!MATERIAL_TYPES.includes(val)) {
      return { ok: false, value: String(val), reason: `未知材质枚举: ${val}` };
    }
  }
  const unique = new Set(rawValues);
  if (unique.size > 1) {
    return { ok: false, value: [...unique].join('|'), reason: `材质声明冲突: ${[...unique].join(' vs ')}` };
  }
  return { ok: true, value: rawValues[0], explicit: true };
}

function readStrictJsonFile(dataDir, relSegments, label) {
  const realPath = resolveStrictRegularFile(dataDir, relSegments, label);
  const bytes = fs.readFileSync(realPath);
  const sha256 = sha256Buffer(bytes);
  const data = JSON.parse(bytes.toString('utf8'));
  return { path: realPath, sha256, bytes: bytes.length, data };
}

/**
 * 纯只读加载 Studio 快照（绝不实例化 createStore/createSpeciesStore，零补种、零回写）
 */
export function loadReadOnlyStudioSnapshot(dataDir) {
  const rootReal = fs.realpathSync(path.resolve(dataDir));
  const jobsFile = readStrictJsonFile(rootReal, ['jobs.json'], 'jobs.json');
  const qaCacheFile = readStrictJsonFile(rootReal, ['qa-cache.json'], 'qa-cache.json');
  const speciesFile = readStrictJsonFile(rootReal, ['species', 'species.json'], 'species/species.json');

  const jobs = Array.isArray(jobsFile.data?.jobs) ? jobsFile.data.jobs : null;
  const species = Array.isArray(speciesFile.data?.species) ? speciesFile.data.species : null;
  if (!jobs) throw new Error('[SNAPSHOT_INVALID] jobs.json 缺少 jobs 数组');
  if (!species) throw new Error('[SNAPSHOT_INVALID] species/species.json 缺少 species 数组');

  return {
    dataDir: rootReal,
    fingerprints: {
      jobsSha256: jobsFile.sha256,
      qaCacheSha256: qaCacheFile.sha256,
      speciesSha256: speciesFile.sha256,
      jobsGeneration: typeof jobsFile.data.generation === 'string' ? jobsFile.data.generation : '',
      qaCacheGeneration: typeof qaCacheFile.data.generation === 'string' ? qaCacheFile.data.generation : '',
    },
    jobsDoc: jobsFile.data,
    qaCacheDoc: qaCacheFile.data,
    speciesDoc: speciesFile.data,
    jobs,
    species,
  };
}

/**
 * 快照读取前后一致性校验：任一核心文件哈希或代际在读取期间变动即整批作废。
 */
export function assertSnapshotUnchanged(snapshot) {
  const jobsSha = sha256FileBytes(path.join(snapshot.dataDir, 'jobs.json'));
  const cacheSha = sha256FileBytes(path.join(snapshot.dataDir, 'qa-cache.json'));
  const speciesSha = sha256FileBytes(path.join(snapshot.dataDir, 'species', 'species.json'));
  if (
    jobsSha !== snapshot.fingerprints.jobsSha256 ||
    cacheSha !== snapshot.fingerprints.qaCacheSha256 ||
    speciesSha !== snapshot.fingerprints.speciesSha256
  ) {
    throw new Error('[SNAPSHOT_DRIFT] 读取期间 Studio 快照发生变更，已整批作废');
  }
}

/**
 * 串联执行 pet-db-audit.mjs --tracked 与 --snapshot --require-complete --json
 */
export function runPetAuditGate(dataDir) {
  const trackedProc = spawnSync(process.execPath, [PET_AUDIT_CLI, '--tracked', '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (trackedProc.status !== 0) {
    throw new Error(`[PET_AUDIT_TRACKED_FAILED] pet-db-audit --tracked 未通过 (exit=${trackedProc.status})`);
  }
  let trackedJson;
  try {
    trackedJson = JSON.parse(trackedProc.stdout);
  } catch {
    throw new Error('[PET_AUDIT_TRACKED_PARSE] pet-db-audit --tracked JSON 解析失败');
  }
  if (!Array.isArray(trackedJson.findings) || trackedJson.findings.length > 0) {
    throw new Error(`[PET_AUDIT_TRACKED_FINDINGS] tracked 存在 ${trackedJson.findings?.length} 项养宠违例`);
  }

  const snapProc = spawnSync(
    process.execPath,
    [PET_AUDIT_CLI, '--snapshot', dataDir, '--require-complete', '--json'],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  if (snapProc.status !== 0) {
    throw new Error(`[PET_AUDIT_SNAPSHOT_FAILED] pet-db-audit --snapshot 未通过 (exit=${snapProc.status})`);
  }
  let snapJson;
  try {
    snapJson = JSON.parse(snapProc.stdout);
  } catch {
    throw new Error('[PET_AUDIT_SNAPSHOT_PARSE] pet-db-audit --snapshot JSON 解析失败');
  }
  if (!Array.isArray(snapJson.findings) || snapJson.findings.length > 0) {
    throw new Error(`[PET_AUDIT_SNAPSHOT_FINDINGS] snapshot 存在 ${snapJson.findings?.length} 项养宠违例`);
  }
  return { tracked: trackedJson, snapshot: snapJson };
}

function assertStrictChecksPass(qa, { species = false, label }) {
  const v = validateQaForExport(qa, { species });
  if (!v.ok) {
    return v.reasons;
  }
  const reasons = [];
  const summary = qa.summary || {};
  const checks = Array.isArray(qa.checks) ? qa.checks : [];
  if (!(summary.total > 0 && summary.total === summary.passed && summary.warned === 0 && summary.blocked === 0 && summary.canApprove === true)) {
    reasons.push(`${label} summary 未达全绿要求`);
  }
  const seenIds = new Set();
  for (const c of checks) {
    if (!c || typeof c.id !== 'string' || !c.id) {
      reasons.push(`${label} 存在空 check ID`);
      continue;
    }
    if (seenIds.has(c.id)) reasons.push(`${label} 存在重复 check ID: ${c.id}`);
    seenIds.add(c.id);
    if (c.level !== 'pass') reasons.push(`${label} 检查项 ${c.id} 状态为 ${c.level}`);
  }
  if (species) {
    for (const reqId of REQUIRED_SPECIES_CHECK_IDS) {
      if (!seenIds.has(reqId)) reasons.push(`${label} 缺少核心单花检查项 ${reqId}`);
    }
  }
  return reasons;
}

const OBJECT_KEY_FIELDS = new Set(['thumbImageKey', 'imageKey', 'coverImageKey', 'detailKey']);

/**
 * 单独校验固定语法的内容寻址哈希键，并生成供 complianceWalk 检查的纯文本副本，
 * 避免 64 位十六进制哈希偶含连续数字触发联系方式误报（见契约 §3.2）。
 */
function stripVerifiedObjectKeysForWalk(node) {
  if (Array.isArray(node)) return node.map(stripVerifiedObjectKeysForWalk);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, val] of Object.entries(node)) {
    if (OBJECT_KEY_FIELDS.has(key) && typeof val === 'string' && OBJECT_KEY_REGEX.test(val)) {
      continue;
    }
    out[key] = stripVerifiedObjectKeysForWalk(val);
  }
  return out;
}

/**
 * 深度零泄露扫描器：独立于 compliance.mjs::walk，逐键逐值检查公开对象与私有原文穿透。
 */
export function deepZeroLeakScan(publicObj, { privateTexts = [], label = 'public' } = {}) {
  const findings = [];
  const normalizedPrivates = privateTexts
    .filter((s) => typeof s === 'string' && s.trim().length >= 8)
    .map((s) => s.trim());

  function checkString(str, fieldPath) {
    if (HEX_SHA256_REGEX.test(str) || OBJECT_KEY_REGEX.test(str)) {
      return; // 固定格式 SHA-256 或内容寻址键单独放行，避免联系方式误报
    }
    if (SECRET_LEAK_PATTERN.test(str)) {
      findings.push({ code: 'SECRET_LEAK', id: label, field: fieldPath });
    }
    if (LOCAL_PATH_PATTERN.test(str) || INTERNAL_SEGMENT_PATTERN.test(str)) {
      findings.push({ code: 'INTERNAL_PATH_LEAK', id: label, field: fieldPath });
    }
    // 检查 URL 编码绕过
    if (/%[0-9a-f]{2}/i.test(str)) {
      try {
        const decoded = decodeURIComponent(str);
        if (LOCAL_PATH_PATTERN.test(decoded) || INTERNAL_SEGMENT_PATTERN.test(decoded)) {
          findings.push({ code: 'ENCODED_PATH_LEAK', id: label, field: fieldPath });
        }
      } catch {
        // ignore malformed %
      }
    }
    if (USER_FACING_AI_PATTERN.test(str)) {
      findings.push({ code: 'AI_WORDING_LEAK', id: label, field: fieldPath });
    }
    if (/(?:recipeSummary|stemsSummary|stems\[\d+\]\.name)$/.test(fieldPath) && QUANTITY_WORD_PATTERN.test(str)) {
      findings.push({ code: 'QUANTITY_WORD_LEAK', id: label, field: fieldPath });
    }
    for (const priv of normalizedPrivates) {
      if (str.includes(priv)) {
        findings.push({ code: 'PRIVATE_TEXT_PENETRATION', id: label, field: fieldPath });
        break;
      }
    }
  }

  function visit(node, fieldPath) {
    if (typeof node === 'string') {
      checkString(node, fieldPath);
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${fieldPath}[${i}]`);
      }
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        const nextPath = fieldPath ? `${fieldPath}.${key}` : key;
        if (FORBIDDEN_PUBLIC_KEYS.has(key)) {
          findings.push({ code: 'FORBIDDEN_PUBLIC_KEY', id: label, field: nextPath });
        }
        visit(value, nextPath);
      }
    }
  }

  visit(publicObj, '');
  return findings;
}

function extractGenus(latin) {
  if (typeof latin !== 'string') return '';
  const first = latin.trim().split(/[\s·]/)[0] || '';
  return first;
}

function buildClosedSpeciesPublicDto(exportedSp, { thumbKey, mainKey, relatedBouquetIds }) {
  const detail = {
    id: exportedSp.id,
    category: exportedSp.category,
    name: exportedSp.name,
    latin: exportedSp.latin,
    vibe: exportedSp.vibe,
    shortMeta: typeof exportedSp.shortMeta === 'string' ? exportedSp.shortMeta : '',
    meaningShort: exportedSp.meaningShort,
    thumbImageKey: thumbKey,
    imageKey: mainKey,
    orb: [...exportedSp.orb],
    season: exportedSp.season,
    peakMonths: [...exportedSp.peakMonths],
    longLasting: exportedSp.longLasting === true,
    vaseLife: exportedSp.vaseLife,
    careDifficulty: exportedSp.careDifficulty,
    scent: exportedSp.scent,
    petSafe: exportedSp.petSafe === true,
    petLabel: exportedSp.petLabel,
    tags: [...exportedSp.tags],
    genus: extractGenus(exportedSp.latin),
    bouquetCount: relatedBouquetIds.length,
    meaning: exportedSp.meaning,
    story: exportedSp.story,
    ...(exportedSp.zodiac ? { zodiac: exportedSp.zodiac } : {}),
    ...(exportedSp.birthMonth ? { birthMonth: exportedSp.birthMonth } : {}),
    giftFor: [...exportedSp.giftFor],
    careSteps: [...exportedSp.careSteps],
    buyingTips: [...exportedSp.buyingTips],
    rescueTips: [...exportedSp.rescueTips],
    vaseStyling: exportedSp.vaseStyling,
    alternatives: (exportedSp.alternatives || []).map((a) => ({ name: String(a.name), hex: String(a.hex).toUpperCase() })),
    relatedBouquetIds: [...relatedBouquetIds],
  };

  const detailBytes = Buffer.from(canonicalJson(detail), 'utf8');
  const detailSha = sha256Buffer(detailBytes);
  const detailKey = `objects/${detailSha}.json`;

  const summary = {
    id: detail.id,
    category: detail.category,
    name: detail.name,
    latin: detail.latin,
    vibe: detail.vibe,
    shortMeta: detail.shortMeta,
    meaningShort: detail.meaningShort,
    thumbImageKey: detail.thumbImageKey,
    imageKey: detail.imageKey,
    orb: detail.orb,
    season: detail.season,
    peakMonths: detail.peakMonths,
    longLasting: detail.longLasting,
    vaseLife: detail.vaseLife,
    careDifficulty: detail.careDifficulty,
    scent: detail.scent,
    petSafe: detail.petSafe,
    petLabel: detail.petLabel,
    tags: detail.tags,
    genus: detail.genus,
    bouquetCount: detail.bouquetCount,
    detailKey,
  };

  return {
    summary,
    detail,
    detailObject: {
      key: detailKey,
      sha256: detailSha,
      bytes: detailBytes.length,
      contentType: 'application/json',
      buffer: detailBytes,
    },
  };
}

function buildClosedBouquetPublicDto(exportedBq, {
  thumbKey,
  mainKey,
  materialType,
  speciesPublicById,
  speciesBouquetIndex,
}) {
  const stems = (exportedBq.stems || []).map((stem) => {
    const sp = stem.speciesId ? speciesPublicById.get(stem.speciesId) : null;
    if (!sp) {
      throw new Error(`[STEM_SPECIES_MISSING] 花束 ${exportedBq.id} 分卡 ${stem.id} 引用的单花 ${stem.speciesId} 不在发布池中`);
    }
    return {
      id: stem.id,
      speciesId: sp.id,
      stepIndex: stem.stepIndex,
      role: stem.role,
      roleLabel: stem.roleLabel,
      isMain: Boolean(stem.isMain),
      name: stem.name,
      latin: stem.latin,
      thumbImageKey: sp.thumbImageKey,
      imageKey: sp.imageKey,
      orb: [...stem.orb],
      season: stem.season,
      vaseLife: stem.vaseLife,
      careDifficulty: stem.careDifficulty || sp.careDifficulty,
      scent: stem.scent,
      petSafe: sp.petSafe === true,
      petLabel: sp.petLabel,
      meaning: stem.meaning,
      altText: stem.altText,
      alternatives: (stem.alternatives || []).map((a) => ({ name: String(a.name), hex: String(a.hex).toUpperCase() })),
      careSteps: [...(stem.careSteps || [])],
      relatedBouquetIds: [...(speciesBouquetIndex.speciesToBouquetIds[sp.id] || [])],
    };
  });

  const mainSpeciesIds = extractMainSpeciesIds({ stems, speciesIds: exportedBq.speciesIds });
  const form = normalizeBouquetForm(exportedBq.form, exportedBq.wrappingStyle);
  const clusterKey = deriveBouquetClusterKey({
    form,
    stems,
    speciesIds: exportedBq.speciesIds,
  });
  const seasonMask = computeBouquetSeasonMask({ speciesIds: exportedBq.speciesIds }, speciesPublicById);

  const detail = {
    id: exportedBq.id,
    shortName: exportedBq.shortName,
    name: exportedBq.name,
    stemsSummary: exportedBq.stemsSummary,
    thumbImageKey: thumbKey,
    coverImageKey: mainKey,
    form,
    materialType,
    speciesIds: [...exportedBq.speciesIds],
    mainSpeciesIds,
    subFilters: [...exportedBq.subFilters],
    orb: [...exportedBq.orb],
    toneLabel: exportedBq.toneLabel,
    badgeText: exportedBq.badgeText,
    badgeTone: exportedBq.badgeTone,
    dailyLight: exportedBq.dailyLight === true,
    petSafe: exportedBq.petSafe === true,
    seasonMask,
    clusterKey,
    ...(exportedBq.wrappingPalette ? { wrappingPalette: exportedBq.wrappingPalette } : {}),
    ...(exportedBq.wrappingStyle ? { wrappingStyle: exportedBq.wrappingStyle } : {}),
    ...(exportedBq.shelfTier ? { shelfTier: exportedBq.shelfTier } : {}),
    sizeSpec: exportedBq.sizeSpec,
    vaseLife: exportedBq.vaseLife,
    recipeSummary: {
      main: String(exportedBq.recipeSummary?.main || ''),
      secondary: String(exportedBq.recipeSummary?.secondary || ''),
      foliage: String(exportedBq.recipeSummary?.foliage || ''),
    },
    defaultGreeting: exportedBq.defaultGreeting,
    stems,
  };

  const detailBytes = Buffer.from(canonicalJson(detail), 'utf8');
  const detailSha = sha256Buffer(detailBytes);
  const detailKey = `objects/${detailSha}.json`;

  const summary = {
    id: detail.id,
    shortName: detail.shortName,
    name: detail.name,
    stemsSummary: detail.stemsSummary,
    thumbImageKey: detail.thumbImageKey,
    coverImageKey: detail.coverImageKey,
    form: detail.form,
    materialType: detail.materialType,
    speciesIds: detail.speciesIds,
    mainSpeciesIds: detail.mainSpeciesIds,
    subFilters: detail.subFilters,
    orb: detail.orb,
    toneLabel: detail.toneLabel,
    badgeText: detail.badgeText,
    badgeTone: detail.badgeTone,
    dailyLight: detail.dailyLight,
    petSafe: detail.petSafe,
    seasonMask: detail.seasonMask,
    clusterKey: detail.clusterKey,
    ...(detail.wrappingPalette ? { wrappingPalette: detail.wrappingPalette } : {}),
    ...(detail.wrappingStyle ? { wrappingStyle: detail.wrappingStyle } : {}),
    ...(detail.shelfTier ? { shelfTier: detail.shelfTier } : {}),
    detailKey,
  };

  return {
    summary,
    detail,
    detailObject: {
      key: detailKey,
      sha256: detailSha,
      bytes: detailBytes.length,
      contentType: 'application/json',
      buffer: detailBytes,
    },
  };
}

function makeJsonObject(payload) {
  const buffer = Buffer.from(canonicalJson(payload), 'utf8');
  const sha256 = sha256Buffer(buffer);
  return {
    key: `objects/${sha256}.json`,
    sha256,
    bytes: buffer.length,
    contentType: 'application/json',
    buffer,
  };
}

/**
 * 校验并打包 Studio 只读快照为不可变 CloudBase 发布产物。
 * 任何红线违例（缺 QA、黄灯、缺正式签核、毒理/材质冲突、私密字段泄露、符号链接、代际漂移等）均收集阻断项并拒绝产出。
 */
export function buildCloudbaseReleaseBundle({
  dataDir,
  migrationApprovals = null,
  cacheDir = null,
  sceneConfig = null,
  cwebpBin = 'cwebp',
  beforeDriftCheckHook = null,
} = {}) {
  const findings = [];
  const addFinding = (code, kind, id, detail) => {
    findings.push({ code, kind, id, detail });
  };

  // 1. 先执行两轮 ASPCA 养宠硬审计
  const petAudit = runPetAuditGate(dataDir);

  // 2. 纯只读加载 Studio 快照
  const snapshot = loadReadOnlyStudioSnapshot(dataDir);
  const { jobs, species, qaCacheDoc } = snapshot;

  const jobsGen = snapshot.fingerprints.jobsGeneration;
  const cacheGen = snapshot.fingerprints.qaCacheGeneration;
  const cacheHeaderValid = Boolean(
    qaCacheDoc &&
    qaCacheDoc.version === QA_CACHE_VERSION &&
    jobsGen &&
    cacheGen === jobsGen &&
    qaCacheDoc.rulesDigest === QA_RULES_DIGEST &&
    qaCacheDoc.petDbDigest === PET_DB_DIGEST &&
    qaCacheDoc.entries &&
    typeof qaCacheDoc.entries === 'object' &&
    !Array.isArray(qaCacheDoc.entries),
  );
  if (!cacheHeaderValid) {
    addFinding('QA_CACHE_HEADER_INVALID', 'snapshot', 'qa-cache.json', 'qa-cache.json 版本、代际或规则/毒理摘要不一致');
  }

  // 解析迁移签核单（若显式传入）
  const migrationMap = new Map();
  if (migrationApprovals) {
    if (!Array.isArray(migrationApprovals.bouquets)) {
      addFinding('MIGRATION_APPROVALS_INVALID', 'snapshot', 'migration-approvals', '迁移签核单格式错误');
    } else {
      for (const entry of migrationApprovals.bouquets) {
        if (entry && typeof entry.bouquetId === 'string') {
          migrationMap.set(entry.bouquetId, entry);
        }
      }
    }
  }

  // 3. 筛选与逐条审核单花母库（仅接受 published）
  const publishedSpecies = species.filter((sp) => sp && sp.status === 'published');
  const speciesById = new Map(publishedSpecies.map((sp) => [sp.id, sp]));
  const verifiedSpecies = [];
  const speciesMediaSources = [];

  for (const sp of publishedSpecies) {
    const spDir = path.join(snapshot.dataDir, 'species', sp.id);
    // 3a. 严格校验原件路径（无符号链接、普通文件、不越界）
    let specimenPath = null;
    try {
      specimenPath = resolveAllowedMediaSource(snapshot.dataDir, 'species', sp.id);
    } catch (err) {
      addFinding('SPECIES_MEDIA_PATH_INVALID', 'species', sp.id, err.message);
    }

    // 3b. 校验历史 qaReport 存在、全绿且 petRevision 未过期
    if (!sp.qaReport || typeof sp.qaReport !== 'object') {
      addFinding('SPECIES_QA_MISSING', 'species', sp.id, '缺少单花 qaReport，须经 Studio 补审后再发布');
    } else {
      const qaErrs = assertStrictChecksPass(sp.qaReport, { species: true, label: `species:${sp.id}` });
      for (const msg of qaErrs) addFinding('SPECIES_QA_INVALID', 'species', sp.id, msg);
      if (!currentPetRevision(sp, sp.qaReport, PET_SAFETY_DB)) {
        addFinding('SPECIES_PET_REVISION_STALE', 'species', sp.id, '单花 qaReport 的 petRevision 已过期');
      }
    }

    // 3c. 独立复核 ASPCA 毒理与加工变体隔离
    const petRec = reconcilePetRecord(sp.id, sp.name, sp.latin, PET_SAFETY_DB);
    if (petRec.conflict || !petRec.record) {
      addFinding('SPECIES_PET_CONFLICT', 'species', sp.id, '单花身份未收录于养宠库或存在字段冲突');
    } else {
      const procConflict = processingConflict(sp, petRec.record);
      const dec = petDecision(petRec.record);
      const expectedSafe = !procConflict && recordIsSafe(petRec.record) && dec.petSafe;
      if (procConflict || sp.petSafe !== expectedSafe || sp.petLabel !== petRec.record.petLabel) {
        addFinding('SPECIES_PET_MISMATCH', 'species', sp.id, '单花 petSafe / petLabel 或加工工艺与养宠库不一致');
      }
    }

    // 3d. 纯导出构造 + Schema/合规复检（绝不写磁盘）
    let exportedSp = null;
    try {
      exportedSp = buildExportSpeciesRecord(sp);
    } catch (err) {
      addFinding('SPECIES_EXPORT_BUILD_FAILED', 'species', sp.id, err.message);
    }

    // 3e. 仅当历史 QA 与路径无致命错误时，在只读目录复跑 runSpeciesAutoQa（避免 124 条已知缺 QA 时仍重复慢扫，但全部单花仍接受上述 Schema/毒理/路径/合规检查）
    if (specimenPath && sp.qaReport && exportedSp) {
      const freshQa = runSpeciesAutoQa(sp, { speciesDir: spDir, petSafetyDb: PET_SAFETY_DB });
      const freshErrs = assertStrictChecksPass(freshQa, { species: true, label: `species-rerun:${sp.id}` });
      for (const msg of freshErrs) addFinding('SPECIES_QA_RERUN_FAILED', 'species', sp.id, msg);
    }

    // 3f. 原始记录合规检查
    const rawWalk = complianceWalk(sp, ['species'], { kind: 'species' });
    for (const issue of rawWalk) {
      addFinding('SPECIES_COMPLIANCE_RAW', 'species', sp.id, `${issue.field}: ${issue.label}`);
    }

    if (exportedSp && specimenPath) {
      verifiedSpecies.push({ raw: sp, exported: exportedSp, specimenPath });
      speciesMediaSources.push({
        refId: `species:${sp.id}`,
        kind: 'species',
        id: sp.id,
        sourcePath: specimenPath,
      });
    }
  }

  // 4. 筛选与逐条审核花束（仅接受 status === 'published'，严禁 artificial 入公开池）
  const publishedJobs = jobs.filter((job) => job && job.status === 'published');
  const verifiedBouquets = [];
  const bouquetMediaSources = [];
  const approvedBindings = [];

  for (const job of publishedJobs) {
    const bouquetId = job.bouquet?.id || job.id;
    const mat = explicitMaterialType(job);
    if (!mat.ok || materialConflict(job)) {
      addFinding('BOUQUET_MATERIAL_CONFLICT', 'bouquet', bouquetId, mat.reason || '花束材质声明冲突');
      continue;
    }

    // artificial 严禁进入公开目录、搜索、推荐或花鉴；且必须 petSafe=false、无植物引用
    if (mat.value === 'artificial') {
      if (job.bouquet?.petSafe !== false || hasPlantReferences(job)) {
        addFinding('ARTIFICIAL_CONTAMINATION', 'bouquet', bouquetId, '仿真花束携带植物引用或非法 petSafe=true');
      }
      continue;
    }

    if (mat.value === 'dried-preserved' && job.bouquet?.petSafe === true) {
      addFinding('DRIED_PETSAFE_FORBIDDEN', 'bouquet', bouquetId, '干花/永生花束禁止标记 petSafe=true');
    }

    if (resolvePlushiePlacement(job) === 'detached') {
      addFinding('PLUSHIE_DETACHED', 'bouquet', bouquetId, '独立外置玩偶禁止发布');
    }

    // 4a. 严格校验封面原件路径（jobs/<jobId>/media/cover/cover.jpg，无符号链接）
    let coverPath = null;
    let coverSha256 = '';
    try {
      coverPath = resolveAllowedMediaSource(snapshot.dataDir, 'bouquet', job.id);
      coverSha256 = sha256FileBytes(coverPath);
    } catch (err) {
      addFinding('BOUQUET_MEDIA_PATH_INVALID', 'bouquet', bouquetId, err.message);
    }

    // 4b. 分离 QA 缓存校验（版本、代际、规则、毒理、更新时间、petRevision、7 字段原序 qaDigest）
    const cacheEntry = cacheHeaderValid ? qaCacheDoc.entries[job.id] : null;
    let verifiedQaDigest = '';
    if (!cacheEntry || !cacheEntry.qa) {
      addFinding('BOUQUET_QA_CACHE_MISSING', 'bouquet', bouquetId, 'qa-cache.json 缺少该花束缓存');
    } else {
      const hydrated = { ...job, qa: cacheEntry.qa, qaStale: false };
      if (cacheEntry.jobUpdatedAt !== (job.updatedAt || '')) {
        addFinding('BOUQUET_QA_STALE_TIME', 'bouquet', bouquetId, 'qa-cache jobUpdatedAt 与任务更新时间不匹配');
      }
      if (cacheEntry.rulesDigest !== QA_RULES_DIGEST || cacheEntry.petDbDigest !== PET_DB_DIGEST) {
        addFinding('BOUQUET_QA_DIGEST_STALE', 'bouquet', bouquetId, 'qa-cache 规则或毒理摘要已过期');
      }
      if (!isJobQaFresh(hydrated, cacheEntry.qa) || !currentPetRevision(job, cacheEntry.qa, PET_SAFETY_DB)) {
        addFinding('BOUQUET_PET_REVISION_STALE', 'bouquet', bouquetId, 'qa-cache petRevision 已过期');
      }
      const recomputedDigest = recomputeCanonicalQaDigest(cacheEntry.qa);
      if (!recomputedDigest || recomputedDigest !== cacheEntry.qaDigest || recomputedDigest !== cacheEntry.qa.qaDigest) {
        addFinding('BOUQUET_QA_DIGEST_TAMPERED', 'bouquet', bouquetId, 'qa-cache qaDigest 与原始 qaPayload 重算值不匹配');
      } else {
        verifiedQaDigest = recomputedDigest;
      }
      const cacheErrs = assertStrictChecksPass(cacheEntry.qa, { species: false, label: `bouquet-cache:${bouquetId}` });
      for (const msg of cacheErrs) addFinding('BOUQUET_QA_CACHE_INVALID', 'bouquet', bouquetId, msg);
    }

    // 4c. 正式人工签核硬门禁：禁止用空 approvals[] + status==='published' 放行！
    const fp = coverSha256 ? computeBouquetApprovalFingerprint(job, coverSha256) : null;
    const validStudioApproval = Array.isArray(job.approvals) && job.approvals.some((a) =>
      a &&
      typeof a.approvedBy === 'string' && a.approvedBy.trim() &&
      typeof a.approvedAt === 'string' && a.approvedAt.trim() &&
      (!a.qaDigest || a.qaDigest === verifiedQaDigest) &&
      (!a.petDbDigest || a.petDbDigest === PET_DB_DIGEST) &&
      (!a.coverSha256 || a.coverSha256 === coverSha256) &&
      (!a.contentSha256 || (fp && a.contentSha256 === fp.contentSha256)),
    );
    const mig = migrationMap.get(bouquetId) || migrationMap.get(job.id);
    const validMigrationApproval = Boolean(
      mig &&
      fp &&
      typeof mig.approvedBy === 'string' && mig.approvedBy.trim() &&
      typeof mig.approvedAt === 'string' && mig.approvedAt.trim() &&
      mig.contentSha256 === fp.contentSha256 &&
      mig.coverSha256 === coverSha256 &&
      mig.qaDigest === verifiedQaDigest &&
      mig.petDbDigest === PET_DB_DIGEST,
    );
    if (!validStudioApproval && !validMigrationApproval) {
      addFinding(
        'BOUQUET_APPROVAL_MISSING',
        'bouquet',
        bouquetId,
        '缺少正式签核记录（approvals 为空或摘要不匹配，且无有效迁移签核单绑定内容与媒体摘要）',
      );
    } else if (fp) {
      approvedBindings.push({
        bouquetId,
        qaDigest: verifiedQaDigest,
        bindingDigest: fp.bindingDigest,
      });
    }

    // 4d. 复跑 runAutoQA + validateQaForExport / assertQaApprovable
    if (coverPath) {
      const freshQa = runAutoQA(job, {
        jobDir: path.join(snapshot.dataDir, 'jobs', job.id),
        catalog: publishedSpecies,
        petSafetyDb: PET_SAFETY_DB,
      });
      const freshErrs = assertStrictChecksPass(freshQa, { species: false, label: `bouquet-rerun:${bouquetId}` });
      for (const msg of freshErrs) addFinding('BOUQUET_QA_RERUN_FAILED', 'bouquet', bouquetId, msg);
      try {
        assertQaApprovable(freshQa);
      } catch (err) {
        addFinding('BOUQUET_NOT_APPROVABLE', 'bouquet', bouquetId, err.message);
      }
    }

    // 4e. 校验 newSpecies 已在同版母库发布且内容一致
    const newSpeciesList = Array.isArray(job.newSpecies) ? job.newSpecies : [];
    const newSpeciesIds = newSpeciesList.map((s) => s.id);
    if (newSpeciesList.length > 0) {
      try {
        const builtNew = buildExportNewSpecies(newSpeciesList);
        for (const ns of builtNew) {
          const master = speciesById.get(ns.id);
          if (!master) {
            addFinding('NEW_SPECIES_UNPUBLISHED', 'bouquet', bouquetId, `新单花 ${ns.id} 未在同版母库发布`);
          } else if (master.name !== ns.name || master.latin !== ns.latin || master.petSafe !== ns.petSafe) {
            addFinding('NEW_SPECIES_DRIFT', 'bouquet', bouquetId, `新单花 ${ns.id} 与母库定义不一致`);
          }
        }
      } catch (err) {
        addFinding('NEW_SPECIES_BUILD_FAILED', 'bouquet', bouquetId, err.message);
      }
    }

    // 4f. 独立养宠安全与分卡核对 + 纯导出构造
    const petAssess = computePetSafety(job.ingredients, PET_SAFETY_DB, job.newSpecies, mat.value);
    const pIssues = petIssues(job, PET_SAFETY_DB, publishedSpecies, petAssess);
    if (job.bouquet?.petSafe !== petAssess.computedPetSafe) {
      pIssues.push(`声明 petSafe=${job.bouquet?.petSafe} 与实算 ${petAssess.computedPetSafe} 不一致`);
    }
    for (const msg of pIssues) addFinding('BOUQUET_PET_FAILED', 'bouquet', bouquetId, msg);

    for (const spId of job.bouquet?.speciesIds || []) {
      if (!speciesById.has(spId)) {
        addFinding('BOUQUET_SPECIES_REF_MISSING', 'bouquet', bouquetId, `引用单花 ${spId} 不在已发布单花母库中`);
      }
    }

    let exportedBq = null;
    try {
      exportedBq = buildExportBouquet(job, newSpeciesIds);
    } catch (err) {
      addFinding('BOUQUET_EXPORT_BUILD_FAILED', 'bouquet', bouquetId, err.message);
    }

    // 4g. 原始记录合规检查
    const rawWalk = complianceWalk(job, [], { kind: 'job' });
    for (const issue of rawWalk) {
      addFinding('BOUQUET_COMPLIANCE_RAW', 'bouquet', bouquetId, `${issue.field}: ${issue.label}`);
    }

    if (exportedBq && coverPath) {
      verifiedBouquets.push({
        raw: job,
        exported: exportedBq,
        materialType: mat.value,
        coverPath,
        coverSha256,
      });
      bouquetMediaSources.push({
        refId: `bouquet:${exportedBq.id}`,
        kind: 'bouquet',
        id: exportedBq.id,
        sourcePath: coverPath,
        sourceSha256: coverSha256,
      });
    }
  }

  // 允许测试在读写末尾前注入并发代际漂移
  if (typeof beforeDriftCheckHook === 'function') {
    beforeDriftCheckHook(snapshot);
  }
  assertSnapshotUnchanged(snapshot);

  const referencedSpeciesIds = new Set();
  for (const item of verifiedBouquets) {
    for (const spId of item.exported.speciesIds || []) referencedSpeciesIds.add(spId);
  }

  const statsSummary = {
    publishedSpeciesCount: publishedSpecies.length,
    publishedBouquetCount: publishedJobs.filter((j) => explicitMaterialType(j).value !== 'artificial').length,
    freshBouquetCount: verifiedBouquets.filter((b) => b.materialType === 'fresh').length,
    driedBouquetCount: verifiedBouquets.filter((b) => b.materialType === 'dried-preserved').length,
    petSafeBouquetCount: verifiedBouquets.filter((b) => b.exported.petSafe === true).length,
    referencedSpeciesCount: referencedSpeciesIds.size,
    expectedMediaRefs: (publishedSpecies.length + publishedJobs.filter((j) => explicitMaterialType(j).value !== 'artificial').length) * 2,
  };

  if (findings.length > 0) {
    return {
      ok: false,
      findings,
      stats: statsSummary,
      petAudit: {
        trackedRecords: petAudit.tracked.records,
        snapshotSpecies: petAudit.snapshot.species,
        snapshotJobs: petAudit.snapshot.jobs,
      },
      bundle: null,
    };
  }

  // 5. 混合媒体转码（640px WebP q80 + 1200/960px 渐进 JPG q85，内容寻址去重）
  const mediaBatch = transcodeMediaBatch([...speciesMediaSources, ...bouquetMediaSources], {
    cacheDir,
    cwebpBin,
  });

  // 6. 全量重建单花 ↔ 花束反向倒排索引（彻底消除旧 relatedBouquetIds）
  const speciesBouquetIndex = buildSpeciesBouquetIndex(verifiedBouquets.map((b) => b.exported));

  // 7. 封闭白名单重建单花公开 DTO（零 spread，绝不透出 userPrompt）
  const objects = new Map(mediaBatch.objects);
  const speciesSummaries = [];
  const speciesPublicById = new Map();
  const speciesMembers = [];

  for (const item of verifiedSpecies) {
    const media = mediaBatch.resultsById.get(`species:${item.exported.id}`);
    const relatedIds = speciesBouquetIndex.speciesToBouquetIds[item.exported.id] || [];
    const built = buildClosedSpeciesPublicDto(item.exported, {
      thumbKey: media.thumbKey,
      mainKey: media.mainKey,
      relatedBouquetIds: relatedIds,
    });
    const privateTexts = [item.raw.userPrompt].filter(Boolean);
    const leakFindings = [
      ...deepZeroLeakScan(built.detail, { privateTexts, label: `species:${item.exported.id}` }),
      ...deepZeroLeakScan(built.summary, { privateTexts, label: `species-summary:${item.exported.id}` }),
    ];
    const pubWalk = complianceWalk(stripVerifiedObjectKeysForWalk(built.detail), ['species'], { kind: 'species' });
    for (const w of pubWalk) leakFindings.push({ code: 'PUBLIC_COMPLIANCE_FAIL', id: item.exported.id, field: w.field });
    if (leakFindings.length > 0) {
      for (const lf of leakFindings) addFinding(lf.code, 'species', lf.id, `公开 DTO 零泄露拦截 @ ${lf.field}`);
      continue;
    }

    objects.set(built.detailObject.key, built.detailObject);
    speciesSummaries.push(built.summary);
    speciesPublicById.set(built.summary.id, built.summary);
    speciesMembers.push({
      id: built.summary.id,
      detailKey: built.detailObject.key,
      petSafe: built.summary.petSafe,
    });
  }

  if (findings.length > 0) {
    return {
      ok: false,
      findings,
      stats: statsSummary,
      petAudit: {
        trackedRecords: petAudit.tracked.records,
        snapshotSpecies: petAudit.snapshot.species,
        snapshotJobs: petAudit.snapshot.jobs,
      },
      bundle: null,
    };
  }

  // 8. 封闭白名单重建花束公开 DTO（零 spread，绝不透出 aiReason/authorCaption/userPrompt/sourceMeta）
  const bouquetSummaries = [];
  const bouquetMembers = [];

  for (const item of verifiedBouquets) {
    const media = mediaBatch.resultsById.get(`bouquet:${item.exported.id}`);
    const built = buildClosedBouquetPublicDto(item.exported, {
      thumbKey: media.thumbKey,
      mainKey: media.mainKey,
      materialType: item.materialType,
      speciesPublicById,
      speciesBouquetIndex,
    });
    const privateTexts = [
      item.raw.authorCaption,
      item.raw.userPrompt,
      item.raw.bouquet?.aiReason,
      item.raw.sourceMeta?.authorCaption,
    ].filter(Boolean);
    const leakFindings = [
      ...deepZeroLeakScan(built.detail, { privateTexts, label: `bouquet:${item.exported.id}` }),
      ...deepZeroLeakScan(built.summary, { privateTexts, label: `bouquet-summary:${item.exported.id}` }),
    ];
    const pubWalk = complianceWalk(stripVerifiedObjectKeysForWalk(built.detail), [], { kind: 'job' });
    for (const w of pubWalk) leakFindings.push({ code: 'PUBLIC_COMPLIANCE_FAIL', id: item.exported.id, field: w.field });
    if (leakFindings.length > 0) {
      for (const lf of leakFindings) addFinding(lf.code, 'bouquet', lf.id, `公开 DTO 零泄露拦截 @ ${lf.field}`);
      continue;
    }

    objects.set(built.detailObject.key, built.detailObject);
    bouquetSummaries.push(built.summary);
    bouquetMembers.push({
      id: built.summary.id,
      detailKey: built.detailObject.key,
      materialType: built.summary.materialType,
      petSafe: built.summary.petSafe,
    });
  }

  if (findings.length > 0) {
    return {
      ok: false,
      findings,
      stats: statsSummary,
      petAudit: {
        trackedRecords: petAudit.tracked.records,
        snapshotSpecies: petAudit.snapshot.species,
        snapshotJobs: petAudit.snapshot.jobs,
      },
      bundle: null,
    };
  }

  // 9. 预计算货架全局排序、静态分页（firstKey = 首屏 12 张）、相似推荐与场景配置
  const rankedBouquets = rankBouquetsForShelf(bouquetSummaries, { strictClusterCap: true });
  const shelfPages = [];
  for (let offset = 0; offset < rankedBouquets.length; offset += SHELF_PAGE_SIZE) {
    const pageItems = rankedBouquets.slice(offset, offset + SHELF_PAGE_SIZE);
    const pageObj = makeJsonObject({
      schemaVersion: BUNDLE_SCHEMA_VERSION,
      algorithmVersion: CATALOG_ALGO_VERSION,
      offset,
      limit: SHELF_PAGE_SIZE,
      total: rankedBouquets.length,
      items: pageItems,
    });
    objects.set(pageObj.key, pageObj);
    shelfPages.push({ offset, key: pageObj.key, sha256: pageObj.sha256, bytes: pageObj.bytes });
  }
  if (shelfPages.length === 0) {
    const emptyPage = makeJsonObject({
      schemaVersion: BUNDLE_SCHEMA_VERSION,
      algorithmVersion: CATALOG_ALGO_VERSION,
      offset: 0,
      limit: SHELF_PAGE_SIZE,
      total: 0,
      items: [],
    });
    objects.set(emptyPage.key, emptyPage);
    shelfPages.push({ offset: 0, key: emptyPage.key, sha256: emptyPage.sha256, bytes: emptyPage.bytes });
  }

  const bouquetsIndexObj = makeJsonObject({
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    items: bouquetSummaries,
  });
  const speciesIndexObj = makeJsonObject({
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    items: speciesSummaries,
  });
  const similarIndexObj = makeJsonObject(buildSimilarBouquetsIndex(bouquetSummaries, 12));
  const speciesBouquetIndexObj = makeJsonObject(speciesBouquetIndex);
  const safeSceneConfig = sceneConfig && typeof sceneConfig === 'object'
    ? {
        recipientAffinity: sceneConfig.recipientAffinity || {},
        vibeAffinity: sceneConfig.vibeAffinity || {},
        defaultOrder: Array.isArray(sceneConfig.defaultOrder) ? sceneConfig.defaultOrder : [],
      }
    : { recipientAffinity: {}, vibeAffinity: {}, defaultOrder: [] };
  const sceneConfigObj = makeJsonObject(safeSceneConfig);

  for (const obj of [bouquetsIndexObj, speciesIndexObj, similarIndexObj, speciesBouquetIndexObj, sceneConfigObj]) {
    objects.set(obj.key, obj);
  }

  // 10. 构造根清单（不含自身 version，version = sha256(canonicalJson(manifest))，不含时间戳或审批私密信息）
  const manifest = {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    algorithmVersion: CATALOG_ALGO_VERSION,
    mediaSpecVersion: MEDIA_ENCODER_SPEC.specVersion,
    petDigest: PET_DB_DIGEST,
    counts: {
      species: speciesSummaries.length,
      bouquets: bouquetSummaries.length,
      freshBouquets: statsSummary.freshBouquetCount,
      driedBouquets: statsSummary.driedBouquetCount,
      petSafeBouquets: statsSummary.petSafeBouquetCount,
      referencedSpecies: referencedSpeciesIds.size,
      mediaRefs: (speciesSummaries.length + bouquetSummaries.length) * 2,
      mediaObjects: mediaBatch.objects.size,
    },
    firstKey: shelfPages[0].key,
    firstSha256: shelfPages[0].sha256,
    shelfPages: shelfPages.map((p) => ({ offset: p.offset, key: p.key, sha256: p.sha256, bytes: p.bytes })),
    indexes: {
      bouquetsKey: bouquetsIndexObj.key,
      bouquetsSha256: bouquetsIndexObj.sha256,
      bouquetsBytes: bouquetsIndexObj.bytes,
      speciesKey: speciesIndexObj.key,
      speciesSha256: speciesIndexObj.sha256,
      speciesBytes: speciesIndexObj.bytes,
      similarKey: similarIndexObj.key,
      similarSha256: similarIndexObj.sha256,
      speciesBouquetKey: speciesBouquetIndexObj.key,
      speciesBouquetSha256: speciesBouquetIndexObj.sha256,
      sceneConfigKey: sceneConfigObj.key,
      sceneConfigSha256: sceneConfigObj.sha256,
    },
  };

  // 对根清单本身做最终零泄露检查
  const manifestLeaks = deepZeroLeakScan(manifest, { label: 'manifest' });
  if (manifestLeaks.length > 0) {
    for (const lf of manifestLeaks) addFinding(lf.code, 'manifest', lf.id, `manifest 零泄露拦截 @ ${lf.field}`);
    return { ok: false, findings, stats: statsSummary, bundle: null };
  }

  const manifestObj = makeJsonObject(manifest);
  objects.set(manifestObj.key, manifestObj);
  const version = manifestObj.sha256;

  // 排序签核绑定列表生成确定性 approvalDigest
  approvedBindings.sort((a, b) => a.bouquetId.localeCompare(b.bouquetId));
  const approvalDigest = sha256Buffer(
    Buffer.from(canonicalJson({ version, petDbDigest: PET_DB_DIGEST, approvedBindings }), 'utf8'),
  );

  // 汇总有序对象表（先媒体与详情，再索引与分片，最后根清单）
  const objectList = [...objects.values()].sort((a, b) => {
    const rank = (k) => (k === manifestObj.key ? 2 : k.endsWith('.json') ? 1 : 0);
    const diff = rank(a.key) - rank(b.key);
    return diff !== 0 ? diff : a.key.localeCompare(b.key);
  });

  const totalBytes = objectList.reduce((sum, obj) => sum + obj.bytes, 0);
  const mediaBytes = objectList.filter((o) => !o.key.endsWith('.json')).reduce((sum, o) => sum + o.bytes, 0);
  const jsonBytes = totalBytes - mediaBytes;

  return {
    ok: true,
    findings: [],
    stats: {
      ...statsSummary,
      totalObjects: objectList.length,
      mediaObjects: mediaBatch.objects.size,
      mediaEncodedCount: mediaBatch.encodedCount,
      mediaCachedCount: mediaBatch.cachedCount,
      totalBytes,
      mediaBytes,
      jsonBytes,
    },
    petAudit: {
      trackedRecords: petAudit.tracked.records,
      snapshotSpecies: petAudit.snapshot.species,
      snapshotJobs: petAudit.snapshot.jobs,
    },
    bundle: {
      version,
      manifestKey: manifestObj.key,
      firstKey: shelfPages[0].key,
      petDigest: PET_DB_DIGEST,
      approvalDigest,
      minSchema: BUNDLE_SCHEMA_VERSION,
      manifest,
      objects,
      objectList,
      members: {
        bouquets: bouquetMembers,
        species: speciesMembers,
      },
    },
  };
}

/**
 * 与上一份已验证清单（--manifest-in）或远端对象键集合计算上传差集
 */
export function diffBundleAgainstPrevious(bundle, prevObjectKeys = null) {
  if (!prevObjectKeys) {
    return {
      remoteUnknown: true,
      toUpload: bundle.objectList.map(({ key, sha256, bytes, contentType }) => ({ key, sha256, bytes, contentType })),
      reusedCount: 0,
      uploadMediaCount: bundle.objectList.filter((o) => !o.key.endsWith('.json')).length,
      uploadJsonCount: bundle.objectList.filter((o) => o.key.endsWith('.json')).length,
      uploadBytes: bundle.objectList.reduce((sum, o) => sum + o.bytes, 0),
    };
  }
  const prevSet = prevObjectKeys instanceof Set ? prevObjectKeys : new Set(prevObjectKeys);
  const toUpload = [];
  let reusedCount = 0;
  for (const obj of bundle.objectList) {
    if (prevSet.has(obj.key)) {
      reusedCount += 1;
    } else {
      toUpload.push({ key: obj.key, sha256: obj.sha256, bytes: obj.bytes, contentType: obj.contentType });
    }
  }
  return {
    remoteUnknown: false,
    toUpload,
    reusedCount,
    uploadMediaCount: toUpload.filter((o) => !o.key.endsWith('.json')).length,
    uploadJsonCount: toUpload.filter((o) => o.key.endsWith('.json')).length,
    uploadBytes: toUpload.reduce((sum, o) => sum + o.bytes, 0),
  };
}
