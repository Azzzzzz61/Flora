/**
 * Flora Studio 工作台 · 右侧实时预览（纯原生 ESM）
 *
 * 说明：
 * - 所有预览页面均按 375px 宽度的 Flora 真实小程序界面坐标构建，
 *   由外层 `.phone-zoom` 使用 CSS zoom 等比缩放到 288px 手机框内。
 * - 本文件不依赖 DOM 全局对象，仅导出纯派生与字符串渲染函数，方便本地校验。
 * - 已聚焦花束与花材双工作台的精简预览内容。
 * - 中栏行内编辑时，app.js 调用 syncPhoneLive() 只更新字段节点与列表，
 *   不重建图片节点，实现无闪烁实时同步。
 */

export const FORM_LABELS = Object.freeze({
  'korean-bouquet': '韩式手捧',
  'mini-bouquet': '迷你小束',
  'french-bouquet': '法式自然',
  'hug-bucket': '抱抱桶',
  'gift-box': '精致花盒',
  'table-vase': '瓶插桌花',
  'hand-basket': '手提花篮',
  'creative-bouquet': '创意花束',
});

export const PRIMARY_FORMS = Object.freeze([
  'bouquet',
  'hug-bucket',
  'gift-box',
  'hand-basket',
  'table-vase',
]);

export const PRIMARY_FORM_LABELS = Object.freeze({
  bouquet: '花束',
  'hug-bucket': '抱抱桶',
  'gift-box': '花盒',
  'hand-basket': '花篮',
  'table-vase': '瓶插',
});

export const PRIMARY_FORM_FULL_LABELS = Object.freeze({
  bouquet: '花束',
  'hug-bucket': '抱抱桶',
  'gift-box': '花盒',
  'hand-basket': '花篮',
  'table-vase': '瓶插',
});

export const SUB_FORM_OPTIONS_BY_PRIMARY = Object.freeze({
  bouquet: Object.freeze([
    ['handheld', '小束', '小束'],
    ['standard', '中束', '中束'],
    ['grand', '大束', '大束'],
  ]),
  'gift-box': Object.freeze([
    ['box-regular', '礼盒', '礼盒花盒'],
    ['box-cake', '蛋糕花', '蛋糕花盒'],
  ]),
  'hand-basket': Object.freeze([
    ['basket-hand', '手提花篮', '手提花篮'],
    ['basket-opening', '开业花篮', '开业花篮'],
  ]),
  'hug-bucket': Object.freeze([]),
  'table-vase': Object.freeze([]),
});

export const BOUQUET_SIZE_TIERS = Object.freeze(['handheld', 'standard', 'grand']);

export const SUB_FORM_LABELS = Object.freeze(
  Object.fromEntries(
    Object.values(SUB_FORM_OPTIONS_BY_PRIMARY).flat().map(([id, label]) => [id, label]),
  ),
);

export const SUB_FORM_FULL_LABELS = Object.freeze(
  Object.fromEntries(
    Object.values(SUB_FORM_OPTIONS_BY_PRIMARY).flat().map(([id, , fullLabel]) => [id, fullLabel]),
  ),
);

const BOUQUET_FORMS_SET = new Set(['korean-bouquet', 'french-bouquet', 'mini-bouquet', 'creative-bouquet']);
const VALID_SIZE_TIERS = new Set(BOUQUET_SIZE_TIERS);
const GRAND_PREFIX_RE = /^(?:超大号|特大号)/;
const HANDHELD_PREFIX_RE = /迷你|单支|袖珍|单手|小巧/;
const TEMPLATE_GRAND_RE = /大束|大圆束|大花束|云朵大束|圆球大束|求婚大束|繁花大束/;
const TEMPLATE_HANDHELD_RE = /小束|轻束|甜筒|单支|迷你|小花/;
const GRAND_NOISE_RE = /大丽|大结|巨结|大折纸|大蝴蝶结|大朵|大花(?!束)|大叶|大白|大粉|大红|大绿|大黄|大蓝|大紫|大橙|大橘/g;
const GRAND_STRONG_RE = /巨型|超大|特大|巨束|巨幅|百朵|99朵|盛大|抱满怀|奢华/;

function parseSizeSpecDims(sizeSpec) {
  const text = String(sizeSpec || '');
  const m3 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m3) return { w: Number(m3[1]), h: Number(m3[3]) };
  const m2 = text.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
  if (m2) return { w: Number(m2[1]), h: Number(m2[2]) };
  const md = text.match(/直径[^\d]*(\d+(?:\.\d+)?)/);
  if (md) return { w: Number(md[1]), h: Number(md[1]) };
  return { w: null, h: null };
}

function extractSizeSpecPrefix(sizeSpec) {
  const text = String(sizeSpec || '').trim();
  if (!text) return '';
  const idx = text.search(/[·•]|约|\d/);
  return (idx < 0 ? text : text.slice(0, idx)).trim();
}

export function normalizeSizeTierOverride(value) {
  return VALID_SIZE_TIERS.has(value) ? value : null;
}

function countBouquetSpecies(b, job = null) {
  const ids = new Set();
  for (const list of [b.speciesIds, b.mainSpeciesIds, b.accentSpeciesIds]) {
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    }
  }
  if (!ids.size && Array.isArray(job?.ingredients)) {
    for (const ing of job.ingredients) {
      if (!ing || ing.role === 'wrapping') continue;
      const key = String(ing.speciesId || ing.name || '').trim();
      if (key) ids.add(key);
    }
  }
  if (ids.size) return ids.size;
  if (Array.isArray(b.flowers) && b.flowers.length) return b.flowers.length;
  return String(b.stemsSummary || '').split(/[·、,，/]/).filter((part) => part.trim()).length;
}

