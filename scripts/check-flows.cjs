// 在独立进程中模拟小程序页面，只使用内存中的测试收藏，不读写开发者工具数据。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  module._compile(outputText, filename);
};

const store = new Map();
const pageScrolls = [];
let route, clipboard, alertEnabled, keepDraft, backCount = 0;
global.wx = {
  getStorageSync: key => structuredClone(store.get(key)),
  setStorageSync: (key, value) => store.set(key, structuredClone(value)),
  removeStorageSync: key => store.delete(key),
  showToast() {},
  pageScrollTo(options) { pageScrolls.push(options); },
  switchTab: ({ url }) => { route = url; },
  navigateTo: ({ url }) => { route = url; },
  navigateBack: () => { backCount++; },
  setClipboardData: ({ data }) => { clipboard = data; },
  enableAlertBeforeUnload: () => { alertEnabled = true; },
  disableAlertBeforeUnload: () => { alertEnabled = false; },
  showModal: async () => ({ confirm: keepDraft, cancel: !keepDraft }),
  canvasToTempFilePath: ({ success }) => success({ tempFilePath: 'memory.png' }),
};
const app = {
  globalData: { season: 'spring' },
  setSeason(value) {
    this.globalData.season = value;
    wx.setStorageSync('flora_season_v1', value);
  },
};
global.getApp = () => app;
let definition;
global.Page = page => { definition = page; };

