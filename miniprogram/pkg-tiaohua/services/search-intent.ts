import { FORM_DIRECTORY_META, FORM_LABEL_MAP, resolveBouquetTaxonomy } from '../../config/catalog-constants';
import { FEATURES } from '../../config/features';
import { listBouquetPage, rankBouquetsForShelf, rememberBouquetSummaries, toBouquetSummary } from '../../services/bouquet';
import { bootstrapCatalog, getBouquetsIndex, getSpeciesIndex, isCatalogDegraded } from '../../services/catalog-client';
import { MOCK_DATA } from '../../services/mock-data';
import { splitPetQuery } from '../../services/shelf-core';
import { listSpeciesPage, toSpeciesSummary } from '../../services/species';
import type { BouquetSummary } from '../../types/bouquet';
import type { SpeciesSummary } from '../../types/species';
import { isMildScentSpecies, resolveSpeciesColorFamily } from '../../utils/species-color';
import type { SceneSummaries } from './scene-core';
import { isMildScentBouquet, resolveBouquetColorFamily } from './scene-picker';

const PAGE_SIZE = 30;
const synonyms = new Map([
  ['淡雅低香', '低香'], ['淡雅', '低香'], ['清淡', '低香'], ['耐放好打理', '耐放'],
  ['永生花', '干花'], ['永生', '干花'], ['干花永生花', '干花'],
  ['送长辈', '送妈妈'], ['母亲节', '送妈妈'], ['妈妈', '送妈妈'], ['长辈', '送妈妈'],
  ['毕业季', '毕业'], ['毕业典礼', '毕业'], ['求婚', '表白'], ['告白', '表白'],
  ['送女友', '约会'], ['送恋人', '约会'], ['送男友', '送男生'], ['送朋友', '送闺蜜'],
  ['乔迁新居', '乔迁'], ['悦己', '日常'], ['黑金', '酷黑'], ['冷感酷黑', '酷黑'],
  ['花盒', '精致花盒'], ['花桶', '抱抱桶'], ['瓶插桌花', '瓶插'],
  ['小花束', '小束'], ['小号花束', '小束'], ['手捧花束', '小束'],
  ['中号花束', '中束'], ['标准花束', '中束'],
  ['大花束', '大束'], ['大号花束', '大束'], ['巨型花束', '大束'],
  ['蛋糕花', '蛋糕花盒'], ['鲜花蛋糕', '蛋糕花盒'], ['开业花架', '开业花篮'],
  ['粉色系', '粉色'], ['蓝色系', '蓝色'],
  ['白绿色', '白绿'], ['莫兰迪色', '莫兰迪'],
]);
const flowers: [string, RegExp][] = [
  ['rose', /玫瑰|月季|蔷薇/], ['tulip', /郁金香/], ['peony', /芍药|(^|[^洋])牡丹/],
  ['lily', /百合/], ['sunflower', /向日葵|向阳花/], ['hydrangea', /绣球/],
  ['carnation', /康乃馨|香石竹/], ['orchid', /蝴蝶兰|蕙兰|兰花|文心兰|跳舞兰|石斛兰|洋兰/],
  ['daisy', /雏菊|洋甘菊|非洲菊/],
];
const exact = new Set([
  ...Object.values(FORM_LABEL_MAP), ...flowers.map(([name]) => name),
  '花束', '花篮', '瓶插', '小束', '中束', '大束', '手捧花束', '标准花束', '巨型花束', '礼盒花盒', '蛋糕花盒', '开业花篮',
  '养宠', '低香', '耐放', '干花', '送妈妈', '毕业', '表白', '约会', '日常', '乔迁', '道歉',
  '送男生', '送闺蜜', '酷黑', '蓝色', '白绿', '粉色', '莫兰迪', '生日', '纪念日',
]);

// 强意图只读对应的倒排表。自由文本按首字缩小候选集后，再校验完整词。
function createLookup<T>() {
  type Row = { item: T; text: string; intents: Set<string> };
  const postings = new Map<string, Row[]>();
  function add(item: T, text: string, names: string, flags: Record<string, boolean>) {
    const intents = new Set(Object.keys(flags).filter(key => flags[key]));
    for (const [key, pattern] of flowers) if (pattern.test(names)) intents.add(key);
    const row = { item, text: text.toLowerCase(), intents };
    for (const key of [...new Set(row.text), ...intents]) {
      const list = postings.get(key);
      if (list) list.push(row);
      else postings.set(key, [row]);
    }
  }
  function find(terms: string[]): T[] {
    const lists = terms.map(term => postings.get(exact.has(term) ? term : term[0]) || []);
    const candidates = lists.sort((a, b) => a.length - b.length)[0] || [];
    return candidates.filter(row => terms.every(term => exact.has(term)
      ? row.intents.has(term) : row.text.includes(term))).map(row => row.item);
  }
  return { add, find };
}

