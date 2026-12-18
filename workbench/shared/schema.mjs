/**
 * Flora Studio 共享 Schema 与纯派生函数
 *
 * 与 miniprogram/types/species.ts、miniprogram/types/bouquet.ts 保持 1:1 对齐：
 * - BouquetForm / BouquetSubFilter / BouquetBadgeTone / StemRole
 * - FlowerSpecies / StemSpec / BouquetItem
 *
 * 此文件不读写文件系统、不发起网络请求，方便服务端与测试独立复用。
 */

export const BOUQUET_FORMS = Object.freeze([
  'bouquet',
  'bucket',
  'basket',
  'cake',
  'box',
  'bag',
  'table',
  'mini',
]);
export const BOUQUET_FORM_VALUES = BOUQUET_FORMS;
export const BouquetForm = BOUQUET_FORMS;
export const BOUQUET_FORM_LABELS = Object.freeze({
  bouquet: '手捧花',
  bucket: '抱抱桶',
  basket: '手提花篮',
  cake: '蛋糕花',
  box: '鲜花花盒',
  bag: '手提花袋',
  table: '桌花瓶插',
  mini: '迷你小束',
});

export const BOUQUET_BADGE_TONES = Object.freeze(['lime', 'blush', 'iris', 'soft']);
export const BOUQUET_BADGE_TONE_VALUES = BOUQUET_BADGE_TONES;
export const BouquetBadgeTone = BOUQUET_BADGE_TONES;

export const BOUQUET_SUB_FILTERS = Object.freeze(['all', 'gentle', 'gift', 'long']);
export const BOUQUET_SUB_FILTER_VALUES = Object.freeze(['gentle', 'gift', 'long']);
export const BouquetSubFilter = BOUQUET_SUB_FILTERS;
export const BOUQUET_SUB_FILTER_LABELS = Object.freeze({
  gentle: '温柔低饱和',
  gift: '生日 / 纪念日',
  long: '耐放好打理',
});

export const STEM_ROLES = Object.freeze(['main', 'secondary', 'foliage', 'wrapping']);
export const StemRole = STEM_ROLES;
export const STEM_STEP_INDEXES = Object.freeze(['①', '②', '③', '④']);
export const STEM_ROLE_LABELS = Object.freeze({
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
  wrapping: '包装丝带',
});
export const STEM_ROLE_STEP_INDEX = Object.freeze({
  main: '①',
  secondary: '②',
  foliage: '③',
  wrapping: '④',
});

export const SPECIES_CATEGORIES = Object.freeze(['cut-flower', 'foliage']);
export const SPECIES_MOOD_TAGS = Object.freeze(['romantic', 'elder', 'minimal']);
export const SPECIES_CATEGORY_VALUES = SPECIES_CATEGORIES;
export const SPECIES_TAG_VALUES = SPECIES_MOOD_TAGS;

export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
export const SHA256_REGEX = /^[0-9a-f]{64}$/;
export const SPECIES_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;

const ROLE_ORDER = ['main', 'secondary', 'foliage', 'wrapping'];
const ROLE_IMAGE_FALLBACK = {
  main: ['#F298B8', '#FCE6ED', '#79AE7A'],
  secondary: ['#F4EFE4', '#D7C6EB', '#84B082'],
  foliage: ['#DAF79A', '#E7F6EE', '#156B40'],
  wrapping: ['#FAF4E8', '#E9DCC8', '#D7C4A8'],
};
const DEFAULT_WRAPPING_STEPS = [
  '选哑光雾面包装，避免反光亮面玻璃纸显得廉价。',
  '留出空气感自然抓褶，轮廓蓬松舒展而不僵硬。',
  '底端配同色系丝带，长尾自然垂落更有松弛感。',
];
const DEFAULT_WRAPPING_ALTERNATIVES = [
  { name: '米白雪梨纸', hex: '#F8F5EE' },
  { name: '浅燕麦棉纸', hex: '#EDE5D8' },
];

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

function countFromIngredient(ingredient) {
  if (Number.isFinite(Number(ingredient?.count)) && Number(ingredient.count) > 0) {
    return Number(ingredient.count);
  }
  const match = String(ingredient?.quantity || '').match(/\d+/);
  return match ? Math.max(1, Number(match[0])) : 1;
}

