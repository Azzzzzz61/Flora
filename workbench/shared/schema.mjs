import { BOUQUET_SIZE_TIERS, FORM_LABEL_MAP, normalizeBouquetForm, resolveBouquetTaxonomy } from './catalog-algo.mjs';
export { normalizeBouquetForm, LEGACY_BOUQUET_FORM_MAP as LEGACY_FORM_REMAP } from './catalog-algo.mjs';
import { PET_SAFETY_DB, PET_LABELS, findPetRecord, processingConflict, recordIsSafe } from './pet-safety.mjs';

/**
 * Flora Studio 共享 Schema 与纯派生函数
 *
 * 与 miniprogram/types/species.ts、miniprogram/types/bouquet.ts 保持 1:1 对齐：
 * - BouquetForm / BouquetSubFilter / BouquetBadgeTone / StemRole
 * - FlowerSpecies / StemSpec / BouquetItem
 *
 * 此文件不读写文件系统、不发起网络请求，方便服务端与测试独立复用。
 */

export const BOUQUET_FORMS = Object.freeze(Object.keys(FORM_LABEL_MAP));
export const BOUQUET_FORM_VALUES = BOUQUET_FORMS;
export const BouquetForm = BOUQUET_FORMS;
export const BOUQUET_FORM_LABELS = FORM_LABEL_MAP;

export const BOUQUET_BADGE_TONES = Object.freeze(['lime', 'blush', 'iris', 'soft']);
export const BOUQUET_BADGE_TONE_VALUES = BOUQUET_BADGE_TONES;
export const BouquetBadgeTone = BOUQUET_BADGE_TONES;

export const PLUSHIE_PLACEMENTS = Object.freeze(['none', 'embedded', 'detached']);
export const WRAPPING_PALETTES = Object.freeze([
  'cream-white', 'blush-pink', 'dark-black', 'crimson-red', 'kraft-oat', 'pastel-blue',
  'lavender', 'mint-sage', 'clear-acrylic', 'natural-rattan', 'bare-stem',
]);
export const WRAPPING_STYLES = Object.freeze([
  'korean-matte', 'organza-lace', 'faux-fur', 'french-minimal', 'rattan-basket',
  'acrylic-case', 'hatbox-bucket', 'ceramic-vase', 'christmas-knit', 'blindbox-wing',
]);
export const SHELF_TIERS = Object.freeze(['primary', 'variant', 'archive']);
export const MATERIAL_TYPES = Object.freeze(['fresh', 'dried-preserved', 'artificial']);
export const CURATION_ENUMS = Object.freeze({
  materialType: MATERIAL_TYPES,
  plushiePlacement: PLUSHIE_PLACEMENTS,
  wrappingPalette: WRAPPING_PALETTES,
  wrappingStyle: WRAPPING_STYLES,
  shelfTier: SHELF_TIERS,
});

export function curationFields(input) {
  const fields = {};
  for (const [key, allowed] of Object.entries(CURATION_ENUMS)) {
    if (allowed.includes(input?.[key])) fields[key] = input[key];
  }
  return fields;
}

// 存量任务只在读取时视为鲜花，不回填未标注的花束。
export function resolveMaterialType(jobOrBouquet) {
  return [jobOrBouquet?.bouquet?.materialType, jobOrBouquet?.materialType, jobOrBouquet?.sourceMeta?.materialType]
    .find((value) => MATERIAL_TYPES.includes(value)) ?? 'fresh';
}

// 同时检查原料与持久化拆解，防止跳过派生步骤的旧数据夹带植物引用。
export function hasPlantReferences(job) {
  const { ingredients, newSpecies, bouquet } = job;
  return Boolean(
    newSpecies?.length || bouquet?.speciesIds?.length ||
    (Array.isArray(ingredients) && ingredients.some((item) => item?.speciesId || item?.isNewSpecies)) ||
    bouquet?.stems?.length
  );
}

// 来源与审校记录冲突时，任一外置标记都必须拦截。
export function resolvePlushiePlacement(job) {
  const placement = job.bouquet?.plushiePlacement;
  const source = job.sourceMeta?.plushiePlacement;
  if (source === 'detached') return source;
  if (PLUSHIE_PLACEMENTS.includes(placement)) return placement;
  return PLUSHIE_PLACEMENTS.includes(source) ? source : null;
}

export const BOUQUET_SUB_FILTERS = Object.freeze(['all', 'gentle', 'gift', 'long']);
export const BOUQUET_SUB_FILTER_VALUES = Object.freeze(['gentle', 'gift', 'long']);
export const BouquetSubFilter = BOUQUET_SUB_FILTERS;
export const BOUQUET_SUB_FILTER_LABELS = Object.freeze({
  gentle: '温柔低饱和',
  gift: '生日 / 纪念日',
  long: '耐放好打理',
});