export function resolveAutoBouquetSizeTier(jobOrBouquet) {
  if (!jobOrBouquet || typeof jobOrBouquet !== 'object') return null;
  const isJob = 'bouquet' in jobOrBouquet;
  const b = (isJob ? jobOrBouquet.bouquet : jobOrBouquet) || {};
  const ws = String(b.wrappingStyle || (isJob ? jobOrBouquet.wrappingStyle || jobOrBouquet.sourceMeta?.wrappingStyle : '') || '').trim();
  const form = normalizeFormValue(b.form, ws);
  if (!BOUQUET_FORMS_SET.has(form)) return null;
  const sizeSpec = typeof b.sizeSpec === 'string' ? b.sizeSpec.trim() : '';
  const rawAuto = isJob ? jobOrBouquet.autoSizeTier : b.autoSizeTier;
  const rawTier = b.sizeTier || (isJob ? jobOrBouquet.sizeTier : '');
  if (!sizeSpec && VALID_SIZE_TIERS.has(rawAuto)) return rawAuto;
  if (!sizeSpec && VALID_SIZE_TIERS.has(rawTier)) return rawTier;

  const prefix = extractSizeSpecPrefix(sizeSpec);
  const { w, h } = parseSizeSpecDims(sizeSpec);
  const title = `${String(b.shortName || '')} ${String(b.name || '')}`.replace(GRAND_NOISE_RE, '');
  const isCascade = prefix.includes('瀑布') || title.includes('瀑布') || (w !== null && h !== null && w >= 28 && w < 40 && h >= 46);
  const template = prefix === '中大号' &&
    ((w === 38 && (h === 45 || h === 50)) || (w === 42 && (h === 50 || h === 52)));

  if (GRAND_PREFIX_RE.test(prefix) || (w !== null && w >= 46) ||
      (prefix.startsWith('大号') && w !== null && w >= 44 && !isCascade) ||
      GRAND_STRONG_RE.test(title) || (template && TEMPLATE_GRAND_RE.test(title))) {
    return 'grand';
  }
  const speciesCount = countBouquetSpecies(b, isJob ? jobOrBouquet : null);
  if (form === 'mini-bouquet') return w !== null && w >= 26 && speciesCount >= 6 ? 'standard' : 'handheld';
  if (HANDHELD_PREFIX_RE.test(prefix) ||
      (template && speciesCount <= 2 && TEMPLATE_HANDHELD_RE.test(title)) ||
      (!isCascade && w !== null && (w <= 28 || (w <= 30 && (speciesCount <= 3 || form === 'french-bouquet'))))) {
    return 'handheld';
  }
  return 'standard';
}

export function resolveBouquetSizeTier(jobOrBouquet) {
  if (!jobOrBouquet || typeof jobOrBouquet !== 'object') return null;
  const isJob = 'bouquet' in jobOrBouquet;
  const b = (isJob ? jobOrBouquet.bouquet : jobOrBouquet) || {};
  const ws = String(b.wrappingStyle || (isJob ? jobOrBouquet.wrappingStyle || jobOrBouquet.sourceMeta?.wrappingStyle : '') || '').trim();
  const form = normalizeFormValue(b.form, ws);
  const override = normalizeSizeTierOverride(
    Object.prototype.hasOwnProperty.call(b, 'sizeTierOverride')
      ? b.sizeTierOverride
      : (isJob ? jobOrBouquet.sizeTierOverride : null),
  );
  if (override && BOUQUET_FORMS_SET.has(form)) return override;
  return resolveAutoBouquetSizeTier(jobOrBouquet);
}

export function resolvePreviewTaxonomy(jobOrBouquet) {
  const isJob = Boolean(jobOrBouquet && typeof jobOrBouquet === 'object' && 'bouquet' in jobOrBouquet);
  const b = (isJob ? jobOrBouquet.bouquet : jobOrBouquet) || {};
  const ws = String(b.wrappingStyle || (isJob ? jobOrBouquet.wrappingStyle || jobOrBouquet.sourceMeta?.wrappingStyle : '') || '').trim();
  const form = normalizeFormValue(b.form, ws);
  const rawSub = String(b.subForm || (isJob ? jobOrBouquet.subForm : '') || '').trim();
  const titles = `${String(b.shortName || '')} ${String(b.name || '')}`;
  const spec = String(b.sizeSpec || '').trim();
  let primaryForm = 'table-vase';
  let subForm = null;
  let sizeTier = null;
  let autoSizeTier = null;
  let sizeTierOverride = null;

  if (rawSub === 'basket-opening' || (form === 'table-vase' && /开业花架|大花架/.test(titles))) {
    primaryForm = 'hand-basket';
    subForm = 'basket-opening';
  } else if (BOUQUET_FORMS_SET.has(form)) {
    primaryForm = 'bouquet';
    autoSizeTier = resolveAutoBouquetSizeTier(jobOrBouquet);
    sizeTierOverride = normalizeSizeTierOverride(
      Object.prototype.hasOwnProperty.call(b, 'sizeTierOverride')
        ? b.sizeTierOverride
        : (isJob ? jobOrBouquet.sizeTierOverride : null),
    );
    sizeTier = sizeTierOverride || autoSizeTier;
    subForm = sizeTier;
  } else if (form === 'hug-bucket') {
    primaryForm = 'hug-bucket';
  } else if (form === 'gift-box' || (form === 'table-vase' && ws === 'acrylic-case')) {
    primaryForm = 'gift-box';
    const isCake = rawSub === 'box-cake' || /蛋糕花盒|鲜花蛋糕|蛋糕盒/.test(titles)
      || /鲜花蛋糕/.test(String(b.badgeText || '')) || /蛋糕礼/.test(spec);
    subForm = isCake ? 'box-cake' : 'box-regular';
  } else if (form === 'hand-basket') {
    primaryForm = 'hand-basket';
    subForm = 'basket-hand';
  }

  const primaryLabel = PRIMARY_FORM_LABELS[primaryForm] || primaryForm;
  const primaryFull = PRIMARY_FORM_FULL_LABELS[primaryForm] || primaryLabel;
  const subLabel = subForm ? SUB_FORM_LABELS[subForm] || '' : '';
  const fullLabel = subForm ? SUB_FORM_FULL_LABELS[subForm] || primaryFull : primaryFull;
  const displayFormLabel = subLabel ? `${primaryLabel} · ${subLabel}` : primaryFull;
  return {
    primaryForm,
    subForm,
    sizeTier,
    autoSizeTier,
    sizeTierOverride,
    primaryLabel,
    subLabel,
    fullLabel,
    displayFormLabel,
  };
}

export const LEGACY_FORM_LABELS = Object.freeze({
  bouquet: '手捧花（旧）',
  bucket: '抱抱桶（旧）',
  basket: '手提花篮（旧）',
  box: '鲜花花盒（旧）',
  table: '桌花瓶插（旧）',
  mini: '迷你小束（旧）',
  cake: '蛋糕花盒（旧）',
  bag: '手提花袋（旧）',
});

const LEGACY_FORM_MAP = Object.freeze({
  bouquet: 'creative-bouquet',
  mini: 'mini-bouquet',
  bag: 'mini-bouquet',
  bucket: 'hug-bucket', box: 'gift-box', cake: 'gift-box',
  'lace-bouquet': 'korean-bouquet', 'box-bucket': 'gift-box',
  table: 'table-vase',
  basket: 'hand-basket',
});

export function normalizeFormValue(form, wrappingStyle = '') {
  if (form === 'bouquet') {
    if (wrappingStyle === 'korean-matte' || wrappingStyle === 'organza-lace') return 'korean-bouquet';
    if (wrappingStyle === 'french-minimal') return 'french-bouquet';
  }
  if (Object.prototype.hasOwnProperty.call(LEGACY_FORM_MAP, form)) {
    return LEGACY_FORM_MAP[form];
  }
  return Object.prototype.hasOwnProperty.call(FORM_LABELS, form) ? form : 'creative-bouquet';
}

export function formDisplayLabel(form, wrappingStyle = '') {
  if (Object.prototype.hasOwnProperty.call(FORM_LABELS, form)) return FORM_LABELS[form];
  if (Object.prototype.hasOwnProperty.call(LEGACY_FORM_MAP, form)) {
    return FORM_LABELS[normalizeFormValue(form, wrappingStyle)];
  }
  return LEGACY_FORM_LABELS[form] || FORM_LABELS['creative-bouquet'];
}

