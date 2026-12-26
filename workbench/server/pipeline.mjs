import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BOUQUET_BADGE_TONES,
  BOUQUET_FORMS,
  BOUQUET_SUB_FILTER_VALUES,
  CURATION_ENUMS,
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
  computePetSafety,
  findPetRecord,
  runAutoQA,
  runSpeciesAutoQa,
} from './auto-qa.mjs';
import { exportBouquet, exportSpeciesPackage, validateQaForExport } from './exporter.mjs';
import {
  SPECIES_MEDIA_SPECIMEN,
  isValidSpeciesId,
  pickSpeciesFields,
} from './species-store.mjs';
import { readStudioPrefs } from './store.mjs';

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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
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

function catalogAssetCopy(job, jobDir, speciesId) {
  const species = getCatalogSpeciesById(speciesId);
  if (!species) return null;
  const sourcePath = species.imageExists ? species.imagePath : resolveMockAsset(species.imageKey);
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
    reviewStatus: 'confirmed',
    needsReview: false,
  };
  return base;
}

function normalizeNewSpeciesList(job, rawList, ingredients, paletteFallback) {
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
      reviewStatus: sp.reviewStatus === 'pending' ? 'pending' : 'confirmed',
      needsReview: sp.reviewStatus === 'pending' || sp.needsReview === true,
    };
    if (filled.reviewStatus === 'pending') filled.needsReview = true;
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
    const isCatalog = Boolean(getCatalogSpeciesById(ingredient.speciesId));
    if (isCatalog) {
      ingredient.isNewSpecies = false;
      continue;
    }
    if (!ingredient.speciesId) {
      const match = findCatalogSpecies(ingredient.name) || findCatalogSpecies(ingredient.latin);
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

function resolveIngredientImageAbs(job, jobDir, ingredient, speciesStore = null) {
  const roots = controlledResourceRoots(jobDir);
  if (!ingredient || ingredient.role === 'wrapping') {
    if (ingredient?.imagePath && isSafeRelativeMediaKey(ingredient.imagePath)) {
      const abs = jobReadPath(jobDir, ingredient.imagePath);
      if (fs.existsSync(abs)) return abs;
    }
    return null;
  }
  // 优先级 1：工作台花材库最新 approved 单花白底图
  if (speciesStore && ingredient.speciesId) {
    const approvedPath = speciesStore.findApprovedSpecimenPath(ingredient.speciesId);
    if (approvedPath && fs.existsSync(approvedPath)) {
      const allowed = assertControlledAbsolutePath(
        approvedPath,
        roots,
        `花材「${ingredient.name || ingredient.speciesId || '未命名'}」花材库标本图`,
      );
      if (fs.existsSync(allowed)) return allowed;
    }
  }
  // 优先级 2：当前任务 newSpecies / media 图；优先级 3：Flora 原生 18 种图
  const candidates = [];
  if (ingredient.imagePath) candidates.push(ingredient.imagePath);
  if (ingredient.speciesId) {
    if (job.media.species?.[ingredient.speciesId]) candidates.push(job.media.species[ingredient.speciesId]);
    if (job.media.catalogSpecies?.[ingredient.speciesId]) {
      candidates.push(job.media.catalogSpecies[ingredient.speciesId]);
    }
    const sp = (job.newSpecies || []).find((item) => item.id === ingredient.speciesId);
    if (sp?.imageKey) candidates.push(sp.imageKey);
    const catalogSpecies = getCatalogSpeciesById(ingredient.speciesId);
    if (catalogSpecies?.imageExists) candidates.push(catalogSpecies.imagePath);
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (path.isAbsolute(candidate)) {
      const allowed = assertControlledAbsolutePath(
        candidate,
        roots,
        `花材「${ingredient.name || ingredient.speciesId || '未命名'}」imagePath`,
      );
      if (fs.existsSync(allowed)) return allowed;
      continue;
    }
    if (!isSafeRelativeMediaKey(candidate)) continue;
    const abs = jobReadPath(jobDir, candidate);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

function buildSpecItems(job, jobDir, speciesStore = null) {
  return (job.ingredients || []).map((ingredient) => ({
    role: ingredient.role,
    label: ingredient.name || ingredient.speciesId || ingredient.role,
    imagePath: resolveIngredientImageAbs(job, jobDir, ingredient, speciesStore) || '',
  }));
}

function applyDerivedBouquetFields(job, options = {}) {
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
  const context = {
    catalog: CATALOG_SPECIES,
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
  let ingredients = (draft.ingredients || [])
    .filter((item) => item && item.role !== 'wrapping')
    .map((item) => normalizeIngredient(item));
  // 先校正已有花材映射并复制标准图鉴白底图
  for (const ingredient of ingredients) {
    if (!ingredient) continue;
    const match =
      (ingredient.speciesId && getCatalogSpeciesById(ingredient.speciesId)) ||
      (!ingredient.speciesId && !ingredient.isNewSpecies
        ? findCatalogSpecies(ingredient.name) || findCatalogSpecies(ingredient.latin)
        : null);
    if (match) {
      ingredient.speciesId = match.id;
      ingredient.isNewSpecies = false;
      const copied = catalogAssetCopy(job, jobDir, match.id);
      if (copied) ingredient.imagePath = copied;
    }
  }
  const newSpecies = normalizeNewSpeciesList(job, rawNewSpecies, ingredients, isHexOrb(draft.orb) ? draft.orb : ['#E7B8A8', '#F6E6E0', '#7FA883']);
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
      const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId);
      if (copied) ingredient.imagePath = copied;
    }
  }
  return { ingredients, newSpecies };
}

function buildBouquetFromDraft(job, draft, ingredients, newSpecies) {
  const palette = isHexOrb(draft.orb) ? draft.orb.map((c) => String(c).toUpperCase()) : ['#F298B8', '#F2E3CA', '#77B678'];
  const form = BOUQUET_FORMS.includes(draft.form) ? draft.form : 'bouquet';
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
    defaultGreeting: String(draft.defaultGreeting || '愿这束花把好天气和温柔一起带到你身边。').trim(),
    aiReason: String(draft.aiReason || 'AI 根据参考图花材与配色生成的法式花束方案。').trim(),
    coverImageKey: job.media.cover,
  };
  applyDerivedBouquetFields(job);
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
  const referenceAbs = (job.referenceImages || []).map((rel) => jobReadPath(jobDir, rel));
  const analysisImages = directCoverAbs && fs.existsSync(directCoverAbs)
    ? [directCoverAbs, ...referenceAbs]
    : referenceAbs;
  let visionResult;
  try {
    visionResult = await visionAnalyze({
      imagePaths: analysisImages,
      config,
      catalog: CATALOG_SPECIES,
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
    rawNewSpecies = [];
  }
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
    { deferNewSpeciesSpecimens: Boolean(options.deferNewSpeciesSpecimens) },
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
  buildBouquetFromDraft(job, draft, ingredients, newSpecies);
  job.card = { ...(job.card || {}), greeting: job.bouquet.defaultGreeting };
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  job.status = qa.summary.canApprove ? 'ready_for_review' : 'needs_attention';
  job.updatedAt = nowIso();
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
  store.createJob(job);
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
      },
    });
    if (input.seed?.autoApprove) {
      await approveJob({
        store,
        config,
        jobId: job.id,
        approver: input.seed.approver || 'Flora Studio 示例终审',
        note: input.seed.approveNote || '示例任务终审签核并导出标准资产包',
        speciesStore,
      });
    }
    store.saveJob(job);
    return job;
  } catch (error) {
    job.status = 'failed';
    job.error = redactSecrets(error.message || String(error), config);
    job.updatedAt = nowIso();
    appendHistory(job, 'failed', job.error);
    store.saveJob(job);
    throw error;
  }
}

