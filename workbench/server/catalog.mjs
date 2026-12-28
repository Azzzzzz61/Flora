import { normalizeBouquetForm } from '../shared/schema.mjs';
import fs from 'node:fs';
import { stripQuantitySuffix } from '../shared/schema.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDefaultStudioDataDir, resolveLegacyStudioDataDir } from './paths.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
export const MINIPROGRAM_DIR = path.join(REPO_ROOT, 'miniprogram');
export const ASSETS_MOCK_DIR = path.join(MINIPROGRAM_DIR, 'assets', 'mock');
export function resolveSpeciesMastersDir(options = {}) {
  const defaultMasters = path.join(resolveDefaultStudioDataDir(options), 'species-masters', 'final');
  if (fs.existsSync(defaultMasters)) return defaultMasters;
  const localDir = path.join(resolveLegacyStudioDataDir(options), 'species-masters', 'final');
  if (localDir !== defaultMasters && fs.existsSync(localDir)) return localDir;
  const gitMarker = path.join(REPO_ROOT, '.git');
  try {
    if (fs.existsSync(gitMarker) && fs.statSync(gitMarker).isFile()) {
      const text = fs.readFileSync(gitMarker, 'utf8');
      const match = /^gitdir:\s*(.+)$/m.exec(text);
      if (match) {
        const gitDir = path.resolve(REPO_ROOT, match[1].trim());
        const commonDirFile = path.join(gitDir, 'commondir');
        let commonGitDir = gitDir;
        if (fs.existsSync(commonDirFile)) {
          commonGitDir = path.resolve(gitDir, fs.readFileSync(commonDirFile, 'utf8').trim());
        }
        if (path.basename(commonGitDir) === '.git') {
          const mainRoot = path.dirname(commonGitDir);
          const sharedMasters = path.join(mainRoot, 'workbench', 'data', 'species-masters', 'final');
          if (fs.existsSync(sharedMasters)) return sharedMasters;
        }
      }
    }
  } catch {
    // 忽略只读探测异常，回退默认路径
  }
  return defaultMasters;
}

export const SPECIES_MASTERS_DIR = resolveSpeciesMastersDir();
export const SPECIES_MOCK_FILE = path.join(MINIPROGRAM_DIR, 'mock', 'species.ts');
export const BOUQUETS_MOCK_FILE = path.join(MINIPROGRAM_DIR, 'mock', 'bouquets.ts');
const PET_SAFETY_DB_FILE = path.join(REPO_ROOT, 'workbench', 'shared', 'pet-safety-db.json');
const STUDIO_SPECIES_CATALOG_FILE = path.join(REPO_ROOT, 'workbench', 'shared', 'studio-species-catalog.json');

function loadStudioCatalogData() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STUDIO_SPECIES_CATALOG_FILE, 'utf8'));
    return {
      subGroupOverrides:
        parsed && typeof parsed.subGroupOverrides === 'object' && parsed.subGroupOverrides
          ? parsed.subGroupOverrides
          : {},
      species: Array.isArray(parsed?.species) ? parsed.species : [],
    };
  } catch {
    return { subGroupOverrides: {}, species: [] };
  }
}

function inferSubGroup(raw, overrides = {}) {
  if (raw && typeof raw.subGroup === 'string' && raw.subGroup.trim()) return raw.subGroup.trim();
  if (raw && typeof overrides[raw.id] === 'string') return overrides[raw.id];
  if (raw?.category === 'foliage') return 'foliage-branch';
  if (typeof raw?.id === 'string' && (raw.id === 'rose' || raw.id.startsWith('rose-'))) return 'rose';
  return 'main';
}

function findMatchingBracket(source, openIndex, openChar, closeChar) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openChar) depth += 1;
    if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 解析 miniprogram/mock/species.ts 中 MOCK_SPECIES 数组（只读，不编译 TS） */
export function parseSpeciesSource(source) {
  const marker = 'export const MOCK_SPECIES';
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) throw new Error('未在 species.ts 找到 MOCK_SPECIES');
  const eqIndex = source.indexOf('=', markerIndex + marker.length);
  const bracketIndex = source.indexOf('[', eqIndex);
  if (eqIndex < 0 || bracketIndex < 0) throw new Error('MOCK_SPECIES 结构无法识别');
  const endIndex = findMatchingBracket(source, bracketIndex, '[', ']');
  if (endIndex < 0) throw new Error('MOCK_SPECIES 数组括号未闭合');
  const literal = source.slice(bracketIndex, endIndex + 1);
  // species.ts 的 MOCK_SPECIES 为纯 JS 对象字面量；仅剥离 TS 类型导入后安全求值。
  const list = Function(`"use strict"; return (${literal});`)();
  if (!Array.isArray(list)) throw new Error('MOCK_SPECIES 解析结果不是数组');
  return list;
}