export const ROLE_ORDER = Object.freeze(['main', 'secondary', 'foliage']);
export const ROLE_LABELS = Object.freeze({
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
});

const CATALOG_QUOTES = Object.freeze({
  rose: '炽热偏爱',
  pieris: '静谧守望',
  peony: '盛大温柔',
  eucalyptus: '清冷松弛',
  tulip: '法式心动',
  spiraea: '轻盈自在',
  camellia: '清冷风骨',
  enkianthus: '侘寂留白',
  olive: '平和安宁',
  carnation: '温厚守护',
  hydrangea: '圆满丰盈',
  nandina: '东方秋意',
  ranunculus: '细腻浪漫',
  calla: '纯粹高级',
  sunflower: '明亮治愈',
  lisianthus: '轻盈柔情',
  orchid: '雅致贵气',
  chamomile: '微风松弛',
});

const LEAF_SVG =
  '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21V6"/><path d="M12 12c-3.2 0-5.4-1.9-5.8-5.2 3.4-.2 5.6 1.6 5.8 5.2Z"/><path d="M12 15.5c3 0 5.2-1.8 5.6-5-3.2-.2-5.4 1.6-5.6 5Z"/><circle cx="12" cy="4.4" r="1.6"/></svg>';

const LEAF_SVG_SMALL =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21V6"/><path d="M12 12c-3.2 0-5.4-1.9-5.8-5.2 3.4-.2 5.6 1.6 5.8 5.2Z"/><path d="M12 15.5c3 0 5.2-1.8 5.6-5-3.2-.2-5.4 1.6-5.6 5Z"/><circle cx="12" cy="4.4" r="1.6"/></svg>';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeAttr = escapeHtml;

function ingredientLine(ingredient) {
  return (
    (typeof ingredient?.name === 'string' && ingredient.name.trim()) ||
    String(ingredient?.speciesId || '花材')
  );
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
}

function monthList(value) {
  if (!Array.isArray(value)) return [];
  const months = [];
  for (const item of value) {
    const month = Number(item);
    if (Number.isInteger(month) && month >= 1 && month <= 12 && !months.includes(month)) {
      months.push(month);
    }
  }
  return months.sort((a, b) => a - b);
}

