import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BOUQUET_BADGE_TONES,
  normalizeBouquetForm,
  BOUQUET_SUB_FILTER_VALUES,
  CURATION_ENUMS,
  EDITORIAL_BOOST_VALUES,
  EDITORIAL_FIELDS,
  editorialErrors,
  editorialFields,
  SPECIES_CATEGORIES,
  curationFields,
  deriveBouquetFields,
  deriveClusterKey,
  isHexOrb,
  isSafeRelativeMediaKey,
  normalizeIngredient,
  resolveMaterialType,
  validateFlowerSpecies,
} from '../shared/schema.mjs';
import {
  ASSETS_MOCK_DIR,
  CATALOG_SPECIES,
  getCatalogSpeciesById,
  getFloraBouquetById,
  findCatalogSpecies,
  resolveMockAsset,
} from './catalog.mjs';
import { redactSecrets } from './env.mjs';
import {
  DELPHINIUM_DRAFT,
  PET_SAFETY_DB,
  extractSpeciesDraft,
  normalizeUserPrompt,
  visionAnalyze,
} from './providers/vision.mjs';
import {
  generateCover,
  generateSpecimen,
  runMediaTool,
} from './providers/image.mjs';
import {
  PET_DB_DIGEST,
  computeQaDigest,
  computePetSafety,
  findPetRecord,
  runAutoQA,
  runSpeciesAutoQa,
} from './auto-qa.mjs';
import { resolveBouquetTaxonomy } from '../shared/catalog-algo.mjs';
import { currentPetRevision } from '../shared/pet-revision.mjs';
import { exportBouquet, exportSpeciesPackage, validateQaForExport } from './exporter.mjs';
import {
  SPECIES_MEDIA_SPECIMEN,
  isValidSpeciesId,
  pickSpeciesFields,
} from './species-store.mjs';
import { isJobQaFresh, nextRevision, readStudioPrefs } from './store.mjs';
import { computeBouquetApprovalFingerprint } from './bouquet-approval.mjs';
import { withFileTransaction } from './file-transaction.mjs';

const DEFAULT_SOURCE_NOTE = '用户上传参考图，已获授权用于 Flora Studio 标准化花束建档与展示。';
const DEFAULT_COPYRIGHT_NOTE = '参考图与生成素材仅用于 Flora 平台标准化图鉴与工作台展示，请确认素材授权范围。';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff']);

function nowIso() {
  return new Date().toISOString();
}

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function extFromNameOrMime(filename, mimeType) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (IMAGE_EXTS.has(ext) || ext === '.json') return ext;
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('gif')) return '.gif';
  return '.jpg';
}

function byteSize(buffer) {
  return Buffer.isBuffer(buffer) ? buffer.length : 0;
}