export const STEM_ROLES = Object.freeze(['main', 'secondary', 'foliage']);
export const StemRole = STEM_ROLES;
export const STEM_STEP_INDEXES = Object.freeze(['①', '②', '③']);
export const STEM_ROLE_LABELS = Object.freeze({
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
});
export const STEM_ROLE_STEP_INDEX = Object.freeze({
  main: '①',
  secondary: '②',
  foliage: '③',
});

export const SPECIES_CATEGORIES = Object.freeze(['cut-flower', 'foliage']);
export const SPECIES_MOOD_TAGS = Object.freeze(['romantic', 'elder', 'minimal']);
export const SPECIES_CATEGORY_VALUES = SPECIES_CATEGORIES;
export const SPECIES_TAG_VALUES = SPECIES_MOOD_TAGS;

export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
export const SHA256_REGEX = /^[0-9a-f]{64}$/;
export const SPECIES_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;

const ROLE_ORDER = ['main', 'secondary', 'foliage'];
const ROLE_IMAGE_FALLBACK = {
  main: ['#F298B8', '#FCE6ED', '#79AE7A'],
  secondary: ['#F4EFE4', '#D7C6EB', '#84B082'],
  foliage: ['#DAF79A', '#E7F6EE', '#156B40'],
};

export function isValidHexColor(value) {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value);
}

export function isHexOrb(value) {
  return Array.isArray(value) && value.length === 3 && value.every(isValidHexColor);
}

export function isSafeRelativeMediaKey(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const key = value.trim();
  if (key.includes('\0')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(key)) return false;
  if (key.startsWith('/') || key.startsWith('\\')) return false;
  if (key.includes('\\')) return false;
  const segments = key.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  return true;
}