/** 与 workbench/shared/schema.mjs 1:1 一致的 3 行配方摘要派生（仅品种名，零数量） */
export function deriveRecipeSummary(ingredients = []) {
  const list = Array.isArray(ingredients) ? ingredients : [];
  const byRole = { main: [], secondary: [], foliage: [] };
  for (const ingredient of list) {
    if (!ingredient || typeof ingredient !== 'object' || ingredient.role === 'wrapping') continue;
    const role = ROLE_ORDER.includes(ingredient.role) ? ingredient.role : 'secondary';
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

/** 与 workbench/shared/schema.mjs 一致的货架/详情花材摘要（排除包装） */
export function deriveStemsSummary(ingredients = []) {
  const list = Array.isArray(ingredients) ? ingredients : [];
  const names = [];
  for (const role of ['main', 'secondary', 'foliage']) {
    for (const ingredient of list) {
      if (!ingredient || ingredient.role !== role) continue;
      const name = typeof ingredient.name === 'string' ? ingredient.name.trim() : '';
      if (name && !names.includes(name)) names.push(name);
    }
  }
  if (names.length === 0) {
    for (const ingredient of list) {
      if (!ingredient || ingredient.role === 'wrapping') continue;
      const name = typeof ingredient.name === 'string' ? ingredient.name.trim() : '';
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names.join(' · ');
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 KB';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function badgeClass(tone) {
  return ['lime', 'blush', 'iris', 'soft'].includes(tone) ? tone : 'blush';
}

function isPublishedStatus(status) {
  return status === 'published' || status === 'exported' || status === 'approved';
}

function resolvePetLabel(record) {
  const petSafe = record?.petSafe === true;
  if (typeof record?.petLabel === 'string' && record.petLabel.trim()) {
    return record.petLabel.trim();
  }
  return petSafe ? '对猫狗友好' : '养宠建议高处摆放';
}

function buildSpeciesEntity(record, overrides = {}) {
  const source = record && typeof record === 'object' ? record : {};
  const merged = { ...source, ...(overrides.fields || {}) };
  const petSafe = merged.petSafe === true;
  const category = merged.category === 'foliage' ? 'foliage' : 'cut-flower';
  return {
    isNew: Boolean(overrides.isNew),
    id: merged.id || overrides.id || 'species',
    category,
    categoryLabel: category === 'foliage' ? '绿枝' : '鲜切花',
    name: (typeof merged.name === 'string' && merged.name.trim()) || overrides.name || '未命名花材',
    latin: (typeof merged.latin === 'string' && merged.latin.trim()) || overrides.latin || '',
    vibe: merged.vibe || '',
    meaningShort:
      (typeof merged.meaningShort === 'string' && merged.meaningShort.trim()) ||
      CATALOG_QUOTES[merged.id] ||
      '清雅温柔',
    story: merged.story || merged.meaning || '',
    meaning: merged.meaning || '',
    season: merged.season || '',
    vaseLife: merged.vaseLife || '',
    careDifficulty: merged.careDifficulty || '',
    scent: merged.scent || '',
    petSafe,
    petLabel: resolvePetLabel(merged),
    careSteps: stringList(merged.careSteps),
    buyingTips: stringList(merged.buyingTips),
    rescueTips: stringList(merged.rescueTips),
    peakMonths: monthList(merged.peakMonths),
    giftFor: stringList(merged.giftFor),
    zodiac: typeof merged.zodiac === 'string' ? merged.zodiac.trim() : '',
    birthMonth: typeof merged.birthMonth === 'string' ? merged.birthMonth.trim() : '',
    imageUrl: overrides.imageUrl || merged.specimenUrl || merged.imageUrl || '',
  };
}

function findLibraryRecord(library, speciesId, name) {
  if (!Array.isArray(library)) return null;
  if (speciesId) {
    const byId = library.find((item) => item && item.id === speciesId);
    if (byId) return byId;
  }
  if (name) {
    const byName = library.find((item) => item && item.name === name);
    if (byName) return byName;
  }
  return null;
}

function buildStemsView(job, ingredients, assets) {
  const existing = Array.isArray(job.bouquet?.stems) ? job.bouquet.stems : [];
  const used = new Set();
  const result = [];
  for (let index = 0; index < ingredients.length; index += 1) {
    const ingredient = ingredients[index];
    if (!ingredient || ingredient.role === 'wrapping') continue;
    let stem = null;
    let stemIndex = -1;
    for (let i = 0; i < existing.length; i += 1) {
      if (used.has(i)) continue;
      const candidate = existing[i];
      if (!candidate) continue;
      if (
        ingredient.speciesId &&
        candidate.speciesId === ingredient.speciesId &&
        candidate.role === ingredient.role
      ) {
        stem = candidate;
        stemIndex = i;
        break;
      }
    }
    if (!stem) {
      for (let i = 0; i < existing.length; i += 1) {
        if (used.has(i)) continue;
        const candidate = existing[i];
        if (!candidate) continue;
        if (ingredient.speciesId && candidate.speciesId === ingredient.speciesId) {
          stem = candidate;
          stemIndex = i;
          break;
        }
      }
    }
    if (!stem) {
      for (let i = 0; i < existing.length; i += 1) {
        if (used.has(i)) continue;
        const candidate = existing[i];
        if (candidate && candidate.role === ingredient.role) {
          stem = candidate;
          stemIndex = i;
          break;
        }
      }
    }
    if (stemIndex >= 0) used.add(stemIndex);
    const key = ingredient.speciesId || ingredient.name || `stem-${index}`;
    const imageUrl =
      (ingredient.isNewSpecies && ingredient.speciesId && assets.species?.[ingredient.speciesId]) ||
      assets.stemImages?.[key] ||
      assets.stemImages?.[ingredient.speciesId] ||
      ingredient.imageUrl ||
      stem?.imageUrl ||
      '';
    const role = ROLE_ORDER.includes(ingredient.role)
      ? ingredient.role
      : ROLE_ORDER.includes(stem?.role)
        ? stem.role
        : 'secondary';
    const roleLabel = ROLE_LABELS[role] || '配花';
    result.push({
      id: stem?.id || `${key}-${index}`,
      speciesId: ingredient.speciesId || stem?.speciesId || '',
      name:
        (typeof ingredient.name === 'string' && ingredient.name.trim()) ||
        stem?.name ||
        '花材',
      latin: (typeof ingredient.latin === 'string' && ingredient.latin.trim()) || stem?.latin || '',
      role,
      roleLabel,
      vaseLife: stem?.vaseLife || '',
      caption: roleLabel,
      imageUrl,
    });
  }
  return result;
}

function buildSpeciesView(job, status, assets, ingredients, speciesLibrary) {
  const newSpecies = Array.isArray(job.newSpecies) ? job.newSpecies : [];
  if (newSpecies.length > 0) {
    const sp = newSpecies[0];
    const libraryRecord = findLibraryRecord(speciesLibrary, sp.id, sp.name);
    const imageUrl =
      assets.species?.[sp.id] ||
      libraryRecord?.specimenUrl ||
      assets.stemImages?.[sp.id] ||
      '';
    const merged = { ...(libraryRecord || {}) };
    for (const [key, value] of Object.entries(sp || {})) {
      if (value !== undefined && value !== null && value !== '') merged[key] = value;
    }
    return buildSpeciesEntity(merged, { isNew: true, imageUrl });
  }
  const stems = Array.isArray(job.bouquet?.stems) ? job.bouquet.stems : [];
  const mainStem =
    stems.find((s) => s && s.role === 'main') ||
    stems.find((s) => s && s.role !== 'wrapping') ||
    null;
  const mainIngredient =
    ingredients.find((item) => item && item.role === 'main') ||
    ingredients.find((item) => item && item.role !== 'wrapping') ||
    null;
  const speciesId = mainIngredient?.speciesId || mainStem?.speciesId || '';
  const ingredientName =
    (typeof mainIngredient?.name === 'string' && mainIngredient.name.trim()) ||
    (typeof mainStem?.name === 'string' && mainStem.name.trim()) ||
    '';
  const libraryRecord = findLibraryRecord(speciesLibrary, speciesId, ingredientName);
  const catalogItem = (status?.catalog || []).find((item) => item && item.id === speciesId) || null;
  const imageUrl =
    assets.stemImages?.[speciesId] ||
    assets.stemImages?.[ingredientName] ||
    libraryRecord?.specimenUrl ||
    mainIngredient?.imageUrl ||
    mainStem?.imageUrl ||
    '';
  const merged = { ...(catalogItem || {}), ...(libraryRecord || {}) };
  if (!merged.id && speciesId) merged.id = speciesId;
  if (mainStem) {
    for (const key of [
      'season',
      'vaseLife',
      'careDifficulty',
      'scent',
      'petSafe',
      'petLabel',
      'meaning',
      'story',
      'careSteps',
    ]) {
      if (mainStem[key] !== undefined && mainStem[key] !== null && mainStem[key] !== '') {
        merged[key] = mainStem[key];
      }
    }
  }
  if (mainIngredient) {
    if (mainIngredient.latin) merged.latin = mainIngredient.latin;
    if (mainIngredient.petSafe !== undefined) merged.petSafe = mainIngredient.petSafe;
    if (mainIngredient.petLabel !== undefined) merged.petLabel = mainIngredient.petLabel;
  }
  if (ingredientName) merged.name = ingredientName;
  const latin =
    (typeof mainIngredient?.latin === 'string' && mainIngredient.latin.trim()) ||
    mainStem?.latin ||
    merged.latin ||
    '';
  merged.latin = latin;
  return buildSpeciesEntity(merged, { isNew: false, imageUrl });
}

function normalizeNeighbor(neighborJob, neighborAssets) {
  if (neighborJob) {
    return {
      shortName: neighborJob.bouquet?.shortName || '邻卡花束',
      stemsSummary:
        neighborJob.bouquet?.stemsSummary ||
        deriveStemsSummary(neighborJob.ingredients || []),
      badgeText: neighborJob.bouquet?.badgeText || '应季主推',
      badgeTone: neighborJob.bouquet?.badgeTone || 'blush',
      coverUrl: neighborAssets?.coverThumb || '',
    };
  }
  return {
    shortName: '春日郁金香手捧',
    stemsSummary: '郁金香 · 洋桔梗 · 银叶菊',
    badgeText: '春日限定',
    badgeTone: 'lime',
    coverUrl: '',
  };
}

/**
 * 组装右侧实时预览的只读视图模型。
 * - 花束模式：传入 job / status / assets / neighborJob / neighborAssets
 * - 花材模式：传入 librarySpecies（花材库记录）
 */
export function buildPreviewModel({
  job = null,
  status = null,
  assets = {},
  neighborJob = null,
  neighborAssets = null,
  speciesLibrary = [],
  librarySpecies = null,
} = {}) {
  if (librarySpecies) {
    const species = buildSpeciesEntity(librarySpecies, {
      isNew: librarySpecies.origin === 'workbench' && !isPublishedStatus(librarySpecies.status),
      imageUrl: librarySpecies.specimenUrl || librarySpecies.imageUrl || '',
    });
    return {
      mode: 'species',
      jobId: '',
      name: species.name,
      shortName: '',
      badgeText: '',
      badgeTone: 'blush',
      sizeSpec: '',
      vaseLife: species.vaseLife,
      toneLabel: '',
      form: 'korean-bouquet',
      formLabel: '',
      greeting: '',
      greetingText: '',
      aiReason: '',
      recipe: { main: '—', secondary: '', foliage: '' },
      stemsSummary: '',
      stems: [],
      species,
      neighbor: normalizeNeighbor(null, null),
      related: null,
      assets: { cover: '', coverThumb: '', references: [], species: {}, stemImages: {} },
    };
  }
  const safeJob = job || {};
  const bouquet = safeJob.bouquet || {};
  const artificial = (bouquet.materialType || safeJob.materialType || safeJob.sourceMeta?.materialType) === 'artificial';
  const ingredients = !artificial && Array.isArray(safeJob.ingredients) ? safeJob.ingredients : [];
  const derivedRecipe = deriveRecipeSummary(ingredients);
  const recipe = ingredients.length > 0
    ? derivedRecipe
    : {
        main: (typeof bouquet.recipeSummary?.main === 'string' && bouquet.recipeSummary.main.trim()) || derivedRecipe.main,
        secondary: typeof bouquet.recipeSummary?.secondary === 'string' ? bouquet.recipeSummary.secondary.trim() : '',
        foliage: typeof bouquet.recipeSummary?.foliage === 'string' ? bouquet.recipeSummary.foliage.trim() : '',
      };
  const stemsSummary =
    deriveStemsSummary(ingredients) ||
    (typeof bouquet.stemsSummary === 'string' ? bouquet.stemsSummary.trim() : '');
  const stems = buildStemsView(safeJob, ingredients, assets);
  const species = buildSpeciesView(safeJob, status, assets, ingredients, speciesLibrary);
  const taxonomy = resolvePreviewTaxonomy(safeJob);
  return {
    mode: 'bouquet',
    jobId: safeJob.id || '',
    name: bouquet.name || '',
    shortName: bouquet.shortName || '',
    badgeText: bouquet.badgeText || '',
    badgeTone: badgeClass(bouquet.badgeTone),
    sizeSpec: bouquet.sizeSpec || '',
    vaseLife: bouquet.vaseLife || '',
    toneLabel: bouquet.toneLabel || '',
    form: normalizeFormValue(bouquet.form, bouquet.wrappingStyle),
    primaryForm: taxonomy.primaryForm,
    subForm: taxonomy.subForm,
    sizeTier: taxonomy.sizeTier,
    autoSizeTier: taxonomy.autoSizeTier,
    sizeTierOverride: taxonomy.sizeTierOverride,
    displayFormLabel: taxonomy.displayFormLabel,
    formLabel: taxonomy.fullLabel,
    aiReason: bouquet.aiReason || '',
    recipe,
    stemsSummary,
    stems,
    species,
    neighbor: normalizeNeighbor(neighborJob, neighborAssets),
    related: {
      shortName: bouquet.shortName || '',
      coverUrl: assets.coverThumb || assets.cover || '',
    },
    assets,
  };
}

function renderStemList(model) {
  const stems = Array.isArray(model.stems) ? model.stems : [];
  if (stems.length === 0) {
    const fallbackRows = [
      { role: '材质', text: model.recipe?.main && model.recipe.main !== '—' ? model.recipe.main : '' },
      { role: '配花', text: model.recipe?.secondary || '' },
      { role: '叶材', text: model.recipe?.foliage || '' },
    ].filter((row) => Boolean(row.text && row.text.trim()));
    if (fallbackRows.length > 0) {
      return `<div class="pv-material-list">${fallbackRows
        .map(
          (row) => `
          <div class="pv-material-row">
            <span class="pv-material-role">${escapeHtml(row.role)}</span>
            <span class="pv-material-text">${escapeHtml(row.text)}</span>
          </div>`,
        )
        .join('')}</div>`;
    }
    return '<div class="pv-empty-note">暂无所用花材</div>';
  }
  return stems
    .map(
      (stem) => `
      <div class="pv-stem-card">
        <div class="pv-stem-thumb">${
          stem.imageUrl
            ? `<img src="${escapeAttr(stem.imageUrl)}" alt="${escapeAttr(stem.name)}" draggable="false">`
            : `<span class="pv-thumb-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
        }</div>
        <div class="pv-stem-info">
          <div class="pv-stem-name">${escapeHtml(stem.name)}</div>
          <div class="pv-stem-sub">${escapeHtml(stem.caption || stem.roleLabel || '花材')}</div>
        </div>
        <span class="pv-stem-chev" aria-hidden="true">›</span>
      </div>`,
    )
    .join('');
}

function renderSpeciesCareSteps(species) {
  const steps = Array.isArray(species?.careSteps) ? species.careSteps : [];
  if (steps.length === 0) {
    return '<p class="pv-empty-note">暂无养护步骤，可在中栏花鉴百科补充。</p>';
  }
  return steps
    .map(
      (step, index) => `
      <div class="pv-care-row">
        <span class="pv-care-num tabular">${index + 1}</span>
        <span class="pv-care-text tabular">${escapeHtml(step)}</span>
      </div>`,
    )
    .join('');
}

function renderSpeciesBuyingTips(species) {
  const tips = Array.isArray(species?.buyingTips) ? species.buyingTips : [];
  if (tips.length === 0) return '';
  return tips
    .map(
      (tip) =>
        `<div class="pv-tip-row"><span class="pv-tip-dot" aria-hidden="true"></span><span class="pv-care-text tabular">${escapeHtml(tip)}</span></div>`,
    )
    .join('');
}

function renderSpeciesRescueTips(species) {
  const tips = Array.isArray(species?.rescueTips) ? species.rescueTips : [];
  if (tips.length === 0) return '';
  return tips.map((tip) => `<div class="pv-care-text tabular">${escapeHtml(tip)}</div>`).join('');
}

function renderSpeciesGiftTags(species) {
  const tags = Array.isArray(species?.giftFor) ? species.giftFor : [];
  return tags.map((tag) => `<span class="pv-tag pv-tag-iris">${escapeHtml(tag)}</span>`).join('');
}

function renderSpeciesMonths(species, currentMonth) {
  const peakMonths = Array.isArray(species?.peakMonths) ? species.peakMonths : [];
  return Array.from({ length: 12 }, (_, index) => index + 1)
    .map((month) => {
      const peak = peakMonths.includes(month) ? 'peak' : '';
      const current = month === currentMonth ? 'current' : '';
      return `<span class="pv-month ${peak} ${current}">${month}</span>`;
    })
    .join('');
}

function renderBrandWatermark(variant = 'md', extraClass = '') {
  const cls = ['pv-wm', variant === 'sm' ? 'pv-wm-sm' : 'pv-wm-md', extraClass].filter(Boolean).join(' ');
  return `<span class="${cls}" aria-hidden="true"><img class="pv-wm-ico" src="/brand/flora-icon-mono.png" alt="" draggable="false"><img class="pv-wm-en" src="/brand/flora-wordmark-en.png" alt="" draggable="false"></span>`;
}

function renderDetail(model, ui) {
  const assets = model.assets || {};
  const heroImage = assets.cover
    ? `<img class="pv-detail-hero-img cover" src="${escapeAttr(assets.cover)}" alt="成品主图" draggable="false">`
    : '<div class="pv-hero-empty">暂无成品主图</div>';
  const content = `
    <div class="pv pv-detail">
      <div class="pv-detail-hero">
        ${heroImage}
        ${assets.cover ? renderBrandWatermark('md', 'pv-wm-detail') : ''}
        <button type="button" class="pv-back" data-action="preview-back" aria-label="返回">‹</button>
        <div class="pv-capsule" aria-hidden="true">
          <span class="pv-capsule-dots">•••</span>
          <span class="pv-capsule-line"></span>
          <span class="pv-capsule-circle"></span>
        </div>
      </div>
      <div class="pv-detail-sheet">
        <div class="pv-detail-head">
          <div class="pv-detail-name" data-pv="name">${escapeHtml(model.name)}</div>
          <div class="pv-badge-row">
            <span class="pv-tag ${badgeClass(model.badgeTone)}" data-pv="badgeText">${escapeHtml(model.badgeText)}</span>
          </div>
          <div class="pv-meta-line tabular"><span data-pv="sizeSpec">${escapeHtml(model.sizeSpec)}</span> · <span data-pv="vaseLife">${escapeHtml(model.vaseLife)}</span></div>
        </div>
        <section class="pv-section">
          <h3 class="pv-sec-title">所用花材</h3>
          <div class="pv-stem-list" data-pv-list="stems">${renderStemList(model)}</div>
        </section>
      </div>
    </div>`;
  const bottom = `
    <div class="pv-bottom-detail">
      <button type="button" class="pv-fav" data-action="preview-toggle-save" aria-label="${ui.saved ? '取消收藏' : '收藏花束'}">
        <span class="pv-fav-ico" aria-hidden="true">${ui.saved ? '★' : '☆'}</span>
        <span class="pv-fav-text">${ui.saved ? '已收藏' : '收藏'}</span>
      </button>
      <button type="button" class="pv-cta" data-action="preview-open-card">查看花束卡</button>
    </div>`;
  return { content, bottom };
}

function renderShelfCard(data, { current, bind }) {
  const image = data.coverUrl
    ? `<img src="${escapeAttr(data.coverUrl)}" alt="${escapeAttr(data.shortName)}" draggable="false">`
    : `<div class="pv-shelf-placeholder" aria-hidden="true">${LEAF_SVG}</div>`;
  const pv = (key) => (bind ? ` data-pv="${key}"` : '');
  return `
    <article class="pv-shelf-card ${current ? 'current' : ''}">
      <div class="pv-shelf-media">
        ${image}
        ${data.coverUrl ? renderBrandWatermark('sm') : ''}
        ${current ? '<span class="pv-shelf-current-tag">当前审片</span>' : ''}
      </div>
      <div class="pv-shelf-info">
        <div class="pv-shelf-name"${pv('shortName')}>${escapeHtml(data.shortName)}</div>
        <div class="pv-shelf-stems"${pv('stemsSummary')}>${escapeHtml(data.stemsSummary)}</div>
        <div class="pv-shelf-foot">
          <span class="pv-card-tag ${badgeClass(data.badgeTone)}"${pv('badgeText')}>${escapeHtml(data.badgeText)}</span>
        </div>
      </div>
    </article>`;
}

function renderScan(model) {
  const current = {
    shortName: model.shortName,
    stemsSummary: model.stemsSummary,
    badgeText: model.badgeText,
    badgeTone: model.badgeTone,
    coverUrl: model.assets?.coverThumb || model.assets?.cover || '',
  };
  const content = `
    <div class="pv pv-scan">
      <div class="pv-scan-head">
        <div class="pv-scan-search">
          <div class="pv-scan-search-bar"><span class="pv-search-ico" aria-hidden="true">⌕</span><span>搜花束、花材…</span></div>
          <div class="pv-scan-ai"><span aria-hidden="true">✦</span> 灵感挑花</div>
        </div>
        <div class="pv-scan-tabs" aria-hidden="true">
          <span class="pv-scan-tab ${!model.primaryForm ? 'active' : ''}">推荐</span>
          ${PRIMARY_FORMS
            .map((key) => `<span class="pv-scan-tab ${model.primaryForm === key ? 'active' : ''}">${escapeHtml(PRIMARY_FORM_LABELS[key])}</span>`)
            .join('')}
        </div>
      </div>
      <div class="pv-scan-note tabular">双列等高货架 · 当前审片置顶对比</div>
      <div class="pv-scan-grid">
        ${renderShelfCard(current, { current: true, bind: true })}
        ${renderShelfCard(model.neighbor, { current: false, bind: false })}
      </div>
    </div>`;
  return { content, bottom: '' };
}

function renderRecipeCard(model) {
  const assets = model.assets || {};
  const rows = ROLE_ORDER.map(
    (role) => `
      <div class="pv-recipe-line" data-pv-recipe-row="${role}" ${model.recipe[role] ? '' : 'hidden'}>
        <span class="pv-rk">${ROLE_LABELS[role]}</span>
        <span class="pv-rv" data-pv="recipe-${role}">${escapeHtml(model.recipe[role])}</span>
      </div>`,
  ).join('');
  const content = `
    <div class="pv pv-card-page">
      <div class="pv-nav">
        <button type="button" class="pv-nav-back" data-action="preview-back" aria-label="返回">‹</button>
        <span class="pv-nav-title">花束卡</span>
      </div>
      <div class="pv-ticket">
        <div class="pv-ticket-top">
          <span class="pv-ticket-brand"><span class="pv-brand-leaf" aria-hidden="true">${LEAF_SVG_SMALL}</span>芙洛拉 · 花束卡</span>
          <span class="pv-ticket-size tabular" data-pv="sizeSpec">${escapeHtml(model.sizeSpec)}</span>
        </div>
        <div class="pv-ticket-visuals is-single">
          <div class="pv-photo-box cover">
            ${
              assets.cover
                ? `<img src="${escapeAttr(assets.cover)}" alt="成品参考" draggable="false">`
                : `<span class="pv-thumb-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
            }
            <span class="pv-pic-tag">成品参考</span>
            ${assets.cover ? renderBrandWatermark('md', 'pv-wm-card') : ''}
          </div>
        </div>
        <div class="pv-ticket-content">
          <div class="pv-ticket-name" data-pv="name">${escapeHtml(model.name)}</div>
          <div class="pv-recipe-rows tabular">${rows}</div>
          <div class="pv-ticket-prefs tabular">
            <span class="pv-tag pv-tag-success" data-pv="vaseLife">${escapeHtml(model.vaseLife)}</span>
            <span class="pv-tag pv-tag-soft" data-pv="formLabel">${escapeHtml(model.formLabel)}</span>
          </div>
        </div>
        <div class="pv-ticket-footer">
          <span>灵感参考配方 · 可按当日鲜切微调</span>
          <span class="pv-watermark">由 Flora 生成</span>
        </div>
      </div>
    </div>`;
  const bottom = `
    <div class="pv-bottom-card">
      <span class="pv-btn-outline">保存</span>
      <span class="pv-btn-primary">分享</span>
    </div>`;
  return { content, bottom };
}

function renderSpecies(model, ui) {
  const sp = model.species || {};
  const assets = model.assets || {};
  const isFoliage = sp.category === 'foliage';
  const title = isFoliage ? '绿枝图鉴百科' : '单花图鉴百科';
  const currentMonth = new Date().getMonth() + 1;
  const months = renderSpeciesMonths(sp, currentMonth);
  const hasImage = Boolean(sp.imageUrl);
  const specimen = `
    <img class="pv-specimen-img" data-pv-img="species" ${hasImage ? `src="${escapeAttr(sp.imageUrl)}"` : 'hidden'} alt="${escapeAttr(sp.name || '花材')} 标本图" draggable="false">
    <span class="pv-specimen-placeholder" data-pv-img="species-placeholder" ${hasImage ? 'hidden' : ''} aria-hidden="true">${LEAF_SVG}</span>`;
  const hasArchive = sp.giftFor.length > 0 || Boolean(sp.zodiac) || Boolean(sp.birthMonth);
  const archivePanel = `
    <div class="pv-ed-section" data-pv-archive ${hasArchive ? '' : 'hidden'}>
      <h3 class="pv-section-title">花之档案</h3>
      <div class="pv-archive-list">
        <div class="pv-archive-row pv-archive-row-top" data-pv-row="giftFor" ${sp.giftFor.length ? '' : 'hidden'}>
          <span class="pv-archive-label">适合送谁</span>
          <div class="pv-gift-tags" data-pv-list="species-giftFor">${renderSpeciesGiftTags(sp)}</div>
        </div>
        <div class="pv-archive-row" data-pv-row="zodiac" ${sp.zodiac ? '' : 'hidden'}>
          <span class="pv-archive-label">对应星座</span>
          <span class="pv-archive-value" data-pv="species-zodiac">${escapeHtml(sp.zodiac)}</span>
        </div>
        <div class="pv-archive-row" data-pv-row="birthMonth" ${sp.birthMonth ? '' : 'hidden'}>
          <span class="pv-archive-label">传统诞生月</span>
          <span class="pv-archive-value" data-pv="species-birthMonth">${escapeHtml(sp.birthMonth)}</span>
        </div>
      </div>
    </div>`;
  const relatedPanel =
    model.related && model.related.shortName
      ? `
      <div class="pv-ed-section">
        <h3 class="pv-section-title">当前任务花束</h3>
        <div class="pv-related-row">
          <div class="pv-related-card">
            <div class="pv-related-thumb">${
              model.related.coverUrl
                ? `<img src="${escapeAttr(model.related.coverUrl)}" alt="" draggable="false">`
                : `<span class="pv-thumb-placeholder" aria-hidden="true">${LEAF_SVG}</span>`
            }</div>
            <div class="pv-related-name" data-pv="shortName">${escapeHtml(model.related.shortName)}</div>
          </div>
        </div>
      </div>`
      : '';
  const storyPanel = `
    <div class="pv-face">
      <div class="pv-story-blush">
        <div class="pv-story-quote" data-pv="species-meaningShort">${escapeHtml(sp.meaningShort)}</div>
        <div class="pv-story-body" data-pv="species-story">${escapeHtml(sp.story || sp.meaning || '')}</div>
      </div>
      ${archivePanel}
      ${relatedPanel}
    </div>`;
  const carePanel = `
    <div class="pv-face">
      <div class="pv-ed-section" data-pv-section="months" ${sp.peakMonths.length ? '' : 'hidden'}>
        <h3 class="pv-section-title">${isFoliage ? '全年观赏期' : '全年花期'}</h3>
        <div class="pv-months tabular" data-pv-list="species-months">${months}</div>
        <p class="pv-section-note">绿色为应季月份，描边为本月。各地产季略有不同。</p>
      </div>
      <div class="pv-ed-section" data-pv-section="buyingTips" ${sp.buyingTips.length ? '' : 'hidden'}>
        <h3 class="pv-section-title">挑花避坑 · 怎么挑新鲜</h3>
        <div class="pv-tip-list" data-pv-list="species-buyingTips">${renderSpeciesBuyingTips(sp)}</div>
      </div>
      <div class="pv-ed-section">
        <h3 class="pv-section-title">${isFoliage ? '水养与保鲜' : '醒花与养护'}</h3>
        <div class="pv-care-list" data-pv-list="species-careSteps">${renderSpeciesCareSteps(sp)}</div>
      </div>
      <div class="pv-ed-section" data-pv-section="rescueTips" ${sp.rescueTips.length ? '' : 'hidden'}>
        <h3 class="pv-section-title">蔫了怎么救 · 急救招</h3>
        <div class="pv-rescue-box" data-pv-list="species-rescueTips">${renderSpeciesRescueTips(sp)}</div>
      </div>
    </div>`;
  const content = `
    <div class="pv pv-species">
      <div class="pv-nav">
        <button type="button" class="pv-nav-back" data-action="preview-back" aria-label="返回">‹</button>
        <span class="pv-nav-title" data-pv="species-page-title">${title}</span>
      </div>
      <div class="pv-species-body">
        <div class="pv-specimen-box is-pure-white">${specimen}${hasImage ? renderBrandWatermark('md', 'pv-wm-species') : ''}</div>
        <div class="pv-species-head">
          <div class="pv-species-name" data-pv="species-name">${escapeHtml(sp.name)}</div>
          <div class="pv-species-latin" data-pv="species-latin">${escapeHtml(sp.latin)}</div>
        </div>
        <div class="pv-pill-strip tabular">
          <span class="pv-tag pv-tag-lime" data-pv="species-season" ${sp.season ? '' : 'hidden'}>${escapeHtml(sp.season)}</span>
          <span class="pv-tag ${sp.petSafe ? 'pv-tag-success' : 'pv-tag-warn'}" data-pv="species-petLabel">${escapeHtml(sp.petLabel)}</span>
        </div>
        <div class="pv-attr-strip">
          <div class="pv-attr-item"><span class="pv-attr-label">花香</span><span class="pv-attr-value" data-pv="species-scent">${escapeHtml(sp.scent)}</span></div>
          <div class="pv-attr-item"><span class="pv-attr-label" data-pv="species-vaseLife-label">${isFoliage ? '观赏期' : '瓶插花期'}</span><span class="pv-attr-value tabular" data-pv="species-vaseLife">${escapeHtml(sp.vaseLife)}</span></div>
          <div class="pv-attr-item"><span class="pv-attr-label">养护难度</span><span class="pv-attr-value" data-pv="species-careDifficulty">${escapeHtml(sp.careDifficulty)}</span></div>
        </div>
        <div class="pv-underline-tabs pv-species-tabs" role="tablist" aria-label="花材百科内容切换">
          <button type="button" class="pv-underline-tab ${ui.speciesTab === 'care' ? '' : 'active'}" role="tab" aria-selected="${ui.speciesTab === 'care' ? 'false' : 'true'}" data-action="preview-species-tab" data-tab="story">花语故事</button>
          <button type="button" class="pv-underline-tab ${ui.speciesTab === 'care' ? 'active' : ''}" role="tab" aria-selected="${ui.speciesTab === 'care' ? 'true' : 'false'}" data-action="preview-species-tab" data-tab="care">买养百科</button>
        </div>
        ${ui.speciesTab === 'care' ? carePanel : storyPanel}
      </div>
    </div>`;
  return { content, bottom: '' };
}

/**
 * 渲染当前预览标签页 HTML。
 * 返回 { content, bottom }：content 放入可滚动区域，bottom 放入固定底栏（可为空）。
 */
export function renderPhoneHTML(model, ui = {}) {
  const tab = ui.tab || 'detail';
  if (!model) return { content: '', bottom: '' };
  if (tab === 'scan') return renderScan(model);
  if (tab === 'card') return renderRecipeCard(model);
  if (tab === 'species') return renderSpecies(model, ui);
  return renderDetail(model, ui);
}

/** 无闪烁同步：仅更新字段文本节点与必要的文本列表，不重建图片节点 */
export function syncPhoneLive(root, model) {
  if (!root || !model) return;
  const species = model.species || {};
  const textMap = {
    name: model.name,
    shortName: model.shortName,
    stemsSummary: model.stemsSummary,
    badgeText: model.badgeText,
    sizeSpec: model.sizeSpec,
    vaseLife: model.vaseLife,
    formLabel: model.formLabel,
    'recipe-main': model.recipe.main,
    'recipe-secondary': model.recipe.secondary,
    'recipe-foliage': model.recipe.foliage,
    'species-name': species.name || '',
    'species-latin': species.latin || '',
    'species-meaningShort': species.meaningShort || '',
    'species-story': species.story || species.meaning || '',
    'species-season': species.season || '',
    'species-vaseLife': species.vaseLife || '',
    'species-scent': species.scent || '',
    'species-careDifficulty': species.careDifficulty || '',
    'species-petLabel': species.petLabel || '',
    'species-zodiac': species.zodiac || '',
    'species-birthMonth': species.birthMonth || '',
    'species-page-title':
      species.category === 'foliage' ? '绿枝图鉴百科' : '单花图鉴百科',
    'species-vaseLife-label': species.category === 'foliage' ? '观赏期' : '瓶插花期',
  };
  root.querySelectorAll('[data-pv]').forEach((el) => {
    const key = el.getAttribute('data-pv');
    if (!Object.prototype.hasOwnProperty.call(textMap, key)) return;
    const next = String(textMap[key] ?? '');
    if (el.textContent !== next) el.textContent = next;
  });
  root.querySelectorAll('[data-pv-recipe-row]').forEach((el) => {
    const role = el.getAttribute('data-pv-recipe-row');
    el.hidden = !model.recipe?.[role];
  });
  root.querySelectorAll('[data-pv="species-season"]').forEach((el) => {
    el.hidden = !species.season;
  });
  root.querySelectorAll('[data-pv="species-petLabel"]').forEach((el) => {
    el.classList.toggle('pv-tag-success', species.petSafe === true);
    el.classList.toggle('pv-tag-warn', species.petSafe !== true);
  });
  root.querySelectorAll('[data-pv-img="species"]').forEach((el) => {
    if (species.imageUrl) {
      if (el.getAttribute('src') !== species.imageUrl) el.setAttribute('src', species.imageUrl);
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  });
  root.querySelectorAll('[data-pv-img="species-placeholder"]').forEach((el) => {
    el.hidden = Boolean(species.imageUrl);
  });
  root.querySelectorAll('[data-pv-list="species-months"]').forEach((listEl) => {
    listEl.innerHTML = renderSpeciesMonths(species, new Date().getMonth() + 1);
  });
  root.querySelectorAll('[data-pv-section="months"]').forEach((section) => {
    section.hidden = !(Array.isArray(species.peakMonths) && species.peakMonths.length > 0);
  });
  root.querySelectorAll('[data-pv-list="species-giftFor"]').forEach((listEl) => {
    listEl.innerHTML = renderSpeciesGiftTags(species);
  });
  root.querySelectorAll('[data-pv-row="giftFor"]').forEach((row) => {
    row.hidden = !(Array.isArray(species.giftFor) && species.giftFor.length > 0);
  });
  root.querySelectorAll('[data-pv-row="zodiac"]').forEach((row) => {
    row.hidden = !species.zodiac;
  });
  root.querySelectorAll('[data-pv-row="birthMonth"]').forEach((row) => {
    row.hidden = !species.birthMonth;
  });
  root.querySelectorAll('[data-pv-archive]').forEach((section) => {
    const hasArchive =
      (Array.isArray(species.giftFor) && species.giftFor.length > 0) ||
      Boolean(species.zodiac) ||
      Boolean(species.birthMonth);
    section.hidden = !hasArchive;
  });
  root.querySelectorAll('[data-pv-section="buyingTips"]').forEach((section) => {
    section.hidden = !(Array.isArray(species.buyingTips) && species.buyingTips.length > 0);
  });
  root.querySelectorAll('[data-pv-list="species-buyingTips"]').forEach((listEl) => {
    listEl.innerHTML = renderSpeciesBuyingTips(species);
  });
  root.querySelectorAll('[data-pv-section="rescueTips"]').forEach((section) => {
    section.hidden = !(Array.isArray(species.rescueTips) && species.rescueTips.length > 0);
  });
  root.querySelectorAll('[data-pv-list="species-rescueTips"]').forEach((listEl) => {
    listEl.innerHTML = renderSpeciesRescueTips(species);
  });
  root.querySelectorAll('[data-pv-list="species-careSteps"]').forEach((listEl) => {
    listEl.innerHTML = renderSpeciesCareSteps(species);
  });
  root.querySelectorAll('[data-pv-list="stems"]').forEach((listEl) => {
    const cards = Array.from(listEl.querySelectorAll('.pv-stem-card'));
    if (cards.length > 0 && cards.length === model.stems.length) {
      model.stems.forEach((stem, index) => {
        const card = cards[index];
        const nameEl = card.querySelector('.pv-stem-name');
        if (nameEl && nameEl.textContent !== stem.name) nameEl.textContent = stem.name;
        const subEl = card.querySelector('.pv-stem-sub');
        const caption = stem.caption || stem.roleLabel || '花材';
        if (subEl && subEl.textContent !== caption) subEl.textContent = caption;
        const img = card.querySelector('img');
        if (img && stem.imageUrl && img.getAttribute('src') !== stem.imageUrl) {
          img.setAttribute('src', stem.imageUrl);
        }
      });
    } else {
      listEl.innerHTML = renderStemList(model);
    }
  });
}