function getJobForMutation(store, jobId) {
  const job = store.getJob(jobId);
  if (!job) throw httpError(`任务不存在：${jobId}`, 404);
  return job;
}

function syncMediaLinks(job) {
  job.bouquet = job.bouquet || {};
  job.bouquet.id = job.id;
  job.bouquet.coverImageKey = job.media.cover;
}

function syncExistingIngredientAssets(job, jobDir, ingredients) {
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
      const match = findCatalogSpecies(ingredient.name) || findCatalogSpecies(ingredient.latin);
      if (match) {
        ingredient.speciesId = match.id;
        ingredient.isNewSpecies = false;
      }
    }
    if (ingredient.speciesId && getCatalogSpeciesById(ingredient.speciesId)) {
      if (!ingredient.imagePath || !isSafeRelativeMediaKey(ingredient.imagePath)) {
        const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId);
        if (copied) ingredient.imagePath = copied;
      } else {
        const abs = jobReadPath(jobDir, ingredient.imagePath);
        if (!fs.existsSync(abs)) {
          const copied = catalogAssetCopy(job, jobDir, ingredient.speciesId);
          if (copied) ingredient.imagePath = copied;
        }
      }
    }
  }
  return ingredients;
}

/**
 * 人工行内编辑：即时重算派生字段、建议猫狗安全，并重跑 Auto-QA
 */