function buildIndex({ bouquets, species }: SceneSummaries) {
  const bouquetIndex = createLookup<BouquetSummary>();
  const speciesIndex = createLookup<SpeciesSummary>();
  const byId = new Map(species.map(sp => [sp.id, sp]));
  for (const sp of species) {
    const details = 'giftFor' in sp ? [sp.meaning, sp.story, sp.zodiac, sp.birthMonth, ...sp.giftFor] : [];
    const text = [sp.name, sp.latin, sp.vibe, sp.shortMeta, sp.meaningShort, sp.season, sp.scent,
      ...sp.tags, ...details, sp.category === 'foliage' ? '水养绿枝 叶材 绿叶' : '鲜花 切花'].join(' ');
    const color = resolveSpeciesColorFamily(sp);
    speciesIndex.add(toSpeciesSummary(sp), text, sp.name, {
      养宠: sp.petSafe === true, 耐放: sp.longLasting === true, 低香: isMildScentSpecies(sp),
      送妈妈: sp.tags.includes('elder') || /妈妈|母亲|长辈|康乃馨/.test(text),
      毕业: /毕业|前程|向日葵/.test(text), 表白: /告白|表白|爱情|玫瑰/.test(text),
      约会: sp.tags.includes('romantic'), 日常: /居家|日常|悦己/.test(text),
      乔迁: /新居|乔迁/.test(text), 道歉: /道歉|歉意|原谅/.test(text),
      送男生: /男生|男士|向日葵|鸢尾/.test(text), 送闺蜜: /闺蜜|友谊|姐妹/.test(text),
      生日: text.includes('生日'), 纪念日: /纪念日|周年/.test(text),
      蓝色: /蓝/.test(sp.name), 粉色: color === 'pink', 白绿: /白绿|绿白/.test(sp.name),
      酷黑: /黑/.test(sp.name), 莫兰迪: /莫兰迪|灰粉|灰紫|豆沙|烟粉/.test(sp.name),
    });
  }
  for (const raw of rankBouquetsForShelf(bouquets)) {
    const b = toBouquetSummary(raw);
    const dir = FORM_DIRECTORY_META[b.form];
    const tax = resolveBouquetTaxonomy(raw);
    const names = b.speciesIds.map(id => byId.get(id)?.name).join(' ');
    const main = (b.mainSpeciesIds?.length ? b.mainSpeciesIds : b.speciesIds.slice(0, 1))
      .map(id => byId.get(id)?.name).join(' ');
    const title = [b.name, b.shortName, b.toneLabel, b.badgeText].join(' ');
    const text = [title, b.stemsSummary, names, dir?.name, dir?.subtitle, dir?.aliases,
      tax.primaryLabel, tax.subLabel, tax.fullLabel,
      ...('recipeSummary' in raw ? Object.values(raw.recipeSummary) : [])].join(' ');
    const color = resolveBouquetColorFamily(b, byId);
    const wrap = b.wrappingPalette;
    const pink = color === 'pink';
    const light = color === 'cream' || pink;
    const roses = /玫瑰|月季/.test(main);
    const table = tax.primaryForm === 'table-vase' || tax.primaryForm === 'hand-basket';
    const black = wrap === 'dark-black' || /黑金|酷黑|墨黑|曜黑/.test(title);
    bouquetIndex.add(b, text, names + ' ' + b.stemsSummary, {
      [FORM_LABEL_MAP[b.form]]: true,
      精致花盒: tax.primaryForm === 'gift-box' || b.form === 'gift-box',
      瓶插: tax.primaryForm === 'table-vase',
      瓶插桌花: tax.primaryForm === 'table-vase',
      花束: tax.primaryForm === 'bouquet',
      花篮: tax.primaryForm === 'hand-basket',
      小束: tax.subForm === 'handheld',
      中束: tax.subForm === 'standard',
      大束: tax.subForm === 'grand',
      手捧花束: tax.subForm === 'handheld',
      标准花束: tax.subForm === 'standard',
      巨型花束: tax.subForm === 'grand',
      礼盒花盒: tax.subForm === 'box-regular',
      蛋糕花盒: tax.subForm === 'box-cake',
      开业花篮: tax.subForm === 'basket-opening',
      养宠: b.petSafe === true, 耐放: b.subFilters.includes('long'), 低香: isMildScentBouquet(b, byId),
      干花: b.materialType === 'dried-preserved',
      送妈妈: /母亲|妈妈|长辈/.test(title) || /康乃馨|蝴蝶兰|蕙兰|芍药|百合/.test(main),
      毕业: /毕业|前程/.test(title) || /向日葵|非洲菊/.test(main),
      表白: /求婚|告白|表白/.test(title) || (roses && (color === 'crimson' || wrap === 'crimson-red')),
      约会: /约会/.test(title) || (!table && light && /玫瑰|郁金香|芍药/.test(main) && !black),
      日常: b.dailyLight === true, 乔迁: table || /乔迁|新居/.test(title),
      道歉: /道歉|歉意/.test(title) || (color === 'cream' && /玫瑰|郁金香|洋桔梗/.test(main) && !black),
      送男生: black || color === 'cool' || /向日葵|马蹄莲|鸢尾/.test(main),
      送闺蜜: /闺蜜|姐妹/.test(title) || ((pink || color === 'peach') && /郁金香|洋桔梗|芍药|绣球|雏菊/.test(main)),
      生日: /生日/.test(title) || b.form === 'gift-box' || b.form === 'hug-bucket',
      纪念日: /纪念日|周年/.test(title) || (roses && (pink || color === 'crimson')),
      酷黑: black, 蓝色: /蓝/.test(main + title) || wrap === 'pastel-blue',
      白绿: /白绿|绿白/.test(title) || (color === 'cream' && /绿/.test(names + b.stemsSummary)),
      粉色: pink, 莫兰迪: /莫兰迪|灰粉|灰紫|雾紫|烟粉|豆沙|灰蓝|雾蓝|藕粉|卡布奇诺/.test(title + main),
    });
  }
  return { bouquets: bouquetIndex.find, species: speciesIndex.find };
}