/** 解析 miniprogram/mock/bouquets.ts 中 MOCK_BOUQUETS 数组（只读，不编译 TS） */
export function parseBouquetSource(source) {
  const marker = 'export const MOCK_BOUQUETS';
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) throw new Error('未在 bouquets.ts 找到 MOCK_BOUQUETS');
  const eqIndex = source.indexOf('=', markerIndex + marker.length);
  const bracketIndex = source.indexOf('[', eqIndex);
  if (eqIndex < 0 || bracketIndex < 0) throw new Error('MOCK_BOUQUETS 结构无法识别');
  const endIndex = findMatchingBracket(source, bracketIndex, '[', ']');
  if (endIndex < 0) throw new Error('MOCK_BOUQUETS 数组括号未闭合');
  const literal = source.slice(bracketIndex, endIndex + 1);
  // 花束条目里的 stems 字段引用了同文件中的常量数组；只读解析时用空数组占位，
  // 工作台配方统一由 recipeSummary + speciesIds 还原为标准 ingredients。
  const stemIdentifiers = new Set();
  for (const match of literal.matchAll(/\bstems\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
    const identifier = match[1];
    if (!['true', 'false', 'null', 'undefined'].includes(identifier)) stemIdentifiers.add(identifier);
  }
  const prelude = Array.from(stemIdentifiers)
    .map((identifier) => `const ${identifier} = [];`)
    .join('\n');
  const list = Function(`"use strict";\n${prelude}\nreturn (${literal});`)();
  if (!Array.isArray(list)) throw new Error('MOCK_BOUQUETS 解析结果不是数组');
  return list;
}

/** 优先解析 <studioDataDir>/species-masters/final/<id>.jpg 的 960px 高清母版路径 */
export function resolveSpeciesMasterPath(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) return '';
  const masterPath = path.join(SPECIES_MASTERS_DIR, `${id}.jpg`);
  try {
    return fs.existsSync(masterPath) && fs.statSync(masterPath).isFile() ? masterPath : '';
  } catch {
    return '';
  }
}

function mapCatalogSpecies(raw, syncScope = 'miniprogram', subGroupOverrides = {}) {
  const imageKey = typeof raw.imageKey === 'string' ? raw.imageKey : '';
  const mockImagePath = imageKey ? path.join(ASSETS_MOCK_DIR, ...imageKey.split('/')) : '';
  const masterImagePath = resolveSpeciesMasterPath(raw.id);
  // 本机存在 960px 高清母版时优先使用；不存在时优雅回退 miniprogram mock 素材。
  const imagePath = masterImagePath || mockImagePath;
  return {
    ...raw,
    subGroup: inferSubGroup(raw, subGroupOverrides),
    syncScope: raw.syncScope || syncScope,
    imagePath,
    imageExists: Boolean(imagePath && fs.existsSync(imagePath)),
    mockImagePath,
    mockImageExists: Boolean(mockImagePath && fs.existsSync(mockImagePath)),
    masterImagePath,
    masterImageExists: Boolean(masterImagePath),
    previewImagePath: imagePath,
  };
}

function loadCatalog() {
  const source = fs.readFileSync(SPECIES_MOCK_FILE, 'utf8');
  const studioData = loadStudioCatalogData();
  const mpSpecies = parseSpeciesSource(source).map((item) =>
    mapCatalogSpecies(item, 'miniprogram', studioData.subGroupOverrides),
  );
  const mpIds = new Set(mpSpecies.map((item) => item.id));
  const studioOnly = studioData.species
    .filter((item) => item && typeof item.id === 'string' && !mpIds.has(item.id))
    .map((item) => mapCatalogSpecies(item, 'studio-master', studioData.subGroupOverrides));
  return [...mpSpecies, ...studioOnly];
}

export const CATALOG_SPECIES = Object.freeze(loadCatalog());
export const MINIPROGRAM_SPECIES = Object.freeze(
  CATALOG_SPECIES.filter((item) => item.syncScope === 'miniprogram'),
);
export const STUDIO_ONLY_SPECIES = Object.freeze(
  CATALOG_SPECIES.filter((item) => item.syncScope === 'studio-master'),
);
export const FLORA_SPECIES = CATALOG_SPECIES;
export const CATALOG_SPECIES_MAP = new Map(CATALOG_SPECIES.map((item) => [item.id, item]));