const load = path => require('../miniprogram/' + path);
function component(path) {
  const file = require.resolve('../miniprogram/' + path + '/index.ts');
  delete require.cache[file];
  let def;
  const previous = global.Component;
  global.Component = value => { def = value; };
  try {
    require(file);
  } finally {
    if (previous) global.Component = previous;
    else delete global.Component;
  }
  return def;
}
const { FEATURES } = load('config/features');
assert.equal(FEATURES.USE_MOCK_DATA, true);
FEATURES.MOCK_LATENCY_MS = 0;
const catalog = load('services/bouquet');
const account = load('services/user');
const { STORAGE_KEYS } = load('utils/storage');
const { renderRecipeCardToTempFile } = load('utils/recipe-canvas');
const tap = dataset => ({ currentTarget: { dataset } });
const field = (key, value) => ({ ...tap({ field: key }), detail: { value } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function page(name) {
  const path = name.includes('/') ? name : 'pkg-tiaohua/pages/' + name;
  const file = require.resolve('../miniprogram/' + path + '/index.ts');
  delete require.cache[file];
  require(file);
  return { ...definition, setData(changes, done) { Object.assign(this.data, changes); done?.(); } };
}

async function openRecipe(params) {
  const card = page('recipe-card');
  card.onLoad(params);
  await tick();
  assert.ok(card.data.ready && card.data.recipe);
  return card;
}

async function tabMist() {
  const now = Date.now;
  const start = now();
  let elapsed = 0;
  Date.now = () => start + elapsed;
  try {
    const home = page('pages/tiaohua');
    home.createSelectorQuery = () => ({
      selectViewport() { return this; },
      scrollOffset() { return { exec() {} }; },
    });
    home.onShow();
    const first = home.data.mistAlternate;
    elapsed = 6200; // 两团雾都已转向，不能按单程取余。
    const me = page('pages/wode');
    me.onShow();
    assert.match(me.data.mistStyle, /--mist-a-delay:-6200ms;--mist-b-delay:-6200ms;/);
    home.onShow();
    const wall = page('pages/huajian');
    await wall.onShow();
    assert.equal(home.data.mistStyle, me.data.mistStyle, '同一时刻三个入口的雾位置和方向一致');
    assert.equal(wall.data.mistStyle, home.data.mistStyle);
    assert.notEqual(home.data.mistAlternate, first, '缓存页重新对时');
    elapsed = 12000;
    me.onShow();
    assert.match(me.data.mistStyle, /--mist-a-delay:-480ms;--mist-b-delay:-2720ms;/);
    const beforeScroll = me.data.mistStyle;
    me.onPageScroll({ scrollTop: 90 });
    assert.equal(me.data.mistStyle, beforeScroll, '显露顶栏不重置雾效');
    await tick();
  } finally {
    Date.now = now;
  }
}

function checkDockGestures() {
  const dock = load('custom-tab-bar/dock.wxs');
  const css = fs.readFileSync(require.resolve('../miniprogram/custom-tab-bar/index.wxss'), 'utf8');
  const width = Number(css.match(/\.floating-dock\s*\{[^}]*width: (\d+)px/)[1]);
  assert.equal(width, 284);
  for (const windowWidth of [375, 430]) {
    wx.getWindowInfo = () => ({ windowWidth, statusBarHeight: windowWidth === 375 ? 44 : 59 });
    wx.getMenuButtonBoundingClientRect = () => ({
      width: 87, height: 32, top: wx.getWindowInfo().statusBarHeight + 6, right: windowWidth - 10,
    });
    const header = load('utils/catalog-header').getHeaderLayout();
    assert.equal(header.headerHeight, wx.getWindowInfo().statusBarHeight + 44 + 44);
    assert.equal(header.searchRight, 106);
    for (const [from, to] of [[1, 0], [0, 2], [2, 1]]) {
      const state = {};
      let transform, committed;
      const slider = { setStyle(style) { transform = style.transform; } };
      const root = { addClass() {}, removeClass() {} };
      const owner = {
        getState: () => state,
        selectComponent: sel => sel === '.dock-slider' ? slider : root,
        callMethod(name, { index }) { assert.equal(name, 'onDragCommit'); committed = index; },
      };
      const touch = index => ({ identifier: 1, pageX: windowWidth / 2 + (index - 1) * 92 });
      dock.start({ currentTarget: { dataset: { selected: from } }, touches: [touch(from)] }, owner);
      dock.move({ touches: [touch(to)] }, owner);
      dock.finish({ changedTouches: [touch(to)] }, owner);
      assert.equal(committed, to);
      assert.equal(transform, 'translateX(' + (4 + 92 * to) + 'px)');
      assert.ok(css.includes('.selected-' + to + ' .dock-slider { transform: ' + transform));
      dock.sync(1, 0, owner);
      assert.equal(transform, '');
    }
  }
  delete wx.getWindowInfo;
  delete wx.getMenuButtonBoundingClientRect;
}

async function huajian() {
  checkDockGestures();
  const config = load('app.json');
  assert.equal(config.pages[0], 'pages/tiaohua/index');
  assert.deepEqual(config.tabBar.list.map(tab => tab.pagePath),
    ['pages/huajian/index', 'pages/tiaohua/index', 'pages/wode/index']);

  // 1) 挑花：集中声明的 5 枚得物式金刚区图标与无框入口
  const media = load('config/media');
  assert.deepEqual(media.TIAOHUA_KING_ICONS, {
    hot: '/assets/tiaohua/king-hot.png',
    season: '/assets/tiaohua/king-season.png',
    gift: '/assets/tiaohua/king-gift.png',
    budget: '/assets/tiaohua/king-budget.png',
    pet: '/assets/tiaohua/king-pet.png',
  });
  for (const iconPath of Object.values(media.TIAOHUA_KING_ICONS)) {
    assert.ok(fs.existsSync(require.resolve('../miniprogram' + iconPath)), iconPath);
  }
  const calls = [];
  const bar = () => ({ syncState: (...args) => calls.push(args) });
  const home = page('pages/tiaohua');
  home.getTabBar = bar;
  home.syncViewport = () => {};
  home.onShow();
  assert.deepEqual(home.data.kingTabs.map(t => t.key), ['hot', 'season', 'gift', 'budget', 'pet']);
  assert.deepEqual(home.data.kingTabs.map(t => t.label), ['热门款式', '当季主花', '送礼精选', '百元小束', '养宠友好']);
  assert.ok(home.data.kingTabs.every(t => t.icon.startsWith('/assets/tiaohua/king-')));
  const homeWxml = fs.readFileSync(require.resolve('../miniprogram/pages/tiaohua/index.wxml'), 'utf8');
  assert.ok(!homeWxml.includes('当季花材') && !homeWxml.includes('精选花束'), '挑花已移除与花鉴重合的区块与多余标题');
  assert.ok(homeWxml.includes('king-zone') && homeWxml.includes('清空筛选'));

  // 2) 花鉴：顶部 7 项「时令花历」横滑分类 + 纯净三列图鉴墙
  const wall = page('pages/huajian');
  wall.getTabBar = bar;
  await wall.onShow();
  const seasonApi = load('services/species');
  assert.deepEqual(seasonApi.HUAJIAN_SEASON_TABS.map(t => t.key),
    ['all', 'hot', 'spring', 'summer', 'autumn', 'winter', 'evergreen']);
  assert.deepEqual(seasonApi.HUAJIAN_SEASON_TABS.map(t => t.label),
    ['全部', '热门', '春花', '夏花', '秋韵', '冬枝', '四季常有']);
  assert.deepEqual(wall.data.seasonTabs.map(t => t.key), seasonApi.HUAJIAN_SEASON_TABS.map(t => t.key));
  assert.equal(wall.data.tiles.length, 18);
  assert.ok(!('collections' in wall.data) && !('filters' in wall.data)
    && !('categories' in wall.data) && !('petSafeOnly' in wall.data),
  '花鉴首页不再挂载专题、快捷筛选、旧分类与猫狗开关');
  const wallWxml = fs.readFileSync(require.resolve('../miniprogram/pages/huajian/index.wxml'), 'utf8');
  assert.ok(!wallWxml.includes('精选专题') && !wallWxml.includes('全部花材'));
  assert.ok(!wallWxml.includes('仅看猫狗友好') && !wallWxml.includes('pet-toggle') && !wallWxml.includes('pet-dot')
    && !wallWxml.includes('summary-count') && !wallWxml.includes('filter-row'),
  '花鉴已移除旧分类/统计行/仅看猫狗开关/绿点');
  assert.ok(wallWxml.includes('scroll-x') && wallWxml.includes('scroll-into-view')
    && wallWxml.includes('aria-role="tab"') && wallWxml.includes('aria-selected'),
  '时令花历支持横滑、scroll-into-view 定位与 tab 语义');
  assert.ok(wallWxml.includes('meaningShort') && !wallWxml.includes('petSafe ?')
    && !wallWxml.includes('class="dot"') && !wallWxml.includes('item.petSafe') && !wallWxml.includes('共 '),
  '花材卡片只展示花图（无绿点）、花名与短花语');
  const wallWxss = fs.readFileSync(require.resolve('../miniprogram/pages/huajian/index.wxss'), 'utf8');
  assert.ok(!wallWxss.includes('pet-dot') && !wallWxss.includes('.dot') && !wallWxss.includes('pet-toggle'),
    '花鉴样式已移除绿点与仅看猫狗开关');
  const speciesDetailWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/pages/species-detail/index.wxml'), 'utf8');
  assert.ok(speciesDetailWxml.includes('petLabel') && speciesDetailWxml.includes('flora-tag-success')
    && speciesDetailWxml.includes('flora-tag-warn') && speciesDetailWxml.includes('careSteps'),
  '二级详情页保留猫狗友好安全标签与养护资料');
  assert.ok(!speciesDetailWxml.includes('chip-row') && !speciesDetailWxml.includes('wiki-chip')
    && !speciesDetailWxml.includes('onSelect') && speciesDetailWxml.includes('specimen-box'),
  '花材详情页已移除顶部花名快速切换条');
  assert.ok(!speciesDetailWxml.includes('适配花器') && !speciesDetailWxml.includes('同色系平替'),
    '花材详情页买养百科已移除适配花器与同色系平替两张冗余卡片');
  assert.ok(speciesDetailWxml.includes('相关花束') && speciesDetailWxml.includes('mode="aspectFill"')
    && speciesDetailWxml.includes('related-thumb'),
  '花材详情页相关花束区块标题正确且封面使用 aspectFill 铺满');
  const searchTs = fs.readFileSync(require.resolve('../miniprogram/pkg-guanghua/pages/search/index.ts'), 'utf8');
  assert.ok(searchTs.includes('养宠|猫|狗|宠物'), '搜索页仍支持搜养宠/猫狗');
  for (const tile of wall.data.tiles) {
    assert.ok(tile.meaningShort && tile.meaningShort.length >= 4 && tile.meaningShort.length <= 6, tile.id);
    assert.ok(tile.name && tile.imageUrl);
    assert.ok(!('petSafe' in tile), '花材卡片不再携带猫狗绿点标记');
  }

  const api = load('services/species');
  const all = await api.listSpecies();
  const bouquets = await catalog.listBouquets();
  assert.equal(new Set(all.map(sp => sp.id)).size, 18);
  for (const sp of all) {
    assert.ok(sp.peakMonths.length && sp.peakMonths.every(m => Number.isInteger(m) && m >= 1 && m <= 12));
    assert.ok(sp.buyingTips.length && sp.rescueTips.length && sp.vaseStyling);
    assert.equal(sp.careSteps.length, 3);
    assert.ok(sp.meaningShort.length >= 4 && sp.meaningShort.length <= 6, sp.id + ' meaningShort');
    assert.ok(sp.story.length >= 35 && sp.story.length <= 65, sp.id + ' story');
    assert.ok(sp.zodiac.length >= 3, sp.id + ' zodiac');
    assert.ok(sp.birthMonth.length >= 4, sp.id + ' birthMonth');
    assert.ok(sp.giftFor.length >= 2 && sp.giftFor.length <= 3 && sp.giftFor.every(Boolean), sp.id + ' giftFor');
    const ids = bouquets.filter(b => b.speciesIds.includes(sp.id)).map(b => b.id);
    assert.ok(ids.length, sp.name);
    assert.deepEqual(sp.relatedBouquetIds, ids);
  }

  // P0/P1 养宠安全独立断言：petSafe:true 的花束必须 100% 真实猫狗友好
  const speciesById = new Map(all.map(sp => [sp.id, sp]));
  const cakePeach = bouquets.find(b => b.id === 'cake-peach');
  assert.equal(cakePeach.petSafe, false, 'cake-peach 含满天星/银叶菊等高风险花材，不得标为养宠友好');
  const petSafeBouquets = bouquets.filter(b => b.petSafe === true);
  assert.ok(petSafeBouquets.length >= 2, '至少需要 2 款真实 100% 猫狗友好花束');
  const unsafeFlowerNames = [
    ...all.filter(sp => !sp.petSafe).map(sp => sp.name),
    '满天星',
    '银叶菊',
  ];
  for (const bouquet of petSafeBouquets) {
    assert.ok(bouquet.stems.length > 0, bouquet.id + ' 的 stems 不能为空');
    const stemSpeciesIds = new Set();
    for (const stem of bouquet.stems) {
      if (stem.role === 'wrapping') continue;
      assert.ok(stem.speciesId, bouquet.id + ' 非包装花材必须登记 speciesId: ' + stem.name);
      const sp = speciesById.get(stem.speciesId);
      assert.ok(sp, bouquet.id + ' 含未登记花材: ' + stem.speciesId);
      assert.equal(sp.petSafe, true, bouquet.id + ' 含非猫狗安全花材: ' + sp.name);
      assert.equal(stem.petSafe, true, bouquet.id + ' 拆解卡未标记猫狗友好: ' + stem.name);
      assert.ok(bouquet.speciesIds.includes(sp.id), bouquet.id + ' speciesIds 缺少 ' + sp.id);
      stemSpeciesIds.add(sp.id);
      for (const unsafeName of unsafeFlowerNames) {
        assert.ok(!stem.name.includes(unsafeName), bouquet.id + ' 拆解卡混入高风险花材: ' + stem.name);
      }
    }
    assert.deepEqual([...stemSpeciesIds].sort(), [...bouquet.speciesIds].sort(),
      bouquet.id + ' 的非包装 stems 必须完整覆盖 speciesIds');
    for (const id of bouquet.speciesIds) {
      const sp = speciesById.get(id);
      assert.ok(sp, bouquet.id + ' 的 speciesIds 含未登记花材: ' + id);
      assert.equal(sp.petSafe, true, bouquet.id + ' 的 speciesIds 含非安全花材: ' + id);
      assert.ok(sp.relatedBouquetIds.includes(bouquet.id), sp.id + ' relatedBouquetIds 缺少 ' + bouquet.id);
    }
    const relatedSpeciesIds = all
      .filter(sp => sp.relatedBouquetIds.includes(bouquet.id))
      .map(sp => sp.id)
      .sort();
    assert.deepEqual([...bouquet.speciesIds].sort(), relatedSpeciesIds,
      bouquet.id + ' speciesIds 与 species.relatedBouquetIds 必须双向一致');
    const copyText = [
      bouquet.name, bouquet.shortName, bouquet.stemsSummary, bouquet.badgeText,
      ...Object.values(bouquet.recipeSummary),
    ].join(' ');
    for (const unsafeName of unsafeFlowerNames) {
      assert.ok(!copyText.includes(unsafeName), bouquet.id + ' 文案混入非安全花材: ' + unsafeName);
    }
  }

  // 花鉴 7 个时令分类全部命中非空，且与纯筛选函数结果一致
  const categoryCounts = {};
  for (const item of seasonApi.HUAJIAN_SEASON_TABS) {
    wall.onCategory(tap({ key: item.key }));
    assert.equal(wall.data.category, item.key);
    assert.equal(wall.data.scrollIntoTabId, 'season-tab-' + item.key);
    assert.ok(wall.data.tiles.length > 0, '花鉴时令分类非空: ' + item.key);
    const expected = seasonApi.filterSpeciesBySeason(all, item.key).map(sp => sp.id);
    assert.deepEqual(wall.data.tiles.map(t => t.id), expected, '花鉴时令分类命中: ' + item.key);
    categoryCounts[item.key] = wall.data.tiles.length;
  }
  assert.equal(categoryCounts.all, 18);
  for (const key of ['spring', 'summer', 'autumn', 'winter', 'evergreen']) {
    assert.ok(categoryCounts[key] >= 5, '时令分类至少命中 5 种: ' + key + '=' + categoryCounts[key]);
  }
  const idsOf = key => seasonApi.filterSpeciesBySeason(all, key).map(sp => sp.id);
  for (const id of ['tulip', 'peony', 'ranunculus', 'spiraea', 'pieris', 'camellia', 'rose']) {
    assert.ok(idsOf('spring').includes(id), '春花包含 ' + id);
  }
  for (const id of ['hydrangea', 'sunflower', 'enkianthus', 'chamomile', 'lisianthus', 'eucalyptus']) {
    assert.ok(idsOf('summer').includes(id), '夏花包含 ' + id);
  }
  for (const id of ['nandina', 'lisianthus', 'sunflower', 'eucalyptus', 'olive', 'rose']) {
    assert.ok(idsOf('autumn').includes(id), '秋韵包含 ' + id);
  }
  for (const id of ['camellia', 'orchid', 'nandina', 'tulip', 'spiraea', 'carnation', 'olive']) {
    assert.ok(idsOf('winter').includes(id), '冬枝包含 ' + id);
  }
  for (const id of ['rose', 'carnation', 'lisianthus', 'orchid', 'eucalyptus', 'olive']) {
    assert.ok(idsOf('evergreen').includes(id), '四季常有包含 ' + id);
  }

  // 「热门」固定经典热门，不随四季流雾主题切换而跳变
  wall.onCategory(tap({ key: 'hot' }));
  const hotExpected = seasonApi.filterSpeciesBySeason(all, 'hot').map(sp => sp.id);
  assert.ok(hotExpected.length >= 8 && hotExpected.length <= 10, '热门精选 8–10 种');
  for (const id of ['rose', 'peony', 'tulip', 'eucalyptus', 'pieris', 'hydrangea', 'sunflower', 'lisianthus']) {
    assert.ok(hotExpected.includes(id), '热门包含经典花材 ' + id);
  }
  const hotBySeason = {};
  for (const season of ['spring', 'summer', 'autumn', 'winter']) {
    app.setSeason(season);
    await wall.onShow();
    const ids = wall.data.tiles.map(t => t.id);
    assert.ok(ids.length > 0, '热门非空: ' + season);
    assert.deepEqual(ids, hotExpected, '热门筛选固定稳定: ' + season);
    hotBySeason[season] = ids.join(',');
  }
  assert.equal(new Set(Object.values(hotBySeason)).size, 1, '热门在不同季节皮肤下结果完全一致');
  app.setSeason('spring');
  await wall.onShow();
  assert.deepEqual(wall.data.tiles.map(t => t.id), hotExpected);

  // 切换时令分类时如已滚动则平滑回顶
  wall.onPageScroll({ scrollTop: 80 });
  assert.equal(wall.data.navSolid, true);
  const scrollBefore = pageScrolls.length;
  wall.onCategory(tap({ key: 'all' }));
  assert.equal(wall.data.category, 'all');
  assert.equal(wall.data.tiles.length, 18);
  assert.equal(pageScrolls.length, scrollBefore + 1, '切换分类时平滑回顶');
  assert.deepEqual(pageScrolls[scrollBefore], { scrollTop: 0, duration: 180 });
  pageScrolls.pop();
  assert.equal(wall.data.navSolid, false);
  wall.onReset();
  assert.equal(wall.data.category, 'all');
  assert.equal(wall.data.tiles.length, 18);

  // 3) 挑花 5 个金刚区入口：命中非空、再次点击取消、与形态组合、空态重置
  await home.onLoad();
  await tick();
  assert.equal(home.data.bouquets.length, 14);
  const springMonths = [3, 4, 5];
  const expectedKing = {
    hot: bouquets.filter(b => /爆款|人气|热推|热选/.test(b.badgeText)).map(b => b.id),
    season: bouquets.filter(b => b.speciesIds.some(id => {
      const sp = all.find(s => s.id === id);
      return sp && sp.peakMonths.some(m => springMonths.includes(m));
    })).map(b => b.id),
    gift: bouquets.filter(b => b.subFilters.includes('gift') || /礼|生日|送|闺蜜/.test(b.badgeText)).map(b => b.id),
    budget: bouquets.filter(b => b.priceMax <= 260).map(b => b.id),
    pet: bouquets.filter(b => b.petSafe).map(b => b.id),
  };
  assert.ok(expectedKing.budget.length >= 3, '百元小束至少命中 3 款');
  for (const key of ['hot', 'season', 'gift', 'budget', 'pet']) {
    assert.ok(expectedKing[key].length > 0, key);
    home.onSelectKing(tap({ key }));
    assert.equal(home.data.activeKing, key);
    assert.deepEqual(home.data.bouquets.map(b => b.id), expectedKing[key], key);
    home.onSelectKing(tap({ key }));
    assert.equal(home.data.activeKing, '');
    assert.equal(home.data.bouquets.length, 14);
  }
  home.onSelectForm(tap({ form: 'bag' }));
  home.onSelectKing(tap({ key: 'budget' }));
  assert.deepEqual(home.data.bouquets.map(b => b.id), ['peony-hydrangea', 'sunflower-bag']);
  home.onSelectKing(tap({ key: 'budget' }));
  home.onSelectForm(tap({ form: 'mini' }));
  home.onSelectKing(tap({ key: 'hot' }));
  assert.equal(home.data.bouquets.length, 0, '空组合显示空态');
  home.onResetFilters();
  assert.equal(home.data.activeForm, 'all');
  assert.equal(home.data.activeKing, '');
  assert.equal(home.data.bouquets.length, 14);

  // 4) 花材详情：花语故事 / 买养百科 双面切换与数据完整
  const detail = page('species-detail');
  await detail.onLoad({ id: 'pieris' });
  assert.equal(detail.data.months.length, 12);
  assert.equal(detail.data.months.filter(m => m.current).length, 1);
  assert.ok(detail.data.foliage && detail.data.related[0].id === 'hydrangea-table');
  assert.equal(detail.data.activeTab, 'story');
  assert.equal(detail.data.storyQuote, '静谧守望');
  assert.ok(detail.data.storyBody.includes('白色小铃'));
  assert.deepEqual(detail.data.archive.giftFor, ['乔迁新居', '书房清供', '长久陪伴']);
  assert.ok(detail.data.attrs.scent && detail.data.attrs.vaseLife && detail.data.attrs.careLevel);
  detail.onSwitchTab(tap({ tab: 'care' }));
  assert.equal(detail.data.activeTab, 'care');
  detail.onSwitchTab(tap({ tab: 'story' }));
  assert.equal(detail.data.activeTab, 'story');
  await detail.onLoad({ id: 'rose' });
  assert.equal(detail.data.storyQuote, '炽热偏爱');
  assert.equal(detail.data.archive.zodiac, '金牛座 · 天秤座');
  assert.equal(detail.data.archive.birthMonth, '六月诞生花');
  assert.deepEqual(detail.data.archive.giftFor, ['恋人告白', '纪念日', '重要偏爱']);
  detail.onSwitchTab(tap({ tab: 'care' }));
  assert.equal(detail.data.activeTab, 'care');
  await detail.onLoad({ mode: 'stem', bouquetId: 'lychee', stemId: 'wrapping' });
  assert.ok(detail.data.wrapping && !detail.data.months.length);
  assert.equal(detail.data.archive, null);
  assert.equal(detail.data.attrs.careLevel, '无需养护');

  // 5) 搜索支持星座 / 诞生月 / 花语 / 赠礼场景
  const searchPage = page('pkg-guanghua/pages/search');
  for (const keyword of ['养宠', '猫狗友好', '水养绿枝', '马醉木', '温柔百搭']) {
    searchPage.setData({ keyword });
    await searchPage.runSearch();
    const matches = searchPage.data.speciesResults;
    assert.ok(matches.length);
    if (/猫|宠/.test(keyword)) assert.deepEqual(matches.map(t => t.id), all.filter(sp => sp.petSafe).map(sp => sp.id));
    if (keyword === '水养绿枝') assert.equal(matches.length, 6);
  }
  for (const [keyword, expected] of [
    ['金牛座', ['rose', 'peony', 'carnation', 'ranunculus']],
    ['六月', ['rose', 'hydrangea']],
    ['送妈妈', ['rose', 'camellia', 'carnation', 'hydrangea', 'nandina', 'sunflower', 'orchid']],
    ['感恩致谢', ['carnation']],
    ['闺蜜', ['tulip', 'ranunculus', 'lisianthus']],
    ['炽热偏爱', ['rose']],
    ['古希腊', ['rose']],
  ]) {
    searchPage.setData({ keyword });
    await searchPage.runSearch();
    assert.deepEqual(searchPage.data.speciesResults.map(t => t.id), expected, keyword);
  }

  // 6) 我的：四季流雾移入设置弹层，并通过弹层触发全站换季
  const wodeWxml = fs.readFileSync(require.resolve('../miniprogram/pages/wode/index.wxml'), 'utf8');
  const wodeWxss = fs.readFileSync(require.resolve('../miniprogram/pages/wode/index.wxss'), 'utf8');
  assert.ok(!wodeWxml.includes('season-switcher') && !wodeWxss.includes('.season-switcher'));
  assert.ok(wodeWxml.includes('bind:seasonchange="onSwitchSeason"'));
  const sheet = component('components/settings-sheet');
  assert.ok(sheet.properties.seasons && sheet.properties.currentSeason && sheet.properties.currentSeasonLabel);
  let sheetEvent;
  const sheetCtx = {
    properties: { currentSeason: 'spring' },
    triggerEvent(name, detail) { sheetEvent = { name, detail }; },
  };
  sheet.methods.seasonChange.call(sheetCtx, tap({ season: 'summer' }));
  assert.deepEqual(sheetEvent, { name: 'seasonchange', detail: { season: 'summer' } });
  let unchanged = false;
  sheetCtx.properties.currentSeason = 'summer';
  sheetCtx.triggerEvent = () => { unchanged = true; };
  sheet.methods.seasonChange.call(sheetCtx, tap({ season: 'summer' }));
  assert.equal(unchanged, false, '重复选择当前季节不重复触发');
  const sheetWxml = fs.readFileSync(require.resolve('../miniprogram/components/settings-sheet/index.wxml'), 'utf8');
  assert.ok(sheetWxml.includes('四季流雾') && sheetWxml.includes('aria-pressed'));

  const me = page('pages/wode');
  me.getTabBar = bar;
  me.onShow();
  calls.length = 0;
  me.onSwitchSeason({ currentTarget: { dataset: {} }, detail: sheetEvent.detail });
  assert.equal(app.globalData.season, 'summer');
  assert.equal(store.get(STORAGE_KEYS.SEASON), 'summer');
  assert.equal(me.data.currentSeason, 'summer');
  assert.equal(me.data.seasonClass, 'season-summer');
  assert.equal(me.data.currentSeasonLabel, '夏 · 晴空薄荷');
  assert.deepEqual(calls, [[2, 'summer']]);
  await home.onShow();
  assert.equal(home.data.seasonClass, 'season-summer');
  home.onSelectKing(tap({ key: 'season' }));
  const summerMonths = [6, 7, 8];
  assert.deepEqual(home.data.bouquets.map(b => b.id), bouquets.filter(b => b.speciesIds.some(id => {
    const sp = all.find(s => s.id === id);
    return sp && sp.peakMonths.some(m => summerMonths.includes(m));
  })).map(b => b.id));
  home.onResetFilters();
  await wall.onShow();
  assert.equal(wall.data.seasonClass, 'season-summer');
  wall.onCategory(tap({ key: 'hot' }));
  assert.deepEqual(wall.data.tiles.map(t => t.id),
    seasonApi.filterSpeciesBySeason(all, 'hot').map(sp => sp.id));
  assert.deepEqual(wall.data.tiles.map(t => t.id), hotExpected);
  wall.onCategory(tap({ key: 'all' }));
  assert.deepEqual(calls, [[2, 'summer'], [1, 'summer'], [0, 'summer']]);
  me.onSwitchSeason({ currentTarget: { dataset: {} }, detail: { season: 'spring' } });
  assert.equal(app.globalData.season, 'spring');
  assert.equal(store.get(STORAGE_KEYS.SEASON), 'spring');
}

async function browse() {
  const home = page('pages/tiaohua');
  let viewportTop = 0;
  home.createSelectorQuery = () => ({
    selectViewport() { return this; },
    scrollOffset(callback) { return { exec: () => callback({ scrollTop: viewportTop }) }; },
  });
  for (const [windowWidth, statusBarHeight, top, width, right] of [[375, 20, 26, 87, 365], [430, 59, 63, 92, 418]]) {
    wx.getWindowInfo = () => ({ windowWidth, statusBarHeight });
    wx.getMenuButtonBoundingClientRect = () => ({ top, height: 32, width, right });
    home.onResize();
    assert.equal((home.data.statusBarHeight + home.data.searchRowHeight) / 2, top + 16);
    assert.equal(home.data.tabsHeight, 44);
    assert.equal(home.data.headerHeight, home.data.searchRowHeight + home.data.tabsHeight);
    assert.equal(right - width - (windowWidth - home.data.searchRight), 9);
  }
  delete wx.getWindowInfo;
  delete wx.getMenuButtonBoundingClientRect;
  home.onShow();
  await home.onLoad();
  await tick();
  assert.equal(home.data.bouquets.length, 14);
  const initialHeaderHeight = home.data.headerHeight;
  for (const [scrollTop, solid] of [[-5, false], [5, false], [10, false], [11, true], [1910, true], [12, true], [10, false]]) {
    home.onPageScroll({ scrollTop });
    assert.equal(home.data.navSolid, solid);
    assert.equal(home.data.headerHeight, initialHeaderHeight, '上滑和回顶不改动顶栏占位');
  }
  function verifyReset() {
    assert.deepEqual(pageScrolls.shift(), { scrollTop: 0, duration: 180 });
    assert.equal(home.lastScrollTop, 0);
    assert.equal(home.data.navSolid, false);
    home.onPageScroll({ scrollTop: 32 });
    assert.equal(home.data.navSolid, false, '回顶中间帧不能重新显示遮罩');
    home.onPageScroll({ scrollTop: 0 });
    assert.equal(home.data.navSolid, false);
    assert.equal(home.lastScrollTop, 0);
  }
  home.onPageScroll({ scrollTop: 20 });
  home.onSelectKing(tap({ key: 'gift' }));
  verifyReset();
  assert.equal(home.data.activeKing, 'gift');
  assert.ok(home.data.bouquets.length > 0 && home.data.bouquets.length < 14);
  home.onSelectKing(tap({ key: 'gift' }));
  assert.equal(home.data.activeKing, '');
  assert.equal(home.data.bouquets.length, 14);
  home.onSelectKing(tap({ key: 'gift' }));
  assert.equal(pageScrolls.length, 0, '已在顶部时不重复回顶');
  home.onSelectKing(tap({ key: 'gift' }));
  home.onPageScroll({ scrollTop: 70 });
  home.onSelectForm(tap({ form: 'bouquet' }));
  verifyReset();
  assert.equal(home.data.activeKing, '');
  assert.equal(home.data.bouquets.length, 5);
  home.onPageScroll({ scrollTop: 80 });
  assert.equal(home.data.navSolid, true);
  assert.deepEqual(home.data.formTabs, catalog.getFormTabs());
  const allBouquets = await catalog.listBouquets();
  for (const { id } of home.data.formTabs.slice(2)) {
    home.onSelectForm(tap({ form: id }));
    if (id === 'bucket') verifyReset();
    assert.equal(home.data.scrollIntoTabId, 'form-tab-' + id);
    assert.deepEqual(home.data.bouquets.map(item => item.id),
      allBouquets.filter(item => item.form === id).map(item => item.id));
  }
  assert.equal(home.data.activeForm, 'mini');
  home.onPageScroll({ scrollTop: 80 });
  home.onSelectForm(tap({ form: 'all' }));
  verifyReset();
  viewportTop = 160;
  home.onShow();
  assert.equal(home.data.navSolid, true);
  viewportTop = 0;
  home.onShow();
  assert.equal(home.data.navSolid, false, '切回首页后按实际位置关闭遮罩');
  assert.equal(home.data.bouquets.length, 14);
  home.catalog = allBouquets.filter(item => item.form !== 'mini');
  home.onSelectForm(tap({ form: 'mini' }));
  assert.equal(home.data.catalogReady, true);
  assert.equal(home.data.bouquets.length, 0);
  home.onSelectForm(tap({ form: 'all' }));
  assert.equal(home.data.scrollIntoTabId, 'form-tab-all');
  assert.equal(home.data.bouquets.length, home.catalog.length);
  const forms = page('form-category');
  await forms.onLoad({ form: 'all', openDir: '1' });
  assert.equal(forms.data.bouquets.length, 14);
  for (const form of forms.data.directory) {
    forms.onSelectForm(tap({ form: form.id }));
    assert.ok(forms.data.bouquets.length);
    assert.equal(forms.data.bouquets.length, (await catalog.listBouquets({ keyword: form.name })).length);
  }
  for (const item of await catalog.listBouquets()) {
    const detail = page('bouquet-detail');
    await detail.onLoad({ id: item.id });
    assert.deepEqual(detail.data.materials.map(m => m.content), Object.values(item.recipeSummary));
    assert.equal(detail.data.gallery.length, item.explodedImageKey ? 2 : 1);
    assert.ok(detail.data.stems.length);
    if (!item.stems.length) assert.ok(detail.data.stems.every(stem => item.speciesIds.includes(stem.id)));
  }
  const species = page('species-detail');
  await species.onLoad({ id: 'rose' });
  species.onSeeAll();
  assert.ok(species.data.expanded);
  assert.equal(species.data.related.length, (await catalog.listBouquets({ speciesId: 'rose' })).length);
}

async function search() {
  const s = page('pkg-guanghua/pages/search');
  const query = keyword => { s.onInput(field('keyword', keyword)); return s.runSearch(); };
  for (const [term, count] of [['手捧花', 5], ['花盒', 2], ['桌花', 1], ['郁金香 手捧花', 1]]) {
    await query(term);
    assert.equal(s.data.bouquetResults.length, count, term);
  }
  for (const keyword of ['莫奈', '生日', '送妈妈', '尤加利']) {
    await query(keyword);
    assert.ok(s.data.bouquetResults.length, keyword);
  }
  await query('月球测试');
  assert.ok(s.data.empty);
  assert.equal(s.data.suggestions.length, 3);
  await Promise.all([query('月球测试'), query('郁金香')]);
  assert.ok(!s.data.empty && s.data.speciesResults.some(sp => sp.id === 'tulip'));
  const pending = query('生日');
  s.onClear();
  await pending;
  assert.equal(s.data.bouquetResults.length, 0);
  assert.ok(s.data.focus);
}

async function advisor() {
  const ai = page('ai-advisor');
  ai.onLoad();
  await tick();
  assert.deepEqual(ai.data.messages.map(m => m.role), ['bot']);
  const send = text => ai.requestReply([...ai.data.messages, { id: text, role: 'user', text }]);
  await send(ai.data.quickPrompts[0].userMessage);
  const first = ai.data.messages.at(-1);
  const id = first.cards[0].id;
  assert.ok(first.greetingCard);
  await send(ai.data.rewrite);
  const rewrite = ai.data.messages.at(-1);
  assert.notEqual(first.greetingCard, rewrite.greetingCard);
  assert.equal(rewrite.reuseCards[0].id, id);
  const params = () => Object.fromEntries(route.split('?')[1].split('&').map(kv => kv.split('=')));
  ai.onPickCard(tap({ id, message: rewrite.id, action: 'recipe' }));
  assert.equal((await openRecipe(params())).data.recipe.greeting, rewrite.greetingCard);
  ai.onPickCard(tap({ id, message: first.id, action: 'detail' }));
  const detail = page('bouquet-detail');
  await detail.onLoad(params());
  detail.onOpenRecipeCard();
  assert.equal((await openRecipe(params())).data.recipe.greeting, first.greetingCard);
  ai.onUnload();
}

// 同时记录文字和图片绘制范围，检查长备注的高度与图片比例。
async function renderedText(recipe) {
  const lines = [];
  const ctx = {
    measureText: text => ({ width: Array.from(text).length * parseInt(ctx.font.match(/\d+/)[0]) }),
    fillText(text, x, y) {
      assert.ok(y > 0 && y + 12 <= canvas.height / 2, text);
      const w = ctx.measureText(text).width;
      assert.ok(ctx.textAlign === 'right' ? x - w >= 0 : x + w <= canvas.width / 2, text);
      lines.push(text);
    },
    drawImage(image, x, y, w, h) {
      assert.ok(Math.abs(w / h - image.width / image.height) < 0.001);
    },
    createRadialGradient: () => ({ addColorStop() {} }),
    scale() {}, save() {}, restore() {}, arc() {}, arcTo() {}, moveTo() {},
    beginPath() {}, closePath() {}, clip() {}, fill() {}, stroke() {},
  };
  const canvas = {
    getContext: () => ctx,
    createImage: () => ({ width: 480, height: 720, set src(url) { this.onload(); } }),
  };
  await renderRecipeCardToTempFile(canvas, recipe);
  return lines.join('');
}

async function recipes() {
  const initial = await account.listSavedBouquets();
  const id = 'tulip-cream';
  const saved = async () => (await account.listSavedBouquets()).find(item => item.bouquetId === id);
  const draft = await openRecipe({ bouquetId: id });
  draft.onFieldInput(field('budget', '260 元'));
  assert.ok(alertEnabled);
  assert.equal(await saved(), undefined);
  keepDraft = false;
  await draft.onBack();
  assert.equal(backCount, 1);
  assert.equal(await saved(), undefined);
  const next = await openRecipe({ bouquetId: id });
  next.onFieldInput(field('pickupTime', '周六下午三点'));
  keepDraft = true;
  await next.onBack();
  assert.equal(backCount, 2);
  assert.equal((await saved()).pickupTime, '周六下午三点');
  const card = await openRecipe({ source: 'saved', bouquetId: id });
  card.onFieldInput(field('budget', '2'));
  card.onFieldInput(field('budget', '260 元'));
  card.onFieldInput(field('customNote', '奶白包装'));
  card.onFieldInput(field('greeting', '愿天天有花'));
  await card.pendingWrite;
  card.onCopyRecipeText();
  const png = await renderedText(card.data.recipe);
  for (const label of [...card.data.notes, '愿天天有花']) {
    assert.ok(clipboard.includes(label) && png.includes(label), label);
  }
  card.clearGreeting();
  await card.onSwitch(tap({ id: initial[0].bouquetId }));
  assert.equal(card.data.recipe.bouquetId, initial[0].bouquetId);
  await card.onSwitch(tap({ id }));
  const again = await openRecipe({ source: 'saved', bouquetId: id });
  assert.equal(again.data.recipe.greeting, '');
  assert.equal(again.data.recipe.budget, '260 元');
  again.onCopyRecipeText();
  assert.ok(!clipboard.includes('贺卡'));
  assert.ok(!(await renderedText(again.data.recipe)).includes('贺卡'));
  const long = await catalog.getRecipeCardByBouquetId('lychee', {
    customNote: '花'.repeat(200), greeting: '春'.repeat(120), selectedPrefs: catalog.getRecipePrefOptions(),
  });
  const exported = await renderedText(long);
  assert.ok(exported.includes(long.customNote) && exported.includes(long.greeting));
  await again.onRemove();
  assert.equal(await saved(), undefined);
  await again.onUndo();
  assert.equal((await saved()).customGreeting, '');
  const suggestion = await openRecipe({ bouquetId: id, greeting: encodeURIComponent('第二句祝福') });
  suggestion.onFieldInput(field('budget', '300 元'));
  await suggestion.pendingWrite;
  assert.equal((await saved()).customGreeting, '');
  assert.ok(suggestion.data.suggested);
  await suggestion.saveDraft();
  assert.equal((await saved()).customGreeting, '第二句祝福');
  const write = wx.setStorageSync;
  wx.setStorageSync = () => { throw Error('存储空间不足'); };
  suggestion.onFieldInput(field('customNote', '请用纸袋'));
  await suggestion.pendingWrite;
  assert.ok(suggestion.data.writeFailed && suggestion.data.unsaved);
  wx.setStorageSync = write;
  assert.ok(await suggestion.saveDraft());
  assert.equal((await saved()).customNote, '请用纸袋');
  assert.equal((await account.listSavedBouquets()).length, initial.length + 1);
  const session = store.get(STORAGE_KEYS.SESSION);
  store.set(STORAGE_KEYS.SESSION, { isLoggedIn: false });
  const guest = await openRecipe({ bouquetId: 'daisy-mini' });
  guest.onFieldInput(field('budget', '100 元'));
  await guest.saveDraft();
  assert.ok(route.endsWith('/login/index'));
  assert.equal((await account.listSavedBouquets()).length, initial.length + 1);
  store.set(STORAGE_KEYS.SESSION, session);
  guest.onShow();
  await tick();
  assert.ok(guest.data.saved && !guest.data.unsaved);
}

async function withStorageFull(run) {
  const write = wx.setStorageSync;
  wx.setStorageSync = () => { throw Error('存储空间不足'); };
  try { await run(); } finally { wx.setStorageSync = write; }
}

async function profileAndLogin() {
  const editor = page('pkg-wode/pages/profile-edit');
  await editor.refresh();
  const before = editor.data.profile;
  editor.onBioInput(field('bio', '喜欢浅蓝绣球'));
  editor.onPickCity(tap({ city: '杭州 · 西湖' }));
  const toast = wx.showToast;
  const messages = [];
  wx.showToast = ({ title }) => messages.push(title);
  try {
    await withStorageFull(async () => {
      await editor.onSaveProfile();
      assert.ok(editor.data.dirty && !editor.data.saving);
      assert.equal(messages.at(-1), '保存失败，草稿已保留');
      assert.deepEqual((await account.getUserSession()).profile, before);
      await assert.rejects(account.logout());
      assert.ok((await account.getUserSession()).isLoggedIn);
    });
    await editor.onSaveProfile();
    assert.equal(messages.at(-1), '资料已保存');
    assert.ok(!editor.data.dirty);
    await account.logout();
    const guest = await account.getUserSession();
    assert.equal(guest.profile, null);
    assert.ok(!guest.accessToken && !guest.lastProfile);
    const login = page('pkg-wode/pages/login');
    login.onNicknameInput(field('nickname', before.nickname));
    await login.onOpenIdLogin();
    assert.ok(login.data.policyError);
    login.onTogglePolicy();
    await withStorageFull(async () => {
      await login.onOpenIdLogin();
      assert.ok(login.data.policyError);
      assert.ok(!(await account.getUserSession()).isLoggedIn);
    });
    await login.onOpenIdLogin();
    const { profile } = await account.getUserSession();
    assert.equal(profile.avatarKey, before.avatarKey);
    assert.equal(profile.city, '杭州 · 西湖');
    assert.equal(profile.bio, '喜欢浅蓝绣球');
  } finally { wx.showToast = toast; }
}

async function guestMerge() {
  const id = 'lychee';
  const options = { bouquetId: id };
  const saved = async () => (await account.listSavedBouquets()).find(item => item.bouquetId === id);
  const card = await openRecipe(options);
  card.onFieldInput(field('pickupTime', '周六下午三点'));
  card.onFieldInput(field('customNote', '奶白包装'));
  card.onFieldInput(field('greeting', '生日快乐，妈妈！'));
  card.onTogglePref(tap({ label: '不要百合/浓香' }));
  await card.pendingWrite;
  const original = await saved();
  async function resume(guest) {
    await guest.saveDraft();
    assert.ok(route.endsWith('/login/index'));
    await account.loginWithWeChatOpenId({ nickname: '小花', policyAgreed: true });
    guest.onShow();
    await tick();
    assert.ok(guest.data.saved && !guest.data.unsaved);
  }

  await account.logout();
  const guest = await openRecipe(options);
  assert.equal(guest.data.recipe.customNote, '');
  guest.onFieldInput(field('budget', '260 元'));
  assert.deepEqual(await saved(), original);
  await resume(guest);
  assert.deepEqual(await saved(), { ...original, budget: '260 元' });
  assert.equal(guest.data.recipe.greeting, original.customGreeting);

  await account.logout();
  const untouched = await openRecipe({ ...options, greeting: encodeURIComponent('仅供预览') });
  await resume(untouched);
  assert.deepEqual(await saved(), { ...original, budget: '260 元' });
  assert.ok(untouched.data.suggested);
  await account.logout();
  const clearing = await openRecipe(options);
  clearing.clearGreeting();
  clearing.onTogglePref(tap({ label: '包装选雾面奶白' }));
  await resume(clearing);
  const result = await saved();
  assert.equal(result.customGreeting, '');
  assert.deepEqual(result.selectedPrefs, [...original.selectedPrefs, '包装选雾面奶白']);
  assert.equal(result.pickupTime, original.pickupTime);
  assert.equal((await account.listSavedBouquets()).filter(r => r.bouquetId === id).length, 1);
}

async function greetingRetry() {
  const id = 'lychee';
  const saved = async () => (await account.listSavedBouquets()).find(item => item.bouquetId === id);
  const previous = await saved();
  const card = await openRecipe({ bouquetId: id, greeting: encodeURIComponent('仅供预览') });
  await withStorageFull(async () => {
    card.onFieldInput(field('budget', '300 元'));
    await card.pendingWrite;
    assert.ok(card.data.writeFailed && card.data.suggested);
    assert.equal(await card.saveDraft(), false);
  });
  assert.ok(await card.saveDraft());
  assert.deepEqual(await saved(), { ...previous, budget: '300 元' });
  assert.ok(card.data.suggested && !card.data.writeFailed);
  await withStorageFull(async () => assert.equal(await card.saveDraft(), false));
  assert.ok(await card.saveDraft());
  assert.equal((await saved()).customGreeting, '仅供预览');
  assert.ok(!card.data.suggested);
}

(async () => {
  for (const test of [tabMist, huajian, browse, search, advisor, recipes, profileAndLogin, guestMerge, greetingRetry]) {
    await test();
    console.log('✓ ' + test.name);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