function quantityFromIngredient(ingredient) {
  if (isNonEmptyString(ingredient?.quantity)) return ingredient.quantity.trim();
  return `${countFromIngredient(ingredient)} 枝`;
}

function ingredientLine(ingredient) {
  const name = isNonEmptyString(ingredient?.name) ? ingredient.name.trim() : String(ingredient?.speciesId || '花材');
  const qty = quantityFromIngredient(ingredient);
  return `${name} ${qty}`;
}

/** 由结构化 ingredients 派生 4 行配方摘要（主花 / 配花 / 叶材 / 包装） */
export function deriveRecipeSummary(input) {
  const ingredients = unwrapIngredients(input);
  const byRole = Object.fromEntries(ROLE_ORDER.map((role) => [role, []]));
  for (const ingredient of ingredients) {
    if (!ingredient || typeof ingredient !== 'object') continue;
    const role = normalizeRole(ingredient.role);
    byRole[role].push(ingredient);
  }
  const lineFor = (role) =>
    byRole[role].length > 0 ? byRole[role].map(ingredientLine).join(' · ') : '—';
  return {
    main: lineFor('main'),
    secondary: lineFor('secondary'),
    foliage: lineFor('foliage'),
    wrapping: lineFor('wrapping'),
  };
}

/** 由结构化 ingredients 派生货架/详情使用的花材摘要（不含包装） */
export function deriveStemsSummary(input) {
  const ingredients = unwrapIngredients(input);
  const names = [];
  for (const role of ['main', 'secondary', 'foliage']) {
    for (const ingredient of ingredients) {
      if (!ingredient || normalizeRole(ingredient.role) !== role) continue;
      const name = isNonEmptyString(ingredient.name) ? ingredient.name.trim() : '';
      if (name && !names.includes(name)) names.push(name);
    }
  }
  if (names.length === 0) {
    for (const ingredient of ingredients) {
      if (!ingredient || normalizeRole(ingredient.role) === 'wrapping') continue;
      const name = isNonEmptyString(ingredient.name) ? ingredient.name.trim() : '';
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names.join(' · ');
}

/** 由结构化 ingredients 派生 speciesIds（非包装、保序去重，包含新花材 ID） */
export function deriveSpeciesIds(input) {
  const ingredients = unwrapIngredients(input);
  const ids = [];
  for (const ingredient of ingredients) {
    if (!ingredient || normalizeRole(ingredient.role) === 'wrapping') continue;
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

function findPetRecord(context, speciesId, name) {
  const db = context.petSafetyDb || context.petDb || context.petSafety || null;
  const list = Array.isArray(db) ? db : Array.isArray(db?.species) ? db.species : Array.isArray(db?.items) ? db.items : [];
  if (list.length === 0) return null;
  if (speciesId) {
    const byId = list.find((item) => item && item.id === speciesId);
    if (byId) return byId;
  }
  if (name) {
    const byName = list.find(
      (item) => item && Array.isArray(item.names) && item.names.some((alias) => alias === name),
    );
    if (byName) return byName;
  }
  return null;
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
    if (!ingredient || typeof ingredient !== 'object') continue;
    const role = normalizeRole(ingredient.role);
    const speciesId = isNonEmptyString(ingredient.speciesId) ? ingredient.speciesId.trim() : '';
    const catalogSpecies = findSpeciesRecord(catalog, speciesId);
    const newSpeciesRecord = findSpeciesRecord(newSpecies, speciesId);
    const species = newSpeciesRecord || catalogSpecies || null;
    const petRecord = findPetRecord(context, speciesId, ingredient.name);
    const roleLabel = STEM_ROLE_LABELS[role];
    const stepIndex = STEM_ROLE_STEP_INDEX[role];
    const baseName = isNonEmptyString(ingredient.name)
      ? ingredient.name.trim()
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
      (role === 'wrapping'
        ? context.wrappingImageKey || 'tiaohua/stem-wrapping.jpg'
        : `tiaohua/species-${speciesId || 'unknown'}.jpg`);

    const orb = isHexOrb(ingredient.orb)
      ? ingredient.orb.map((c) => c.toUpperCase())
      : isHexOrb(species?.orb)
        ? species.orb.map((c) => c.toUpperCase())
        : ROLE_IMAGE_FALLBACK[role];

    if (role === 'wrapping') {
      const alternatives = Array.isArray(ingredient.alternatives)
        ? ingredient.alternatives
        : species?.alternatives || DEFAULT_WRAPPING_ALTERNATIVES;
      const careSteps = Array.isArray(ingredient.careSteps)
        ? ingredient.careSteps
        : species?.careSteps || DEFAULT_WRAPPING_STEPS;
      const relatedBouquetIds = Array.isArray(ingredient.relatedBouquetIds)
        ? ingredient.relatedBouquetIds
        : species?.relatedBouquetIds || relatedFallback;
      const altText =
        (isNonEmptyString(ingredient.altText) && ingredient.altText) ||
        (Array.isArray(alternatives) && alternatives.length > 0
          ? alternatives.map((alt) => alt?.name).filter(Boolean).join(' / ')
          : '米白雪梨纸 / 浅燕麦棉纸');
      result.push({
        id: baseId,
        stepIndex,
        role,
        roleLabel,
        isMain: false,
        name: baseName,
        latin: (isNonEmptyString(ingredient.latin) && ingredient.latin.trim()) || species?.latin || 'Matte Floral Wrapping & Ribbon',
        quantity: quantityFromIngredient(ingredient),
        imageKey,
        orb,
        season: (isNonEmptyString(ingredient.season) && ingredient.season.trim()) || species?.season || '花店常备基础包材',
        vaseLife: (isNonEmptyString(ingredient.vaseLife) && ingredient.vaseLife.trim()) || species?.vaseLife || '防水雾面 · 可拆插',
        scent: (isNonEmptyString(ingredient.scent) && ingredient.scent.trim()) || species?.scent || '无味环保雾面质感',
        meaning:
          (isNonEmptyString(ingredient.meaning) && ingredient.meaning.trim()) ||
          species?.meaning ||
          '柔雾留白，把视觉主角完整留给真实花色',
        altText,
        alternatives,
        careSteps,
        relatedBouquetIds,
      });
      continue;
    }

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
    const petSafe =
      typeof ingredient.petSafe === 'boolean'
        ? ingredient.petSafe
        : typeof species?.petSafe === 'boolean'
          ? species.petSafe
          : typeof petRecord?.petSafe === 'boolean'
            ? petRecord.petSafe
            : false;
    const petLabel =
      (isNonEmptyString(ingredient.petLabel) && ingredient.petLabel.trim()) ||
      (isNonEmptyString(species?.petLabel) && species.petLabel.trim()) ||
      petRecord?.petLabel ||
      (petSafe ? '对猫狗友好' : '养宠建议高处摆放');

    result.push({
      id: baseId,
      speciesId: speciesId || undefined,
      stepIndex,
      role,
      roleLabel,
      isMain: role === 'main',
      name: baseName,
      latin: (isNonEmptyString(ingredient.latin) && ingredient.latin.trim()) || species?.latin || '',
      quantity: quantityFromIngredient(ingredient),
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

/** 校验 BouquetItem 必填字段、枚举、Hex、日常轻束与媒体键；不检查外部文件是否存在 */
export function validateBouquet(input, options = {}) {
  const details = [];
  const value = input && typeof input === 'object' ? input : {};
  const requireMediaKeys = options.requireMediaKeys !== false;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    pushError(details, '$', '花束数据必须是对象');
  }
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
  if (value.explodedImageKey !== undefined && value.explodedImageKey !== null && value.explodedImageKey !== '') {
    if (!isSafeRelativeMediaKey(value.explodedImageKey)) {
      pushError(details, 'explodedImageKey', 'explodedImageKey 必须是安全相对路径');
    }
  }
  if (!BOUQUET_FORMS.includes(value.form)) {
    pushError(details, 'form', `form 必须属于 ${BOUQUET_FORMS.join(' / ')}`);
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
  if (typeof value.petSafe !== 'boolean') pushError(details, 'petSafe', 'petSafe 必须是布尔值');
  if (!value.recipeSummary || typeof value.recipeSummary !== 'object') {
    pushError(details, 'recipeSummary', 'recipeSummary 必填');
  } else {
    for (const key of ['main', 'secondary', 'foliage', 'wrapping']) {
      if (!isNonEmptyString(value.recipeSummary[key])) {
        pushError(details, `recipeSummary.${key}`, `recipeSummary.${key} 必填`);
      }
    }
  }
  if (!isNonEmptyString(value.defaultGreeting)) pushError(details, 'defaultGreeting', 'defaultGreeting 必填');
  if (!isNonEmptyString(value.aiReason)) pushError(details, 'aiReason', 'aiReason 必填');
  if (!Array.isArray(value.stems) || value.stems.length === 0) {
    pushError(details, 'stems', 'stems 必须是非空数组');
  } else {
    const seenStemIds = new Set();
    value.stems.forEach((stem, index) => {
      const prefix = `stems[${index}]`;
      if (!stem || typeof stem !== 'object') {
        pushError(details, prefix, '拆解单材必须是对象');
        return;
      }
      if (!isNonEmptyString(stem.id)) pushError(details, `${prefix}.id`, 'id 必填');
      else if (seenStemIds.has(stem.id)) pushError(details, `${prefix}.id`, 'id 不允许重复');
      else seenStemIds.add(stem.id);
      if (stem.speciesId !== undefined && !isNonEmptyString(stem.speciesId)) {
        pushError(details, `${prefix}.speciesId`, 'speciesId 若存在必须为非空字符串');
      }
      if (!STEM_STEP_INDEXES.includes(stem.stepIndex)) {
        pushError(details, `${prefix}.stepIndex`, 'stepIndex 必须是 ①–④');
      }
      if (!STEM_ROLES.includes(stem.role)) {
        pushError(details, `${prefix}.role`, 'role 必须是 main / secondary / foliage / wrapping');
      }
      if (!isNonEmptyString(stem.roleLabel)) pushError(details, `${prefix}.roleLabel`, 'roleLabel 必填');
      if (typeof stem.isMain !== 'boolean') pushError(details, `${prefix}.isMain`, 'isMain 必须是布尔值');
      else if (stem.isMain !== (stem.role === 'main')) {
        pushError(details, `${prefix}.isMain`, 'isMain 必须与 role === main 一致');
      }
      for (const key of ['name', 'latin', 'quantity', 'season', 'vaseLife', 'scent', 'meaning', 'altText']) {
        if (!isNonEmptyString(stem[key])) pushError(details, `${prefix}.${key}`, `${key} 必填`);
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
      if (stem.role === 'wrapping' && stem.careDifficulty !== undefined) {
        pushError(details, `${prefix}.careDifficulty`, '包装单材不设置 careDifficulty');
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
    'zodiac',
    'birthMonth',
    'vaseStyling',
  ]) {
    if (!isNonEmptyString(value[key])) pushError(details, key, `${key} 必填`);
  }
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
  const role = normalizeRole(raw.role);
  const count = countFromIngredient(raw);
  const quantity = quantityFromIngredient({ ...raw, count });
  const speciesId = isNonEmptyString(raw.speciesId) ? raw.speciesId.trim() : '';
  const ingredient = {
    role,
    speciesId: speciesId || null,
    name: isNonEmptyString(raw.name) ? raw.name.trim() : '',
    latin: isNonEmptyString(raw.latin) ? raw.latin.trim() : '',
    quantity,
    count,
    isNewSpecies: Boolean(raw.isNewSpecies),
    imagePath: isNonEmptyString(raw.imagePath) ? raw.imagePath.trim() : '',
  };
  if (isNonEmptyString(raw.id)) ingredient.id = raw.id.trim();
  for (const key of ['petSafe', 'petLabel', 'season', 'vaseLife', 'careDifficulty', 'scent', 'meaning']) {
    if (raw[key] !== undefined) ingredient[key] = raw[key];
  }
  if (isHexOrb(raw.orb)) ingredient.orb = raw.orb.map((c) => c.toUpperCase());
  return ingredient;
}