function mimeForExt(ext) {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function newJobId() {
  return `job-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function ensureJobDirs(jobDir) {
  fs.mkdirSync(path.join(jobDir, 'source'), { recursive: true });
  fs.mkdirSync(path.join(jobDir, 'media', 'cover'), { recursive: true });
  fs.mkdirSync(path.join(jobDir, 'media', 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(jobDir, 'media', 'species'), { recursive: true });
}

function jobPath(jobDir, relativePath) {
  if (!isSafeRelativeMediaKey(relativePath)) throw httpError(`路径不安全：${relativePath}`);
  const base = path.resolve(jobDir);
  const resolved = path.resolve(base, ...relativePath.split('/'));
  if (!resolved.startsWith(base + path.sep)) throw httpError(`路径越界：${relativePath}`, 400);
  return resolved;
}

function realpathOrNull(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

/** 读取任务内已有文件时额外校验 realpath，拒绝符号链接逃逸 */
function jobReadPath(jobDir, relativePath) {
  const abs = jobPath(jobDir, relativePath);
  if (!fs.existsSync(abs)) return abs;
  const baseReal = realpathOrNull(jobDir);
  const real = realpathOrNull(abs);
  if (!baseReal || !real || !(real === baseReal || real.startsWith(baseReal + path.sep))) {
    throw httpError(`路径越界（符号链接逃逸已拒绝）：${relativePath}`, 400);
  }
  return real;
}

function controlledResourceRoots(jobDir, dataDir) {
  const roots = [];
  const push = (value) => {
    if (!value) return;
    const resolved = path.resolve(value);
    const real = realpathOrNull(resolved) || resolved;
    if (!roots.includes(real)) roots.push(real);
  };
  push(jobDir);
  push(dataDir);
  push(path.dirname(path.dirname(path.resolve(jobDir))));
  push(ASSETS_MOCK_DIR);
  return roots;
}

function assertControlledAbsolutePath(candidate, roots, label) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return candidate;
  const real = realpathOrNull(path.resolve(candidate));
  if (!real) throw httpError(`${label} 绝对路径不存在或无法解析：${candidate}`, 400);
  for (const root of roots) {
    if (real === root || real.startsWith(root + path.sep)) return real;
  }
  throw httpError(`${label} 绝对路径越出任务数据/花鉴资源目录，已拒绝：${candidate}`, 400);
}

function writeJobFile(jobDir, relativePath, buffer) {
  const abs = jobPath(jobDir, relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  return abs;
}

/**
 * 运行时已发布单花词表解析（与 cloudbase-pack.mjs 100% 同源）：
 * - 当传入 speciesStore 时，仅取 status === 'published' 的实时母库记录；
 * - 未传入 speciesStore（如旧离线单测）时安全回退静态 CATALOG_SPECIES。
 */
export function resolvePublishedCatalog(speciesStore = null) {
  if (speciesStore && typeof speciesStore.listSpecies === 'function') {
    return speciesStore.listSpecies().filter((sp) => sp && sp.status === 'published');
  }
  return CATALOG_SPECIES;
}

function findPublishedSpeciesById(id, catalog = CATALOG_SPECIES) {
  if (!id || typeof id !== 'string') return null;
  if (catalog === CATALOG_SPECIES) return getCatalogSpeciesById(id);
  return catalog.find((sp) => sp && sp.id === id) || null;
}

function findPublishedSpecies(identifier, catalog = CATALOG_SPECIES) {
  if (!identifier) return null;
  if (catalog === CATALOG_SPECIES) return findCatalogSpecies(identifier);
  const key = String(identifier).trim();
  const byId = catalog.find((sp) => sp && sp.id === key);
  if (byId) return byId;
  const lower = key.toLowerCase();
  const byNameOrLatin = catalog.find(
    (sp) =>
      sp &&
      ((Array.isArray(sp.names) && sp.names.includes(key)) ||
        sp.name === key ||
        String(sp.latin || '').toLowerCase() === lower),
  );
  if (byNameOrLatin) return byNameOrLatin;
  const staticMatch = findCatalogSpecies(key);
  if (staticMatch) {
    return catalog.find((sp) => sp && sp.id === staticMatch.id) || null;
  }
  return null;
}

function verifyDepositedPublishedSpecies(job, speciesStore, config) {
  if (!speciesStore || resolveMaterialType(job) === 'artificial') return;
  const depositedIds = Array.isArray(job?.depositedSpeciesIds) ? job.depositedSpeciesIds : [];
  if (depositedIds.length === 0) return;
  const referencedIds = new Set(
    (Array.isArray(job?.ingredients) ? job.ingredients : [])
      .filter((item) => item && item.role !== 'wrapping' && item.speciesId)
      .map((item) => item.speciesId),
  );
  for (const id of depositedIds) {
    if (!id || !referencedIds.has(id)) continue;
    const existing = speciesStore.getSpecies(id);
    if (existing && (existing.status === 'published' || existing.status === 'approved')) {
      if (!speciesStore.findApprovedSpecimenPath(id, config)) {
        throw httpError('已发布单花 ' + id + ' 未通过母库标本与单花 QA 复验，禁止发布', 400);
      }
    }
  }
}

function catalogAssetCopy(job, jobDir, speciesId, speciesStore = null) {
  const species = getCatalogSpeciesById(speciesId);
  let sourcePath = species ? (species.imageExists ? species.imagePath : resolveMockAsset(species.imageKey)) : null;
  if ((!sourcePath || !fs.existsSync(sourcePath)) && speciesStore && typeof speciesStore.getSpecies === 'function') {
    const record = speciesStore.getSpecies(speciesId);
    if (record && record.status === 'published' && typeof speciesStore.getSpecimenPathIfExists === 'function') {
      sourcePath = speciesStore.getSpecimenPathIfExists(speciesId);
    }
  }
  if (!sourcePath || !fs.existsSync(sourcePath)) return null;
  const rel = `media/catalog/${speciesId}.jpg`;
  const abs = jobPath(jobDir, rel);
  if (!fs.existsSync(abs)) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(sourcePath, abs);
  }
  if (!job.media.catalogSpecies) job.media.catalogSpecies = {};
  job.media.catalogSpecies[speciesId] = rel;
  return rel;
}

function appendHistory(job, action, detail) {
  if (!job) return;
  if (!Array.isArray(job.history)) job.history = [];
  job.history.push({ at: nowIso(), action, detail: detail ? String(detail) : '' });
  if (job.history.length > 40) job.history = job.history.slice(-40);
}

function fallbackSpeciesFromIngredient(ingredient) {
  const id = /^[a-z0-9][a-z0-9-]{1,63}$/.test(String(ingredient.speciesId || ''))
    ? String(ingredient.speciesId)
    : 'new-species';
  const name = ingredient.name || id;
  const latin = ingredient.latin || name;
  const record = findPetRecord(id, name, latin, PET_SAFETY_DB);
  const base = {
    ...DELPHINIUM_DRAFT,
    id,
    name,
    latin,
    orb: ['#E7B8A8', '#F6E6E0', '#7FA883'],
    petSafe: record ? record.petSafe : false,
    petLabel: record?.petLabel || '养宠建议高处摆放',
    meaningShort: '清雅温柔',
    story: `${name}以自然舒展的姿态参与花束层次，清雅耐看，也把季节里温柔的光悄悄留在日常里。`,
    meaning: `${name}以自然线条与清雅色彩，为花束补上松弛的一笔。`,
    imageKey: '',
    reviewStatus: 'pending',
    needsReview: true,
  };
  return base;
}

function normalizeNewSpeciesList(job, rawList, ingredients, paletteFallback, catalog = CATALOG_SPECIES) {
  if (resolveMaterialType(job) === 'artificial') return [];
  const list = [];
  const byId = new Map();
  const register = (sp) => {
    if (!sp || typeof sp !== 'object') return;
    const id = /^[a-z0-9][a-z0-9-]{1,63}$/.test(String(sp.id || ''))
      ? String(sp.id)
      : slugifySpeciesId(sp.id || sp.name);
    const filled = {
      ...fallbackSpeciesFromIngredient({ speciesId: id, name: sp.name, latin: sp.latin }),
      ...sp,
      id,
      orb: isHexOrb(sp.orb) ? sp.orb.map((c) => String(c).toUpperCase()) : paletteFallback,
      imageKey: typeof sp.imageKey === 'string' && isSafeRelativeMediaKey(sp.imageKey) ? sp.imageKey : '',
      reviewStatus: sp.reviewStatus === 'confirmed' && sp.needsReview !== true ? 'confirmed' : 'pending',
      needsReview: sp.reviewStatus !== 'confirmed' || sp.needsReview === true,
    };
    if (byId.get(id)?.needsReview) {
      filled.reviewStatus = 'pending';
      filled.needsReview = true;
    }
    if (!byId.has(id)) {
      byId.set(id, filled);
      list.push(filled);
    } else {
      const merged = { ...byId.get(id), ...filled };
      byId.set(id, merged);
      const idx = list.findIndex((item) => item.id === id);
      if (idx >= 0) list[idx] = merged;
    }
  };
  for (const sp of rawList || []) register(sp);
  // 确保 ingredients 中所有新花材都有完整词条
  for (const ingredient of ingredients) {
    if (!ingredient || ingredient.role === 'wrapping') continue;
    const isCatalog = Boolean(findPublishedSpeciesById(ingredient.speciesId, catalog));
    if (isCatalog) {
      ingredient.isNewSpecies = false;
      continue;
    }
    if (!ingredient.speciesId) {
      const match = findPublishedSpecies(ingredient.name, catalog) || findPublishedSpecies(ingredient.latin, catalog);
      if (match) {
        ingredient.speciesId = match.id;
        ingredient.isNewSpecies = false;
        continue;
      }
    }
    ingredient.isNewSpecies = true;
    if (!byId.has(ingredient.speciesId)) {
      register(fallbackSpeciesFromIngredient(ingredient));
    }
  }
  // 仅保留被 ingredients 引用的新花材
  const referenced = new Set(
    ingredients
      .filter((item) => item && item.role !== 'wrapping' && item.isNewSpecies && item.speciesId)
      .map((item) => item.speciesId),
  );
  return list.filter((sp) => referenced.has(sp.id));
}

function slugifySpeciesId(value) {
  const slug = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length >= 2 ? slug.slice(0, 60) : `species-${crypto.randomBytes(2).toString('hex')}`;
}

function applyDerivedBouquetFields(job, options = {}) {
  if (job.bouquet) job.bouquet.form = normalizeBouquetForm(job.bouquet.form, job.bouquet.wrappingStyle);
  if (resolveMaterialType(job) === 'artificial') {
    // 工艺词不参与植物派生（包括按名称生成 speciesId 和匹配毒理记录）。
    const { stemsSummary, recipeSummary, form } = job.bouquet;
    const derived = {
      stems: [],
      speciesIds: [],
      stemsSummary: typeof stemsSummary === 'string' && stemsSummary.trim() ? stemsSummary : '仿真工艺花束',
      recipeSummary: {
        main: typeof recipeSummary?.main === 'string' && recipeSummary.main.trim()
          ? recipeSummary.main : '仿真工艺花材（不入花鉴）',
        secondary: recipeSummary?.secondary ?? '',
        foliage: recipeSummary?.foliage ?? '',
      },
    };
    Object.assign(job.bouquet, derived, {
      materialType: 'artificial',
      clusterKey: deriveClusterKey(form, job.ingredients, 'artificial'),
      petSafe: false,
    });
    job.suggestedPetSafe = false;
    return derived;
  }
  const catalog = Array.isArray(options.catalog) ? options.catalog : resolvePublishedCatalog(options.speciesStore);
  const context = {
    catalog,
    newSpecies: job.newSpecies || [],
    petSafetyDb: PET_SAFETY_DB,
    relatedBouquetIds: [job.id],
  };
  const derived = deriveBouquetFields(job.ingredients || [], context);
  const baseBouquet =
    job.origin === 'flora-base' && job.recipeEdited !== true
      ? getFloraBouquetById(
          typeof job.floraBaseId === 'string' && job.floraBaseId
            ? job.floraBaseId
            : String(job.id || '').startsWith('flora-')
              ? String(job.id).slice(6)
              : '',
        )
      : null;
  job.bouquet = {
    ...(job.bouquet || {}),
    ...derived,
    clusterKey: deriveClusterKey(job.bouquet?.form || '', derived.stems),
    stemsSummary: baseBouquet ? baseBouquet.stemsSummary : derived.stemsSummary,
    recipeSummary: baseBouquet
      ? JSON.parse(JSON.stringify(baseBouquet.recipeSummary))
      : derived.recipeSummary,
    id: job.id,
    coverImageKey: job.media?.cover || 'media/cover/cover.jpg',
  };
  const pet = computePetSafety(job.ingredients || [], PET_SAFETY_DB, job.newSpecies || [], resolveMaterialType(job));
  job.suggestedPetSafe = pet.computedPetSafe;
  if (options.initializePetSafe && typeof job.bouquet.petSafe !== 'boolean') {
    job.bouquet.petSafe = pet.computedPetSafe;
  }
  return derived;
}

async function materializeSpeciesAndIngredients(job, jobDir, config, draft, rawNewSpecies, options = {}) {
  if (resolveMaterialType(job) === 'artificial') {
    // 只保留人工明细供 QA 检查，禁止推断、复制标本或生成新物种。
    const items = Array.isArray(draft.ingredients) ? draft.ingredients : [];
    return { ingredients: items.filter(Boolean).map(normalizeIngredient), newSpecies: [] };
  }
  const catalog = Array.isArray(options.catalog) ? options.catalog : resolvePublishedCatalog(options.speciesStore);
  let ingredients = (draft.ingredients || [])
    .filter((item) => item && item.role !== 'wrapping')
    .map((item) => normalizeIngredient(item));
  // 先校正已有花材映射并复制标准图鉴白底图
  for (const ingredient of ingredients) {
    if (!ingredient) continue;
    const match =
      (ingredient.speciesId && findPublishedSpeciesById(ingredient.speciesId, catalog)) ||
      (!ingredient.speciesId && !ingredient.isNewSpecies
        ? findPublishedSpecies(ingredient.name, catalog) || findPublishedSpecies(ingredient.latin, catalog)
        : null);
    if (match) {
      ingredient.speciesId = match.id;
      ingredient.isNewSpecies = false;
      const copied = catalogAssetCopy(job, jobDir, match.id, options.speciesStore);
      if (copied) ingredient.imagePath = copied;
    }
  }
  const newSpecies = normalizeNewSpeciesList(
    job,
    rawNewSpecies,
    ingredients,
    isHexOrb(draft.orb) ? draft.orb : ['#E7B8A8', '#F6E6E0', '#7FA883'],
    catalog,
  );
  const roots = controlledResourceRoots(jobDir);
  for (const sp of newSpecies) {
    if (!sp || sp.imagePath === undefined || sp.imagePath === null || sp.imagePath === '') continue;
    if (typeof sp.imagePath !== 'string') throw httpError(`新花材「${sp.name || sp.id}」imagePath 必须是字符串`, 400);
    if (path.isAbsolute(sp.imagePath)) {
      sp.imagePath = assertControlledAbsolutePath(sp.imagePath, roots, `新花材「${sp.name || sp.id}」imagePath`);
    } else if (!isSafeRelativeMediaKey(sp.imagePath)) {
      throw httpError(`新花材「${sp.name || sp.id}」imagePath 不是安全相对路径`, 400);
    }
  }
  // 默认立即生成新花材 960x960 纯白标本图；当 deferNewSpeciesSpecimens=true 时记入待补单花池不卡流程
  const deferSpecimens = Boolean(options.deferNewSpeciesSpecimens);
  for (const sp of newSpecies) {
    if (deferSpecimens) {
      sp.specimenPending = true;
      sp.imageKey = '';
      sp.reviewStatus = 'pending';
      sp.needsReview = true;
      appendHistory(job, 'queue-pending-species', sp.id);
      continue;
    }
    const rel = `media/species/${sp.id}.jpg`;
    const outAbs = jobPath(jobDir, rel);
    const result = await generateSpecimen({
      config,
      species: sp,
      speciesId: sp.id,
      outPath: outAbs,
      isNewSpecies: true,
      userPrompt: job.userPrompt || '',
    });
    sp.specimenPending = false;
    sp.imageKey = rel;
    sp.reviewStatus = sp.reviewStatus === 'pending' ? 'pending' : 'confirmed';
    sp.needsReview = sp.reviewStatus === 'pending';
    job.media.species[sp.id] = rel;
    for (const ingredient of ingredients) {
      if (ingredient && ingredient.speciesId === sp.id) ingredient.imagePath = rel;
    }
    appendHistory(job, 'generate-specimen', `${sp.id}:${result.provider}`);
  }
  // 兜底：确保新花材图片已写回 ingredients
  for (const ingredient of ingredients) {
    if (!ingredient) continue;
    if (ingredient.isNewSpecies) {
      const sp = newSpecies.find((item) => item.id === ingredient.speciesId);
      if (sp) ingredient.imagePath = job.media.species[sp.id] || sp.imageKey || ingredient.imagePath;
    } else if (!ingredient.imagePath && ingredient.speciesId) {
      const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId, options.speciesStore);
      if (copied) ingredient.imagePath = copied;
    }
  }
  return { ingredients, newSpecies };
}

function buildBouquetFromDraft(job, draft, ingredients, newSpecies, options = {}) {
  const palette = isHexOrb(draft.orb) ? draft.orb.map((c) => String(c).toUpperCase()) : ['#F298B8', '#F2E3CA', '#77B678'];
  const form = normalizeBouquetForm(draft.form || 'bouquet', draft.wrappingStyle || job.bouquet?.wrappingStyle);
  const subFilters = Array.isArray(draft.subFilters)
    ? Array.from(new Set(draft.subFilters.filter((tag) => BOUQUET_SUB_FILTER_VALUES.includes(tag))))
    : [];
  const badgeTone = BOUQUET_BADGE_TONES.includes(draft.badgeTone) ? draft.badgeTone : 'blush';
  const artificial = resolveMaterialType(job) === 'artificial';
  job.bouquet = {
    id: job.id,
    shortName: String(draft.shortName || '').trim(),
    name: String(draft.name || '').trim(),
    form,
    ...curationFields(job.bouquet),
    ...(artificial ? { stemsSummary: draft.stemsSummary, recipeSummary: draft.recipeSummary } : {}),
    subFilters: subFilters.length > 0 ? subFilters : ['gentle'],
    orb: palette,
    toneLabel: String(draft.toneLabel || '柔粉奶白').trim(),
    badgeText: String(draft.badgeText || '应季主推').trim(),
    badgeTone,
    sizeSpec: String(draft.sizeSpec || draft.sizeLabel || '中号 · 约 30×38cm').trim(),
    vaseLife: String(draft.vaseLife || '瓶插花期 5–7 天').trim(),
    dailyLight: draft.dailyLight === true,
    petSafe: artificial ? false : typeof draft.petSafe === 'boolean'
      ? draft.petSafe : computePetSafety(ingredients, PET_SAFETY_DB, newSpecies, resolveMaterialType(job)).computedPetSafe,
    defaultGreeting: typeof draft.defaultGreeting === 'string' ? draft.defaultGreeting.trim() : '',
    aiReason: String(draft.aiReason || 'AI 根据参考图花材与配色生成的法式花束方案。').trim(),
    coverImageKey: job.media.cover,
  };
  applyDerivedBouquetFields(job, options);
  job.card = { ...(job.card || {}), greeting: job.bouquet.defaultGreeting };
}

function normalizeSourceMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pick = (k, max = 400) => {
    const v = raw[k];
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '';
  };
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => (typeof t === 'string' ? t.trim().slice(0, 60) : '')).filter(Boolean).slice(0, 30)
    : [];
  const meta = {
    platform: pick('platform', 40),
    handle: pick('handle', 80),
    // 机器值保留原始字节供 QA 严格核验，不能先截短、去空白或丢弃非字符串。
    ...(raw.postUrl !== undefined && raw.postUrl !== '' ? { postUrl: raw.postUrl } : {}),
    ...(raw.postCode !== undefined ? { postCode: raw.postCode } : {}),
    ...(raw.sourcePostCodes !== undefined ? { sourcePostCodes: raw.sourcePostCodes } : {}),
    authorCaption: pick('authorCaption', 2000),
    tags,
    collectedAt: pick('collectedAt', 60),
    ...curationFields(raw),
  };
  for (const [key, limit] of [['draftId', 128], ['blogger', 100], ['visualNotes', 2000]]) {
    const value = pick(key, limit);
    if (value) meta[key] = value;
  }
  if (typeof raw.hasPlushie === 'boolean') meta.hasPlushie = raw.hasPlushie;
  for (const key of ['slides', 'missingSpecies']) {
    if (!Array.isArray(raw[key])) continue;
    meta[key] = raw[key].slice(0, 100)
      .map((value) => typeof value === 'string' ? value.trim().slice(0, 160) : value)
      .filter((value) => typeof value === 'string' ? value.length > 0 : key === 'slides' && Number.isFinite(value));
  }
  if (!Object.values(meta).some((v) => Array.isArray(v) ? v.length : v !== '')) return null;
  return meta;
}

function makeJobRecord({ id, sourceNote, copyrightNote, userPrompt, authorCaption, sourceMeta }) {
  const timestamp = nowIso();
  const normalizedMeta = normalizeSourceMeta(sourceMeta);
  const captionText = normalizeUserPrompt(
    authorCaption ?? normalizedMeta?.authorCaption ?? '',
    2000,
  );
  return {
    id,
    createdAt: timestamp,
    updatedAt: timestamp,
    status: 'processing',
    sourceNote,
    copyrightNote,
    userPrompt: typeof userPrompt === 'string' ? userPrompt : '',
    authorCaption: captionText,
    sourceMeta: normalizedMeta,
    sourceFiles: [],
    referenceImages: [],
    ingredients: [],
    newSpecies: [],
    bouquet: {},
    media: {
      cover: 'media/cover/cover.jpg',
      coverThumb: 'media/cover/cover-600.jpg',
      species: {},
      catalogSpecies: {},
    },
    card: {},
    qa: null,
    suggestedPetSafe: null,
    rejections: [],
    approvals: [],
    exports: [],
    provenance: {
      sourceNote,
      copyrightNote,
      userPrompt: typeof userPrompt === 'string' ? userPrompt : '',
      authorCaption: captionText,
      sourceMeta: normalizedMeta,
      vision: { provider: 'demo', model: 'flora-vision-demo' },
      image: { provider: 'demo', model: 'flora-image-demo' },
      mode: 'demo',
      generatedNewSpecies: [],
      referenceFiles: [],
      history: [],
    },
    history: [],
  };
}

function updateProvenance(job, patch) {
  job.provenance = {
    ...(job.provenance || {}),
    ...patch,
    sourceNote: job.sourceNote,
    copyrightNote: job.copyrightNote,
    userPrompt: typeof job.userPrompt === 'string' ? job.userPrompt : '',
    authorCaption: typeof job.authorCaption === 'string' ? job.authorCaption : '',
    sourceMeta: job.sourceMeta || null,
    generatedNewSpecies: (job.newSpecies || []).map((sp) => ({ id: sp.id, name: sp.name, latin: sp.latin })),
    referenceFiles: (job.sourceFiles || []).map((item) => ({
      name: item.name || path.basename(item.path || ''),
      role: item.role || 'reference',
      path: item.path,
      bytes: item.bytes ?? null,
      sha256: item.sha256 || null,
    })),
  };
}

async function runNewJobPipeline(job, { store, config, jobDir, options = {}, seed = null, speciesStore = null, directCoverAbs = '', prefilled = null }) {
  ensureJobDirs(jobDir);
  const catalog = resolvePublishedCatalog(speciesStore);
  const referenceAbs = (job.referenceImages || []).map((rel) => jobReadPath(jobDir, rel));
  const analysisImages = directCoverAbs && fs.existsSync(directCoverAbs)
    ? [directCoverAbs, ...referenceAbs]
    : referenceAbs;
  let visionResult;
  try {
    visionResult = await visionAnalyze({
      imagePaths: analysisImages,
      config,
      catalog,
      userPrompt: job.userPrompt || '',
      authorCaption: job.authorCaption || '',
    });
  } catch (error) {
    throw httpError(redactSecrets(error.message, config), 502);
  }
  let draft = visionResult.draft || {};
  let rawNewSpecies = visionResult.newSpecies || draft.newSpecies || [];
  if (seed?.draft) {
    draft = { ...draft, ...seed.draft };
    rawNewSpecies = seed.newSpecies || seed.draft.newSpecies || rawNewSpecies;
  }
  if (prefilled?.bouquet) {
    draft = { ...draft, ...prefilled.bouquet };
  }
  if (prefilled?.ingredients) {
    draft = { ...draft, ingredients: prefilled.ingredients };
    rawNewSpecies = seed?.newSpecies ?? seed?.draft?.newSpecies ?? [];
  }
  const suppliedSpecies = prefilled?.newSpecies ?? prefilled?.bouquet?.newSpecies;
  if (Array.isArray(suppliedSpecies)) rawNewSpecies = suppliedSpecies;
  if (prefilled?.nameHint && !prefilled?.bouquet?.name) {
    const cleanName = String(prefilled.nameHint).trim().slice(0, 40);
    if (cleanName) {
      draft = {
        ...draft,
        name: cleanName,
        shortName: Array.from(cleanName).slice(0, 10).join(''),
      };
    }
  }
  job.provenance.vision = { provider: visionResult.provider, model: visionResult.model };
  job.provenance.mode = visionResult.mode === 'live' ? 'live' : config.mode === 'live' ? 'live' : 'demo';
  job.provenance.dominantColor = visionResult.dominantColor || null;

  // 在任何母库查找前确定材质，后续构建花束复用同一份策展字段。
  job.bouquet = { ...curationFields(job.sourceMeta), ...curationFields(draft) };
  if (resolveMaterialType(job) === 'artificial') {
    // 识图输出含自动生成的植物配方和花期，即使手工传入空配料也不能沿用。
    const manual = { ...seed?.draft, ...prefilled?.bouquet };
    draft.ingredients = prefilled?.ingredients ?? manual.ingredients ?? [];
    draft.stemsSummary = manual.stemsSummary;
    draft.recipeSummary = manual.recipeSummary;
    draft.vaseLife = manual.vaseLife || '仿真工艺花材，无自然花期';
    draft.aiReason = manual.aiReason || '仿真工艺花束，按配色与造型搭配。';
  }
  const { ingredients, newSpecies } = await materializeSpeciesAndIngredients(
    job,
    jobDir,
    config,
    draft,
    rawNewSpecies,
    { deferNewSpeciesSpecimens: Boolean(options.deferNewSpeciesSpecimens), catalog, speciesStore },
  );
  job.ingredients = ingredients;
  job.newSpecies = newSpecies;

  // 1) 成品主图与缩略图：若用户已直传棚拍成品图则无白边原画幅直接标准化，否则回退生图通道
  const coverOut = jobPath(jobDir, job.media.cover);
  const thumbOut = jobPath(jobDir, job.media.coverThumb);
  if (directCoverAbs && fs.existsSync(directCoverAbs)) {
    runMediaTool(
      ['normalize-cover', '--input', directCoverAbs, '--out-main', coverOut, '--out-thumb', thumbOut],
      { config },
    );
    job.provenance.image = { provider: 'direct-upload', model: 'studio-finished' };
    appendHistory(job, 'direct-cover-upload', 'normalize-cover (zero-border)');
  } else {
    const firstRefAbs = referenceAbs[0];
    if (!firstRefAbs || !fs.existsSync(firstRefAbs)) throw httpError('缺少可读取的成品图或参考图', 400);
    const coverResult = await generateCover({
      config,
      referencePath: firstRefAbs,
      referencePaths: referenceAbs,
      outMainPath: coverOut,
      outThumbPath: thumbOut,
      userPrompt: job.userPrompt || '',
    });
    job.provenance.image = { provider: coverResult.provider, model: coverResult.model };
    job.provenance.mode = coverResult.mode === 'live' ? 'live' : job.provenance.mode;
    appendHistory(job, 'generate-cover', `${coverResult.provider}/${coverResult.action}`);
  }

  // 2) 派生字段与草稿元数据（已移除爆炸拆解图）
  buildBouquetFromDraft(job, draft, ingredients, newSpecies, { catalog, speciesStore });
  job.card = { ...(job.card || {}), greeting: job.bouquet.defaultGreeting };
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  job.status = qa.summary.canApprove ? 'ready_for_review' : 'needs_attention';
  job.updatedAt = nextRevision(job.updatedAt);
  return job;
}

function validateUploadImage(file, label = '参考图') {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw httpError(`${label}文件为空`, 400);
  }
  const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
  if (!IMAGE_EXTS.has(ext)) {
    // 允许未知扩展名但用魔数兜底判断
  }
  const b = file.buffer;
  const isJpeg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
  const isPng = b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e;
  const isWebp = b.length > 12 && b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP';
  const isGif = b.length > 6 && b.slice(0, 3).toString('ascii') === 'GIF';
  if (!isJpeg && !isPng && !isWebp && !isGif) {
    throw httpError(`${label}不是受支持的图片格式（JPEG / PNG / WebP / GIF）`, 400);
  }
}

/**
 * 创建新任务并立即跑通完整流水线（同步返回完成结果）
 */
export async function createJob({ store, config, input = {}, speciesStore = null }) {
  const coverImage = input.coverImage || null;
  const refInput = Array.isArray(input.referenceImages) ? input.referenceImages : [];
  const legacyImages = Array.isArray(input.images) ? input.images : [];
  const references = coverImage ? [...refInput, ...legacyImages] : legacyImages;
  if (!coverImage && (references.length < 1 || references.length > 12)) {
    throw httpError('请上传 1 张正面成品图（或 1–12 张参考图）', 400);
  }
  if (references.length > 12) throw httpError('原帖参考图最多上传 12 张', 400);
  if (coverImage) validateUploadImage(coverImage, '正面成品图');
  for (const image of references) validateUploadImage(image, '参考图');
  const userPrompt = normalizeUserPrompt(input.userPrompt ?? input.prompt ?? input.user_prompt);
  const authorCaption = normalizeUserPrompt(
    input.authorCaption ?? input.author_caption ?? input.sourceMeta?.authorCaption ?? '',
    2000,
  );
  const sourceMeta = input.sourceMeta ?? input.source_meta ?? null;
  const sourceNote =
    typeof input.sourceNote === 'string' && input.sourceNote.trim()
      ? input.sourceNote.trim()
      : DEFAULT_SOURCE_NOTE;
  const copyrightNote =
    typeof input.copyrightNote === 'string' && input.copyrightNote.trim()
      ? input.copyrightNote.trim()
      : DEFAULT_COPYRIGHT_NOTE;
  let jobId = input.jobId || newJobId();
  if (typeof jobId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(jobId)) {
    throw httpError('任务 ID 不合法', 400);
  }
  while (store.hasJob(jobId)) jobId = newJobId();
  const job = makeJobRecord({ id: jobId, sourceNote, copyrightNote, userPrompt, authorCaption, sourceMeta });
  const jobDir = store.ensureJobDir(jobId);
  fs.rmSync(jobDir, { recursive: true, force: true });
  store.ensureJobDir(jobId);
  ensureJobDirs(jobDir);
  let directCoverAbs = '';
  if (coverImage) {
    const ext = extFromNameOrMime(coverImage.filename || coverImage.name, coverImage.mimeType);
    const rel = `source/cover-upload${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
    directCoverAbs = writeJobFile(jobDir, rel, coverImage.buffer);
    job.sourceFiles.push({
      role: 'cover-upload',
      name: path.basename(String(coverImage.filename || coverImage.name || rel)),
      path: rel,
      mimeType: coverImage.mimeType || mimeForExt(ext),
      bytes: byteSize(coverImage.buffer),
      sha256: sha256Buffer(coverImage.buffer),
    });
  }
  // 写参考图（仅原帖对照图，不把成品图混进参考列表）
  const refs = [];
  for (let i = 0; i < references.length; i += 1) {
    const file = references[i];
    const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
    const rel = `source/reference-${String(i + 1).padStart(2, '0')}${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
    writeJobFile(jobDir, rel, file.buffer);
    const entry = {
      role: 'reference',
      name: path.basename(String(file.filename || file.name || rel)),
      path: rel,
      mimeType: file.mimeType || mimeForExt(ext),
      bytes: byteSize(file.buffer),
      sha256: sha256Buffer(file.buffer),
    };
    job.sourceFiles.push(entry);
    refs.push(rel);
  }
  job.referenceImages = refs;
  store.createJob(structuredClone(job));
  try {
    await runNewJobPipeline(job, {
      store,
      config,
      jobDir,
      options: input.options || {},
      seed: input.seed || null,
      speciesStore,
      directCoverAbs,
      prefilled: {
        nameHint: input.nameHint || '',
        bouquet: {
          ...input.prefilledBouquet,
          ...curationFields(input),
          ...(input.prefilledBouquet?.materialType ? { materialType: input.prefilledBouquet.materialType } : {}),
        },
        ingredients: input.prefilledIngredients || null,
        newSpecies: input.prefilledNewSpecies ?? input.newSpecies,
      },
    });
    if (input.seed?.autoApprove) {
      store.saveJob(job);
      const approved = await approveJob({
        store,
        config,
        jobId: job.id,
        approver: input.seed.approver || 'Flora Studio 示例终审',
        note: input.seed.approveNote || '示例任务终审签核并导出标准资产包',
        speciesStore,
      });
      return approved.job;
    }
    store.saveJob(job);
    return job;
  } catch (error) {
    job.status = 'failed';
    job.error = redactSecrets(error.message || String(error), config);
    job.updatedAt = nextRevision(job.updatedAt);
    appendHistory(job, 'failed', job.error);
    store.saveJob(job);
    throw error;
  }
}

function getJobForMutation(store, jobId) {
  const job = store.getJob(jobId);
  if (!job) throw httpError(`任务不存在：${jobId}`, 404);
  return structuredClone(job);
}

function syncMediaLinks(job) {
  job.bouquet = job.bouquet || {};
  job.bouquet.id = job.id;
  job.bouquet.coverImageKey = job.media.cover;
}

function syncExistingIngredientAssets(job, jobDir, ingredients, { catalog = CATALOG_SPECIES, speciesStore = null } = {}) {
  for (const ingredient of ingredients) {
    if (!ingredient || ingredient.role === 'wrapping') {
      if (ingredient && ingredient.role === 'wrapping' && !ingredient.imagePath) ingredient.imagePath = '';
      continue;
    }
    if (ingredient.isNewSpecies) {
      const sp = (job.newSpecies || []).find((item) => item.id === ingredient.speciesId);
      if (sp) {
        const rel = job.media.species?.[sp.id] || sp.imageKey || ingredient.imagePath || '';
        if (rel) {
          ingredient.imagePath = rel;
          if (sp.imageKey && isSafeRelativeMediaKey(sp.imageKey)) job.media.species[sp.id] = rel;
        }
      }
      continue;
    }
    if (!ingredient.speciesId && !ingredient.isNewSpecies) {
      const match = findPublishedSpecies(ingredient.name, catalog) || findPublishedSpecies(ingredient.latin, catalog);
      if (match) {
        ingredient.speciesId = match.id;
        ingredient.isNewSpecies = false;
      }
    }
    if (ingredient.speciesId && findPublishedSpeciesById(ingredient.speciesId, catalog)) {
      if (!ingredient.imagePath || !isSafeRelativeMediaKey(ingredient.imagePath)) {
        const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId, speciesStore);
        if (copied) ingredient.imagePath = copied;
      } else {
        const abs = jobReadPath(jobDir, ingredient.imagePath);
        if (!fs.existsSync(abs)) {
          const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId, speciesStore);
          if (copied) ingredient.imagePath = copied;
        }
      }
    }
  }
  return ingredients;
}

export function updateJobSizeTier(store, id, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      !Object.hasOwn(payload, 'sizeTierOverride') || Object.keys(payload).length !== 1) {
    throw httpError('必须且只能提供 sizeTierOverride');
  }
  return store.saveJobSizeTier(id, payload.sizeTierOverride);
}

/** 主推排期整体替换，不能夹带业务字段，也不能替代普通 PATCH 的预审。 */
export function updateJobEditorial(store, id, payload) {
  const job = getJobForMutation(store, id);
  if (!job.bouquet) throw httpError('任务尚未生成花束');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      !EDITORIAL_BOOST_VALUES.includes(payload.editorialBoost) || Object.keys(payload).some(key => !EDITORIAL_FIELDS.includes(key))) {
    throw httpError('必须提供 editorialBoost，且只能附带主推起止日期');
  }
  const { editorialBoost } = payload;
  if (editorialBoost > 0 && [job.bouquet, job, job.sourceMeta, job.provenance?.sourceMeta]
    .some(source => source?.materialType === 'artificial')) {
    throw Object.assign(httpError('仿真花束不能设置主推'), { code: 'ARTIFICIAL_EDITORIAL_FORBIDDEN' });
  }
  // 取消主推时允许客户端回传原排期，但仍拒绝非法日期及倒置区间。
  const errors = editorialErrors(payload, { clearing: editorialBoost === 0 });
  if (errors.length) throw httpError(errors.map(e => e.message).join('；'));
  const before = { editorialBoost: 0, ...editorialFields(job.bouquet) };
  const fields = editorialFields(payload);
  const after = { editorialBoost, ...fields };
  appendHistory(job, 'editorial_updated', JSON.stringify({ before, after }));
  return store.saveJobEditorial({
    id, bouquet: fields, history: job.history, updatedAt: nextRevision(job.updatedAt),
  });
}

/**
 * 人工行内编辑：即时重算派生字段、建议猫狗安全，并重跑 Auto-QA
 */
export function patchJob({ store, config, jobId, patch = {}, speciesStore = null }) {
  // 校验失败时不得把已修改的配料、新物种或来源留在内存中的任务上。
  const job = getJobForMutation(store, jobId);
  const wasArtificial = resolveMaterialType(job) === 'artificial';
  const jobDir = store.jobDir(jobId);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw httpError('PATCH 请求体必须是对象', 400);
  const body = patch;
  const bouquetPatch = body.bouquet && typeof body.bouquet === 'object' && !Array.isArray(body.bouquet) ? body.bouquet : {};

  // 1) ingredients
  const rawIngredients = Array.isArray(body.ingredients)
    ? body.ingredients
    : Array.isArray(bouquetPatch.ingredients)
      ? bouquetPatch.ingredients
      : null;
  if (rawIngredients) {
    const roots = controlledResourceRoots(jobDir, store.dataDir);
    const existingIngredients = Array.isArray(job.ingredients) ? job.ingredients : [];
    job.recipeEdited = true;
    job.ingredients = rawIngredients
      .filter((raw) => !(raw && typeof raw === 'object' && raw.role === 'wrapping'))
      .map((raw, index) => {
      if (!raw || typeof raw !== 'object') throw httpError(`ingredients[${index}] 必须是对象`, 400);
      const existing =
        existingIngredients.find((item) => item && raw.id && item.id === raw.id) ||
        existingIngredients.find(
          (item) => item && raw.speciesId && item.speciesId === raw.speciesId && raw.role === item.role,
        ) ||
        existingIngredients.find((item) => item && raw.speciesId && item.speciesId === raw.speciesId);
      const merged = normalizeIngredient({ ...(existing || {}), ...raw });
      if (!raw.imagePath && existing?.imagePath) merged.imagePath = existing.imagePath;
      if (merged.imagePath && typeof merged.imagePath === 'string' && path.isAbsolute(merged.imagePath)) {
        merged.imagePath = assertControlledAbsolutePath(
          merged.imagePath,
          roots,
          `花材明细「${merged.name || merged.speciesId || index}」imagePath`,
        );
      }
      if (raw.petSafe !== undefined) merged.petSafe = raw.petSafe;
      if (raw.petLabel !== undefined) merged.petLabel = raw.petLabel;
      return merged;
    });
  }

  // 2) newSpecies
  const rawNewSpeciesInput = body.newSpecies !== undefined ? body.newSpecies : bouquetPatch.newSpecies;
  if (rawNewSpeciesInput !== undefined) {
    const roots = controlledResourceRoots(jobDir, store.dataDir);
    const incoming = Array.isArray(rawNewSpeciesInput)
      ? rawNewSpeciesInput
      : rawNewSpeciesInput && typeof rawNewSpeciesInput === 'object'
        ? [rawNewSpeciesInput]
        : null;
    if (!incoming) throw httpError('newSpecies 必须是数组或对象', 400);
    const existingList = Array.isArray(job.newSpecies) ? job.newSpecies : [];
    const map = new Map(existingList.map((sp) => [sp.id, sp]));
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') throw httpError('newSpecies 条目必须是对象', 400);
      const existing =
        (raw.id && map.get(raw.id)) ||
        existingList.find((sp) => sp && raw.name && sp.name === raw.name) ||
        null;
      const id = raw.id || existing?.id || slugifySpeciesId(raw.name);
      const merged = { ...(existing || {}), ...raw, id };
      if (!merged.imageKey) merged.imageKey = job.media.species?.[id] || existing?.imageKey || '';
      if (merged.imagePath !== undefined && merged.imagePath !== null && merged.imagePath !== '') {
        if (typeof merged.imagePath !== 'string') {
          throw httpError(`新花材「${merged.name || id}」imagePath 必须是字符串`, 400);
        }
        if (path.isAbsolute(merged.imagePath)) {
          merged.imagePath = assertControlledAbsolutePath(
            merged.imagePath,
            roots,
            `新花材「${merged.name || id}」imagePath`,
          );
        } else if (!isSafeRelativeMediaKey(merged.imagePath)) {
          throw httpError(`新花材「${merged.name || id}」imagePath 不是安全相对路径`, 400);
        }
      }
      if (raw.reviewStatus === undefined && raw.needsReview !== undefined) {
        merged.reviewStatus = raw.needsReview ? 'pending' : 'confirmed';
      }
      if (merged.reviewStatus === undefined) merged.reviewStatus = existing?.reviewStatus || 'confirmed';
      if (merged.reviewStatus === 'pending') merged.needsReview = true;
      else if (raw.needsReview !== true) merged.needsReview = false;
      map.set(id, merged);
    }
    job.newSpecies = Array.from(map.values());
  }

  // 3) 花束字段 / 贺卡 / 来源备注
  const fieldWhitelist = [
    'shortName',
    'name',
    'form',
    'subFilters',
    'orb',
    'toneLabel',
    'badgeText',
    'badgeTone',
    'sizeSpec',
    'vaseLife',
    'dailyLight',
    'petSafe',
    'defaultGreeting',
    'aiReason',
    ...Object.keys(CURATION_ENUMS),
  ];
  const nextBouquet = { ...(job.bouquet || {}) };
  if (body.sourceMeta !== undefined || body.source_meta !== undefined) {
    const meta = normalizeSourceMeta(body.sourceMeta ?? body.source_meta);
    // 仅同步尚未人工覆盖的来源字段，避免重传来源信息抹掉已审校值。
    for (const [key, value] of Object.entries(curationFields(meta))) {
      if (!nextBouquet[key] || nextBouquet[key] === job.sourceMeta?.[key]) nextBouquet[key] = value;
    }
    job.sourceMeta = meta;
  }
  for (const key of fieldWhitelist) {
    if (bouquetPatch[key] !== undefined) nextBouquet[key] = bouquetPatch[key];
    if (body[key] !== undefined) nextBouquet[key] = body[key];
  }
  if (bouquetPatch.materialType !== undefined) nextBouquet.materialType = bouquetPatch.materialType;
  const artificial = resolveMaterialType({ ...job, bouquet: nextBouquet }) === 'artificial';
  if (artificial) {
    if (rawNewSpeciesInput !== undefined && (!Array.isArray(rawNewSpeciesInput) || rawNewSpeciesInput.length)) {
      throw httpError('仿真工艺花束不得添加 newSpecies', 400);
    }
    job.newSpecies = [];
    for (const key of ['stemsSummary', 'recipeSummary']) {
      nextBouquet[key] = bouquetPatch[key] ?? body[key] ?? (wasArtificial ? nextBouquet[key] : undefined);
    }
  }
  const greetingPatch = body.greeting !== undefined ? body.greeting : bouquetPatch.greeting;
  if (greetingPatch !== undefined) nextBouquet.defaultGreeting = greetingPatch;
  const cardPatch =
    body.card && typeof body.card === 'object' && !Array.isArray(body.card)
      ? body.card
      : bouquetPatch.card && typeof bouquetPatch.card === 'object' && !Array.isArray(bouquetPatch.card)
        ? bouquetPatch.card
        : null;
  if (cardPatch) {
    job.card = { ...(job.card || {}), ...cardPatch };
    if (cardPatch.greeting !== undefined) nextBouquet.defaultGreeting = cardPatch.greeting;
  } else if (greetingPatch !== undefined) {
    job.card = { ...(job.card || {}), greeting: greetingPatch };
  }
  // 普通编辑将花束改为容器时清掉原档位，避免跨类残留。
  if (nextBouquet.sizeTierOverride && resolveBouquetTaxonomy(nextBouquet).primaryForm !== 'bouquet') {
    delete nextBouquet.sizeTierOverride;
  }
  job.bouquet = nextBouquet;
  if (body.userPrompt !== undefined || body.prompt !== undefined || body.user_prompt !== undefined) {
    job.userPrompt = normalizeUserPrompt(body.userPrompt ?? body.prompt ?? body.user_prompt);
  }
  if (body.authorCaption !== undefined || body.author_caption !== undefined) {
    job.authorCaption = normalizeUserPrompt(body.authorCaption ?? body.author_caption, 2000);
  }
  if (body.sourceNote !== undefined) job.sourceNote = String(body.sourceNote);
  if (body.copyrightNote !== undefined) job.copyrightNote = String(body.copyrightNote);
  // 4) 新花材图片路径与已删除图鉴图片校正
  if (Array.isArray(job.newSpecies)) {
    for (const sp of job.newSpecies) {
      if (!sp.id) continue;
      const mediaRel = job.media.species?.[sp.id];
      if (mediaRel) sp.imageKey = mediaRel;
    }
  }
  const catalog = resolvePublishedCatalog(speciesStore);
  if (!job.media.catalogSpecies) job.media.catalogSpecies = {};
  if (!artificial) syncExistingIngredientAssets(job, jobDir, job.ingredients || [], { catalog, speciesStore });
  // 新加入的新花材如果缺少图片，给出清晰 QA 阻断（不静默伪造）
  syncMediaLinks(job);
  applyDerivedBouquetFields(job, { catalog, speciesStore });
  if (!job.card) job.card = { greeting: job.bouquet.defaultGreeting };
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nextRevision(job.updatedAt);
  appendHistory(job, 'patch', `status=${job.status}; petSafe=${job.bouquet.petSafe}; suggested=${qa.computedPetSafe}`);
  store.saveJob(job);
  return job;
}

export async function regenerateAsset({ store, config, jobId, target, speciesId, userPrompt, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const validTargets = ['cover', 'specimen'];
  if (!validTargets.includes(target)) {
    throw httpError(`target 仅支持 ${validTargets.join(' / ')}`, 400);
  }
  if (userPrompt !== undefined && userPrompt !== null) {
    job.userPrompt = normalizeUserPrompt(userPrompt);
  }
  ensureJobDirs(jobDir);
  const referenceAbs = (job.referenceImages || [])
    .map((rel) => jobReadPath(jobDir, rel))
    .filter((abs) => fs.existsSync(abs));
  let artifact = null;
  if (target === 'cover') {
    if (referenceAbs.length === 0) throw httpError('任务缺少可用的参考图，无法重抽主图', 400);
    artifact = await generateCover({
      config,
      referencePath: referenceAbs[0],
      referencePaths: referenceAbs,
      outMainPath: jobPath(jobDir, job.media.cover),
      outThumbPath: jobPath(jobDir, job.media.coverThumb),
      userPrompt: job.userPrompt || '',
    });
    job.provenance.image = { provider: artifact.provider, model: artifact.model };
    appendHistory(job, 'regenerate', 'cover');
  } else if (target === 'specimen') {
    const newSpeciesList = Array.isArray(job.newSpecies) ? job.newSpecies : [];
    let id = speciesId || newSpeciesList[0]?.id;
    if (!id) {
      id = (job.ingredients || []).find((item) => item && item.role !== 'wrapping' && item.speciesId)?.speciesId;
    }
    if (!id) throw httpError('specimen 重抽需要 speciesId', 400);
    const newSp = newSpeciesList.find((sp) => sp.id === id) || null;
    const ingredient = (job.ingredients || []).find((item) => item && item.speciesId === id) || null;
    const catalogSp = findPublishedSpeciesById(id, resolvePublishedCatalog(speciesStore));
    if (!newSp && !ingredient && !catalogSp) throw httpError(`未找到花材：${id}`, 404);
    const species =
      newSp ||
      catalogSp || {
        id,
        name: ingredient?.name || id,
        latin: ingredient?.latin || '',
        orb: ingredient?.orb || ['#E7B8A8', '#F6E6E0', '#7FA883'],
      };
    const outRel = newSp ? `media/species/${id}.jpg` : `media/catalog/${id}.jpg`;
    let referencePath = null;
    if (!newSp) {
      if (ingredient?.imagePath && isSafeRelativeMediaKey(ingredient.imagePath)) {
        const candidate = jobReadPath(jobDir, ingredient.imagePath);
        if (fs.existsSync(candidate)) referencePath = candidate;
      }
      if (!referencePath && catalogSp?.imageExists) referencePath = catalogSp.imagePath;
    } else if (ingredient?.imagePath && isSafeRelativeMediaKey(ingredient.imagePath)) {
      const candidate = jobReadPath(jobDir, ingredient.imagePath);
      if (fs.existsSync(candidate)) referencePath = candidate;
    }
    const outAbs = jobPath(jobDir, outRel);
    artifact = await generateSpecimen({
      config,
      species,
      speciesId: id,
      outPath: outAbs,
      referencePath,
      isNewSpecies: Boolean(newSp),
      userPrompt: job.userPrompt || '',
    });
    if (newSp) {
      newSp.specimenPending = false;
      newSp.imageKey = outRel;
      job.media.species[id] = outRel;
    } else {
      job.media.catalogSpecies[id] = outRel;
    }
    for (const item of job.ingredients || []) {
      if (item && item.speciesId === id) item.imagePath = outRel;
    }
    job.provenance.image = { provider: artifact.provider, model: artifact.model };
    appendHistory(job, 'regenerate', `specimen:${id}`);
  }
  const catalog = resolvePublishedCatalog(speciesStore);
  syncMediaLinks(job);
  applyDerivedBouquetFields(job, { catalog, speciesStore });
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nextRevision(job.updatedAt);
  store.saveJob(job);
  return { job, artifact };
}

export async function replaceJobImage({ store, config, jobId, target, speciesId, file, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const catalog = resolvePublishedCatalog(speciesStore);
  const validTargets = ['cover', 'specimen'];
  if (!validTargets.includes(target)) {
    throw httpError(`target 仅支持 ${validTargets.join(' / ')}`, 400);
  }
  validateUploadImage(file, '替换图片');
  ensureJobDirs(jobDir);
  const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
  const tempRel = `source/replacement-${target}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
  const tempAbs = writeJobFile(jobDir, tempRel, file.buffer);
  let toolResult;
  try {
    if (target === 'cover') {
      toolResult = runMediaTool(
        [
          'normalize-cover',
          '--input',
          tempAbs,
          '--out-main',
          jobPath(jobDir, job.media.cover),
          '--out-thumb',
          jobPath(jobDir, job.media.coverThumb),
        ],
        { config },
      );
      job.provenance.lastManualReplacement = { target: 'cover', at: nowIso() };
      appendHistory(job, 'replace-image', 'cover');
    } else {
      if (!speciesId) throw httpError('specimen 替换需要 speciesId', 400);
      const newSp = (job.newSpecies || []).find((sp) => sp.id === speciesId);
      const ingredient = (job.ingredients || []).find((item) => item && item.speciesId === speciesId);
      const catalogSp = findPublishedSpeciesById(speciesId, catalog);
      if (!newSp && !ingredient && !catalogSp) throw httpError(`未找到花材：${speciesId}`, 404);
      const outRel = newSp ? `media/species/${speciesId}.jpg` : `media/catalog/${speciesId}.jpg`;
      toolResult = runMediaTool(
        ['normalize-specimen', '--input', tempAbs, '--out', jobPath(jobDir, outRel)],
        { config },
      );
      if (newSp) {
        newSp.specimenPending = false;
        newSp.imageKey = outRel;
        job.media.species[speciesId] = outRel;
      } else {
        if (!job.media.catalogSpecies) job.media.catalogSpecies = {};
        job.media.catalogSpecies[speciesId] = outRel;
      }
      for (const item of job.ingredients || []) {
        if (item && item.speciesId === speciesId) item.imagePath = outRel;
      }
      job.provenance.lastManualReplacement = { target: 'specimen', speciesId, at: nowIso() };
      appendHistory(job, 'replace-image', `specimen:${speciesId}`);
    }
  } finally {
    fs.rmSync(tempAbs, { force: true });
  }
  syncMediaLinks(job);
  applyDerivedBouquetFields(job, { catalog, speciesStore });
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nextRevision(job.updatedAt);
  store.saveJob(job);
  return { job, artifact: toolResult };
}

export function rerunQA({ store, config, jobId, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const catalog = resolvePublishedCatalog(speciesStore);
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  if (!qa.summary.canApprove) job.status = 'needs_attention';
  else if (job.status !== 'published' && job.status !== 'exported') job.status = 'ready_for_review';
  job.updatedAt = nextRevision(job.updatedAt);
  appendHistory(job, 'qa', `passed=${qa.summary.passed},warned=${qa.summary.warned},blocked=${qa.summary.blocked}`);
  store.saveJob(job);
  return job;
}

export function rejectJob({ store, config, jobId, reason, reviewer } = {}) {
  const job = getJobForMutation(store, jobId);
  const trimmed = String(reason || '').trim();
  if (!trimmed) throw httpError('驳回原因不能为空', 400);
  const entry = {
    reason: trimmed,
    rejectedBy: String(reviewer || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员',
    rejectedAt: nowIso(),
  };
  if (!Array.isArray(job.rejections)) job.rejections = [];
  job.rejections.push(entry);
  job.lastRejection = entry;
  job.status = 'needs_attention';
  job.updatedAt = nextRevision(job.updatedAt);
  appendHistory(job, 'reject', trimmed.slice(0, 120));
  store.saveJob(job);
  return job;
}

function copyJobReferencesToDir({ job, jobDir, targetRoot }) {
  const refs = [];
  const jobRefs = Array.isArray(job.referenceImages) ? job.referenceImages.slice(0, 3) : [];
  for (let i = 0; i < jobRefs.length; i += 1) {
    const rel = jobRefs[i];
    if (!isSafeRelativeMediaKey(rel)) {
      throw httpError(`参考图路径不安全：${rel || '(空)'}`, 400);
    }
    const abs = jobReadPath(jobDir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw httpError(`参考图文件缺失，无法沉淀单花：${rel}`, 400);
    }
    const rawExt = path.extname(abs).toLowerCase();
    const ext = IMAGE_EXTS.has(rawExt) ? rawExt : '.jpg';
    const outRel = `source/reference-${String(i + 1).padStart(2, '0')}${ext}`;
    const outAbs = path.resolve(targetRoot, ...outRel.split('/'));
    if (!outAbs.startsWith(path.resolve(targetRoot) + path.sep)) {
      throw httpError(`参考图目标路径越界：${outRel}`, 400);
    }
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.copyFileSync(abs, outAbs);
    const buffer = fs.readFileSync(outAbs);
    const sourceEntry = (job.sourceFiles || []).find((item) => item && item.path === rel);
    refs.push({
      name: sourceEntry?.name || path.basename(abs),
      path: outRel,
      mimeType: sourceEntry?.mimeType || mimeForExt(ext),
      bytes: buffer.length,
      sha256: sha256Buffer(buffer),
    });
  }
  return refs;
}

function cleanupPreparedSpeciesDeposits(prepared = []) {
  for (const item of prepared) {
    if (item?.stageDir) {
      try {
        fs.rmSync(item.stageDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 第一阶段（只校验 + 暂存，不写母库）：
 * - 任一新单花标本图缺失/不可读/拷贝失败 -> 立即抛错阻断发布（绝不 continue 静默跳过）
 * - 任一新单花未通过 runSpeciesAutoQa（含 ASPCA / Schema / 960x960 白底 / 合规）-> 立即抛错阻断发布（绝不先标 published）
 */
export function prepareSpeciesDeposits({ job, jobDir, speciesStore, config, approver, approvedAt }) {
  if (resolveMaterialType(job) === 'artificial') return [];
  if (!speciesStore && job.newSpecies?.length) throw httpError('缺少母库，无法复验新单花', 400);
  const prepared = [];
  const timestamp = approvedAt || nowIso();
  try {
    for (const sp of Array.isArray(job.newSpecies) ? job.newSpecies : []) {
      if (!sp || !isValidSpeciesId(sp.id)) {
        throw httpError(`新花材 ID 不合法，无法沉淀单花母库：${sp?.id || '(空)'}`, 400);
      }
      const id = sp.id;
      const existing = speciesStore.getSpecies(id);
      if (existing && (existing.status === 'published' || existing.status === 'approved')) {
        // 只复用当前母库真图和最新全量单花 QA，失败时不得降级为花束附带的词条。
        if (!speciesStore.findApprovedSpecimenPath(id, config)) {
          throw httpError('已发布单花 ' + id + ' 未通过母库标本与单花 QA 复验，禁止发布', 400);
        }
        prepared.push({ id, alreadyPublished: true, stageDir: '' });
        continue;
      }
      const specimenRel = existing?.media?.specimen || SPECIES_MEDIA_SPECIMEN;
      if (!isSafeRelativeMediaKey(specimenRel)) {
        throw httpError(`单花目标标本路径不安全：${specimenRel}`, 400);
      }
      const rel = job.media?.species?.[id] || sp.imageKey || `media/species/${id}.jpg`;
      const specimenAbs = jobReadPath(jobDir, rel);
      if (!fs.existsSync(specimenAbs) || !fs.statSync(specimenAbs).isFile()) {
        throw httpError(`新花材「${sp.name || id}」标本图缺失（${rel}），阻断发布`, 400);
      }
      fs.mkdirSync(speciesStore.speciesRoot, { recursive: true });
      const stageDir = fs.mkdtempSync(path.join(speciesStore.speciesRoot, `.deposit-${id}-`));
      const staged = { id, stageDir };
      prepared.push(staged);
      const stageSpecimenAbs = path.resolve(stageDir, ...specimenRel.split('/'));
      if (!stageSpecimenAbs.startsWith(path.resolve(stageDir) + path.sep)) {
        throw httpError(`单花暂存路径越界：${specimenRel}`, 400);
      }
      fs.mkdirSync(path.dirname(stageSpecimenAbs), { recursive: true });
      fs.copyFileSync(specimenAbs, stageSpecimenAbs);
      const referenced = copyJobReferencesToDir({ job, jobDir, targetRoot: stageDir });
      const content = pickSpeciesFields(sp, pickSpeciesFields(existing || {}));
      content.id = id;
      content.imageKey =
        existing?.origin === 'flora-base' && existing.imageKey
          ? existing.imageKey
          : getCatalogSpeciesById(id)?.imageKey || SPECIES_MEDIA_SPECIMEN;
      const provenance = {
        ...(existing?.provenance || {}),
        vision: job.provenance?.vision || { provider: 'demo', model: 'flora-vision-demo' },
        image: job.provenance?.image || { provider: 'demo', model: 'flora-image-demo' },
        mode: job.provenance?.mode || 'demo',
        depositedFromJobId: job.id,
        depositedAt: timestamp,
      };
      const candidateRecord = {
        ...content,
        origin: existing?.origin === 'flora-base' ? 'flora-base' : 'workbench',
        status: 'ready_for_review',
        userPrompt:
          typeof job.userPrompt === 'string' && job.userPrompt
            ? job.userPrompt
            : typeof existing?.userPrompt === 'string'
              ? existing.userPrompt
              : '',
        media: { specimen: specimenRel },
        referenceImages: referenced.length > 0 ? referenced : existing?.referenceImages || [],
        sourceImageKey: existing?.sourceImageKey || '',
        provenance,
        qaReport: null,
        rejections: existing?.rejections || [],
        approvals: [
          ...(existing?.approvals || []),
          {
            approvedBy: approver || 'Flora Studio 审校员',
            approvedAt: timestamp,
            note: '随花束终审自动沉淀入库',
            sourceJobId: job.id,
          },
        ],
        exports: existing?.exports || [],
        createdAt: existing?.createdAt || timestamp,
        updatedAt: nowIso(),
      };
      const qa = runSpeciesAutoQa(candidateRecord, { speciesDir: stageDir, petSafetyDb: PET_SAFETY_DB, config });
      const qaCheck = validateQaForExport(qa, { species: true });
      if (!qaCheck.ok) {
        const error = httpError(
          `新花材「${sp.name || id}」未通过单花 QA，禁止标记已发布：${qaCheck.reasons.join('；')}`,
          400,
        );
        error.qa = qa;
        throw error;
      }
      candidateRecord.qaReport = qa;
      Object.assign(staged, {
        alreadyPublished: false,
        specimenRel,
        referenced,
        timestamp,
        record: candidateRecord,
      });
    }
    return prepared;
  } catch (error) {
    cleanupPreparedSpeciesDeposits(prepared);
    throw error;
  }
}

/**
 * 第二阶段（提交）：仅在全部单花与花束校验通过后原子落盘并标记 published。
 */
export function commitSpeciesDeposits({ job, speciesStore, prepared = [], transaction }) {
  if (!speciesStore || !prepared.length) return [];
  if (!transaction) {
    return withFileTransaction((tx) => commitSpeciesDeposits({ job, speciesStore, prepared, transaction: tx }));
  }
  const records = [];
  try {
    for (const item of prepared) {
      if (item.alreadyPublished) continue;
      const { id, stageDir, specimenRel, referenced, timestamp, record } = item;
      const target = speciesStore.speciesDir(id);
      if (!fs.existsSync(target)) {
        transaction.install(stageDir, target);
      } else {
        if (fs.lstatSync(target).isSymbolicLink()) throw httpError('母库目录不能是符号链接', 400);
        const specimen = speciesStore.resolveSpeciesPath(id, specimenRel);
        transaction.ensureDirectory(path.dirname(specimen));
        transaction.install(path.join(stageDir, specimenRel), specimen, true);
        if (referenced.length) transaction.install(path.join(stageDir, 'source'), path.join(target, 'source'), true);
      }
      records.push({ ...record, status: 'published', publishedAt: timestamp, updatedAt: nowIso() });
    }
    if (records.length) speciesStore.saveSpeciesBatch(records, transaction);
    for (const record of records) appendHistory(job, 'deposit-species', record.id);
    return prepared.map((item) => item.id);
  } finally {
    cleanupPreparedSpeciesDeposits(prepared);
  }
}

export function depositJobNewSpeciesToLibrary({ job, jobDir, speciesStore, config, approver, approvedAt }) {
  const prepared = prepareSpeciesDeposits({ job, jobDir, speciesStore, config, approver, approvedAt });
  return commitSpeciesDeposits({ job, speciesStore, prepared });
}

export async function approveJob({ store, config, jobId, approver, approvedBy, note, approvalNote, approvedAt, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  verifyDepositedPublishedSpecies(job, speciesStore, config);
  const catalog = resolvePublishedCatalog(speciesStore);
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const qaCheck = validateQaForExport(qa);
  if (!qaCheck.ok) {
    job.status = 'needs_attention';
    job.updatedAt = nextRevision(job.updatedAt);
    store.saveJob(job);
    const error = httpError(`拒绝导出：${qaCheck.reasons.join('；')}`, 400);
    error.qa = qa;
    throw error;
  }
  const approverName = String(approver || approvedBy || job.approver || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const approvalNoteText = String(note || approvalNote || '').trim();
  const timestamp = approvedAt || nowIso();

  return withFileTransaction((transaction) => {
    const { exportResult } = publishBouquet({
      job, jobDir, qa, store, speciesStore, config, approverName, approvalNoteText, timestamp, transaction, catalog,
    });
    store.saveJob(job);
    return { job, export: exportResult };
  });
}

// 单条与批量共用同一提交路径。先复验并沉淀单花，再切换导出包，最后由调用方提交主库。
function publishBouquet({
  job, jobDir, qa, store, speciesStore, config, approverName, approvalNoteText, timestamp, transaction, batch = false, catalog = null,
}) {
  let phase = 'SPECIES_DEPOSIT_FAILED';
  let depositedSpecies;
  let exportResult;
  const activeCatalog = Array.isArray(catalog) ? catalog : resolvePublishedCatalog(speciesStore);
  try {
    const prepared = prepareSpeciesDeposits({
      job, jobDir, speciesStore, config, approver: approverName, approvedAt: timestamp,
    });
    phase = 'SPECIES_COMMIT_FAILED';
    depositedSpecies = commitSpeciesDeposits({ job, speciesStore, prepared, transaction });
    phase = 'EXPORT_FAILED';
    exportResult = exportBouquet(job, {
      distDir: store.distDir,
      jobDir,
      approver: approverName,
      note: approvalNoteText,
      approvedAt: timestamp,
      config,
      qaReport: qa,
      catalog: activeCatalog,
      transaction,
    });
  } catch (error) {
    error.publishPhase = phase;
    throw error;
  }

  let effectiveQa = qa;
  if (depositedSpecies.length > 0 && speciesStore) {
    const depositedSet = new Set(depositedSpecies);
    for (const ingredient of Array.isArray(job.ingredients) ? job.ingredients : []) {
      if (ingredient && ingredient.isNewSpecies === true && depositedSet.has(ingredient.speciesId)) {
        ingredient.isNewSpecies = false;
      }
    }
    if (Array.isArray(job.newSpecies)) {
      job.newSpecies = job.newSpecies.filter((sp) => !(sp && depositedSet.has(sp.id)));
    }
    const postDepositCatalog = resolvePublishedCatalog(speciesStore);
    const postQa = runAutoQA(job, { jobDir, config, catalog: postDepositCatalog, petSafetyDb: PET_SAFETY_DB });
    if (validateQaForExport(postQa).ok) {
      effectiveQa = postQa;
    }
  }

  const qaDigest = effectiveQa.qaDigest || computeQaDigest(effectiveQa);
  const approvalRecord = {
    ...computeBouquetApprovalFingerprint(job, exportResult.fileHashes['images/cover.jpg']),
    approvedBy: approverName,
    reviewer: approverName,
    ...(batch ? { batchApproved: true } : {}),
    approvedAt: timestamp,
    note: approvalNoteText,
    petDbDigest: PET_DB_DIGEST,
    qaDigest,
    exportVersion: exportResult.version,
    packageDir: exportResult.packageDir,
  };
  if (!Array.isArray(job.approvals)) job.approvals = [];
  job.approvals.push(approvalRecord);
  if (!Array.isArray(job.exports)) job.exports = [];
  job.exports.push({
    version: exportResult.version,
    packageDir: exportResult.packageDir,
    createdAt: timestamp,
    approvedBy: approverName,
    note: approvalNoteText,
    fileCount: exportResult.files.length,
    fileHashes: exportResult.fileHashes,
  });
  job.status = 'published';
  job.publishedAt = timestamp;
  job.approvedBy = approverName;
  job.approvedAt = timestamp;
  job.approvalNote = approvalNoteText;
  job.exportedAt = timestamp;
  job.latestExport = job.exports[job.exports.length - 1];
  if (depositedSpecies.length > 0) {
    job.depositedSpeciesIds = Array.from(new Set([...(job.depositedSpeciesIds || []), ...depositedSpecies]));
  }
  job.qa = {
    ...effectiveQa,
    approvedBy: approverName,
    approvedAt: timestamp,
    approvalNote: approvalNoteText,
    approval: { approvedBy: approverName, approvedAt: timestamp, note: approvalNoteText },
    export: { version: exportResult.version, packageDir: exportResult.packageDir, exportedAt: timestamp },
  };
  job.updatedAt = nextRevision(job.updatedAt);
  job.suggestedPetSafe = effectiveQa.computedPetSafe;
  appendHistory(job, batch ? 'batch-approve-export' : 'approve-export', `v${exportResult.version}`);
  return { id: job.id, job, exportResult, qaDigest, approvalRecord };
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function decodeBatchUpload(raw, fallbackName = 'image.jpg') {
  if (typeof raw === 'string' && raw.trim()) {
    let text = raw.trim();
    let mimeType = 'image/jpeg';
    const m = text.match(/^data:([^;,]+)?;base64,(.*)$/s);
    if (m) {
      mimeType = m[1] || mimeType;
      text = m[2];
    }
    const buffer = Buffer.from(text.replace(/\s+/g, ''), 'base64');
    return { buffer, filename: fallbackName, mimeType };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const filename = String(raw.filename || raw.name || fallbackName);
    const mimeType = String(raw.mimeType || raw.type || 'image/jpeg');
    const b64 = raw.dataBase64 ?? raw.base64 ?? raw.dataUrl ?? raw.data ?? raw.imageBase64;
    if (Buffer.isBuffer(b64)) return { buffer: b64, filename, mimeType };
    if (typeof b64 === 'string' && b64.trim()) {
      let text = b64.trim();
      const m = text.match(/^data:([^;,]+)?;base64,(.*)$/s);
      if (m) {
        text = m[2];
      }
      return { buffer: Buffer.from(text.replace(/\s+/g, ''), 'base64'), filename, mimeType };
    }
  }
  throw httpError(`批量导入图片字段不合法：${fallbackName}`, 400);
}

const FORBIDDEN_IMPORT_STATUSES = new Set(['approved', 'published', 'exported']);

function normalizeShopKey(value) {
  return typeof value === 'string' ? value.trim().replace(/^@+/, '').toLowerCase() : '';
}

function jobShopKey(job) {
  return normalizeShopKey(
    job?.sourceMeta?.shopId ||
      job?.sourceMeta?.handle ||
      job?.sourceMeta?.blogger ||
      (job?.origin === 'flora-base' ? 'flora-base' : ''),
  );
}

/**
 * 单写受控批量导入（POST /api/imports/batch）：
 * - 拒绝客户端直接写入 approved / published / exported 状态或伪造审批记录；
 * - 按 (shopId, draftId, sourceRevision) 幂等键 + 规范请求摘要去重（同键同内容返回原结果，同键异内容 409）；
 * - 服务端重算全部文件 SHA-256 与最新 Auto-QA，通过 copy-on-write 原子提交。
 */
export async function importJobsBatch({ store, config, speciesStore = null, payload = {} } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw httpError('批量导入请求体必须是 JSON 对象', 400);
  }
  const items = Array.isArray(payload.items) ? payload.items : null;
  if (!items || items.length === 0) {
    throw httpError('批量导入 items 必须是非空数组', 400);
  }
  if (items.length > 200) {
    throw httpError('单次批量导入最多支持 200 条记录', 400);
  }

  const defaultShopId = typeof payload.shopId === 'string' ? payload.shopId.trim() : '';
  const defaultRevision = typeof payload.sourceRevision === 'string' ? payload.sourceRevision.trim() : '';
  const seenKeys = new Map();
  const preparedItems = [];
  const stageDirs = [];

  try {
    // 1) 严格前置校验、幂等键与请求摘要计算
    for (let index = 0; index < items.length; index += 1) {
      const raw = items[index];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(`items[${index}] 必须是对象`, 400);
      }
      for (const candidateStatus of [raw.status, raw.bouquet?.status, raw.job?.status]) {
        if (typeof candidateStatus === 'string' && FORBIDDEN_IMPORT_STATUSES.has(candidateStatus.trim().toLowerCase())) {
          throw httpError(
            `items[${index}] 拒绝客户端直接写入 status="${candidateStatus}"，发布状态必须经服务端审校签核产生`,
            400,
          );
        }
      }
      if (
        (Array.isArray(raw.approvals) && raw.approvals.length > 0) ||
        (Array.isArray(raw.exports) && raw.exports.length > 0)
      ) {
        throw httpError(`items[${index}] 禁止客户端直接写入 approvals 或 exports 审计记录`, 400);
      }

      const shopId = String(
        raw.shopId ?? defaultShopId ?? raw.sourceMeta?.shopId ?? raw.sourceMeta?.handle ?? '',
      ).trim();
      const draftId = String(raw.draftId ?? raw.sourceMeta?.draftId ?? '').trim();
      const sourceRevision = String(
        raw.sourceRevision ?? defaultRevision ?? raw.sourceMeta?.sourceRevision ?? '',
      ).trim();
      if (!shopId || !draftId || !sourceRevision) {
        throw httpError(`items[${index}] 缺少必需的幂等键字段 (shopId, draftId, sourceRevision)`, 400);
      }
      if (shopId.length > 128 || draftId.length > 128 || sourceRevision.length > 128) {
        throw httpError(`items[${index}] 幂等键字段超过长度上限（128 字符）`, 400);
      }

      const idempotencyKey = `${shopId}::${draftId}::${sourceRevision}`;

      const coverUpload = raw.coverImage !== undefined && raw.coverImage !== null
        ? decodeBatchUpload(raw.coverImage, 'cover.jpg')
        : null;
      if (coverUpload) validateUploadImage(coverUpload, `items[${index}].coverImage`);

      const refInputs = Array.isArray(raw.referenceImages)
        ? raw.referenceImages
        : Array.isArray(raw.images)
          ? raw.images
          : [];
      if (!coverUpload && (refInputs.length < 1 || refInputs.length > 12)) {
        throw httpError(`items[${index}] 需要提供 coverImage 或 1–12 张 referenceImages`, 400);
      }
      if (refInputs.length > 12) {
        throw httpError(`items[${index}] referenceImages 最多 12 张`, 400);
      }
      const refUploads = refInputs.map((item, rIdx) => {
        const file = decodeBatchUpload(item, `reference-${rIdx + 1}.jpg`);
        validateUploadImage(file, `items[${index}].referenceImages[${rIdx}]`);
        return file;
      });

      const specimenUploads = {};
      if (raw.specimenImages && typeof raw.specimenImages === 'object' && !Array.isArray(raw.specimenImages)) {
        for (const [spId, spImg] of Object.entries(raw.specimenImages)) {
          if (!isValidSpeciesId(spId)) throw httpError(`items[${index}].specimenImages 花材 ID 不合法：${spId}`, 400);
          const file = decodeBatchUpload(spImg, `${spId}.jpg`);
          validateUploadImage(file, `items[${index}].specimenImages.${spId}`);
          specimenUploads[spId] = file;
        }
      }

      const coverSha256 = coverUpload ? sha256Buffer(coverUpload.buffer) : '';
      const refSha256s = refUploads.map((f) => sha256Buffer(f.buffer));
      const specimenSha256s = Object.fromEntries(
        Object.entries(specimenUploads).map(([k, f]) => [k, sha256Buffer(f.buffer)]),
      );

      const digestMaterial = {
        shopId,
        draftId,
        sourceRevision,
        jobId: typeof raw.jobId === 'string' ? raw.jobId.trim() : '',
        sourceNote: typeof raw.sourceNote === 'string' ? raw.sourceNote.trim() : '',
        copyrightNote: typeof raw.copyrightNote === 'string' ? raw.copyrightNote.trim() : '',
        userPrompt: normalizeUserPrompt(raw.userPrompt ?? raw.prompt ?? ''),
        authorCaption: normalizeUserPrompt(raw.authorCaption ?? raw.sourceMeta?.authorCaption ?? '', 2000),
        sourceMeta: raw.sourceMeta ?? null,
        bouquet: raw.bouquet ?? null,
        ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : null,
        newSpecies: Array.isArray(raw.newSpecies) ? raw.newSpecies : null,
        deferNewSpeciesSpecimens: Boolean(raw.deferNewSpeciesSpecimens),
        coverSha256,
        refSha256s,
        specimenSha256s,
      };
      const requestDigest = crypto.createHash('sha256').update(canonicalJson(digestMaterial)).digest('hex');

      if (seenKeys.has(idempotencyKey)) {
        const prev = seenKeys.get(idempotencyKey);
        if (prev.requestDigest !== requestDigest) {
          throw httpError(`同批次幂等键冲突（内容不一致）：${idempotencyKey}`, 409);
        }
        preparedItems.push({ index, idempotencyKey, requestDigest, duplicateInBatch: true, duplicateOf: prev });
        continue;
      }

      const existingLedger = store.getImportLedgerEntry(idempotencyKey);
      if (existingLedger) {
        if (existingLedger.requestDigest !== requestDigest) {
          throw httpError(`幂等键冲突（同键异内容）：${idempotencyKey}`, 409);
        }
        const entry = {
          index,
          idempotencyKey,
          requestDigest,
          replayed: true,
          ledger: existingLedger,
        };
        seenKeys.set(idempotencyKey, entry);
        preparedItems.push(entry);
        continue;
      }

      const entry = {
        index,
        shopId,
        draftId,
        sourceRevision,
        idempotencyKey,
        requestDigest,
        replayed: false,
        raw,
        coverUpload,
        refUploads,
        specimenUploads,
      };
      seenKeys.set(idempotencyKey, entry);
      preparedItems.push(entry);
    }

    // 2) 为全部非重放项在隔离暂存目录构建任务、重算 SHA-256 与最新 Auto-QA
    const existingJobs = store.listJobs();
    const claimedJobIds = new Set();
    const stagedCommits = [];

    for (const entry of preparedItems) {
      if (entry.replayed || entry.duplicateInBatch) continue;
      const { raw, shopId, draftId, sourceRevision, coverUpload, refUploads, specimenUploads } = entry;
      const normShop = normalizeShopKey(shopId);
      const matchedByDraft = existingJobs.find(
        (j) => j && jobShopKey(j) === normShop && String(j.sourceMeta?.draftId || '').trim() === draftId,
      );
      let targetJobId = '';
      if (typeof raw.jobId === 'string' && raw.jobId.trim()) {
        const candidateId = raw.jobId.trim();
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(candidateId)) {
          throw httpError(`items[${entry.index}] 任务 ID 不合法：${candidateId}`, 400);
        }
        const conflictJob = existingJobs.find((j) => j && j.id === candidateId);
        if (conflictJob && (!matchedByDraft || conflictJob.id !== matchedByDraft.id)) {
          throw httpError(`items[${entry.index}] 任务 ID 已被其他任务占用：${candidateId}`, 409);
        }
        targetJobId = candidateId;
      } else if (matchedByDraft) {
        targetJobId = matchedByDraft.id;
      } else {
        targetJobId = newJobId();
        while (store.hasJob(targetJobId) || claimedJobIds.has(targetJobId)) targetJobId = newJobId();
      }
      if (claimedJobIds.has(targetJobId)) {
        throw httpError(`items[${entry.index}] 同批次存在重复目标任务 ID：${targetJobId}`, 409);
      }
      claimedJobIds.add(targetJobId);

      fs.mkdirSync(store.jobsRoot, { recursive: true });
      const stageDir = fs.mkdtempSync(path.join(store.jobsRoot, `.import-${targetJobId}-`));
      stageDirs.push(stageDir);
      ensureJobDirs(stageDir);

      const sourceNote =
        typeof raw.sourceNote === 'string' && raw.sourceNote.trim()
          ? raw.sourceNote.trim()
          : DEFAULT_SOURCE_NOTE;
      const copyrightNote =
        typeof raw.copyrightNote === 'string' && raw.copyrightNote.trim()
          ? raw.copyrightNote.trim()
          : DEFAULT_COPYRIGHT_NOTE;
      const userPrompt = normalizeUserPrompt(raw.userPrompt ?? raw.prompt ?? '');
      const authorCaption = normalizeUserPrompt(
        raw.authorCaption ?? raw.sourceMeta?.authorCaption ?? '',
        2000,
      );
      const mergedSourceMeta = {
        ...(raw.sourceMeta && typeof raw.sourceMeta === 'object' && !Array.isArray(raw.sourceMeta)
          ? raw.sourceMeta
          : {}),
        shopId,
        draftId,
        sourceRevision,
      };
      if (!mergedSourceMeta.handle) mergedSourceMeta.handle = shopId;

      const job = makeJobRecord({
        id: targetJobId,
        sourceNote,
        copyrightNote,
        userPrompt,
        authorCaption,
        sourceMeta: mergedSourceMeta,
      });
      // 确保 sourceMeta 完整保留 shopId 与 sourceRevision（normalizeSourceMeta 只保留常规字段，补充挂载）
      job.sourceMeta = {
        ...(job.sourceMeta || {}),
        shopId,
        draftId,
        sourceRevision,
      };
      if (matchedByDraft) {
        // 保留既有不可变审计历史，但状态一律按新导入重算 QA（绝不沿用 published）
        job.createdAt = matchedByDraft.createdAt || job.createdAt;
        job.approvals = Array.isArray(matchedByDraft.approvals) ? JSON.parse(JSON.stringify(matchedByDraft.approvals)) : [];
        job.exports = Array.isArray(matchedByDraft.exports) ? JSON.parse(JSON.stringify(matchedByDraft.exports)) : [];
        job.rejections = Array.isArray(matchedByDraft.rejections) ? JSON.parse(JSON.stringify(matchedByDraft.rejections)) : [];
        job.history = Array.isArray(matchedByDraft.history) ? JSON.parse(JSON.stringify(matchedByDraft.history)) : [];
        if (matchedByDraft.latestExport) job.latestExport = JSON.parse(JSON.stringify(matchedByDraft.latestExport));
      }

      let directCoverAbs = '';
      if (coverUpload) {
        const ext = extFromNameOrMime(coverUpload.filename, coverUpload.mimeType);
        const rel = `source/cover-upload${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
        directCoverAbs = writeJobFile(stageDir, rel, coverUpload.buffer);
        job.sourceFiles.push({
          role: 'cover-upload',
          name: path.basename(String(coverUpload.filename || rel)),
          path: rel,
          mimeType: coverUpload.mimeType || mimeForExt(ext),
          bytes: byteSize(coverUpload.buffer),
          sha256: sha256Buffer(coverUpload.buffer),
        });
      }
      for (let rIdx = 0; rIdx < refUploads.length; rIdx += 1) {
        const file = refUploads[rIdx];
        const ext = extFromNameOrMime(file.filename, file.mimeType);
        const rel = `source/reference-${String(rIdx + 1).padStart(2, '0')}${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
        writeJobFile(stageDir, rel, file.buffer);
        job.referenceImages.push(rel);
        job.sourceFiles.push({
          role: 'reference',
          name: path.basename(String(file.filename || rel)),
          path: rel,
          mimeType: file.mimeType || mimeForExt(ext),
          bytes: byteSize(file.buffer),
          sha256: sha256Buffer(file.buffer),
        });
      }

      const prefilled = {
        bouquet: raw.bouquet && typeof raw.bouquet === 'object' && !Array.isArray(raw.bouquet) ? raw.bouquet : null,
        ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : null,
        newSpecies: Array.isArray(raw.newSpecies) ? raw.newSpecies : null,
        nameHint: raw.nameHint ?? raw.bouquet?.name ?? '',
      };

      await runNewJobPipeline(job, {
        store,
        config,
        jobDir: stageDir,
        options: { deferNewSpeciesSpecimens: Boolean(raw.deferNewSpeciesSpecimens) },
        speciesStore,
        directCoverAbs,
        prefilled,
      });

      // 若调用方同时上传了新单花标本图，使用 media-tools 标准化并重跑 QA
      if (Object.keys(specimenUploads).length > 0) {
        for (const [spId, spFile] of Object.entries(specimenUploads)) {
          const ext = extFromNameOrMime(spFile.filename, spFile.mimeType);
          const tempRel = `source/specimen-import-${spId}${IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;
          const tempAbs = writeJobFile(stageDir, tempRel, spFile.buffer);
          const outRel = `media/species/${spId}.jpg`;
          runMediaTool(['normalize-specimen', '--input', tempAbs, '--out', jobPath(stageDir, outRel)], { config });
          fs.rmSync(tempAbs, { force: true });
          const sp = (job.newSpecies || []).find((s) => s && s.id === spId);
          if (sp) {
            sp.specimenPending = false;
            sp.imageKey = outRel;
            job.media.species[spId] = outRel;
          }
          for (const ing of job.ingredients || []) {
            if (ing && ing.speciesId === spId) ing.imagePath = outRel;
          }
        }
        const batchCatalog = resolvePublishedCatalog(speciesStore);
        syncMediaLinks(job);
        applyDerivedBouquetFields(job, { catalog: batchCatalog, speciesStore });
        updateProvenance(job, {});
        const qa = runAutoQA(job, { jobDir: stageDir, config, catalog: batchCatalog, petSafetyDb: PET_SAFETY_DB });
        job.qa = qa;
        job.suggestedPetSafe = qa.computedPetSafe;
        job.status = qa.summary.canApprove ? 'ready_for_review' : 'needs_attention';
      }

      // 服务端绝对保证：批量导入永远不会产出 published / approved / exported
      if (FORBIDDEN_IMPORT_STATUSES.has(job.status)) {
        job.status = job.qa?.summary?.canApprove ? 'ready_for_review' : 'needs_attention';
      }
      job.provenance.importMeta = {
        shopId,
        draftId,
        sourceRevision,
        importedAt: nowIso(),
      };
      job.updatedAt = nextRevision(matchedByDraft?.updatedAt);
      appendHistory(job, 'batch-import', `${shopId}/${draftId}@${sourceRevision}`);

      entry.stagedJob = job;
      entry.stageDir = stageDir;
      entry.replacedExisting = Boolean(matchedByDraft);
      stagedCommits.push(entry);
    }

    // 3) 若全部都是重放，直接返回原结果，无需写盘
    if (stagedCommits.length === 0) {
      const results = preparedItems.map((entry) => {
        const ledger = entry.duplicateInBatch ? entry.duplicateOf.ledger : entry.ledger;
        return {
          ...ledger.result,
          idempotencyKey: entry.idempotencyKey,
          replayed: true,
        };
      });
      return {
        ok: true,
        importedCount: 0,
        replayedCount: results.length,
        version: store.getVersion(),
        results,
      };
    }

    // 4) 原子切换任务目录（带备份回滚）+ Copy-on-Write 单次原子提交 jobs.json / qa-cache.json / import-ledger.json
    return withFileTransaction((tx) => {
      for (const entry of stagedCommits) {
        tx.install(entry.stageDir, store.jobDir(entry.stagedJob.id), true);
      }

      const { generation } = store.commitJobsBatch(({ jobs: draftJobs, importLedger: draftLedger }) => {
        for (const entry of stagedCommits) {
          const job = entry.stagedJob;
          const existingIdx = draftJobs.findIndex((j) => j && j.id === job.id);
          if (existingIdx >= 0) draftJobs[existingIdx] = job;
          else draftJobs.push(job);
          const itemResult = {
            jobId: job.id,
            shopId: entry.shopId,
            draftId: entry.draftId,
            sourceRevision: entry.sourceRevision,
            status: job.status,
            canApprove: Boolean(job.qa?.summary?.canApprove),
            qaSummary: job.qa?.summary || null,
            qaDigest: job.qa?.qaDigest || computeQaDigest(job.qa),
            updatedAt: job.updatedAt,
            created: !entry.replacedExisting,
          };
          draftLedger[entry.idempotencyKey] = {
            shopId: entry.shopId,
            draftId: entry.draftId,
            sourceRevision: entry.sourceRevision,
            requestDigest: entry.requestDigest,
            jobId: job.id,
            importedAt: job.updatedAt,
            result: itemResult,
          };
          entry.itemResult = itemResult;
        }
      });

      const results = preparedItems.map((entry) => {
        if (entry.replayed) {
          return { ...entry.ledger.result, idempotencyKey: entry.idempotencyKey, replayed: true };
        }
        if (entry.duplicateInBatch) {
          const base = entry.duplicateOf.replayed ? entry.duplicateOf.ledger.result : entry.duplicateOf.itemResult;
          return { ...base, idempotencyKey: entry.idempotencyKey, replayed: true };
        }
        return { ...entry.itemResult, idempotencyKey: entry.idempotencyKey, replayed: false };
      });
      const replayedCount = results.filter((r) => r.replayed).length;
      return {
        ok: true,
        importedCount: results.length - replayedCount,
        replayedCount,
        version: generation,
        results,
      };
    });
  } finally {
    for (const dir of stageDirs) {
      if (dir && fs.existsSync(dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  }
}

/**
 * 批量辅助审片签核（POST /api/jobs/batch-approve）：
 * - 仅接受人工显式勾选的 items: [{ id, expectedUpdatedAt / revision }]；
 * - 服务端逐条校验乐观并发版本、重算最新 Auto-QA（全绿）、验证当前 pet-safety-db 摘要与单花沉淀；
 * - 不满足任一条件的条目在 rejected 中明示原因，绝不静默放行；
 * - 通过校验项单次原子写入 approvals（含 reviewer、approvedAt、petDbDigest、qaDigest）。
 */
export async function batchApproveJobs({ store, config, speciesStore = null, payload = {} } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw httpError('批量签核请求体必须是 JSON 对象', 400);
  }
  const items = Array.isArray(payload.items) ? payload.items : null;
  if (!items || items.length === 0) {
    throw httpError('批量签核必须显式提供非空 items 勾选列表', 400);
  }
  if (items.length > 200) {
    throw httpError('单次批量签核最多支持 200 束花束', 400);
  }
  const reviewerName = String(payload.reviewer || payload.approver || payload.approvedBy || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const noteText = String(payload.note ?? payload.approvalNote ?? '').trim();
  const timestamp = nowIso();

  return withFileTransaction((transaction) => approveSelected({
    items, store, config, speciesStore, reviewerName, noteText, timestamp, transaction,
  }));
}

function approveSelected({ items, store, config, speciesStore, reviewerName, noteText, timestamp, transaction }) {
  const seenIds = new Set();
  const approvedWork = [];
  const rejected = [];

  for (const item of items) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const expected = typeof item?.expectedUpdatedAt === 'string' && item.expectedUpdatedAt.trim()
      ? item.expectedUpdatedAt.trim()
      : typeof item?.revision === 'string' && item.revision.trim()
        ? item.revision.trim()
        : '';
    if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(id)) {
      rejected.push({ id: id || '(空)', code: 'INVALID_ID', reason: '任务 ID 不合法' });
      continue;
    }
    if (seenIds.has(id)) {
      rejected.push({ id, code: 'DUPLICATE_ID', reason: '同一批次中重复勾选该任务' });
      continue;
    }
    seenIds.add(id);
    if (!expected) {
      rejected.push({ id, code: 'MISSING_REVISION', reason: '缺少 expectedUpdatedAt / revision，拒绝盲审放行' });
      continue;
    }
    const current = store.getJob(id);
    if (!current) {
      rejected.push({ id, code: 'NOT_FOUND', reason: '任务不存在' });
      continue;
    }
    if (resolveMaterialType(current) === 'artificial') {
      rejected.push({
        id,
        code: 'ARTIFICIAL_ISOLATED',
        reason: '仿真花处于隔离保护态，禁止批量签核，防止误发小程序主池',
      });
      continue;
    }
    if (current.updatedAt !== expected || (item.revision !== undefined && item.revision !== expected) ||
        (item.expectedUpdatedAt !== undefined && item.expectedUpdatedAt !== expected)) {
      rejected.push({
        id,
        code: 'STALE_REVISION',
        reason: `任务已发生变更（期望 ${expected}，实际 ${current.updatedAt || '(空)'}），请刷新后重新人工复核`,
        currentUpdatedAt: current.updatedAt || '',
      });
      continue;
    }
    if (typeof item?.expectedPetDbDigest === 'string' && item.expectedPetDbDigest.trim() && item.expectedPetDbDigest.trim() !== PET_DB_DIGEST) {
      rejected.push({
        id,
        code: 'PET_DB_MISMATCH',
        reason: '客户端毒理库摘要与当前服务端 pet-safety-db 不一致，请刷新后重审',
      });
      continue;
    }

    const jobCopy = JSON.parse(JSON.stringify(current));
    const jobDir = store.jobDir(id);
    try {
      verifyDepositedPublishedSpecies(jobCopy, speciesStore, config);
    } catch (error) {
      rejected.push({ id, code: 'SPECIES_DEPOSIT_FAILED', reason: error.message });
      continue;
    }
    const catalog = resolvePublishedCatalog(speciesStore);
    const qa = runAutoQA(jobCopy, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
    const qaCheck = validateQaForExport(qa);
    if (!qaCheck.ok) {
      rejected.push({
        id,
        code: 'QA_FAILED',
        reason: `机器预审未通过：${qaCheck.reasons.join('；')}`,
        qaSummary: qa.summary,
      });
      continue;
    }
    if (!currentPetRevision(jobCopy, qa, PET_SAFETY_DB) || qa.petRevision?.db !== PET_DB_DIGEST) {
      rejected.push({
        id,
        code: 'PET_DB_MISMATCH',
        reason: '养宠毒理摘要与当前 pet-safety-db 不匹配，已拦截',
        qaSummary: qa.summary,
      });
      continue;
    }

    const checkpoint = transaction.checkpoint();
    try {
      approvedWork.push(publishBouquet({
        job: jobCopy, jobDir, qa, store, speciesStore, config, approverName: reviewerName,
        approvalNoteText: noteText, timestamp, transaction, batch: true, catalog,
      }));
    } catch (error) {
      transaction.rollback(error, checkpoint);
      rejected.push({ id, code: error.publishPhase || 'EXPORT_FAILED', reason: error.message });
    }
  }

  let version = store.getVersion();
  if (approvedWork.length > 0) {
    const commit = store.commitJobsBatch(({ jobs: draftJobs }) => {
      for (const item of approvedWork) {
        const idx = draftJobs.findIndex((j) => j && j.id === item.id);
        if (idx >= 0) draftJobs[idx] = item.job;
        else draftJobs.push(item.job);
      }
    });
    version = commit.generation;
  }

  return {
    ok: true,
    reviewer: reviewerName,
    approvedAt: timestamp,
    petDbDigest: PET_DB_DIGEST,
    approvedCount: approvedWork.length,
    rejectedCount: rejected.length,
    approved: approvedWork.map((item) => ({
      id: item.id,
      status: item.job.status,
      exportVersion: item.exportResult.version,
      packageDir: item.exportResult.packageDir,
      reviewer: reviewerName,
      approvedAt: timestamp,
      petDbDigest: PET_DB_DIGEST,
      qaDigest: item.qaDigest,
      updatedAt: item.job.updatedAt,
    })),
    rejected,
    version,
  };
}

/**
 * 受控批量重跑 Auto-QA（POST /api/jobs/batch-qa）：
 * - 单批上限 200 条，允许按显式 ids 或 staleOnly: true 选取待刷新任务；
 * - 严格只重算 QA 并刷新 qa-cache.json，绝不修改 job.status、绝不自动签核或发布！
 */
export async function batchRerunJobsQA({ store, config, speciesStore = null, payload = {} } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw httpError('批量重跑预审请求体必须是 JSON 对象', 400);
  }
  const hasIds = Array.isArray(payload.ids);
  const staleOnly = payload.staleOnly === true;
  if (!hasIds && !staleOnly) {
    throw httpError('批量重跑预审须提供 ids 数组或设置 staleOnly: true', 400);
  }
  let limit = 200;
  if (payload.limit !== undefined && payload.limit !== null && payload.limit !== '') {
    const parsed = Number(payload.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw httpError('limit 必须是 1–200 的整数', 400);
    }
    limit = parsed;
  }
  const statusFilter = typeof payload.status === 'string' ? payload.status.trim() : '';
  const publishedSet = new Set(['published', 'exported', 'approved']);
  const matchesStatus = (job) => {
    if (!statusFilter) return true;
    if (statusFilter === 'pending') return !publishedSet.has(job.status);
    if (statusFilter === 'published') return publishedSet.has(job.status);
    return job.status === statusFilter;
  };
  const isStale = (job) => Boolean(job && (job.qaStale === true || !job.qa || !isJobQaFresh(job, job.qa)));

  const skipped = [];
  const targetJobs = [];
  if (hasIds) {
    if (payload.ids.length === 0) {
      throw httpError('ids 不能为空数组', 400);
    }
    if (payload.ids.length > 200) {
      throw httpError('单次批量重跑预审最多支持 200 束花束', 400);
    }
    const seen = new Set();
    for (const rawId of payload.ids) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(id)) {
        skipped.push({ id: id || '(空)', code: 'INVALID_ID', reason: '任务 ID 不合法' });
        continue;
      }
      if (seen.has(id)) {
        skipped.push({ id, code: 'DUPLICATE_ID', reason: '同一批次中重复指定该任务' });
        continue;
      }
      seen.add(id);
      const current = store.getJob(id);
      if (!current) {
        skipped.push({ id, code: 'NOT_FOUND', reason: '任务不存在' });
        continue;
      }
      if (!matchesStatus(current)) {
        skipped.push({ id, code: 'STATUS_FILTERED', reason: '不在指定状态筛选范围内' });
        continue;
      }
      if (staleOnly && !isStale(current)) {
        skipped.push({ id, code: 'NOT_STALE', reason: '该任务预审结果已是最新，无需重复计算' });
        continue;
      }
      targetJobs.push(current);
    }
  } else {
    const candidates = store.listJobs().filter((job) => job && matchesStatus(job) && isStale(job));
    for (const job of candidates.slice(0, limit)) {
      targetJobs.push(job);
    }
  }

  const catalog = resolvePublishedCatalog(speciesStore);
  const computedById = new Map();
  const results = [];
  let passedCount = 0;
  let warnedCount = 0;
  let failedCount = 0;

  for (const current of targetJobs) {
    const jobCopy = JSON.parse(JSON.stringify(current));
    const jobDir = store.jobDir(jobCopy.id);
    const qa = runAutoQA(jobCopy, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
    // 严格只更新 QA 派生与缓存，绝不改动 status、publishedAt 或 updatedAt！
    jobCopy.qa = qa;
    jobCopy.qaStale = false;
    jobCopy.suggestedPetSafe = qa.computedPetSafe;
    computedById.set(jobCopy.id, jobCopy);

    const blocked = Number(qa.summary?.blocked) || 0;
    const warned = Number(qa.summary?.warned) || 0;
    if (blocked > 0) failedCount += 1;
    else if (warned > 0) warnedCount += 1;
    else passedCount += 1;

    results.push({
      id: jobCopy.id,
      status: jobCopy.status,
      canApprove: qa.summary?.canApprove === true,
      qaStale: false,
      qaSummary: qa.summary || null,
    });
  }

  let version = store.getVersion();
  if (computedById.size > 0) {
    const commit = store.commitJobsBatch(({ jobs: draftJobs }) => {
      for (let i = 0; i < draftJobs.length; i += 1) {
        const updated = computedById.get(draftJobs[i]?.id);
        if (updated) draftJobs[i] = updated;
      }
    });
    version = commit.generation;
  }

  const remainingStaleCount = store
    .listJobs()
    .filter((job) => job && matchesStatus(job) && isStale(job)).length;

  return {
    ok: true,
    processedCount: results.length,
    passedCount,
    warnedCount,
    failedCount,
    skippedCount: skipped.length,
    remainingStaleCount,
    petDbDigest: PET_DB_DIGEST,
    version,
    results,
    skipped,
  };
}

function makeSeedNewSpecies(base, overrides = {}) {
  return {
    ...base,
    ...overrides,
    imageKey: '',
    reviewStatus: overrides.reviewStatus === 'pending' ? 'pending' : 'confirmed',
    needsReview: overrides.reviewStatus === 'pending',
  };
}

const RUSCUS_DRAFT = {
  id: 'ruscus',
  category: 'foliage',
  longLasting: true,
  peakMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  buyingTips: ['选革质深绿叶片挺括有光泽、枝条坚韧不打蔫的新鲜切枝。'],
  rescueTips: ['叶片发暗时斜剪底端 2cm 换清水，并用湿布轻拭叶面。'],
  vaseStyling: '搭配白色或浅色花器，作花束骨架与垂坠线条，极耐插。',
  name: '意大利鲁斯可斯',
  latin: 'Ruscus aculeatus',
  vibe: '深绿垂坠骨感',
  imageKey: '',
  orb: ['#4B7C49', '#D6E8D5', '#2F572E'],
  season: '四季稳定供应',
  vaseLife: '瓶插 14–21 天',
  careDifficulty: '省心好养',
  scent: '无明显香味',
  petSafe: false,
  petLabel: findPetRecord('ruscus').petLabel,
  tags: ['minimal'],
  meaning: '油亮细长深绿叶枝线条利落，法式婚礼与抱抱桶中极耐放的高级叶材。',
  meaningShort: '沉静长青',
  story: '意大利鲁斯可斯自带修长柔韧的枝条弧度与深邃墨绿叶色，不喧宾夺主，却能稳稳撑起整束花三周不垮的骨架。',
  giftFor: ['极简家居', '婚礼架构', '乔迁新居'],
  careSteps: [
    '拆束后清理水位以下叶片，斜剪枝底 2cm，插入中水位清水。',
    '每 3–4 天换水一次，保持水质清亮，避开强光直晒。',
    '全株含皂苷类成分，养宠家庭请摆放在宠物够不到的高处。',
  ],
  alternatives: [
    { name: '栀子叶', hex: '#3F7C46' },
    { name: '常春藤枝', hex: '#4B7E49' },
  ],
  relatedBouquetIds: [],
  reviewStatus: 'pending',
  needsReview: true,
};

const TWEEDIA_DRAFT = {
  id: 'tweedia',
  category: 'cut-flower',
  longLasting: false,
  peakMonths: [4, 5, 6, 7, 8],
  buyingTips: ['选花瓣舒展、枝条挺立的，避开花瓣发黏或茎底发黑的枝条。'],
  rescueTips: ['剪去发蔫的枝梢，底部斜剪后换清水，放在阴凉通风处缓养。'],
  vaseStyling: '配透明细颈瓶，两三枝错落插放，留出细枝之间的空隙。',
  name: '蓝星花',
  latin: 'Oxypetalum coeruleum',
  vibe: '清澈蓝星',
  imageKey: '',
  orb: ['#8AB8E8', '#DCE9F8', '#88AB86'],
  season: '春夏应季 4–8 月',
  vaseLife: '瓶插 5–7 天',
  careDifficulty: '需多留意',
  scent: '极淡青草香',
  petSafe: false,
  petLabel: findPetRecord('tweedia').petLabel,
  tags: ['romantic', 'minimal'],
  meaning: '细小蓝星聚成清澈星点，像把晴空与惦念一起放进花束。',
  meaningShort: '清澈守候',
  story: '蓝星花把细小的天蓝色花朵缀在细软枝条上，像把一小片晴空折进花束。它安静又透亮，适合替那些说不出口的惦念轻轻发声。',
  giftFor: ['闺蜜小礼', '清冷心意', '日常悦己'],
  careSteps: [
    '拆束后去掉水位以下叶片，底部 45° 斜剪 2cm，深水醒花 2 小时。',
    '每 2 天换一次清水并修剪 1cm，乳汁沾手时及时用清水冲净。',
    '放在明亮散射光处，避开空调出风口与强烈直晒。',
  ],
  alternatives: [
    { name: '浅蓝飞燕草', hex: '#9DC0E6' },
    { name: '白洋桔梗', hex: '#F4EFE4' },
  ],
  relatedBouquetIds: [],
  reviewStatus: 'confirmed',
  needsReview: false,
};

function readMockBuffer(key) {
  const abs = resolveMockAsset(key);
  if (!abs || !fs.existsSync(abs)) throw httpError(`mock 素材不存在：${key}`, 500);
  return { buffer: fs.readFileSync(abs), filename: path.basename(abs), mimeType: mimeForExt(path.extname(abs).toLowerCase()) };
}

function seedDrafts() {
  return {
    'lychee-spiraea': {
      images: ['tiaohua/bouquet-pink-rose-basket.jpg', 'tiaohua/species-rose.jpg'],
      userPrompt: '保持浅粉荔枝玫瑰与奶白雾面纸，去掉原图手部与杂物，画面干净通透。',
      sourceNote: 'Flora 本地示例任务 · 参考图取自 miniprogram/assets/mock 标准图库本地演示授权。',
      copyrightNote: '仅用于 Flora 本地工作台演示与标准化图鉴建档，原图版权归 Flora 项目所有。',
      seed: {
        draft: {
          shortName: '荔枝玫瑰雪柳',
          name: '荔枝玫瑰雪柳 · 法式手捧',
          form: 'french-bouquet',
          subFilters: ['gentle', 'gift'],
          orb: ['#F298B8', '#F2E3CA', '#77B678'],
          toneLabel: '柔粉奶白',
          badgeText: '应季主推',
          badgeTone: 'lime',
          sizeSpec: '中号 · 约 30×38cm',
          vaseLife: '瓶插花期 5–7 天',
          dailyLight: false,
          petSafe: false,
          defaultGreeting: '愿你像这束春天里的花，永远自在舒展，被温柔和好天气偏爱。',
          aiReason: '花头紧实带浅荔枝甜香，柔粉配奶白怎么送都不踩雷。',
          ingredients: [
            { role: 'main', speciesId: 'rose', name: '荔枝玫瑰', latin: "Rosa 'Pink O'Hara' · 粉荔枝花园月季", isNewSpecies: false },
            { role: 'secondary', speciesId: 'spiraea', name: '雪柳', latin: 'Spiraea thunbergii · 珍珠绣线菊', isNewSpecies: false },
            { role: 'foliage', speciesId: 'eucalyptus', name: '银叶尤加利', latin: 'Eucalyptus cinerea · 银叶尤加利', isNewSpecies: false },
            { role: 'secondary', speciesId: 'delphinium', name: '飞燕草', latin: 'Delphinium elatum · 高花翠雀切花', isNewSpecies: false },
          ],
        },
        newSpecies: [],
      },
    },
    'cappuccino-bucket': {
      images: ['tiaohua/bouquet-champagne-orchid-bouquet.jpg', 'tiaohua/bouquet-red-rose-wing-bucket.jpg'],
      userPrompt: '保留奶油卡布奇诺玫瑰与奶白抱抱桶，去掉背景杂物，保留复古暖调质感。',
      sourceNote: 'Flora 本地示例任务 · 参考图取自 miniprogram/assets/mock 标准图库本地演示授权。',
      copyrightNote: '仅用于 Flora 本地工作台演示与标准化图鉴建档，原图版权归 Flora 项目所有。',
      seed: {
        draft: {
          shortName: '奶油卡布奇诺抱抱桶',
          name: '奶油卡布奇诺抱抱桶 · 法式暖调',
          form: 'hug-bucket',
          subFilters: ['gentle', 'gift', 'long'],
          orb: ['#E8C2A4', '#B88468', '#EFE1CC'],
          toneLabel: '粉棕奶油',
          badgeText: '人气抱抱桶',
          badgeTone: 'blush',
          sizeSpec: '礼桶 · 免插瓶',
          vaseLife: '插泥观赏 5–7 天',
          dailyLight: false,
          petSafe: false,
          defaultGreeting: '不用另外找花瓶，拆开放在窗边就很好看。',
          aiReason: '奶白礼桶自带仪式感，不用额外找花瓶，花期也比普通手捧更省心。',
          ingredients: [
            { role: 'main', speciesId: 'rose-cappuccino', name: '卡布奇诺玫瑰', latin: "Rosa × hybrida 'Cappuccino'", isNewSpecies: false },
            { role: 'secondary', speciesId: 'lisianthus', name: '白洋桔梗', latin: 'Eustoma grandiflorum', isNewSpecies: false },
            { role: 'foliage', speciesId: 'ruscus', name: '意大利鲁斯可斯', latin: 'Ruscus aculeatus', isNewSpecies: true },
            { role: 'foliage', speciesId: 'olive', name: '橄榄枝', latin: 'Olea europaea', isNewSpecies: false },
          ],
        },
        newSpecies: [makeSeedNewSpecies(RUSCUS_DRAFT, { reviewStatus: 'pending' })],
      },
    },
    'blue-star-bouquet': {
      images: ['tiaohua/bouquet-ice-blue-rose-bouquet.jpg', 'tiaohua/species-spiraea.jpg'],
      userPrompt: '保持雾蓝清透蓝星花与白色包装，极简纯白背景，突出轻盈法式手捧线条。',
      sourceNote: 'Flora 本地示例任务 · 参考图取自 miniprogram/assets/mock 标准图库本地演示授权。',
      copyrightNote: '仅用于 Flora 本地工作台演示与标准化图鉴建档，原图版权归 Flora 项目所有。',
      seed: {
        autoApprove: true,
        approver: 'Flora Studio 示例终审',
        approveNote: '蓝星花法式手捧示例终审签核，导出 Flora 标准资产包。',
        draft: {
          shortName: '蓝星花法式手捧',
          name: '蓝星花法式手捧 · 清透蓝白',
          form: 'french-bouquet',
          subFilters: ['gentle', 'gift'],
          orb: ['#8AB8E8', '#E3ECF6', '#86A987'],
          toneLabel: '雾蓝清透',
          badgeText: '法式清透',
          badgeTone: 'iris',
          sizeSpec: '中号 · 约 28×36cm',
          vaseLife: '瓶插花期 5–7 天',
          dailyLight: true,
          petSafe: false,
          defaultGreeting: '愿这抹清透的蓝，替我把一句轻轻的祝福送到你手边，日子松弛又有光。',
          aiReason: '蓝星花点出清透蓝调，搭配雪柳与橄榄枝，整体克制又轻盈。',
          ingredients: [
            { role: 'main', speciesId: 'rose', name: '白荔枝玫瑰', latin: "Rosa 'Pink O'Hara' · 粉荔枝花园月季", isNewSpecies: false },
            { role: 'main', speciesId: 'tweedia', name: '蓝星花', latin: 'Oxypetalum coeruleum · 夹竹桃科蓝星花', isNewSpecies: true },
            { role: 'secondary', speciesId: 'spiraea', name: '雪柳', latin: 'Spiraea thunbergii · 珍珠绣线菊', isNewSpecies: false },
            { role: 'foliage', speciesId: 'olive', name: '橄榄枝', latin: 'Olea europaea · 欧洲油橄榄枝', isNewSpecies: false },
          ],
        },
        newSpecies: [makeSeedNewSpecies(TWEEDIA_DRAFT, { reviewStatus: 'confirmed' })],
      },
    },
  };
}

/**
 * 首次启动若缺少内置示范任务，自动预置 3 个真实感示范任务并跑通流水线。
 * （Flora 14 款基准花束由 store 预加载，二者互不冲突且不覆盖已有用户数据）
 */
export async function ensureSeedJobs({ store, config, speciesStore = null, env = undefined }) {
  const dataDir = store?.dataDir || config?.dataDir || '';
  const prefs = readStudioPrefs(dataDir, env);
  if (prefs.skipSeedJobs === true) {
    return {
      seeded: false,
      ids: store.listJobs().map((job) => job.id),
    };
  }
  const existingIds = new Set(store.listJobs().map((job) => job && job.id).filter(Boolean));
  const seeds = seedDrafts();
  const ids = [];
  for (const [id, seed] of Object.entries(seeds)) {
    if (existingIds.has(id)) continue;
    // 清理可能残留的同 ID 示例目录，确保示例包为干净 v1
    const jobDir = store.jobDir(id);
    fs.rmSync(jobDir, { recursive: true, force: true });
    fs.rmSync(path.join(store.distDir, id), { recursive: true, force: true });
    const images = seed.images.map((key) => readMockBuffer(key));
    const job = await createJob({
      store,
      config,
      speciesStore,
      input: {
        jobId: id,
        sourceNote: seed.sourceNote,
        copyrightNote: seed.copyrightNote,
        userPrompt: seed.userPrompt,
        images,
        seed: seed.seed,
      },
    });
    ids.push(job.id);
  }
  return {
    seeded: ids.length > 0,
    ids: ids.length > 0 ? ids : store.listJobs().map((job) => job.id),
  };
}

// ─────────────────────────────────────────────────────────────
// 花材库（花鉴母库）单花 / 叶材生产流水线
// ─────────────────────────────────────────────────────────────

function getSpeciesForMutation(speciesStore, id) {
  if (!speciesStore) throw httpError('花材库未初始化', 500);
  if (!isValidSpeciesId(id)) throw httpError('花材 ID 不合法', 400);
  const record = speciesStore.getSpecies(id);
  if (!record) throw httpError(`花材不存在：${id}`, 404);
  return structuredClone(record);
}

function writeSpeciesReferenceImages({ speciesStore, speciesId, images }) {
  const baseDir = speciesStore.ensureSpeciesDir(speciesId);
  const sourceDir = path.join(baseDir, 'source');
  fs.rmSync(sourceDir, { recursive: true, force: true });
  const refs = [];
  for (let i = 0; i < images.length; i += 1) {
    const file = images[i];
    validateUploadImage(file, '参考图');
    const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
    const safeExt = IMAGE_EXTS.has(ext) ? ext : '.jpg';
    const rel = `source/reference-${String(i + 1).padStart(2, '0')}${safeExt}`;
    const abs = speciesStore.resolveSpeciesPath(speciesId, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, file.buffer);
    refs.push({
      name: path.basename(String(file.filename || file.name || rel)),
      path: rel,
      mimeType: file.mimeType || mimeForExt(safeExt),
      bytes: byteSize(file.buffer),
      sha256: sha256Buffer(file.buffer),
    });
  }
  return refs;
}

function applySpeciesQaStatus(record, qa) {
  record.qaReport = qa;
  if (qa.summary.blocked > 0) record.status = 'needs_attention';
  else if (record.status === 'needs_attention' || record.status === 'rejected') record.status = 'draft';
  return record;
}

/**
 * POST /api/species：参考图 1–3 张 → 识花草稿 → 960×960 白底标本图 → 机器预审
 */
export async function createWorkbenchSpecies({ speciesStore, config, input = {} }) {
  if (!speciesStore) throw httpError('花材库未初始化', 500);
  const specimenImage = input.specimenImage || null;
  const images = Array.isArray(input.referenceImages)
    ? input.referenceImages
    : Array.isArray(input.images)
      ? input.images
      : [];
  if (!specimenImage && (images.length < 1 || images.length > 3)) {
    throw httpError('请上传 1 张单花成品图（或 1–3 张单花参考图）', 400);
  }
  if (images.length > 3) throw httpError('单花参考图最多上传 3 张', 400);
  if (specimenImage) validateUploadImage(specimenImage, '单花成品图');
  for (const image of images) validateUploadImage(image, '参考图');
  const nameHint = typeof input.nameHint === 'string' ? input.nameHint.trim().slice(0, 80) : '';
  const latinHint = typeof input.latinHint === 'string' ? input.latinHint.trim().slice(0, 120) : '';
  const category = SPECIES_CATEGORIES.includes(input.category) ? input.category : '';
  const userPrompt = normalizeUserPrompt(input.userPrompt ?? input.prompt ?? input.user_prompt);

  const visionFiles = specimenImage ? [specimenImage, ...images] : images;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-species-vision-'));
  let extraction;
  try {
    const tempPaths = [];
    for (let i = 0; i < visionFiles.length; i += 1) {
      const file = visionFiles[i];
      const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
      const safeExt = IMAGE_EXTS.has(ext) ? ext : '.jpg';
      const tempPath = path.join(tempDir, `reference-${i + 1}${safeExt}`);
      fs.writeFileSync(tempPath, file.buffer);
      tempPaths.push(tempPath);
    }
    try {
      extraction = await extractSpeciesDraft({
        imagePaths: tempPaths,
        config,
        nameHint,
        category,
        userPrompt,
        catalog: resolvePublishedCatalog(speciesStore),
      });
    } catch (error) {
      throw httpError(redactSecrets(error.message || String(error), config), 502);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const draft = extraction?.draft || {};
  if (latinHint && !draft.latin) draft.latin = latinHint;
  let speciesId = String(draft.id || '').trim();
  if (!isValidSpeciesId(speciesId)) speciesId = slugifySpeciesId(draft.name || draft.id || nameHint || 'species');
  if (!isValidSpeciesId(speciesId)) speciesId = slugifySpeciesId(`${nameHint || 'species'}-${Date.now()}`);
  const existing = speciesStore.getSpecies(speciesId);
  const catalogSp = getCatalogSpeciesById(speciesId);
  const speciesDir = speciesStore.ensureSpeciesDir(speciesId);

  const refs = images.length > 0 ? writeSpeciesReferenceImages({ speciesStore, speciesId, images }) : [];
  const outAbs = speciesStore.resolveSpeciesPath(speciesId, SPECIES_MEDIA_SPECIMEN);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  let specimenResult;
  if (specimenImage) {
    const ext = extFromNameOrMime(specimenImage.filename || specimenImage.name, specimenImage.mimeType);
    const safeExt = IMAGE_EXTS.has(ext) ? ext : '.jpg';
    const rawUploadAbs = speciesStore.resolveSpeciesPath(speciesId, `source/specimen-upload${safeExt}`);
    fs.mkdirSync(path.dirname(rawUploadAbs), { recursive: true });
    fs.writeFileSync(rawUploadAbs, specimenImage.buffer);
    const toolRes = runMediaTool(['normalize-specimen', '--input', rawUploadAbs, '--out', outAbs], { config });
    specimenResult = {
      ok: true,
      action: 'direct-specimen-upload',
      provider: 'direct-upload',
      model: 'studio-finished',
      mode: 'direct',
      artifact: toolRes,
    };
  } else {
    const firstRefAbs = speciesStore.resolveSpeciesPath(speciesId, refs[0].path);
    specimenResult = await generateSpecimen({
      config,
      species: { ...draft, id: speciesId },
      speciesId,
      outPath: outAbs,
      referencePath: firstRefAbs,
      referencePaths: images.map((_, index) => speciesStore.resolveSpeciesPath(speciesId, refs[index].path)),
      isNewSpecies: !catalogSp,
      userPrompt,
    });
  }

  const content = pickSpeciesFields(draft);
  content.id = speciesId;
  if (category) content.category = category;
  content.imageKey =
    existing?.origin === 'flora-base' && existing.imageKey
      ? existing.imageKey
      : catalogSp?.imageKey || SPECIES_MEDIA_SPECIMEN;
  const timestamp = nowIso();
  const record = {
    ...content,
    origin: existing?.origin || (catalogSp ? 'flora-base' : 'workbench'),
    status: 'draft',
    userPrompt,
    media: { specimen: SPECIES_MEDIA_SPECIMEN },
    referenceImages: refs,
    sourceImageKey: existing?.sourceImageKey || catalogSp?.imageKey || '',
    provenance: {
      vision: { provider: extraction?.provider || 'demo', model: extraction?.model || 'flora-vision-demo' },
      image: { provider: specimenResult.provider, model: specimenResult.model },
      mode: extraction?.mode === 'live' || specimenResult.mode === 'live' ? 'live' : 'demo',
    },
    qaReport: null,
    rejections: existing?.rejections || [],
    approvals: existing?.approvals || [],
    exports: existing?.exports || [],
    createdAt: existing?.createdAt || timestamp,
    updatedAt: timestamp,
  };
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  record.qaReport = qa;
  const saved = speciesStore.saveSpecies(record);
  return {
    species: saved,
    created: !existing,
    extraction: {
      provider: extraction?.provider || 'demo',
      model: extraction?.model || 'flora-vision-demo',
      mode: extraction?.mode || 'demo',
      matched: extraction?.matched || '',
    },
    artifact: summarizeSpecimenArtifact(specimenResult),
  };
}

function summarizeSpecimenArtifact(result) {
  if (!result || typeof result !== 'object') return null;
  return {
    ok: result.ok !== false,
    action: result.action || 'generateSpecimen',
    provider: result.provider || 'media-tools',
    model: result.model || null,
    mode: result.mode || null,
  };
}

const SPECIES_EDITABLE_FIELDS = [
  'category',
  'name',
  'latin',
  'vibe',
  'orb',
  'season',
  'peakMonths',
  'vaseLife',
  'careDifficulty',
  'scent',
  'petSafe',
  'petLabel',
  'tags',
  'buyingTips',
  'rescueTips',
  'vaseStyling',
  'meaning',
  'meaningShort',
  'story',
  'zodiac',
  'birthMonth',
  'giftFor',
  'careSteps',
  'alternatives',
  'relatedBouquetIds',
  'longLasting',
  'shortMeta',
];

export function patchSpecies({ speciesStore, config, id, patch = {} } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw httpError('PATCH 请求体必须是对象', 400);
  }
  const nested =
    patch.species && typeof patch.species === 'object' && !Array.isArray(patch.species)
      ? patch.species
      : null;
  const source = nested ? { ...patch, ...nested } : patch;
  for (const key of SPECIES_EDITABLE_FIELDS) {
    if (source[key] !== undefined) {
      if (key === 'zodiac' || key === 'birthMonth') {
        if (source[key] === null || (typeof source[key] === 'string' && !source[key].trim())) {
          delete record[key];
        } else {
          record[key] = typeof source[key] === 'string' ? source[key].trim() : source[key];
        }
      } else {
        record[key] = source[key];
      }
    }
  }
  if (Array.isArray(record.orb)) record.orb = record.orb.map((c) => String(c).toUpperCase());
  if (source.userPrompt !== undefined || source.prompt !== undefined || source.user_prompt !== undefined) {
    record.userPrompt = normalizeUserPrompt(source.userPrompt ?? source.prompt ?? source.user_prompt);
  }
  record.updatedAt = nowIso();
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  applySpeciesQaStatus(record, qa);
  appendSpeciesHistory(record, 'patch', `status=${record.status}; blocked=${qa.summary.blocked}`);
  return speciesStore.saveSpecies(record);
}

function appendSpeciesHistory(record, action, detail) {
  if (!record || typeof record !== 'object') return;
  if (!Array.isArray(record.history)) record.history = [];
  record.history.push({ at: nowIso(), action, detail: detail ? String(detail) : '' });
  if (record.history.length > 40) record.history = record.history.slice(-40);
}

export async function regenerateSpecies({ speciesStore, config, id, userPrompt } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  if (userPrompt !== undefined && userPrompt !== null) {
    record.userPrompt = normalizeUserPrompt(userPrompt);
  }
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const outAbs = speciesStore.resolveSpeciesPath(id, SPECIES_MEDIA_SPECIMEN);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const catalogSp = getCatalogSpeciesById(id);
  let referencePath = null;
  for (const ref of record.referenceImages || []) {
    if (!ref?.path || !isSafeRelativeMediaKey(ref.path)) continue;
    try {
      const abs = speciesStore.resolveSpeciesPath(id, ref.path);
      if (fs.existsSync(abs)) {
        referencePath = abs;
        break;
      }
    } catch {
      // 忽略不可读参考图
    }
  }
  if (!referencePath && catalogSp?.imageExists) referencePath = catalogSp.imagePath;
  const artifact = await generateSpecimen({
    config,
    species: { ...record, id },
    speciesId: id,
    outPath: outAbs,
    referencePath,
    isNewSpecies: !catalogSp,
    userPrompt: record.userPrompt || '',
  });
  record.media = { ...(record.media || {}), specimen: SPECIES_MEDIA_SPECIMEN };
  record.provenance = {
    ...(record.provenance || {}),
    image: { provider: artifact.provider, model: artifact.model },
    mode: artifact.mode === 'live' ? 'live' : record.provenance?.mode || 'demo',
  };
  record.updatedAt = nowIso();
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  applySpeciesQaStatus(record, qa);
  appendSpeciesHistory(record, 'regenerate', `specimen:${artifact.provider || 'demo'}`);
  const saved = speciesStore.saveSpecies(record);
  return { species: saved, artifact: summarizeSpecimenArtifact(artifact) };
}

export async function replaceSpeciesImage({ speciesStore, config, id, file } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  validateUploadImage(file, '替换图片');
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const ext = extFromNameOrMime(file.filename || file.name, file.mimeType);
  const safeExt = IMAGE_EXTS.has(ext) ? ext : '.jpg';
  const tempRel = `source/replacement-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${safeExt}`;
  const tempAbs = speciesStore.resolveSpeciesPath(id, tempRel);
  fs.mkdirSync(path.dirname(tempAbs), { recursive: true });
  fs.writeFileSync(tempAbs, file.buffer);
  const outAbs = speciesStore.resolveSpeciesPath(id, SPECIES_MEDIA_SPECIMEN);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  let toolResult;
  try {
    toolResult = runMediaTool(['normalize-specimen', '--input', tempAbs, '--out', outAbs], { config });
  } finally {
    fs.rmSync(tempAbs, { force: true });
  }
  record.media = { ...(record.media || {}), specimen: SPECIES_MEDIA_SPECIMEN };
  record.provenance = {
    ...(record.provenance || {}),
    lastManualReplacement: { target: 'specimen', at: nowIso() },
  };
  record.updatedAt = nowIso();
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  applySpeciesQaStatus(record, qa);
  appendSpeciesHistory(record, 'replace-image', `specimen:${id}`);
  const saved = speciesStore.saveSpecies(record);
  return { species: saved, artifact: summarizeSpecimenArtifact(toolResult) };
}

export function rerunSpeciesQA({ speciesStore, config, id } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  applySpeciesQaStatus(record, qa);
  record.updatedAt = nowIso();
  appendSpeciesHistory(record, 'qa', `passed=${qa.summary.passed},blocked=${qa.summary.blocked}`);
  const saved = speciesStore.saveSpecies(record);
  return saved;
}

export function rejectSpecies({ speciesStore, config, id, reason, reviewer } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  const trimmed = String(reason || '').trim();
  if (!trimmed) throw httpError('驳回原因不能为空', 400);
  const entry = {
    reason: trimmed,
    rejectedBy: String(reviewer || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员',
    rejectedAt: nowIso(),
  };
  if (!Array.isArray(record.rejections)) record.rejections = [];
  record.rejections.push(entry);
  record.lastRejection = entry;
  record.status = 'rejected';
  record.updatedAt = nowIso();
  appendSpeciesHistory(record, 'reject', trimmed.slice(0, 120));
  return speciesStore.saveSpecies(record);
}

export async function approveSpecies({
  speciesStore,
  config,
  id,
  approver,
  approvedBy,
  note,
  approvalNote,
  approvedAt,
} = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  record.qaReport = qa;
  const qaCheck = validateQaForExport(qa, { species: true });
  if (!qaCheck.ok) {
    record.status = 'needs_attention';
    record.updatedAt = nowIso();
    appendSpeciesHistory(record, 'approve-blocked', qaCheck.reasons.join('；').slice(0, 160));
    speciesStore.saveSpecies(record);
    const error = httpError(`拒绝入库：${qaCheck.reasons.join('；')}`, 400);
    error.qa = qa;
    throw error;
  }
  const approverName =
    String(approver || approvedBy || record.approver || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const approvalNoteText = String(note || approvalNote || '').trim();
  const timestamp = approvedAt || nowIso();
  return withFileTransaction((transaction) => {
    const exportResult = exportSpeciesPackage(record, {
      distDir: speciesStore.distDir,
      transaction,
      speciesDir,
      approver: approverName,
      note: approvalNoteText,
      approvedAt: timestamp,
      config,
      qaReport: qa,
    });
    const approvalRecord = {
      approvedBy: approverName,
      approvedAt: timestamp,
      note: approvalNoteText,
      exportVersion: exportResult.version,
      packageDir: exportResult.packageDir,
    };
    if (!Array.isArray(record.approvals)) record.approvals = [];
    record.approvals.push(approvalRecord);
    if (!Array.isArray(record.exports)) record.exports = [];
    record.exports.push({
      version: exportResult.version,
      packageDir: exportResult.packageDir,
      createdAt: timestamp,
      approvedBy: approverName,
      note: approvalNoteText,
      fileCount: exportResult.files.length,
      fileHashes: exportResult.fileHashes,
    });
    record.status = 'published';
    record.publishedAt = timestamp;
    record.approvedBy = approverName;
    record.approvedAt = timestamp;
    record.approvalNote = approvalNoteText;
    record.latestExport = record.exports[record.exports.length - 1];
    record.updatedAt = nowIso();
    appendSpeciesHistory(record, 'approve-export', `v${exportResult.version}`);
    record.qaReport = {
      ...qa,
      approvedBy: approverName,
      approvedAt: timestamp,
      approvalNote: approvalNoteText,
      approval: { approvedBy: approverName, approvedAt: timestamp, note: approvalNoteText },
      export: { version: exportResult.version, packageDir: exportResult.packageDir, exportedAt: timestamp },
    };
    const saved = speciesStore.saveSpecies(record);
    return { species: saved, export: exportResult };
  });
}

export function ensureSpeciesQaReport({ speciesStore, config, id } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  if (record.qaReport) return record;
  const speciesDir = speciesStore.speciesDir(id);
  record.qaReport = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  return record;
}

/** 将已发布花束撤回待终审，并重跑机器预审（保留历史导出与图片） */
export function unpublishJob({ store, config, jobId, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const wasPublished = job.status === 'published' || job.status === 'exported';
  if (wasPublished) store.unpublishJob(jobId);
  const catalog = resolvePublishedCatalog(speciesStore);
  const qa = runAutoQA(job, { jobDir, config, catalog, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  if (wasPublished) {
    job.status = qa.summary.canApprove ? 'ready_for_review' : 'needs_attention';
  } else if (!qa.summary.canApprove) {
    job.status = 'needs_attention';
  }
  job.updatedAt = nextRevision(job.updatedAt);
  const history = Array.isArray(job.history) ? job.history : [];
  const last = history[history.length - 1];
  if (!last || last.action !== 'unpublish') {
    appendHistory(job, 'unpublish', `status=${job.status}`);
  }
  store.saveJob(job);
  return job;
}

/** 将已发布花材撤回待终审，并重跑单花机器预审（保留历史导出与图片） */
export function unpublishSpecies({ speciesStore, config, id } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const wasPublished = record.status === 'published' || record.status === 'approved';
  if (wasPublished) speciesStore.unpublishSpecies(id);
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  record.qaReport = qa;
  if (wasPublished) {
    if (!qa.summary.canApprove) {
      if (qa.summary.blocked > 0) record.status = 'needs_attention';
    } else {
      record.status = 'ready_for_review';
    }
  }
  record.updatedAt = nowIso();
  const history = Array.isArray(record.history) ? record.history : [];
  const last = history[history.length - 1];
  if ((!last || last.action !== 'unpublish') && record.status === 'ready_for_review') {
    appendSpeciesHistory(record, 'unpublish', `status=${record.status}`);
  }
  return speciesStore.saveSpecies(record);
}

/** 汇总全部任务里待补拍/待入库的新花材（待补单花池） */
export function listPendingSpecies({ store, speciesStore = null } = {}) {
  const pool = new Map();
  const jobs = store ? store.listJobs() : [];
  for (const job of jobs) {
    if (!job || resolveMaterialType(job) === 'artificial' || !Array.isArray(job.newSpecies)) continue;
    for (const sp of job.newSpecies) {
      if (!sp || !sp.id) continue;
      const inLibrary = speciesStore ? speciesStore.getSpecies(sp.id) : null;
      const publishedInLibrary =
        inLibrary && (inLibrary.status === 'published' || inLibrary.status === 'approved');
      if (publishedInLibrary && sp.specimenPending !== true) continue;
      const current = pool.get(sp.id) || {
        id: sp.id,
        name: sp.name || sp.id,
        latin: sp.latin || '',
        category: sp.category || 'cut-flower',
        petSafe: sp.petSafe === true,
        specimenPending: Boolean(sp.specimenPending),
        reviewStatus: sp.reviewStatus || 'pending',
        bouquetIds: [],
        bouquetNames: [],
      };
      if (sp.specimenPending === true) current.specimenPending = true;
      if (!current.bouquetIds.includes(job.id)) {
        current.bouquetIds.push(job.id);
        current.bouquetNames.push(job.bouquet?.shortName || job.bouquet?.name || job.id);
      }
      pool.set(sp.id, current);
    }
  }
  return Array.from(pool.values());
}

export const seedDemoJobs = ensureSeedJobs;
export const runJobPipeline = runNewJobPipeline;
export const patchJobFields = patchJob;
export const regenerate = regenerateAsset;
export const replaceImage = replaceJobImage;
export const runQA = rerunQA;
export const reject = rejectJob;
export const approve = approveJob;
export const runPipeline = runNewJobPipeline;
export const createSpecies = createWorkbenchSpecies;
export const patchSpeciesFields = patchSpecies;
export const regenerateSpeciesAsset = regenerateSpecies;
export const replaceSpeciesAsset = replaceSpeciesImage;
export const rerunSpeciesQa = rerunSpeciesQA;
export const rejectSpeciesRecord = rejectSpecies;
export const approveSpeciesRecord = approveSpecies;