export function patchJob({ store, config, jobId, patch = {} }) {
  // 校验失败时不得把已修改的配料、新物种或来源留在内存中的任务上。
  const job = structuredClone(getJobForMutation(store, jobId));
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
  if (!job.media.catalogSpecies) job.media.catalogSpecies = {};
  if (!artificial) syncExistingIngredientAssets(job, jobDir, job.ingredients || []);
  // 新加入的新花材如果缺少图片，给出清晰 QA 阻断（不静默伪造）
  syncMediaLinks(job);
  applyDerivedBouquetFields(job);
  if (!job.card) job.card = { greeting: job.bouquet.defaultGreeting };
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nowIso();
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
    const catalogSp = getCatalogSpeciesById(id);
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
  syncMediaLinks(job);
  applyDerivedBouquetFields(job);
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nowIso();
  store.saveJob(job);
  return { job, artifact };
}

export async function replaceJobImage({ store, config, jobId, target, speciesId, file } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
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
      const catalogSp = getCatalogSpeciesById(speciesId);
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
  applyDerivedBouquetFields(job);
  updateProvenance(job, {});
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const wasPublished = job.status === 'published' || job.status === 'exported';
  job.status = !qa.summary.canApprove ? 'needs_attention' : wasPublished ? 'published' : 'ready_for_review';
  job.updatedAt = nowIso();
  store.saveJob(job);
  return { job, artifact: toolResult };
}

export function rerunQA({ store, config, jobId } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  if (!qa.summary.canApprove) job.status = 'needs_attention';
  else if (job.status !== 'published' && job.status !== 'exported') job.status = 'ready_for_review';
  job.updatedAt = nowIso();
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
  job.updatedAt = nowIso();
  appendHistory(job, 'reject', trimmed.slice(0, 120));
  store.saveJob(job);
  return job;
}