// 两份不可变摘要任一换版时重建，旧快照不被缓存强引用。
const indexes = new WeakMap<SceneSummaries['bouquets'], {
  species: SceneSummaries['species']; index: ReturnType<typeof buildIndex>;
}>();

export function searchByIntent(keyword: string, summaries: SceneSummaries) {
  const { requirePetSafe, text } = splitPetQuery(keyword.normalize('NFC').toLowerCase());
  const terms = text.split(/\s+/).filter(Boolean).map(term => synonyms.get(term) || term);
  if (requirePetSafe) terms.push('养宠');
  let cached = indexes.get(summaries.bouquets);
  if (!cached || cached.species !== summaries.species) {
    cached = { species: summaries.species, index: buildIndex(summaries) };
    indexes.set(summaries.bouquets, cached);
  }
  return { bouquets: cached.index.bouquets(terms), species: cached.index.species(terms) };
}

export interface BouquetBatch {
  readonly items: readonly BouquetSummary[];
  readonly total: number;
  readonly next?: () => Promise<BouquetBatch>;
}

async function loadSummaries(): Promise<SceneSummaries | null> {
  if (FEATURES.USE_MOCK_DATA) return MOCK_DATA;
  const ptr = await bootstrapCatalog();
  if (ptr.empty || !ptr.version) return { bouquets: [], species: [] };
  const [b, s] = await Promise.all([getBouquetsIndex(ptr), getSpeciesIndex(ptr)]);
  if (b?.items) rememberBouquetSummaries(b.items);
  return b && s && b.version === s.version ? { bouquets: b.items, species: s.items } : null;
}

export async function searchCatalog(keyword: string) {
  const { requirePetSafe, text } = splitPetQuery(keyword);
  const summaries = await loadSummaries().catch(() => null);
  if (requirePetSafe && isCatalogDegraded()) throw new Error('养宠安全目录待更新');
  if (summaries) {
    const { bouquets, species } = searchByIntent(keyword, summaries);
    const batch = (offset: number): BouquetBatch => ({
      items: bouquets.slice(offset, offset + PAGE_SIZE),
      total: bouquets.length,
      next: offset + PAGE_SIZE < bouquets.length ? async () => batch(offset + PAGE_SIZE) : undefined,
    });
    return { bouquetPage: batch(0), speciesPage: { items: species.slice(0, PAGE_SIZE), total: species.length } };
  }

  // 静态索引不可达时仍兼容旧服务端。安全要求独立传参，回包须再校验。
  function checkSafe(items: readonly { petSafe: boolean }[]) {
    if (requirePetSafe && (isCatalogDegraded() || items.some(item => item.petSafe !== true))) {
      throw new Error('养宠安全信息待核实');
    }
  }
  async function remoteBatch(cursor: string | null): Promise<BouquetBatch> {
    const page = await listBouquetPage({ keyword: text, petSafeOnly: requirePetSafe }, cursor, PAGE_SIZE);
    checkSafe(page.items);
    const items = /^(干花|永生花)$/.test(text) ? page.items.filter(b => b.materialType === 'dried-preserved') : page.items;
    return { items, total: page.total, next: page.nextCursor ? () => remoteBatch(page.nextCursor) : undefined };
  }
  const [bouquetPage, speciesPage] = await Promise.all([
    remoteBatch(null), listSpeciesPage({ keyword: text, filter: requirePetSafe ? 'petSafe' : 'all' }, null, PAGE_SIZE),
  ]);
  checkSafe(speciesPage.items);
  return { bouquetPage, speciesPage };
}