function textLength(value) {
  return typeof value === 'string' ? Array.from(value).length : 0;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeArrayStringItem(value, { requireRelativePath = false } = {}) {
  if (!isNonEmptyString(value)) return false;
  if (requireRelativePath) return isSafeRelativeMediaKey(value);
  const text = value.trim();
  if (text.includes('\0') || text.includes('\\')) return false;
  if (text.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(text)) return false;
  if (text.split('/').some((segment) => segment === '..')) return false;
  return true;
}

function validateStringArray(
  details,
  field,
  value,
  { requireNonEmpty = false, requireRelativePath = false, label = '字符串数组' } = {},
) {
  if (!Array.isArray(value)) {
    pushError(details, field, `${label}必须是数组`);
    return false;
  }
  if (requireNonEmpty && value.length === 0) {
    pushError(details, field, `${label}不能为空`);
    return false;
  }
  let valid = true;
  value.forEach((item, index) => {
    if (!isSafeArrayStringItem(item, { requireRelativePath })) {
      pushError(
        details,
        `${field}[${index}]`,
        `${label}每一项必须是非空字符串且不得包含路径穿越或绝对路径`,
      );
      valid = false;
    }
  });
  return valid;
}

function slugify(value) {
  return String(value || 'item')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item';
}

function unwrapIngredients(input) {
  if (Array.isArray(input)) return input;
  if (input && Array.isArray(input.ingredients)) return input.ingredients;
  return [];
}

function normalizeRole(role) {
  return STEM_ROLES.includes(role) ? role : 'secondary';
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// 只清除明确数量后缀，不截断「橄榄枝」「诺贝松枝」「一枝黄花」等品种名。
const STEM_AMOUNT = /[0-9０-９]+(?:\s*[–\-~—～至]\s*[0-9０-９]+)?\s*(?:大朵|小朵|[枝朵束支扎片把份个颗只套盘簇])/;
const STEM_SUFFIX = new RegExp(`(?:${STEM_AMOUNT.source}|适量|少量|些许)$`);

export function stripQuantitySuffix(value) {
  return cleanText(value).replace(STEM_SUFFIX, '').trim();
}

function ingredientLine(ingredient) {
  return stripQuantitySuffix(ingredient?.name) || cleanText(ingredient?.speciesId) || '花材';
}

/** 由结构化 ingredients 派生 3 行配方摘要（主花 / 配花 / 叶材，仅品种名零数量） */
export function deriveRecipeSummary(input) {
  const ingredients = unwrapIngredients(input);
  const byRole = Object.fromEntries(ROLE_ORDER.map((role) => [role, []]));
  for (const ingredient of ingredients) {
    if (!ingredient || typeof ingredient !== 'object' || ingredient.role === 'wrapping') continue;
    const role = normalizeRole(ingredient.role);
    byRole[role].push(ingredient);
  }
  const lineFor = (role) => {
    const names = [];
    for (const item of byRole[role]) {
      const name = ingredientLine(item);
      if (name && !names.includes(name)) names.push(name);
    }
    return names.join('、');
  };
  return {
    main: lineFor('main') || '—',
    secondary: lineFor('secondary'),
    foliage: lineFor('foliage'),
  };
}

/** 由结构化 ingredients 派生货架/详情使用的花材摘要 */
export function deriveStemsSummary(input) {
  const ingredients = unwrapIngredients(input);
  const names = [];
  for (const role of ['main', 'secondary', 'foliage']) {
    for (const ingredient of ingredients) {
      if (!ingredient || ingredient.role === 'wrapping' || normalizeRole(ingredient.role) !== role) continue;
      const name = stripQuantitySuffix(ingredient.name);
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names.join(' · ');
}

/** 仅用规范物种 ID 聚类，不以展示名、数量或包装替代物种。 */
function deriveCluster(form, ingredientsOrStems, materialType) {
  const main = new Set();
  const all = new Set();
  for (const item of unwrapIngredients(ingredientsOrStems)) {
    if (item?.role === 'wrapping' || !isNonEmptyString(item?.speciesId)) continue;
    const id = item.speciesId.trim();
    all.add(id);
    if (item.role === 'main') main.add(id);
  }
  const mainSpeciesIds = [...(main.size ? main : all)].sort();
  const suffix = !mainSpeciesIds.length && materialType === 'artificial' ? 'artificial' : mainSpeciesIds.join('+');
  return { form, mainSpeciesIds, clusterKey: `${form}::${suffix}` };
}

export function deriveClusterKey(form, ingredientsOrStems, materialType) {
  return deriveCluster(form, ingredientsOrStems, materialType).clusterKey;
}

export function deriveJobCluster(job) {
  const form = normalizeBouquetForm(job.bouquet?.form || '', job.bouquet?.wrappingStyle);
  return deriveCluster(form, job.ingredients?.length ? job.ingredients : job.bouquet?.stems, resolveMaterialType(job));
}

/** 由结构化 ingredients 派生 speciesIds（保序去重，包含新花材 ID） */
export function deriveSpeciesIds(input) {
  const ingredients = unwrapIngredients(input);
  const ids = [];
  for (const ingredient of ingredients) {
    if (!ingredient || ingredient.role === 'wrapping') continue;
    const id = isNonEmptyString(ingredient.speciesId)
      ? ingredient.speciesId.trim()
      : isNonEmptyString(ingredient.name)
        ? slugify(ingredient.name)
        : '';
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function findSpeciesRecord(list, id) {
  if (!id || !Array.isArray(list)) return null;
  return list.find((item) => item && item.id === id) || null;
}

/**
 * 由结构化 ingredients 派生完整 StemSpec[]。
 * context 支持 { catalog | speciesCatalog, newSpecies, petSafetyDb, relatedBouquetIds, wrappingImageKey }
 */
export function deriveStems(input, context = {}) {
  const ingredients = unwrapIngredients(input);
  const catalog = context.catalog || context.speciesCatalog || [];
  const newSpecies = context.newSpecies || [];
  const relatedFallback = Array.isArray(context.relatedBouquetIds) ? context.relatedBouquetIds : [];
  const idCounts = new Map();
  const result = [];

  for (let index = 0; index < ingredients.length; index += 1) {
    const ingredient = ingredients[index];
    if (!ingredient || typeof ingredient !== 'object' || ingredient.role === 'wrapping') continue;
    const role = normalizeRole(ingredient.role);
    const speciesId = isNonEmptyString(ingredient.speciesId) ? ingredient.speciesId.trim() : '';
    const catalogSpecies = findSpeciesRecord(catalog, speciesId);
    const newSpeciesRecord = findSpeciesRecord(newSpecies, speciesId);
    const species = newSpeciesRecord || catalogSpecies || null;
    const db = context.petSafetyDb ?? context.petDb ?? context.petSafety ?? PET_SAFETY_DB;
    const petRecord = findPetRecord(speciesId, stripQuantitySuffix(ingredient.name || species?.name || ''),
      ingredient.latin || species?.latin, db);
    const roleLabel = STEM_ROLE_LABELS[role];
    const stepIndex = STEM_ROLE_STEP_INDEX[role];
    const baseName = isNonEmptyString(ingredient.name)
      ? stripQuantitySuffix(ingredient.name)
      : species?.name || speciesId || roleLabel;

    let baseId = isNonEmptyString(ingredient.id) ? ingredient.id.trim() : `${speciesId || slugify(baseName)}-${role}`;
    const useCount = (idCounts.get(baseId) || 0) + 1;
    idCounts.set(baseId, useCount);
    if (useCount > 1) baseId = `${baseId}-${useCount}`;

    const imageKey =
      (isNonEmptyString(ingredient.imagePath) && isSafeRelativeMediaKey(ingredient.imagePath)
        ? ingredient.imagePath
        : null) ||
      (isNonEmptyString(species?.imageKey) && isSafeRelativeMediaKey(species.imageKey) ? species.imageKey : null) ||
      `tiaohua/species-${speciesId || 'unknown'}.jpg`;

    const orb = isHexOrb(ingredient.orb)
      ? ingredient.orb.map((c) => c.toUpperCase())
      : isHexOrb(species?.orb)
        ? species.orb.map((c) => c.toUpperCase())
        : ROLE_IMAGE_FALLBACK[role];

    const alternatives = Array.isArray(ingredient.alternatives)
      ? ingredient.alternatives
      : Array.isArray(species?.alternatives)
        ? species.alternatives
        : [];
    const careSteps = Array.isArray(ingredient.careSteps)
      ? ingredient.careSteps
      : Array.isArray(species?.careSteps)
        ? species.careSteps
        : [];
    const relatedBouquetIds = Array.isArray(ingredient.relatedBouquetIds)
      ? ingredient.relatedBouquetIds
      : Array.isArray(species?.relatedBouquetIds)
        ? species.relatedBouquetIds
        : relatedFallback;
    const altText =
      (isNonEmptyString(ingredient.altText) && ingredient.altText) ||
      (alternatives.length > 0 ? alternatives.map((alt) => alt?.name).filter(Boolean).join(' / ') : '同色系花材');
    // 明细只是派生缓存。以登记品种为准，母库明确从严时也不可自动翻绿。
    const petSafe = Boolean(speciesId && petRecord && recordIsSafe(petRecord) &&
      catalogSpecies?.petSafe !== false && !processingConflict(ingredient, petRecord));
    const petLabel = petSafe ? PET_LABELS.friendly : !petRecord || petRecord.petSafe
      ? PET_LABELS.unknown : petRecord.petLabel;

    result.push({
      id: baseId,
      speciesId: speciesId || undefined,
      stepIndex,
      role,
      roleLabel,
      isMain: role === 'main',
      name: baseName,
      latin: (isNonEmptyString(ingredient.latin) && ingredient.latin.trim()) || species?.latin || '',
      imageKey,
      orb,
      season: (isNonEmptyString(ingredient.season) && ingredient.season.trim()) || species?.season || '当季供应',
      vaseLife: (isNonEmptyString(ingredient.vaseLife) && ingredient.vaseLife.trim()) || species?.vaseLife || '瓶插 5–7 天',
      careDifficulty:
        (isNonEmptyString(ingredient.careDifficulty) && ingredient.careDifficulty.trim()) ||
        species?.careDifficulty ||
        '日常照料',
      scent: (isNonEmptyString(ingredient.scent) && ingredient.scent.trim()) || species?.scent || '淡雅植物清香',
      petSafe,
      petLabel,
      meaning:
        (isNonEmptyString(ingredient.meaning) && ingredient.meaning.trim()) ||
        species?.meaning ||
        `${baseName}以自然姿态参与这束花的层次。`,
      altText,
      alternatives,
      careSteps,
      relatedBouquetIds,
    });
  }
  return result;
}

/** 一次派生全部结构化字段 */
export function deriveBouquetFields(input, context = {}) {
  const ingredients = unwrapIngredients(input);
  return {
    stemsSummary: deriveStemsSummary(ingredients),
    recipeSummary: deriveRecipeSummary(ingredients),
    speciesIds: deriveSpeciesIds(ingredients),
    stems: deriveStems(ingredients, context),
  };
}

export const deriveBouquetFromIngredients = deriveBouquetFields;
export const deriveStructuredFields = deriveBouquetFields;

function pushError(details, field, message) {
  details.push({ field, message });
}

// 空值表示恢复自动。非法值必须在写入和发布边界拒绝，不能静默回落。
export function sizeTierOverrideError(bouquet) {
  const value = bouquet.sizeTierOverride;
  if (value == null || value === '') return '';
  if (!BOUQUET_SIZE_TIERS.includes(value)) return 'sizeTierOverride 必须属于 handheld / standard / grand';
  if (!bouquet.form || resolveBouquetTaxonomy(bouquet).primaryForm !== 'bouquet') return '仅花束可设置大小档位';
  return '';
}

export const EDITORIAL_BOOST_VALUES = Object.freeze([0, 1, 2]);
export const EDITORIAL_FIELDS = Object.freeze(['editorialBoost', 'editorialStartDate', 'editorialEndDate']);

export function isValidIsoDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str) || str.startsWith('0000')) return false;
  const date = new Date(str + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === str;
}

export function editorialErrors({ editorialBoost: boost, editorialStartDate: start, editorialEndDate: end }, { clearing = false } = {}) {
  const details = [];
  if (boost !== undefined && !EDITORIAL_BOOST_VALUES.includes(boost)) {
    pushError(details, 'editorialBoost', 'editorialBoost 必须是数字 0、1 或 2');
  }
  for (const [key, value] of [['editorialStartDate', start], ['editorialEndDate', end]]) {
    if (value === undefined || value === '') continue;
    if (!isValidIsoDate(value)) pushError(details, key, key + ' 必须为有效的 YYYY-MM-DD 公历日期');
    if (boost === undefined || (boost === 0 && !clearing)) pushError(details, key, '未设主推时不能设置排期');
  }
  if (!details.length && start && end && start > end) {
    pushError(details, 'editorialEndDate', '主推结束日期不能早于开始日期');
  }
  return details;
}

/** 只投影合法主推的非空字段，旧花束保持原有结构。 */
export function editorialFields({ editorialBoost, editorialStartDate, editorialEndDate }) {
  if (editorialBoost !== 1 && editorialBoost !== 2) return {};
  return {
    editorialBoost,
    ...(editorialStartDate ? { editorialStartDate } : {}),
    ...(editorialEndDate ? { editorialEndDate } : {}),
  };
}

export function resolveEditorialStatus(bouquet, todayIso) {
  if (!bouquet?.editorialBoost || editorialErrors(bouquet).length) return 'none';
  if (bouquet.editorialStartDate && todayIso < bouquet.editorialStartDate) return 'scheduled';
  if (bouquet.editorialEndDate && todayIso > bouquet.editorialEndDate) return 'expired';
  return 'active';
}

/** 校验 BouquetItem 必填字段、枚举、Hex、日常轻束与媒体键；不检查外部文件是否存在 */
export function validateBouquet(input, options = {}) {
  const details = [];
  const value = input && typeof input === 'object' ? input : {};
  const requireMediaKeys = options.requireMediaKeys !== false;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    pushError(details, '$', '花束数据必须是对象');
  }
  details.push(...editorialErrors(value));
  const tierError = sizeTierOverrideError(value);
  if (tierError) pushError(details, 'sizeTierOverride', tierError);
  if (!isNonEmptyString(value.id)) pushError(details, 'id', '花束 id 必填');
  if (!isNonEmptyString(value.shortName)) {
    pushError(details, 'shortName', 'shortName 必填');
  } else if (textLength(value.shortName.trim()) > 10) {
    pushError(details, 'shortName', 'shortName 必须不超过 10 个字（防止双列货架折行）');
  }
  if (!isNonEmptyString(value.name)) pushError(details, 'name', 'name 必填');
  if (!isNonEmptyString(value.stemsSummary)) pushError(details, 'stemsSummary', 'stemsSummary 必填');

  if (requireMediaKeys || value.coverImageKey !== undefined) {
    if (!isSafeRelativeMediaKey(value.coverImageKey)) {
      pushError(details, 'coverImageKey', 'coverImageKey 必须是非空安全相对路径');
    }
  }
  if (!BOUQUET_FORMS.includes(value.form)) {
    pushError(details, 'form', `form 必须属于 ${BOUQUET_FORMS.join(' / ')}`);
  }
  for (const [key, allowed] of Object.entries(CURATION_ENUMS)) {
    const field = value[key];
    if (field !== undefined && field !== null && field !== '' && !allowed.includes(field)) {
      pushError(details, key, `${key} 必须属于 ${allowed.join(' / ')}`);
    }
  }
  if (
    !Array.isArray(value.speciesIds) ||
    value.speciesIds.some((id) => !isSafeArrayStringItem(id, { requireRelativePath: true }))
  ) {
    pushError(details, 'speciesIds', 'speciesIds 必须是安全的非空字符串数组');
  } else if (new Set(value.speciesIds).size !== value.speciesIds.length) {
    pushError(details, 'speciesIds', 'speciesIds 不允许重复');
  }
  if (
    !Array.isArray(value.subFilters) ||
    value.subFilters.some((tag) => !BOUQUET_SUB_FILTER_VALUES.includes(tag))
  ) {
    pushError(details, 'subFilters', 'subFilters 仅允许 gentle / gift / long');
  } else if (new Set(value.subFilters).size !== value.subFilters.length) {
    pushError(details, 'subFilters', 'subFilters 不允许重复');
  }
  if (!isHexOrb(value.orb)) {
    pushError(details, 'orb', 'orb 必须是 3 个 #RRGGBB 合法 Hex 颜色');
  }
  if (!isNonEmptyString(value.toneLabel)) pushError(details, 'toneLabel', 'toneLabel 必填');
  if (!isNonEmptyString(value.badgeText)) pushError(details, 'badgeText', 'badgeText 必填');
  if (!BOUQUET_BADGE_TONES.includes(value.badgeTone)) {
    pushError(details, 'badgeTone', `badgeTone 必须属于 ${BOUQUET_BADGE_TONES.join(' / ')}`);
  }
  if (!isNonEmptyString(value.sizeSpec)) pushError(details, 'sizeSpec', 'sizeSpec 必填');
  if (!isNonEmptyString(value.vaseLife)) pushError(details, 'vaseLife', 'vaseLife 必填');
  if (value.dailyLight !== undefined && typeof value.dailyLight !== 'boolean') {
    pushError(details, 'dailyLight', 'dailyLight 若存在必须为布尔值');
  }
  const artificial = value.materialType === 'artificial';
  if (artificial && hasPlantReferences({ bouquet: value })) {
    pushError(details, 'stems', '仿真工艺花束不得关联植物或单花分卡');
  }
  if ((artificial || value.materialType === 'dried-preserved') && value.petSafe !== false) {
    pushError(details, 'petSafe', '仿真或干花永生花束 petSafe 必须为 false');
  } else if (typeof value.petSafe !== 'boolean') {
    pushError(details, 'petSafe', 'petSafe 必须是布尔值');
  }
  if (!value.recipeSummary || typeof value.recipeSummary !== 'object') {
    pushError(details, 'recipeSummary', 'recipeSummary 必填');
  } else {
    if (!artificial && STEM_ROLES.some((role) => STEM_AMOUNT.test(cleanText(value.recipeSummary[role])))) {
      pushError(details, 'recipeSummary', '植物配方仅允许品种名，不得包含数量');
    }
    if (!isNonEmptyString(value.recipeSummary.main)) {
      pushError(details, 'recipeSummary.main', 'recipeSummary.main 必填');
    }
    for (const key of ['secondary', 'foliage']) {
      if (value.recipeSummary[key] !== undefined && typeof value.recipeSummary[key] !== 'string') {
        pushError(details, `recipeSummary.${key}`, `recipeSummary.${key} 必须是字符串`);
      }
    }
  }
  if (value.defaultGreeting !== undefined && value.defaultGreeting !== null && typeof value.defaultGreeting !== 'string') {
    pushError(details, 'defaultGreeting', 'defaultGreeting 若存在必须是字符串');
  }
  if (!isNonEmptyString(value.aiReason)) pushError(details, 'aiReason', 'aiReason 必填');
  if (!Array.isArray(value.stems) || (!artificial && value.stems.length === 0)) {
    pushError(details, 'stems', artificial ? 'stems 必须是数组' : 'stems 必须是非空数组');
  } else {
    const seenStemIds = new Set();
    value.stems.forEach((stem, index) => {
      const prefix = `stems[${index}]`;
      if (!stem || typeof stem !== 'object') {
        pushError(details, prefix, '花材百科条目必须是对象');
        return;
      }
      if (!isNonEmptyString(stem.id)) pushError(details, `${prefix}.id`, 'id 必填');
      else if (seenStemIds.has(stem.id)) pushError(details, `${prefix}.id`, 'id 不允许重复');
      else seenStemIds.add(stem.id);
      if (!isNonEmptyString(stem.speciesId) || !Array.isArray(value.speciesIds) || !value.speciesIds.includes(stem.speciesId)) {
        pushError(details, `${prefix}.speciesId`, 'speciesId 必填且必须属于花束 speciesIds');
      }
      if (STEM_AMOUNT.test(cleanText(stem.name))) {
        pushError(details, `${prefix}.name`, '花材名称不得包含数量');
      }
      if (!STEM_STEP_INDEXES.includes(stem.stepIndex)) {
        pushError(details, `${prefix}.stepIndex`, 'stepIndex 必须是 ①–③');
      }
      if (!STEM_ROLES.includes(stem.role)) {
        pushError(details, `${prefix}.role`, 'role 必须是 main / secondary / foliage');
      }
      if (!isNonEmptyString(stem.roleLabel)) pushError(details, `${prefix}.roleLabel`, 'roleLabel 必填');
      if (typeof stem.isMain !== 'boolean') pushError(details, `${prefix}.isMain`, 'isMain 必须是布尔值');
      else if (stem.isMain !== (stem.role === 'main')) {
        pushError(details, `${prefix}.isMain`, 'isMain 必须与 role === main 一致');
      }
      for (const key of ['name', 'latin', 'season', 'vaseLife', 'scent', 'meaning', 'altText']) {
        if (!isNonEmptyString(stem[key])) pushError(details, `${prefix}.${key}`, `${key} 必填`);
      }
      if (stem.quantity !== undefined && stem.quantity !== null && typeof stem.quantity !== 'string') {
        pushError(details, `${prefix}.quantity`, 'quantity 若存在必须是字符串');
      }
      if (!isSafeRelativeMediaKey(stem.imageKey)) {
        pushError(details, `${prefix}.imageKey`, 'imageKey 必须是安全相对路径');
      }
      if (!isHexOrb(stem.orb)) pushError(details, `${prefix}.orb`, 'orb 必须是 3 个合法 Hex');
      if (!Array.isArray(stem.alternatives)) pushError(details, `${prefix}.alternatives`, 'alternatives 必须是数组');
      else {
        stem.alternatives.forEach((alt, altIndex) => {
          if (!alt || !isSafeArrayStringItem(alt.name) || !isValidHexColor(alt.hex)) {
            pushError(details, `${prefix}.alternatives[${altIndex}]`, 'alternative 必须含 name 与合法 hex');
          }
        });
      }
      validateStringArray(details, `${prefix}.careSteps`, stem.careSteps, { label: 'careSteps' });
      validateStringArray(details, `${prefix}.relatedBouquetIds`, stem.relatedBouquetIds, {
        label: 'relatedBouquetIds',
      });
      if (stem.careDifficulty !== undefined && !isNonEmptyString(stem.careDifficulty)) {
        pushError(details, `${prefix}.careDifficulty`, 'careDifficulty 若存在必须为非空字符串');
      }
      if (stem.petSafe !== undefined && typeof stem.petSafe !== 'boolean') {
        pushError(details, `${prefix}.petSafe`, 'petSafe 若存在必须为布尔值');
      }
    });
  }

  return {
    valid: details.length === 0,
    errors: details.map((item) => `${item.field}: ${item.message}`),
    details,
  };
}

export const validateBouquetItem = validateBouquet;

export function isValidBouquet(input, options = {}) {
  return validateBouquet(input, options).valid;
}

const OPTIONAL_ARCHIVE_FORBIDDEN_REGEX =
  /全网最低|最便宜|最低价|第一品牌|销量第一|国家级|世界级|顶级|极品|最佳|最好|最强|包治|根治|药到病除|绝对安全|绝对|100%|百分百|可食用|无毒无害|完全无毒|包治百病|微信|加V|vx|WeChat|QQ号|公众号|二维码|https?:\/\/|www\.|^(?:undefined|null|none|n\/a|无|暂无|未知)$/i;

function validateOptionalArchiveField(details, field, value, { minLen, maxLen, label }) {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string') {
    pushError(details, field, `${label}若填写必须是字符串`);
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) return;
  if (!isSafeArrayStringItem(trimmed)) {
    pushError(details, field, `${label}不得包含控制字符或路径片段`);
    return;
  }
  const len = textLength(trimmed);
  if (len < minLen || len > maxLen) {
    pushError(details, field, `${label}长度需为 ${minLen}–${maxLen} 字`);
  }
  if (OPTIONAL_ARCHIVE_FORBIDDEN_REGEX.test(trimmed)) {
    pushError(details, field, `${label}包含禁用词或无效占位文案`);
  }
}

/** 校验新花材草稿是否满足 FlowerSpecies 完整字段标准 */
export function validateFlowerSpecies(input, options = {}) {
  const details = [];
  const value = input && typeof input === 'object' ? input : {};
  const requireImageKey = Boolean(options.requireImageKey);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    pushError(details, '$', '花材词条必须是对象');
  }
  if (!isNonEmptyString(value.id) || !SPECIES_ID_REGEX.test(value.id)) {
    pushError(details, 'id', 'id 必须是 2–64 位小写字母、数字或连字符');
  }
  if (!SPECIES_CATEGORIES.includes(value.category)) {
    pushError(details, 'category', 'category 必须是 cut-flower 或 foliage');
  }
  for (const key of [
    'name',
    'latin',
    'vibe',
    'season',
    'vaseLife',
    'careDifficulty',
    'scent',
    'petLabel',
    'meaning',
    'story',
    'vaseStyling',
  ]) {
    if (!isNonEmptyString(value[key])) pushError(details, key, `${key} 必填`);
  }
  validateOptionalArchiveField(details, 'zodiac', value.zodiac, {
    minLen: 2,
    maxLen: 24,
    label: '对应星座（zodiac）',
  });
  validateOptionalArchiveField(details, 'birthMonth', value.birthMonth, {
    minLen: 3,
    maxLen: 24,
    label: '传统诞生月（birthMonth）',
  });
  if (!isNonEmptyString(value.meaningShort)) {
    pushError(details, 'meaningShort', 'meaningShort 必填');
  } else {
    const length = textLength(value.meaningShort.trim());
    if (length < 4 || length > 6) {
      pushError(details, 'meaningShort', 'meaningShort 需为 4–6 字极简花语');
    }
  }
  if (isNonEmptyString(value.story)) {
    const storyLength = textLength(value.story.trim());
    if (storyLength < 20 || storyLength > 120) {
      pushError(details, 'story', 'story 需为克制完整的花语故事（建议 35–65 字）');
    }
  }
  if (!isHexOrb(value.orb)) pushError(details, 'orb', 'orb 必须是 3 个合法 Hex');
  if (typeof value.petSafe !== 'boolean') pushError(details, 'petSafe', 'petSafe 必须是布尔值');
  if (value.longLasting !== undefined && typeof value.longLasting !== 'boolean') {
    pushError(details, 'longLasting', 'longLasting 若存在必须为布尔值');
  }
  if (
    !Array.isArray(value.peakMonths) ||
    value.peakMonths.length === 0 ||
    value.peakMonths.some((m) => !Number.isInteger(m) || m < 1 || m > 12)
  ) {
    pushError(details, 'peakMonths', 'peakMonths 必须是 1–12 的月份数组');
  }
  for (const key of ['giftFor', 'careSteps', 'buyingTips', 'rescueTips']) {
    validateStringArray(details, key, value[key], { requireNonEmpty: true, label: key });
  }
  if (Array.isArray(value.careSteps) && value.careSteps.length < 3) {
    pushError(details, 'careSteps', 'careSteps 至少包含 3 步醒花/养护要点');
  }
  if (
    !Array.isArray(value.tags) ||
    value.tags.some((tag) => !SPECIES_MOOD_TAGS.includes(tag))
  ) {
    pushError(details, 'tags', 'tags 仅允许 romantic / elder / minimal');
  }
  if (!Array.isArray(value.alternatives)) {
    pushError(details, 'alternatives', 'alternatives 必须是数组');
  } else {
    value.alternatives.forEach((alt, index) => {
      if (!alt || !isSafeArrayStringItem(alt.name) || !isValidHexColor(alt.hex)) {
        pushError(details, `alternatives[${index}]`, 'alternative 必须含 name 与合法 hex');
      }
    });
  }
  validateStringArray(details, 'relatedBouquetIds', value.relatedBouquetIds, {
    label: 'relatedBouquetIds',
  });
  if (value.imageKey !== undefined && value.imageKey !== null && value.imageKey !== '') {
    if (!isSafeRelativeMediaKey(value.imageKey)) {
      pushError(details, 'imageKey', 'imageKey 必须是安全相对路径');
    }
  } else if (requireImageKey) {
    pushError(details, 'imageKey', 'imageKey 必填');
  }

  return {
    valid: details.length === 0,
    errors: details.map((item) => `${item.field}: ${item.message}`),
    details,
  };
}

export function isValidFlowerSpecies(input, options = {}) {
  return validateFlowerSpecies(input, options).valid;
}

export function normalizeIngredient(raw = {}) {
  // 不把无效角色静默改为配花，交由词表门禁阻断。
  const role = cleanText(raw.role);
  const speciesId = isNonEmptyString(raw.speciesId) ? raw.speciesId.trim() : '';
  // 全链路只记花材品种与角色，主动剥离历史 count / countText / quantity 字段
  const ingredient = {
    role,
    speciesId: speciesId || null,
    name: stripQuantitySuffix(raw.name),
    latin: isNonEmptyString(raw.latin) ? raw.latin.trim() : '',
    isNewSpecies: Boolean(raw.isNewSpecies),
    imagePath: isNonEmptyString(raw.imagePath) ? raw.imagePath.trim() : '',
  };
  if (isNonEmptyString(raw.id)) ingredient.id = raw.id.trim();
  for (const key of ['vibe', 'petSafe', 'petLabel', 'processing', 'materialType', 'season', 'vaseLife', 'careDifficulty', 'scent', 'meaning']) {
    if (raw[key] !== undefined) ingredient[key] = raw[key];
  }
  if (isHexOrb(raw.orb)) ingredient.orb = raw.orb.map((c) => c.toUpperCase());
  return ingredient;
}