function copyJobReferencesToSpecies({ job, jobDir, speciesStore, speciesId }) {
  const baseDir = speciesStore.ensureSpeciesDir(speciesId);
  const sourceDir = path.join(baseDir, 'source');
  fs.rmSync(sourceDir, { recursive: true, force: true });
  const refs = [];
  const jobRefs = Array.isArray(job.referenceImages) ? job.referenceImages.slice(0, 3) : [];
  for (let i = 0; i < jobRefs.length; i += 1) {
    const rel = jobRefs[i];
    if (!isSafeRelativeMediaKey(rel)) continue;
    let abs;
    try {
      abs = jobReadPath(jobDir, rel);
    } catch {
      continue;
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const rawExt = path.extname(abs).toLowerCase();
    const ext = IMAGE_EXTS.has(rawExt) ? rawExt : '.jpg';
    const outRel = `source/reference-${String(i + 1).padStart(2, '0')}${ext}`;
    const outAbs = speciesStore.resolveSpeciesPath(speciesId, outRel);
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

export function depositJobNewSpeciesToLibrary({ job, jobDir, speciesStore, config, approver, approvedAt }) {
  if (resolveMaterialType(job) === 'artificial' || !speciesStore) return [];
  const deposited = [];
  const timestamp = approvedAt || nowIso();
  for (const sp of Array.isArray(job.newSpecies) ? job.newSpecies : []) {
    if (!sp || !isValidSpeciesId(sp.id)) continue;
    const id = sp.id;
    const existing = speciesStore.getSpecies(id);
    const existingApprovedSpecimen =
      existing && (existing.status === 'published' || existing.status === 'approved')
        ? speciesStore.findApprovedSpecimenPath(id)
        : null;
    // 已审核入库的母库单花以人工维护结果为准，避免花束二次签核覆盖母库已更新图片
    if (existingApprovedSpecimen) {
      deposited.push(id);
      continue;
    }
    const speciesDir = speciesStore.ensureSpeciesDir(id);
    const specimenRel = existing?.media?.specimen || SPECIES_MEDIA_SPECIMEN;
    const rel = job.media?.species?.[id] || sp.imageKey || `media/species/${id}.jpg`;
    let specimenAbs;
    try {
      specimenAbs = jobReadPath(jobDir, rel);
    } catch {
      continue;
    }
    if (!fs.existsSync(specimenAbs) || !fs.statSync(specimenAbs).isFile()) continue;
    try {
      const outAbs = speciesStore.resolveSpeciesPath(id, specimenRel);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.copyFileSync(specimenAbs, outAbs);
    } catch {
      continue;
    }
    const referenced = copyJobReferencesToSpecies({ job, jobDir, speciesStore, speciesId: id });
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
    const record = {
      ...content,
      origin: existing?.origin === 'flora-base' ? 'flora-base' : 'workbench',
      status: 'published',
      publishedAt: timestamp,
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
    const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
    record.qaReport = qa;
    speciesStore.saveSpecies(record);
    deposited.push(id);
    appendHistory(job, 'deposit-species', id);
  }
  return deposited;
}

export async function approveJob({ store, config, jobId, approver, approvedBy, note, approvalNote, approvedAt, speciesStore = null } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  const qaCheck = validateQaForExport(qa);
  if (!qaCheck.ok) {
    job.status = 'needs_attention';
    job.updatedAt = nowIso();
    store.saveJob(job);
    const error = httpError(`拒绝导出：${qaCheck.reasons.join('；')}`, 400);
    error.qa = qa;
    throw error;
  }
  const approverName = String(approver || approvedBy || job.approver || 'Flora Studio 审校员').trim() || 'Flora Studio 审校员';
  const approvalNoteText = String(note || approvalNote || '').trim();
  const timestamp = approvedAt || nowIso();
  const exportResult = exportBouquet(job, {
    distDir: store.distDir,
    jobDir,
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
  const depositedSpecies = depositJobNewSpeciesToLibrary({
    job,
    jobDir,
    speciesStore,
    config,
    approver: approverName,
    approvedAt: timestamp,
  });
  if (depositedSpecies.length > 0) job.depositedSpeciesIds = Array.from(new Set([...(job.depositedSpeciesIds || []), ...depositedSpecies]));
  job.qa = {
    ...qa,
    approvedBy: approverName,
    approvedAt: timestamp,
    approvalNote: approvalNoteText,
    approval: { approvedBy: approverName, approvedAt: timestamp, note: approvalNoteText },
    export: { version: exportResult.version, packageDir: exportResult.packageDir, exportedAt: timestamp },
  };
  job.updatedAt = nowIso();
  appendHistory(job, 'approve-export', `v${exportResult.version}`);
  store.saveJob(job);
  return { job, export: exportResult };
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
          form: 'bouquet',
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
          form: 'bucket',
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
          form: 'bouquet',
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
  return record;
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
        catalog: CATALOG_SPECIES,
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
  const qaCheck = validateQaForExport(qa);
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
  const exportResult = exportSpeciesPackage(record, {
    distDir: speciesStore.distDir,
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
}

export function ensureSpeciesQaReport({ speciesStore, config, id } = {}) {
  const record = getSpeciesForMutation(speciesStore, id);
  if (record.qaReport) return record;
  const speciesDir = speciesStore.ensureSpeciesDir(id);
  const qa = runSpeciesAutoQa(record, { speciesDir, petSafetyDb: PET_SAFETY_DB, config });
  record.qaReport = qa;
  record.updatedAt = record.updatedAt || nowIso();
  return speciesStore.saveSpecies(record);
}

/** 将已发布花束撤回待终审，并重跑机器预审（保留历史导出与图片） */
export function unpublishJob({ store, config, jobId } = {}) {
  const job = getJobForMutation(store, jobId);
  const jobDir = store.jobDir(jobId);
  const wasPublished = job.status === 'published' || job.status === 'exported';
  if (wasPublished) store.unpublishJob(jobId);
  const qa = runAutoQA(job, { jobDir, config, catalog: CATALOG_SPECIES, petSafetyDb: PET_SAFETY_DB });
  job.qa = qa;
  job.suggestedPetSafe = qa.computedPetSafe;
  if (wasPublished) {
    job.status = qa.summary.canApprove ? 'ready_for_review' : 'needs_attention';
  } else if (!qa.summary.canApprove) {
    job.status = 'needs_attention';
  }
  job.updatedAt = nowIso();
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