function loadAliasMap() {
  try {
    const list = JSON.parse(fs.readFileSync(PET_SAFETY_DB_FILE, 'utf8'));
    const map = new Map();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || !CATALOG_SPECIES_MAP.has(item.id)) continue;
      for (const alias of [item.id, ...(item.names || [])]) {
        if (typeof alias === 'string' && alias.trim() && !map.has(alias.trim())) {
          map.set(alias.trim(), item.id);
        }
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

const CATALOG_ALIAS_MAP = loadAliasMap();

/** 反向花材别名表：speciesId -> 可用于在配方文案中做精确子串匹配的中文名/别名 */
const SPECIES_ALIAS_KEYWORDS = (() => {
  const map = new Map();
  const add = (id, keyword) => {
    if (typeof keyword !== 'string') return;
    const value = keyword.trim();
    if (value.length < 2) return;
    if (!map.has(id)) map.set(id, []);
    const list = map.get(id);
    if (!list.includes(value)) list.push(value);
  };
  for (const item of CATALOG_SPECIES) {
    add(item.id, item.name);
    add(item.id, item.id);
    if (typeof item.latin === 'string') {
      add(item.id, item.latin.split('·')[0].trim());
    }
  }
  for (const [alias, id] of CATALOG_ALIAS_MAP.entries()) add(id, alias);
  const extraKeywords = {
    rose: ['月季'],
    camellia: ['茶花'],
    olive: ['橄榄'],
    orchid: ['兰花'],
  };
  for (const [id, list] of Object.entries(extraKeywords)) {
    for (const keyword of list) add(id, keyword);
  }
  return map;
})();

function matchSpeciesInText(text, candidateIds, aliasMap) {
  let best = null;
  const lowerText = String(text || '').toLowerCase();
  for (const id of candidateIds) {
    const aliases = aliasMap.get(id) || [];
    for (const alias of aliases) {
      if (!alias) continue;
      const idx = lowerText.indexOf(alias.toLowerCase());
      if (idx < 0) continue;
      const score = alias.length * 100 - idx;
      if (
        !best ||
        score > best.score ||
        (score === best.score && candidateIds.indexOf(id) < candidateIds.indexOf(best.id))
      ) {
        best = { id, score, alias };
      }
    }
  }
  return best;
}

/**
 * 将 mock 花束的 recipeSummary（main/secondary/foliage/wrapping）与 speciesIds
 * 还原为工作台标准 ingredients：仅把可精确关联到 Flora 花鉴词表的植物结构化为花材，
 * 其余未入库的配材描述保留在原始 recipeSummary 文本中，避免伪造 speciesId 影响毒理门禁。
 */
export function buildBouquetIngredients(rawBouquet = {}) {
  const recipeSummary =
    rawBouquet.recipeSummary && typeof rawBouquet.recipeSummary === 'object' ? rawBouquet.recipeSummary : {};
  const speciesIds = Array.isArray(rawBouquet.speciesIds)
    ? Array.from(
        new Set(
          rawBouquet.speciesIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()),
        ),
      )
    : [];
  const assignments = new Map();
  let hasMain = false;

  for (const role of ['main', 'secondary', 'foliage']) {
    const line = typeof recipeSummary[role] === 'string' ? recipeSummary[role] : '';
    if (!line.trim()) continue;
    const tokens = line
      .split(/\s+[·/]\s+/)
      .flatMap((token) => token.split(/[、与]/))
      .map((token) => token.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const candidates = speciesIds.filter((id) => !assignments.has(id));
      if (candidates.length === 0) break;
      const matched = matchSpeciesInText(token, candidates, SPECIES_ALIAS_KEYWORDS);
      if (!matched) continue;
      const name = stripQuantitySuffix(token);
      const catalogSpecies = getCatalogSpeciesById(matched.id);
      assignments.set(matched.id, {
        role,
        name: name || catalogSpecies?.name || matched.id,
        latin: catalogSpecies?.latin || '',
      });
      if (role === 'main') hasMain = true;
    }
  }

  for (const id of speciesIds) {
    if (assignments.has(id)) continue;
    const catalogSpecies = getCatalogSpeciesById(id);
    const role =
      catalogSpecies?.category === 'foliage' ? 'foliage' : hasMain ? 'secondary' : 'main';
    assignments.set(id, {
      role,
      name: catalogSpecies?.name || id,
      latin: catalogSpecies?.latin || '',
    });
    if (role === 'main') hasMain = true;
  }

  const ingredients = speciesIds.map((id) => {
    const info = assignments.get(id);
    return {
      role: info.role,
      speciesId: id,
      name: info.name,
      latin: info.latin,
      isNewSpecies: false,
      imagePath: '',
    };
  });
  return ingredients;
}

function catalogFileUrl(key) {
  if (typeof key !== 'string' || !key.trim()) return '';
  const segments = key.trim().split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return `/catalog-files/${segments}`;
}

// 仅用于工作台内置基准任务，保留小程序样例精简前的原始必填值。
const BASELINE_GREETINGS = new Map([
  ['marigold-sculpture', '把一团跃动如阳光的暖橘花云，摆在最显眼的窗边。'],
  ['tulip-moss-box', '愿你像这盒春日小花园，天天明媚舒展又轻盈。'],
  ['red-rose-wing-bucket', '愿你永远被坚定守候，像拥有一对洁白羽翼般自在耀眼。'],
  ['pink-gerbera-leaf', '用一裙清新的绿叶与温柔烟粉，把自然气息捧在掌心。'],
  ['white-orchid-vase', '把这一瓶会呼吸的纯净白兰，摆在每天抬头就能看见的地方。'],
  ['pink-rose-basket', '把满满一篮温柔细致的偏爱送给你，愿每天都有花开好心情。'],
  ['champagne-orchid-bouquet', '把这份像焦糖布丁般软糯温柔的心意，双手稳稳送到你面前。'],
  ['red-rose-acrylic-box', '愿你如盒中盛开的红与白，热烈又纯净，从容耀眼。'],
  ['noble-fir-bucket', '愿这个冬天既有清冽松香，也有像奶白绒结一样柔软的陪伴。'],
  ['calla-green-cascade', '把轻盈灵动的一抹清透绿意，留作最难忘的纯净时刻。'],
  ['lavender-iris-mini', '愿这一抹清透的紫蓝花意，替你吹散所有小乌云。'],
  ['burgundy-anthurium-table', '愿这一抹热烈而克制的酒红，为你点亮生活高光。'],
  ['ice-blue-rose-bouquet', '愿你心情如冰蓝晴空般清透，自在吹着属于自己的海风。'],
  ['bunny-sweetpea-box', '把这份软绵绵的温暖送到你门口，愿今天有无数个小确幸。'],
  ['calla-arc-bouquet', '顺着自然的弧度生长，愿你始终从容自在。'],
  ['pink-yellow-tulip-mini', '愿你收下这捧小巧的春意，连心情也一起轻盈起来。'],
  ['black-cone-red-rose', '小小一杯红玫瑰的心动，刚刚好填满今天的欢喜。'],
  ['manta-oat-bouquet', '愿这抹沉静温柔的烟熏紫，为你的日子添一分雅致。'],
  ['pink-orchid-pot', '愿美好与福气常伴左右，日子如兰花般优雅从容。'],
  ['white-rose-ribbon-box', '愿这盒澄澈如初的黑白玫瑰，替我诉说不喧哗却坚定的心意。'],
  ['blue-delphinium-basket', '把一整片澄澈的晴空装进花篮，愿你天天自在晴朗。'],
  ['pink-dandelion-preserved', '把一团轻飘飘的奶粉色风雾，留驻在不变的时光里。'],
  ['black-manta-bouquet', '愿你不必迎合所有目光，始终拥有独属于自己的高级与浪漫。'],
  ['pink-peony-basket', '愿这篮层层叠叠的粉色芍药，把温柔和丰盈都留在你身边。'],
]);

function mapCatalogBouquet(raw) {
  const coverImageKey = typeof raw.coverImageKey === 'string' ? raw.coverImageKey : '';
  const coverPath = resolveMockAsset(coverImageKey);
  const recipeSummary =
    raw.recipeSummary && typeof raw.recipeSummary === 'object'
      ? {
          main: String(raw.recipeSummary.main || ''),
          secondary: String(raw.recipeSummary.secondary || ''),
          foliage: String(raw.recipeSummary.foliage || ''),
        }
      : { main: '', secondary: '', foliage: '' };
  const normalized = {
    id: typeof raw.id === 'string' ? raw.id : '',
    shortName: typeof raw.shortName === 'string' ? raw.shortName : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    stemsSummary: typeof raw.stemsSummary === 'string' ? raw.stemsSummary : '',
    coverImageKey,
    form: normalizeBouquetForm(raw.form || 'bouquet', raw.wrappingStyle),
    speciesIds: Array.isArray(raw.speciesIds)
      ? Array.from(new Set(raw.speciesIds.filter((id) => typeof id === 'string' && id.trim())))
      : [],
    subFilters: Array.isArray(raw.subFilters) ? raw.subFilters.filter((tag) => typeof tag === 'string') : [],
    orb: Array.isArray(raw.orb) ? raw.orb.map((color) => String(color).toUpperCase()) : [],
    toneLabel: typeof raw.toneLabel === 'string' ? raw.toneLabel : '',
    badgeText: typeof raw.badgeText === 'string' ? raw.badgeText : '',
    badgeTone: typeof raw.badgeTone === 'string' ? raw.badgeTone : 'blush',
    sizeSpec: typeof raw.sizeSpec === 'string' ? raw.sizeSpec : '',
    vaseLife: typeof raw.vaseLife === 'string' ? raw.vaseLife : '',
    dailyLight: raw.dailyLight === true,
    petSafe: raw.petSafe === true,
    recipeSummary,
    defaultGreeting: typeof raw.defaultGreeting === 'string' ? raw.defaultGreeting : BASELINE_GREETINGS.get(raw.id) ?? '',
    aiReason: typeof raw.aiReason === 'string' ? raw.aiReason : '',
    coverPath: coverPath || '',
    coverExists: Boolean(coverPath && fs.existsSync(coverPath) && fs.statSync(coverPath).isFile()),
    coverUrl: catalogFileUrl(coverImageKey),
  };
  normalized.ingredients = buildBouquetIngredients(normalized);
  return normalized;
}

let floraBouquetCache = null;

/** 只读解析 miniprogram/mock/bouquets.ts 现有 14 款 Flora 基准花束 */
export function loadFloraBouquetCatalog() {
  if (floraBouquetCache) return floraBouquetCache;
  const source = fs.readFileSync(BOUQUETS_MOCK_FILE, 'utf8');
  floraBouquetCache = Object.freeze(parseBouquetSource(source).map(mapCatalogBouquet));
  return floraBouquetCache;
}

export function getFloraBouquetCatalog() {
  return loadFloraBouquetCatalog();
}

export function getFloraBouquetById(id) {
  if (typeof id !== 'string' || !id) return null;
  return loadFloraBouquetCatalog().find((item) => item.id === id) || null;
}

export function getCatalogSpecies() {
  return CATALOG_SPECIES;
}

export const getFloraSpecies = getCatalogSpecies;
export const getSpeciesCatalog = getCatalogSpecies;

export function getCatalogSpeciesMap() {
  return CATALOG_SPECIES_MAP;
}

export function getCatalogSpeciesById(id) {
  return CATALOG_SPECIES_MAP.get(id) || null;
}

/** 通过 id、中文名别名或拉丁学名查找 Flora 现有花鉴词条 */
export function findCatalogSpecies(identifier) {
  if (!identifier) return null;
  const key = String(identifier).trim();
  const byId = CATALOG_SPECIES_MAP.get(key);
  if (byId) return byId;
  const aliasId = CATALOG_ALIAS_MAP.get(key);
  if (aliasId) return CATALOG_SPECIES_MAP.get(aliasId) || null;
  const lower = key.toLowerCase();
  const matched =
    CATALOG_SPECIES.find(
      (item) =>
        (Array.isArray(item.names) && item.names.includes(key)) ||
        item.name === key ||
        String(item.latin || '').toLowerCase().includes(lower),
    ) || null;
  if (matched) return matched;
  for (const [alias, id] of CATALOG_ALIAS_MAP.entries()) {
    if (alias.toLowerCase() === lower) return CATALOG_SPECIES_MAP.get(id) || null;
  }
  return null;
}

/** 将相对媒体键安全解析为 miniprogram/assets/mock 下的绝对路径 */
export function resolveMockAsset(relativeKey) {
  if (typeof relativeKey !== 'string' || !relativeKey.trim()) return null;
  const key = relativeKey.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(key) || key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
    return null;
  }
  const segments = key.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  const resolved = path.resolve(ASSETS_MOCK_DIR, ...segments);
  const rootWithSep = ASSETS_MOCK_DIR.endsWith(path.sep) ? ASSETS_MOCK_DIR : ASSETS_MOCK_DIR + path.sep;
  if (!resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

/** 供 /api/status 展示的轻量词表（不含绝对路径） */
export function getCatalogSummary() {
  return CATALOG_SPECIES.map((item) => ({
    id: item.id,
    name: item.name,
    latin: item.latin,
    imageKey: item.imageKey,
    petSafe: item.petSafe,
    season: item.season,
    category: item.category,
    subGroup: item.subGroup || (item.category === 'foliage' ? 'foliage-branch' : 'main'),
    syncScope: item.syncScope || 'miniprogram',
  }));
}

export const loadCatalogSpecies = loadCatalog;
export { loadCatalog };
export const FLORA_CATALOG = CATALOG_SPECIES;
export const loadFloraSpeciesCatalog = loadCatalog;
