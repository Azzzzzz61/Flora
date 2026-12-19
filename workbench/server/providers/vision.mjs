import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BOUQUET_BADGE_TONES,
  BOUQUET_FORMS,
  BOUQUET_SUB_FILTER_VALUES,
  HEX_COLOR_REGEX,
  SPECIES_MOOD_TAGS,
  SPECIES_CATEGORIES,
  deriveRecipeSummary,
  deriveSpeciesIds,
  isHexOrb,
  normalizeIngredient,
} from '../../shared/schema.mjs';
import { CATALOG_SPECIES, findCatalogSpecies } from '../catalog.mjs';
import { findPetRecord, reconcilePetRecord } from '../auto-qa.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_TOOLS = path.resolve(THIS_DIR, '..', 'media-tools.py');
const PET_DB_PATH = path.resolve(THIS_DIR, '..', '..', 'shared', 'pet-safety-db.json');

export const PET_SAFETY_DB = JSON.parse(fs.readFileSync(PET_DB_PATH, 'utf8'));

export const DELPHINIUM_DRAFT = Object.freeze({
  id: 'delphinium',
  category: 'cut-flower',
  longLasting: false,
  peakMonths: [4, 5, 6, 7],
  buyingTips: ['选花穗下部已饱满显色、上部仍有青绿花苞的枝条，避开一碰就落瓣的花穗。'],
  rescueTips: ['剪去发蔫的顶梢，底部斜剪后深水醒花 2 小时，移到阴凉通风处。'],
  vaseStyling: '高挑透明玻璃瓶单插两三枝，让蓝紫花穗自然向上抽高，留出呼吸感。',
  name: '飞燕草',
  latin: 'Delphinium elatum · 高花翠雀切花',
  vibe: '清冷蓝紫',
  imageKey: '',
  orb: ['#7EA6E8', '#D9E7FA', '#7D9F80'],
  season: '春夏应季 4–7 月',
  vaseLife: '瓶插 5–7 天',
  careDifficulty: '需多留意',
  scent: '极淡青草香',
  petSafe: false,
  petLabel: '对猫狗有毒，请高处摆放',
  tags: ['romantic', 'minimal'],
  meaning: '蓝紫花穗像轻盈掠过窗边的燕群，给花束带来清透的纵向线条与自由气息。',
  meaningShort: '自由轻盈',
  story: '飞燕草沿着细长花穗次第盛放，像一群掠过晴空的蓝紫色小燕。它不喧哗，却用清透的线条把夏天的风悄悄带进房间。',
  zodiac: '双鱼座 · 双子座',
  birthMonth: '五月诞生花',
  giftFor: ['闺蜜小礼', '清冷心意', '毕业祝福'],
  careSteps: [
    '花穗上的小花由下往上依次开放，运输中掉几片外瓣属于正常现象。',
    '拆束后去掉水位以下叶片，底部 45° 斜剪 2cm，深水醒花 2–3 小时。',
    '保持中低水位并每日换清水，避开空调出风与强光直晒，能延长花穗观赏期。',
  ],
  alternatives: [
    { name: '蓝星花', hex: '#8AB8E8' },
    { name: '浅蓝洋桔梗', hex: '#C7D8F0' },
  ],
  relatedBouquetIds: [],
});

/** Demo 模式新花示例：使用 Flora 24 种基准库之外的真实常见切花小苍兰，避免把已入库基准花材误当新花。 */
export const FREESIA_DRAFT = Object.freeze({
  id: 'freesia',
  category: 'cut-flower',
  longLasting: false,
  peakMonths: [1, 2, 3, 4, 5, 11, 12],
  buyingTips: ['选花穗下部花朵初开、上部花苞饱满的枝条，避开一碰就掉花的软茎。'],
  rescueTips: ['剪去发软茎端，用纸轻拢花穗，直立放入浅水阴凉处恢复。'],
  vaseStyling: '细口透明瓶插三五枝，让花穗微微向一侧弯出弧度，留出清甜空间。',
  name: '小苍兰',
  latin: 'Freesia refracta · 香雪兰',
  vibe: '清甜淡彩',
  imageKey: '',
  orb: ['#F5D98A', '#F7EFD2', '#7FA883'],
  season: '冬春应季 12–5 月',
  vaseLife: '瓶插 5–7 天',
  careDifficulty: '日常照料',
  scent: '清甜果香',
  petSafe: true,
  petLabel: '对猫狗友好',
  tags: ['romantic', 'minimal'],
  meaning: '细长花穗串起奶黄与浅粉的小铃，带着清甜果香，为花束添一笔轻盈的春日呼吸感。',
  meaningShort: '清甜初春',
  story: '小苍兰把奶黄与浅粉的小花串在细长花穗上，闻起来像刚切开的清甜水果。它不夺目，却让整个房间都亮起柔和的春意。',
  zodiac: '水瓶座 · 双鱼座',
  birthMonth: '三月诞生花',
  giftFor: ['日常悦己', '生日惊喜', '朋友祝福'],
  careSteps: [
    '花穗上小花由下往上开放，运输中掉少量外瓣属于正常现象。',
    '拆束后去掉水位以下叶片，底部斜剪 2cm，插入中低水位清水中。',
    '每两天换水并重新剪口，避开热风与成熟水果旁，清香更持久。',
  ],
  alternatives: [
    { name: '浅黄郁金香', hex: '#F4CD5C' },
    { name: '奶油洋桔梗', hex: '#F5F2EA' },
  ],
  relatedBouquetIds: [],
});

function petRecordFor(id, name, latin) {
  return findPetRecord(id, name, latin, PET_SAFETY_DB);
}

function slugifyId(value) {
  const slug = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length >= 2 ? slug.slice(0, 60) : `species-${Math.abs(hashString(String(value || '')).slice(0, 6))}`;
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(hash >>> 0);
}

function textLength(value) {
  return Array.from(String(value || '')).length;
}

function clampText(value, maxLength) {
  const chars = Array.from(String(value || '').trim());
  return chars.length > maxLength ? chars.slice(0, maxLength).join('') : chars.join('');
}

export function normalizeUserPrompt(value, maxLength = 1200) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\0/g, '').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > maxLength ? chars.slice(0, maxLength).join('') : chars.join('');
}

function rgbToHex(r, g, b) {
  const to = (v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${to(r)}${to(g)}${to(b)}`;
}

function hexToRgb(hex) {
  if (!HEX_COLOR_REGEX.test(String(hex || ''))) return [185, 179, 153];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function mixHex(hex, target = [255, 255, 255], t = 0.5) {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * (1 - t) + target[0] * t, g * (1 - t) + target[1] * t, b * (1 - t) + target[2] * t);
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function paletteFromColor(dominantHex) {
  const safeHex = HEX_COLOR_REGEX.test(dominantHex) ? dominantHex.toUpperCase() : '#E7B8A8';
  const [r, g, b] = hexToRgb(safeHex);
  const hsv = rgbToHsv(r, g, b);
  let toneLabel = '奶油香槟';
  let greeting = '愿你像这束花一样，在自己的节奏里自在舒展，被温柔和好天气偏爱。';
  let shortName = '奶油雪柳花束';
  let badgeText = '应季灵感';
  if (hsv.s < 0.12) {
    toneLabel = '奶白奶油';
    badgeText = '法式奶白';
  } else if (hsv.h >= 290 || hsv.h < 22) {
    if (hsv.h >= 290 || hsv.h < 8) {
      toneLabel = '柔粉奶白';
      shortName = '荔枝玫瑰雪柳';
      greeting = '愿你像这束花一样，在自己的节奏里自在舒展，被温柔和好天气偏爱。';
    } else {
      toneLabel = '蜜桃奶霜';
      shortName = '蜜桃雪柳花束';
    }
    badgeText = '温柔主推';
  } else if (hsv.h < 48) {
    toneLabel = '奶油香槟';
    shortName = '奶油雪柳花束';
    badgeText = '法式松弛';
  } else if (hsv.h < 75) {
    toneLabel = '蜜桃奶霜';
    shortName = '蜜桃雪柳花束';
    badgeText = '明亮治愈';
  } else if (hsv.h < 165) {
    toneLabel = '青柠奶绿';
    shortName = '青柠雪柳花束';
    badgeText = '自然呼吸';
  } else if (hsv.h < 255) {
    toneLabel = '雾蓝清透';
    shortName = '飞燕草雪柳';
    badgeText = '清冷蓝调';
    greeting = '愿这抹清透的蓝，替我把一句轻轻的祝福送到你手边，日子松弛又有光。';
  } else {
    toneLabel = '藕紫浪漫';
    shortName = '飞燕草雪柳';
    badgeText = '法式浪漫';
    greeting = '愿这束带一点蓝紫的花，陪你度过柔软又有光的一周，所有心意都被好好接住。';
  }
  const primary = rgbToHex(r, g, b);
  const light = mixHex(primary, [255, 255, 255], 0.68);
  const leaf = '#7FA883';
  return {
    orb: [primary, light, leaf],
    toneLabel,
    shortName,
    badgeText,
    greeting,
  };
}

function dominantColorFromImages(imagePaths) {
  const existing = (imagePaths || []).filter((p) => p && fs.existsSync(p));
  if (existing.length === 0) return { dominant: '#B9B399', colors: [] };
  const args = [MEDIA_TOOLS, 'dominant-color'];
  for (const p of existing.slice(0, 5)) args.push('--input', p);
  const proc = spawnSync('python3', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (proc.status !== 0) return { dominant: '#B9B399', colors: [] };
  try {
    const parsed = JSON.parse(proc.stdout);
    return { dominant: parsed.dominant || '#B9B399', colors: parsed.colors || [] };
  } catch {
    return { dominant: '#B9B399', colors: [] };
  }
}

export function buildDemoDraft(imagePaths = []) {
  const colorInfo = dominantColorFromImages(imagePaths);
  const palette = paletteFromColor(colorInfo.dominant);
  const ingredients = [
    normalizeIngredient({
      role: 'main',
      speciesId: 'rose',
      name: '荔枝玫瑰',
      latin: "Rosa 'Pink O'Hara' · 粉荔枝花园月季",
      quantity: '5 枝',
      count: 5,
      isNewSpecies: false,
    }),
    normalizeIngredient({
      role: 'secondary',
      speciesId: 'spiraea',
      name: '雪柳',
      latin: 'Spiraea thunbergii',
      quantity: '4 枝',
      count: 4,
      isNewSpecies: false,
    }),
    normalizeIngredient({
      role: 'foliage',
      speciesId: 'eucalyptus',
      name: '银叶尤加利',
      latin: 'Eucalyptus cinerea',
      quantity: '3 枝',
      count: 3,
      isNewSpecies: false,
    }),
    normalizeIngredient({
      role: 'secondary',
      speciesId: 'freesia',
      name: '小苍兰',
      latin: 'Freesia refracta · 香雪兰',
      quantity: '2 枝',
      count: 2,
      isNewSpecies: true,
    }),
    normalizeIngredient({
      role: 'wrapping',
      speciesId: null,
      name: '雾面奶白韩素纸与香槟丝带',
      latin: 'Matte Korean Floral Paper & Satin Ribbon',
      quantity: '双层抓褶',
      count: 1,
      isNewSpecies: false,
    }),
  ];
  const newSpecies = [
    {
      ...FREESIA_DRAFT,
      orb: [...FREESIA_DRAFT.orb],
      imageKey: '',
      reviewStatus: 'confirmed',
      needsReview: false,
    },
  ];
  const recipeSummary = deriveRecipeSummary(ingredients);
  const draft = {
    shortName: clampText(palette.shortName, 10),
    name: `${clampText(palette.shortName, 10)} · 法式手捧`,
    form: 'bouquet',
    subFilters: ['gentle', 'gift'],
    orb: palette.orb,
    toneLabel: palette.toneLabel,
    badgeText: palette.badgeText,
    badgeTone: 'blush',
    sizeSpec: '中号 · 约 30×38cm',
    vaseLife: '瓶插花期 5–7 天',
    dailyLight: false,
    petSafe: false,
    defaultGreeting: palette.greeting,
    aiReason: '柔粉主花搭配轻盈雪柳与银叶尤加利，小苍兰点出清甜香气，整体是松弛的法式手捧气质。',
    ingredients,
    newSpecies,
    speciesIds: deriveSpeciesIds(ingredients),
    recipeSummary,
    source: {
      provider: 'demo',
      dominantColor: colorInfo.dominant,
      colorCandidates: colorInfo.colors.slice(0, 5),
    },
  };
  return { draft, newSpecies, dominantColor: colorInfo.dominant, colors: colorInfo.colors };
}

function fillNewSpeciesDefaults(raw = {}, ingredient = {}, paletteFallback = ['#E7B8A8', '#F6E6E0', '#7FA883']) {
  const id = /^[a-z0-9][a-z0-9-]{1,63}$/.test(String(raw.id || ''))
    ? String(raw.id)
    : slugifyId(raw.id || ingredient.speciesId || ingredient.name || ingredient.latin);
  const name = String(raw.name || ingredient.name || id).trim();
  const latin = String(raw.latin || ingredient.latin || name).trim();
  const record = petRecordFor(id, name, latin) || petRecordFor('', name, latin);
  const orb = isHexOrb(raw.orb) ? raw.orb.map((c) => c.toUpperCase()) : paletteFallback;
  const petSafe = record ? Boolean(record.petSafe) : typeof raw.petSafe === 'boolean' ? raw.petSafe : false;
  const petLabel =
    record?.petLabel ||
    (typeof raw.petLabel === 'string' && raw.petLabel.trim()) ||
    (petSafe ? '对猫狗友好' : '养宠建议高处摆放');
  const meaningShortRaw = typeof raw.meaningShort === 'string' ? raw.meaningShort.trim() : '';
  let meaningShort = meaningShortRaw;
  if (textLength(meaningShort) < 4) meaningShort = '清雅温柔';
  if (textLength(meaningShort) > 6) meaningShort = Array.from(meaningShort).slice(0, 6).join('');
  const storyRaw = typeof raw.story === 'string' ? raw.story.trim() : '';
  const story =
    textLength(storyRaw) >= 20
      ? textLength(storyRaw) <= 120
        ? storyRaw
        : Array.from(storyRaw).slice(0, 120).join('')
      : `${name}以自然舒展的姿态参与花束层次，清雅耐看，也把季节里温柔的光悄悄留在日常里。`;
  const tagsRaw = Array.isArray(raw.tags)
    ? raw.tags.filter((tag) => SPECIES_MOOD_TAGS.includes(tag))
    : [];
  const tags = tagsRaw.length > 0 ? tagsRaw : ['romantic'];
  const categories = SPECIES_CATEGORIES;
  const category = categories.includes(raw.category) ? raw.category : 'cut-flower';
  const peakMonths = Array.isArray(raw.peakMonths)
    ? raw.peakMonths.map(Number).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12)
    : [];
  const careSteps = Array.isArray(raw.careSteps)
    ? raw.careSteps.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
    : [];
  while (careSteps.length < 3) {
    careSteps.push(
      ['拆束后去掉水位线以下叶片，底部斜剪入清水。', '每 2 天换水并剪去 1cm 茎端，保持水质清亮。', '置于明亮散射光与通风处，避开空调直吹。'][careSteps.length] ||
        '置于明亮通风处，避开空调直吹与阳光暴晒。',
    );
  }
  const giftFor = Array.isArray(raw.giftFor)
    ? raw.giftFor.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4).map((item) => item.trim())
    : [];
  if (giftFor.length === 0) giftFor.push('日常悦己', '朋友小礼');
  const tips = (value, fallback) =>
    Array.isArray(value) && value.some((item) => typeof item === 'string' && item.trim())
      ? value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
      : [fallback];
  const alternatives = Array.isArray(raw.alternatives)
    ? raw.alternatives.filter((alt) => alt && typeof alt.name === 'string' && HEX_COLOR_REGEX.test(String(alt.hex || '')))
    : [];
  if (alternatives.length === 0) {
    alternatives.push({ name: '同色系花材', hex: orb[1] || '#F6E6E0' });
  }
  const species = {
    id,
    category,
    longLasting: typeof raw.longLasting === 'boolean' ? raw.longLasting : false,
    peakMonths: peakMonths.length > 0 ? peakMonths : [4, 5, 6],
    buyingTips: tips(raw.buyingTips, '选花头挺立、显色自然、无黏滑茎端的枝条。'),
    rescueTips: tips(raw.rescueTips, '剪去发蔫部分，更新底部切口，换清水放在阴凉处恢复。'),
    vaseStyling:
      (typeof raw.vaseStyling === 'string' && raw.vaseStyling.trim()) ||
      '选线条干净的花瓶，留出主花与叶材之间的呼吸空间。',
    name,
    latin,
    vibe: (typeof raw.vibe === 'string' && raw.vibe.trim()) || '清雅自然',
    imageKey: typeof raw.imageKey === 'string' && raw.imageKey.trim() ? raw.imageKey.trim() : '',
    orb,
    season: (typeof raw.season === 'string' && raw.season.trim()) || '当季供应',
    vaseLife: (typeof raw.vaseLife === 'string' && raw.vaseLife.trim()) || '瓶插 5–7 天',
    careDifficulty: (typeof raw.careDifficulty === 'string' && raw.careDifficulty.trim()) || '日常照料',
    scent: (typeof raw.scent === 'string' && raw.scent.trim()) || '淡雅植物清香',
    petSafe,
    petLabel,
    tags,
    meaning:
      (typeof raw.meaning === 'string' && raw.meaning.trim()) ||
      `${name}以自然线条与清雅色彩，为花束补上松弛的一笔。`,
    meaningShort,
    story,
    zodiac: (typeof raw.zodiac === 'string' && raw.zodiac.trim()) || '双子座 · 天秤座',
    birthMonth: (typeof raw.birthMonth === 'string' && raw.birthMonth.trim()) || '当季代表花',
    giftFor,
    careSteps: careSteps.slice(0, 5),
    alternatives,
    relatedBouquetIds: Array.isArray(raw.relatedBouquetIds)
      ? raw.relatedBouquetIds.filter((item) => typeof item === 'string' && item.trim())
      : [],
    reviewStatus: raw.reviewStatus === 'pending' ? 'pending' : 'confirmed',
    needsReview: raw.reviewStatus === 'pending' || raw.needsReview === true,
  };
  if (!record && typeof raw.petSafe === 'boolean') species.petSafe = raw.petSafe;
  return species;
}

function normalizeLiveDraft(parsed, catalog = CATALOG_SPECIES) {
  const rawRoot = parsed && typeof parsed === 'object' ? parsed : {};
  const rawDraft =
    rawRoot.draft && typeof rawRoot.draft === 'object'
      ? rawRoot.draft
      : rawRoot.bouquet && typeof rawRoot.bouquet === 'object'
        ? rawRoot.bouquet
        : rawRoot;
  const rawIngredients = Array.isArray(rawDraft.ingredients)
    ? rawDraft.ingredients
    : Array.isArray(rawRoot.ingredients)
      ? rawRoot.ingredients
      : [];
  const rawNewSpecies = [
    ...(Array.isArray(rawDraft.newSpecies) ? rawDraft.newSpecies : []),
    ...(Array.isArray(rawDraft.new_species) ? rawDraft.new_species : []),
    ...(Array.isArray(rawRoot.newSpecies) ? rawRoot.newSpecies : []),
  ];

  const newSpeciesList = [];
  const newSpeciesById = new Map();
  const registerNewSpecies = (raw, ingredient) => {
    const filled = fillNewSpeciesDefaults(raw || {}, ingredient || {});
    if (!newSpeciesById.has(filled.id)) {
      newSpeciesById.set(filled.id, filled);
      newSpeciesList.push(filled);
    }
  };
  for (const rawSpecies of rawNewSpecies) {
    registerNewSpecies(rawSpecies, {});
  }

  const ingredients = [];
  for (const rawIngredient of rawIngredients) {
    if (!rawIngredient || typeof rawIngredient !== 'object') continue;
    const role = ['main', 'secondary', 'foliage', 'wrapping'].includes(rawIngredient.role)
      ? rawIngredient.role
      : 'secondary';
    const rawId = rawIngredient.speciesId || rawIngredient.species_id || rawIngredient.id || '';
    let catalogMatch =
      (rawId && catalog.find((item) => item.id === rawId)) ||
      (rawIngredient.name && catalog.find((item) => item.name === rawIngredient.name)) ||
      (rawIngredient.name && findCatalogSpecies(rawIngredient.name)) ||
      (rawIngredient.latin && findCatalogSpecies(String(rawIngredient.latin).split('·')[0].trim())) ||
      null;
    if (!catalogMatch && rawId) {
      const byLatin = catalog.find((item) =>
        String(item.latin || '').toLowerCase().includes(String(rawId).toLowerCase()),
      );
      if (byLatin) catalogMatch = byLatin;
    }
    if (role === 'wrapping') {
      ingredients.push(
        normalizeIngredient({
          ...rawIngredient,
          role,
          speciesId: rawIngredient.speciesId || null,
          isNewSpecies: false,
          imagePath: rawIngredient.imagePath || '',
        }),
      );
      continue;
    }
    if (catalogMatch) {
      ingredients.push(
        normalizeIngredient({
          ...rawIngredient,
          role,
          speciesId: catalogMatch.id,
          name: rawIngredient.name || catalogMatch.name,
          latin: rawIngredient.latin || catalogMatch.latin,
          isNewSpecies: false,
          imagePath: rawIngredient.imagePath || '',
        }),
      );
      continue;
    }
    const newId = /^[a-z0-9][a-z0-9-]{1,63}$/.test(String(rawId))
      ? String(rawId)
      : slugifyId(rawId || rawIngredient.name || rawIngredient.latin);
    const explicitDraft =
      rawIngredient.newSpecies ||
      rawIngredient.speciesDraft ||
      rawIngredient.species ||
      newSpeciesById.get(newId) ||
      rawNewSpecies.find(
        (item) =>
          item &&
          (item.id === newId ||
            item.name === rawIngredient.name ||
            (item.latin && rawIngredient.latin && item.latin === rawIngredient.latin)),
      );
    if (explicitDraft && !newSpeciesById.has(newId)) {
      registerNewSpecies({ ...explicitDraft, id: newId }, rawIngredient);
    }
    if (!newSpeciesById.has(newId)) {
      registerNewSpecies({ id: newId, name: rawIngredient.name, latin: rawIngredient.latin }, rawIngredient);
    }
    const speciesDraft = newSpeciesById.get(newId);
    ingredients.push(
      normalizeIngredient({
        ...rawIngredient,
        role,
        speciesId: newId,
        name: rawIngredient.name || speciesDraft.name,
        latin: rawIngredient.latin || speciesDraft.latin,
        isNewSpecies: true,
        imagePath: rawIngredient.imagePath || '',
      }),
    );
  }

  if (ingredients.length === 0) {
    // 模型返回结构异常时，用 demo 骨架兜底，避免流水线崩溃
    return buildDemoDraft();
  }

  const fallbackPalette = ['#E7B8A8', '#F6E6E0', '#7FA883'];
  const orb = isHexOrb(rawDraft.orb) ? rawDraft.orb.map((c) => c.toUpperCase()) : fallbackPalette;
  const fallback = paletteFromColor(orb[0]);
  const rawShortName = String(rawDraft.shortName || rawDraft.short_name || rawDraft.name || '').split(/[·\-—]/)[0].trim();
  const shortName = clampText(rawShortName || fallback.shortName, 10);
  const rawForm = rawDraft.form;
  const form = BOUQUET_FORMS.includes(rawForm) ? rawForm : 'bouquet';
  const rawSub = Array.isArray(rawDraft.subFilters)
    ? rawDraft.subFilters
    : Array.isArray(rawDraft.sub_filters)
      ? rawDraft.sub_filters
      : [];
  const subFilters = rawSub.filter((tag) => BOUQUET_SUB_FILTER_VALUES.includes(tag));
  const badgeTone = BOUQUET_BADGE_TONES.includes(rawDraft.badgeTone) ? rawDraft.badgeTone : 'blush';
  const dailyLight = rawDraft.dailyLight === true || rawDraft.daily_light === true;
  const petSafe = typeof rawDraft.petSafe === 'boolean' ? rawDraft.petSafe : false;
  const recipeSummaryRaw = rawDraft.recipeSummary && typeof rawDraft.recipeSummary === 'object' ? rawDraft.recipeSummary : {};
  const derivedRecipe = deriveRecipeSummary(ingredients);
  const recipeSummary = {
    main: typeof recipeSummaryRaw.main === 'string' && recipeSummaryRaw.main.trim() ? recipeSummaryRaw.main : derivedRecipe.main,
    secondary:
      typeof recipeSummaryRaw.secondary === 'string' && recipeSummaryRaw.secondary.trim()
        ? recipeSummaryRaw.secondary
        : derivedRecipe.secondary,
    foliage:
      typeof recipeSummaryRaw.foliage === 'string' && recipeSummaryRaw.foliage.trim()
        ? recipeSummaryRaw.foliage
        : derivedRecipe.foliage,
    wrapping:
      typeof recipeSummaryRaw.wrapping === 'string' && recipeSummaryRaw.wrapping.trim()
        ? recipeSummaryRaw.wrapping
        : derivedRecipe.wrapping,
  };
  const draft = {
    shortName,
    name: String(rawDraft.name || `${shortName} · 法式手捧`).trim(),
    form,
    subFilters: subFilters.length > 0 ? Array.from(new Set(subFilters)) : ['gentle'],
    orb,
    toneLabel: String(rawDraft.toneLabel || fallback.toneLabel).trim(),
    badgeText: String(rawDraft.badgeText || 'AI 灵感').trim(),
    badgeTone,
    sizeSpec: String(rawDraft.sizeSpec || '中号 · 约 30×38cm').trim(),
    vaseLife: String(rawDraft.vaseLife || '瓶插花期 5–7 天').trim(),
    dailyLight,
    petSafe,
    defaultGreeting: String(rawDraft.defaultGreeting || fallback.greeting).trim(),
    aiReason: String(rawDraft.aiReason || 'AI 根据参考图花材、色彩与器型生成的法式花束方案。').trim(),
    ingredients,
    newSpecies: newSpeciesList,
    speciesIds: deriveSpeciesIds(ingredients),
    recipeSummary,
  };
  return { draft, newSpecies: newSpeciesList, dominantColor: orb[0], colors: [] };
}

function buildChatPrompt(catalog, options = {}) {
  const userPrompt = normalizeUserPrompt(options.userPrompt);
  const catalogLines = catalog
    .map((item) => `${item.id} | ${item.name} | ${item.latin} | petSafe=${item.petSafe}`)
    .join('\n');
  const safetyLines = PET_SAFETY_DB.map(
    (item) => `${item.id} | ${item.names.join('/')} | ${item.latin} | petSafe=${item.petSafe} | ${item.riskNote}`,
  ).join('\n');
  return {
    system: `你是 Flora（芙洛拉）花艺工作室的识花与标准化花束建档引擎。你的任务是根据参考图输出严格 JSON 花束草稿，供工作台继续生成影棚图、拆解图与机器预审。

必须遵守：
1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释文字。
2. Flora 现有花鉴 18 种词表如下（id | 中文名 | 学名 | petSafe）：
${catalogLines}
3. 如果花材不在上述词表中，必须在新花材上标记 isNewSpecies=true，并在 newSpecies 数组中给出完整 FlowerSpecies 草稿字段：id/category/name/latin/vibe/orb/season/peakMonths/vaseLife/careDifficulty/scent/petSafe/petLabel/tags/meaning/meaningShort/story/zodiac/birthMonth/giftFor/careSteps(>=3)/buyingTips/rescueTips/vaseStyling/alternatives/relatedBouquetIds。id 使用小写英文连字符。
4. 养宠安全是不可妥协的硬标准。逐一对照下方 ASPCA 毒理库记录；只要含任一有毒或未知植物，整束 petSafe 必须为 false，新花材 petSafe 也必须为 false，禁止把有毒植物描述为安全、无毒或可食用。
5. ingredients 必须包含主花/配花/叶材，以及包装项（role="wrapping" 不参与物种引用与养宠判定）。每项字段：role, speciesId, name, latin, quantity, count, isNewSpecies, imagePath(留空)。
6. shortName 不超过 10 个汉字；dailyLight 可选布尔（默认 false，表示日常轻束）；orb 为 3 个 #RRGGBB；form 只能是 bouquet/bucket/basket/cake/box/bag/table/mini；badgeTone 只能是 lime/blush/iris/soft；subFilters 只能取 gentle/gift/long。
7. 文案克制真实，禁止广告词、联系方式、微信号、绝对化承诺与“可食用”等危险表述。
8. 严禁输出任何价格、预算或 360° 转盘相关字段。

ASPCA 毒理库参考（id | 别名 | 拉丁 | petSafe | 风险说明）：
${safetyLines}
${userPrompt ? `\n用户补充指令（必须优先遵循，但不得违反上述 ASPCA 毒理硬门禁与内容合规要求）：\n${userPrompt}\n` : ''}

输出 JSON 结构：
{
  "draft": {
    "shortName": "...",
    "name": "...",
    "form": "bouquet",
    "subFilters": ["gentle","gift"],
    "orb": ["#RRGGBB","#RRGGBB","#RRGGBB"],
    "toneLabel": "...",
    "badgeText": "...",
    "badgeTone": "blush",
    "sizeSpec": "...",
    "vaseLife": "...",
    "dailyLight": false,
    "petSafe": false,
    "defaultGreeting": "...",
    "aiReason": "...",
    "ingredients": [
      {"role":"main","speciesId":"rose","name":"...","latin":"...","quantity":"5 枝","count":5,"isNewSpecies":false,"imagePath":""},
      {"role":"wrapping","speciesId":null,"name":"雾面奶白韩素纸与香槟丝带","latin":"Matte Floral Wrapping & Ribbon","quantity":"双层抓褶","count":1,"isNewSpecies":false,"imagePath":""}
    ]
  },
  "newSpecies": []
}`,
    user: '请识别这些照片中的花束形态、器型、配色与全部花材，严格按约定 JSON 输出结构化草稿。参考图如下：',
  };
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function extractMessageText(responseJson) {
  const content = responseJson?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || part?.content || ''))
      .join('\n');
  }
  if (typeof responseJson?.output_text === 'string') return responseJson.output_text;
  return '';
}

function parseJsonLoose(text) {
  let value = String(text || '').trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(value);
  } catch {
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(value.slice(start, end + 1));
    }
    throw new Error('AI 返回内容不是合法 JSON');
  }
}

async function analyzeWithOpenAI({ imagePaths, config, catalog, userPrompt }) {
  const key = config.visionApiKey;
  if (!key) throw new Error('VISION_API_KEY 未配置');
  const base = (config.visionApiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const prompt = buildChatPrompt(catalog, { userPrompt });
  const imageParts = [];
  for (const imagePath of imagePaths.slice(0, 5)) {
    if (!fs.existsSync(imagePath)) continue;
    const buffer = fs.readFileSync(imagePath);
    imageParts.push({
      type: 'image_url',
      image_url: {
        url: `data:${mimeForPath(imagePath)};base64,${buffer.toString('base64')}`,
      },
    });
  }
  const body = {
    model: config.visionModel || 'gpt-4o-mini',
    temperature: 0.2,
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: [{ type: 'text', text: prompt.user }, ...imageParts] },
    ],
  };
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
  } catch (error) {
    const message = String(error?.message || error).split(key).join('[REDACTED]');
    throw new Error(`识花模型请求失败：${message}`);
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    const snippet = raw.slice(0, 300).split(key).join('[REDACTED]');
    throw new Error(`识花模型返回 HTTP ${response.status}：${snippet}`);
  }
  const json = await response.json();
  const text = extractMessageText(json);
  if (!text) throw new Error('识花模型未返回可解析文本');
  const parsed = parseJsonLoose(text);
  const normalized = normalizeLiveDraft(parsed, catalog);
  return {
    provider: 'openai-compat',
    model: config.visionModel || 'gpt-4o-mini',
    mode: 'live',
    dominantColor: normalized.dominantColor,
    colors: normalized.colors,
    draft: normalized.draft,
    newSpecies: normalized.newSpecies,
  };
}

/**
 * 识花与花束草稿生成入口
 * options: { imagePaths | images | referencePaths, config, catalog?, forceDemo? }
 */
export async function visionAnalyze(options = {}) {
  const config = options.config || {};
  const imagePaths = (options.imagePaths || options.images || options.referencePaths || []).filter(Boolean);
  const catalog = Array.isArray(options.catalog) ? options.catalog : CATALOG_SPECIES;
  const userPrompt = normalizeUserPrompt(options.userPrompt);
  const useLive =
    !options.forceDemo &&
    config.visionProvider === 'openai-compat' &&
    Boolean(config.visionApiKey);
  if (useLive) {
    return analyzeWithOpenAI({ imagePaths, config, catalog, userPrompt });
  }
  const demo = buildDemoDraft(imagePaths);
  return {
    provider: 'demo',
    model: 'flora-vision-demo',
    mode: 'demo',
    dominantColor: demo.dominantColor,
    colors: demo.colors,
    draft: demo.draft,
    newSpecies: demo.newSpecies,
  };
}

const GENERIC_SPECIES_BASE = Object.freeze({
  id: 'new-species',
  category: 'cut-flower',
  name: '新花材',
  latin: 'Unknown species',
  vibe: '清雅自然',
  imageKey: '',
  orb: ['#E7B8A8', '#F6E6E0', '#7FA883'],
  season: '当季供应',
  peakMonths: [4, 5, 6],
  vaseLife: '瓶插 5–7 天',
  careDifficulty: '日常照料',
  scent: '淡雅植物清香',
  petSafe: false,
  petLabel: '养宠建议高处摆放',
  tags: ['romantic'],
  buyingTips: ['选花头挺立、显色自然、无黏滑茎端的枝条。'],
  rescueTips: ['剪去发蔫部分，更新底部切口，换清水放在阴凉处恢复。'],
  vaseStyling: '选线条干净的花瓶，留出花材之间的呼吸空间。',
  meaning: '以自然线条与清雅色彩，为花束补上松弛的一笔。',
  meaningShort: '清雅温柔',
  story: '以自然舒展的姿态参与花束层次，清雅耐看，也把季节里温柔的光悄悄留在日常里。',
  zodiac: '双子座 · 天秤座',
  birthMonth: '当季代表花',
  giftFor: ['日常悦己', '朋友小礼'],
  careSteps: [
    '拆束后去掉水位线以下叶片，底部斜剪入清水。',
    '每 2 天换水并剪去 1cm 茎端，保持水质清亮。',
    '置于明亮散射光与通风处，避开空调直吹与阳光暴晒。',
  ],
  alternatives: [{ name: '同色系花材', hex: '#F6E6E0' }],
  relatedBouquetIds: [],
});

function speciesHintKeywords(hint) {
  const text = String(hint || '').trim();
  if (!text) return [];
  const keywords = [text];
  const first = text.split(/[\s·/|,，、]+/).filter(Boolean)[0];
  if (first && first !== text) keywords.push(first);
  return keywords;
}

function matchCatalogByHint(hint) {
  for (const keyword of speciesHintKeywords(hint)) {
    const byId = CATALOG_SPECIES.find((item) => item.id === keyword.toLowerCase());
    if (byId) return byId;
    const byName = CATALOG_SPECIES.find((item) => item.name === keyword);
    if (byName) return byName;
    const matched = findCatalogSpecies(keyword);
    if (matched) return matched;
  }
  return null;
}

function matchPetRecordByHint(hint) {
  for (const keyword of speciesHintKeywords(hint)) {
    const identity = reconcilePetRecord(keyword.toLowerCase(), keyword, keyword, PET_SAFETY_DB);
    if (!identity.conflict && identity.record) return identity.record;
    const byName = reconcilePetRecord('', keyword, '', PET_SAFETY_DB);
    if (!byName.conflict && byName.record) return byName.record;
  }
  return null;
}

function buildSpeciesDraftFromHints({ nameHint, category, userPrompt } = {}) {
  const hint = typeof nameHint === 'string' ? nameHint.trim() : '';
  const requestedCategory = SPECIES_CATEGORIES.includes(category) ? category : null;
  const catalogMatch = hint ? matchCatalogByHint(hint) : null;
  if (catalogMatch) {
    const raw = {
      ...catalogMatch,
      imageKey: typeof catalogMatch.imageKey === 'string' ? catalogMatch.imageKey : '',
    };
    if (requestedCategory) raw.category = requestedCategory;
    const draft = fillNewSpeciesDefaults(raw, {});
    draft.id = catalogMatch.id;
    draft.imageKey = typeof catalogMatch.imageKey === 'string' ? catalogMatch.imageKey : '';
    draft.reviewStatus = 'confirmed';
    draft.needsReview = false;
    return { draft, matched: 'catalog' };
  }
  const petRecord = hint ? matchPetRecordByHint(hint) : null;
  if (petRecord) {
    const raw = {
      ...GENERIC_SPECIES_BASE,
      id: petRecord.id,
      name: hint || petRecord.names?.[0] || petRecord.id,
      latin: petRecord.latin,
      petSafe: Boolean(petRecord.petSafe),
      petLabel: petRecord.petLabel || (petRecord.petSafe ? '对猫狗友好' : '养宠建议高处摆放'),
      category: requestedCategory || 'cut-flower',
    };
    const draft = fillNewSpeciesDefaults(raw, {});
    draft.id = petRecord.id;
    draft.name = hint || petRecord.names?.[0] || petRecord.id;
    draft.latin = petRecord.latin;
    draft.petSafe = Boolean(petRecord.petSafe);
    draft.petLabel = petRecord.petLabel || draft.petLabel;
    draft.reviewStatus = 'confirmed';
    draft.needsReview = false;
    return { draft, matched: 'pet-db' };
  }
  if (!hint) {
    const raw = { ...FREESIA_DRAFT, ...(requestedCategory ? { category: requestedCategory } : {}) };
    const draft = fillNewSpeciesDefaults(raw, {});
    draft.id = FREESIA_DRAFT.id;
    draft.imageKey = '';
    draft.reviewStatus = 'confirmed';
    draft.needsReview = false;
    return { draft, matched: 'catalog' };
  }
  const fallbackId = slugifyId(hint);
  const raw = {
    ...GENERIC_SPECIES_BASE,
    id: fallbackId,
    name: hint,
    latin: `${hint} sp.`,
    category: requestedCategory || 'cut-flower',
    petSafe: false,
    petLabel: '未知物种，养宠请高处摆放',
  };
  const draft = fillNewSpeciesDefaults(raw, {});
  draft.id = fallbackId;
  draft.petSafe = false;
  draft.petLabel = '未知物种，养宠请高处摆放';
  draft.reviewStatus = 'confirmed';
  draft.needsReview = false;
  return { draft, matched: 'unknown' };
}

function buildSpeciesChatPrompt(catalog, options = {}) {
  const userPrompt = normalizeUserPrompt(options.userPrompt);
  const catalogLines = catalog
    .map((item) => `${item.id} | ${item.name} | ${item.latin} | petSafe=${item.petSafe}`)
    .join('\n');
  const safetyLines = PET_SAFETY_DB.map(
    (item) => `${item.id} | ${item.names.join('/')} | ${item.latin} | petSafe=${item.petSafe} | ${item.riskNote}`,
  ).join('\n');
  const hint = typeof options.nameHint === 'string' ? options.nameHint.trim() : '';
  const category = SPECIES_CATEGORIES.includes(options.category) ? options.category : '';
  return {
    system: `你是 Flora（芙洛拉）花鉴母库的单花/叶材建档引擎。请根据参考图识别单一花材并输出严格 JSON。

必须遵守：
1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释文字。
2. 输出完整 FlowerSpecies 字段：id/category/name/latin/vibe/orb/season/peakMonths/vaseLife/careDifficulty/scent/petSafe/petLabel/tags/meaning/meaningShort/story/zodiac/birthMonth/giftFor/careSteps(>=3)/buyingTips/rescueTips/vaseStyling/alternatives/relatedBouquetIds。id 使用小写英文连字符，meaningShort 为 4–6 字，story 为 20–120 字。
3. 养宠安全是硬门禁：逐一对照下方 ASPCA 毒理库记录精确匹配物种；有毒或未知物种 petSafe 必须为 false，严禁把有毒/未知植物描述为安全、无毒或可食用。
4. category 只能是 cut-flower 或 foliage；tags 只能取 romantic/elder/minimal；orb 为 3 个 #RRGGBB。
5. 文案克制真实，禁止广告词、联系方式、绝对化承诺与“可食用”等危险表述。
6. 严禁输出价格、预算或 360° 转盘相关字段。
${hint ? `7. 用户提供的名称提示：${hint}。\n` : ''}${category ? `8. 用户指定的花材分类：${category}。\n` : ''}${userPrompt ? `\n用户补充指令（必须优先遵循，但不得违反上述 ASPCA 毒理硬门禁与内容合规要求）：\n${userPrompt}\n` : ''}
Flora 现有 18 种词表（id | 中文名 | 学名 | petSafe）：
${catalogLines}

ASPCA 毒理库参考（id | 别名 | 拉丁 | petSafe | 风险说明）：
${safetyLines}

输出 JSON 结构：
{
  "species": {
    "id": "...",
    "category": "cut-flower",
    "name": "...",
    "latin": "...",
    "vibe": "...",
    "imageKey": "",
    "orb": ["#RRGGBB","#RRGGBB","#RRGGBB"],
    "season": "...",
    "peakMonths": [4,5,6],
    "vaseLife": "...",
    "careDifficulty": "...",
    "scent": "...",
    "petSafe": false,
    "petLabel": "...",
    "tags": ["romantic"],
    "buyingTips": ["..."],
    "rescueTips": ["..."],
    "vaseStyling": "...",
    "meaning": "...",
    "meaningShort": "...",
    "story": "...",
    "zodiac": "...",
    "birthMonth": "...",
    "giftFor": ["..."],
    "careSteps": ["...","...","..."],
    "alternatives": [{"name":"...","hex":"#RRGGBB"}],
    "relatedBouquetIds": []
  }
}`,
    user: '请识别参考图中的花材/叶材并严格按约定 JSON 输出单花建档草稿。参考图如下：',
  };
}

function normalizeLiveSpeciesDraft(parsed, options = {}) {
  const rawRoot = parsed && typeof parsed === 'object' ? parsed : {};
  const raw =
    rawRoot.species && typeof rawRoot.species === 'object'
      ? rawRoot.species
      : rawRoot.draft && typeof rawRoot.draft === 'object'
        ? rawRoot.draft
        : rawRoot;
  const base = buildSpeciesDraftFromHints(options).draft;
  const mergedRaw = { ...base, ...raw };
  const requestedCategory = SPECIES_CATEGORIES.includes(options.category) ? options.category : null;
  if (requestedCategory) mergedRaw.category = requestedCategory;
  const rawId = String(mergedRaw.id || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(rawId)) {
    mergedRaw.id = slugifyId(rawId || mergedRaw.name || mergedRaw.latin || base.name);
  }
  const draft = fillNewSpeciesDefaults(mergedRaw, {});
  draft.id = mergedRaw.id;
  draft.imageKey = typeof mergedRaw.imageKey === 'string' && mergedRaw.imageKey.trim() ? mergedRaw.imageKey.trim() : '';
  draft.reviewStatus = 'confirmed';
  draft.needsReview = false;
  // 最终再以精确 ASPCA 匹配强制校正一次，绝不放行模型误标
  const identity = reconcilePetRecord(draft.id, draft.name, draft.latin, PET_SAFETY_DB);
  if (identity.conflict || !identity.record) {
    draft.petSafe = false;
    draft.petLabel = identity.conflict ? '养宠安全信息冲突，请人工核对' : '未知物种，养宠请高处摆放';
  } else {
    draft.petSafe = Boolean(identity.record.petSafe);
    draft.petLabel = identity.record.petLabel;
  }
  return draft;
}

async function analyzeSpeciesWithOpenAI({ imagePaths, config, catalog, options }) {
  const key = config.visionApiKey;
  if (!key) throw new Error('VISION_API_KEY 未配置');
  const base = (config.visionApiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const prompt = buildSpeciesChatPrompt(catalog, options);
  const imageParts = [];
  for (const imagePath of imagePaths.slice(0, 3)) {
    if (!fs.existsSync(imagePath)) continue;
    const buffer = fs.readFileSync(imagePath);
    imageParts.push({
      type: 'image_url',
      image_url: { url: `data:${mimeForPath(imagePath)};base64,${buffer.toString('base64')}` },
    });
  }
  const body = {
    model: config.visionModel || 'gpt-4o-mini',
    temperature: 0.2,
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: [{ type: 'text', text: prompt.user }, ...imageParts] },
    ],
  };
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
  } catch (error) {
    const message = String(error?.message || error).split(key).join('[REDACTED]');
    throw new Error(`单花识花模型请求失败：${message}`);
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    const snippet = raw.slice(0, 300).split(key).join('[REDACTED]');
    throw new Error(`单花识花模型返回 HTTP ${response.status}：${snippet}`);
  }
  const json = await response.json();
  const text = extractMessageText(json);
  if (!text) throw new Error('单花识花模型未返回可解析文本');
  const parsed = parseJsonLoose(text);
  const draft = normalizeLiveSpeciesDraft(parsed, options);
  return {
    provider: 'openai-compat',
    model: config.visionModel || 'gpt-4o-mini',
    mode: 'live',
    draft,
    species: draft,
  };
}

/**
 * 单花/叶材识花草稿生成入口
 * options: { imagePaths | images | referencePaths, config, nameHint, category, userPrompt, catalog?, forceDemo? }
 */
export async function extractSpeciesDraft(options = {}) {
  const config = options.config || {};
  const imagePaths = (options.imagePaths || options.images || options.referencePaths || []).filter(Boolean);
  const catalog = Array.isArray(options.catalog) ? options.catalog : CATALOG_SPECIES;
  const nameHint = typeof options.nameHint === 'string' ? options.nameHint.trim() : '';
  const category = SPECIES_CATEGORIES.includes(options.category) ? options.category : '';
  const userPrompt = normalizeUserPrompt(options.userPrompt);
  const useLive =
    !options.forceDemo && config.visionProvider === 'openai-compat' && Boolean(config.visionApiKey);
  if (useLive) {
    return analyzeSpeciesWithOpenAI({
      imagePaths,
      config,
      catalog,
      options: { nameHint, category, userPrompt },
    });
  }
  const { draft, matched } = buildSpeciesDraftFromHints({ nameHint, category, userPrompt });
  return {
    provider: 'demo',
    model: 'flora-vision-demo',
    mode: 'demo',
    matched,
    draft,
    species: draft,
  };
}

export const analyzeBouquet = visionAnalyze;
export const analyzeBouquetImages = visionAnalyze;
export const runVision = visionAnalyze;
export const analyzeSpecies = extractSpeciesDraft;
export const visionExtractSpecies = extractSpeciesDraft;
