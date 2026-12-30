// 在独立进程中模拟小程序页面，只使用内存中的测试收藏，不读写开发者工具数据。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const nodePath = require('node:path');
const ts = require('typescript');
const { checkMiniUi } = require('./check-mini-ui.cjs');

const MP_SRC_ROOT = nodePath.resolve(__dirname, '../miniprogram');
const REQUIRE_ASYNC_SHIM = "if(typeof require==='function'&&!require.async){require.async=(s)=>Promise.resolve().then(()=>{try{return require(s);}catch(e){if(s.endsWith('.js'))return require(s.slice(0,-3));throw e;}});}\n";
const origModuleCompile = Module.prototype._compile;
Module.prototype._compile = function compileWithRequireAsync(content, filename) {
  if (typeof filename === 'string' && filename.startsWith(MP_SRC_ROOT)) {
    const patched = content.startsWith('"use strict";')
      ? '"use strict";\n' + REQUIRE_ASYNC_SHIM + content.slice('"use strict";'.length)
      : REQUIRE_ASYNC_SHIM + content;
    return origModuleCompile.call(this, patched, filename);
  }
  return origModuleCompile.call(this, content, filename);
};

require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  module._compile(outputText, filename);
};

const store = new Map();
const pageScrolls = [];
let route, redirectRoute, alertEnabled, keepDraft, backCount = 0;
let previewCall;
const albumWrites = [];
const sharePaths = [];
let albumShouldFail = false;
let pageStackLength = 2;
global.wx = {
  getStorageInfoSync: () => ({ keys: [...store.keys()] }),
  getStorageSync: key => structuredClone(store.get(key)),
  setStorageSync: (key, value) => store.set(key, structuredClone(value)),
  removeStorageSync: key => store.delete(key),
  showToast() {},
  pageScrollTo(options) { pageScrolls.push(options); },
  reLaunch: ({ url }) => { route = url; },
  navigateTo: ({ url }) => { route = url; },
  redirectTo: ({ url }) => { redirectRoute = url; route = url; },
  navigateBack: () => { backCount++; },
  previewImage: options => { previewCall = options; },
  saveImageToPhotosAlbum: ({ filePath }) => {
    if (albumShouldFail) return Promise.reject(new Error('相册写入失败'));
    albumWrites.push(filePath);
    return Promise.resolve();
  },
  showShareImageMenu: ({ path, success }) => {
    sharePaths.push(path);
    success?.();
  },
  openSetting: async () => ({ authSetting: { 'scope.writePhotosAlbum': true } }),
  enableAlertBeforeUnload: () => { alertEnabled = true; },
  disableAlertBeforeUnload: () => { alertEnabled = false; },
  showModal: async () => ({ confirm: keepDraft, cancel: !keepDraft }),
  getImageInfo: ({ src, success }) => success({ width: 480, height: 720, type: src.endsWith('.png') ? 'png' : 'jpeg' }),
  canvasToTempFilePath: ({ success }) => success({ tempFilePath: 'memory.png' }),
  // 离线 Mock 进程严禁触发任何 wx.cloud 调用
  cloud: {
    init() { throw new Error('Mock 模式严禁调用 wx.cloud.init()'); },
    callFunction() { throw new Error('Mock 模式严禁调用 wx.cloud.callFunction()'); },
    downloadFile() { throw new Error('Mock 模式严禁调用 wx.cloud.downloadFile()'); },
    uploadFile() { throw new Error('Mock 模式严禁调用 wx.cloud.uploadFile()'); },
  },
};
const app = {
  globalData: { season: 'spring' },
  setSeason(value) {
    this.globalData.season = value;
    wx.setStorageSync('flora_season_v1', value);
  },
};
global.getApp = () => app;
global.getCurrentPages = () => Array.from({ length: pageStackLength }, () => ({}));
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
const { renderRecipeCardToTempFile } = load('pkg-tiaohua/utils/recipe-canvas');
const tap = dataset => ({ currentTarget: { dataset } });
const field = (key, value) => ({ ...tap({ field: key }), detail: { value } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function applySetDataPatch(target, changes) {
  for (const [key, value] of Object.entries(changes || {})) {
    const arrMatch = /^([a-zA-Z0-9_]+)\[(\d+)\]$/.exec(key);
    if (arrMatch) {
      const arrKey = arrMatch[1];
      const idx = Number(arrMatch[2]);
      if (!Array.isArray(target[arrKey])) target[arrKey] = [];
      target[arrKey][idx] = value;
    } else {
      target[key] = value;
    }
  }
}

function thinPage(name) {
  const path = name.includes('/') ? name : 'pkg-tiaohua/pages/' + name;
  const file = require.resolve('../miniprogram/' + path + '/index.ts');
  delete require.cache[file];
  require(file);
  return { ...definition, setData(changes, done) { applySetDataPatch(this.data, changes); done?.(); } };
}

function page(name) {
  if (name === 'bouquet-detail' || name === 'pkg-tiaohua/pages/bouquet-detail') {
    const inst = mountComponent('pkg-tiaohua/components/overlay-bouquet-detail');
    return Object.assign(inst, {
      onLoad(opts = {}) { return this.loadBouquet(opts.id); },
      onUnload() { this.detach(); },
      onShow() { if (this.data.bouquet) this.refreshSaved(); },
      onPageScroll(e) { this.onScroll({ detail: e }); },
    });
  }
  if (name === 'species-detail' || name === 'pkg-tiaohua/pages/species-detail') {
    const inst = mountComponent('pkg-tiaohua/components/overlay-species-detail');
    Object.defineProperties(inst, {
      speciesMap: {
        get() { return this.data._speciesMap; },
        set(v) { this.data._speciesMap = v; },
      },
      petFlashTimer: {
        get() { return this.data._petFlashTimer; },
      },
    });
    return Object.assign(inst, {
      onLoad(opts = {}) { return this.loadSpecies(opts); },
      onUnload() { this.detach(); },
      onPageScroll(e) { this.onScroll({ detail: e }); },
    });
  }
  if (name === 'recipe-card' || name === 'pkg-tiaohua/pages/recipe-card') {
    const inst = mountComponent('pkg-tiaohua/components/overlay-recipe-card');
    return Object.assign(inst, {
      onLoad(opts = {}) { return this.initRecipe(opts); },
      onUnload() { this.detach(); },
      onShow() {
        if (this.data._returningFromLogin) {
          this.data._returningFromLogin = false;
          this.loadCards();
        }
      },
      onPageScroll(e) { this.onScroll({ detail: e }); },
    });
  }
  return thinPage(name);
}

async function drainPagination(p) {
  await tick();
  for (let guard = 0; guard < 30 && p.data.hasMore; guard += 1) {
    await p.onReachBottom();
    await tick();
  }
}

async function openRecipe(params) {
  const card = page('recipe-card');
  card.onLoad(params);
  await tick();
  assert.ok(card.data.ready && card.data.recipe);
  return card;
}

function mountComponent(relPath, props = {}) {
  const def = component(relPath);
  const propValues = {};
  for (const [key, spec] of Object.entries(def.properties || {})) {
    if (key in props) propValues[key] = props[key];
    else if (spec && typeof spec === 'object' && 'value' in spec) propValues[key] = structuredClone(spec.value);
    else propValues[key] = spec === Boolean ? false : spec === Number ? 0 : '';
  }
  const data = { ...structuredClone(def.data || {}), ...propValues };
  const events = [];
  const inst = {
    ...def.methods,
    properties: propValues,
    data,
    events,
    triggerEvent(name, detail) { events.push([name, detail]); },
    setData(changes, done) { applySetDataPatch(this.data, changes); done?.(); },
    attach() { def.lifetimes?.attached?.call(this); return this; },
    detach() { def.lifetimes?.detached?.call(this); },
  };
  return inst;
}

function searchComponent(props = {}) {
  return mountComponent('pkg-tiaohua/components/overlay-search', props);
}

function scenePickerComponent(props = {}) {
  return mountComponent('pkg-tiaohua/components/overlay-scene-picker', props);
}

function tabView(name) {
  const def = component('components/tab-' + name);
  const data = structuredClone(def.data);
  return {
    ...def.methods, data, targets: [], triggerEvent() {},
    createSelectorQuery() {
      return {
        select(selector) { assert.equal(selector, '.tab-scroll'); return this; },
        scrollOffset() { return { exec() {} }; },
      };
    },
    setData(changes, done) {
      if ("scrollTarget" in changes) this.targets.push([changes.scrollTarget, changes.animated]);
      applySetDataPatch(this.data, changes);
      done?.();
    },
  };
}

function shellPage(query = {}) {
  const host = page('pages/tiaohua');
  host.route = 'pages/tiaohua/index';
  const views = [];
  host.selectComponent = selector => views[Number(selector.slice(-1))] || null;
  host.setData = (patch, done) => {
    applySetDataPatch(host.data, patch);
    host.data.mounted.forEach((mounted, index) => {
      if (mounted && !views[index]) views[index] = tabView(['huajian', 'tiaohua', 'wode'][index]);
      if (mounted) views[index].data.locked = host.data.splashVisible || host.data.settingsOpen || host.data.overlayActive;
    });
    done?.();
  };
  host.onLoad(query);
  host.onShow();
  return host;
}

async function shellContracts() {
  const read = rel => fs.readFileSync(nodePath.resolve(__dirname, '../miniprogram', rel), 'utf8');
  const root = nodePath.resolve(__dirname, '../miniprogram');
  checkMiniUi(root, 'ts');
  const host = read('pages/tiaohua/index.wxml');
  const style = read('pages/tiaohua/index.wxss');
  assert.match(host, /^<page-meta\b/);
  assert.ok(host.includes('masked-phone="{{maskedPhone}}"'));
  for (const [path, handlers] of [
    ['pages/tiaohua', page('pages/tiaohua')],
    ...['huajian', 'tiaohua', 'wode'].map(name => ['components/tab-' + name, tabView(name)]),
  ]) {
    const markup = read(path + '/index.wxml');
    for (const [, method] of markup.matchAll(/(?:bind|catch):?\w+="(\w+)"/g)) {
      assert.equal(typeof handlers[method], 'function', path + ' 缺少事件方法 ' + method);
    }
  }
  for (const token of ['<page-meta', '<settings-sheet', '<flora-splash', '<floating-dock', '<overlay-host', 'class="flora-top-wash']) {
    assert.equal(host.split(token).length, 2, token + ' 仅存在一份');
  }
  assert.ok(style.includes('opacity 220ms var(--ease-standard)') && style.includes('pointer-events: none') && style.includes('--tab-motion: paused'));
  assert.ok(host.includes('selected="{{activeTab}}"') && host.includes('bind:scrolltop="onDockIntent"'));
  assert.equal(load('pages/tiaohua/index.json').disableScroll, true);
  for (const [index, name] of ['huajian', 'tiaohua', 'wode'].entries()) {
    assert.ok(host.includes('wx:if="{{mounted[' + index + ']}}"'));
    assert.ok(host.includes('aria-hidden="{{activeTab !== ' + index));
    const markup = read('components/tab-' + name + '/index.wxml');
    assert.doesNotMatch(markup, /page-meta|flora-top-wash|floating-dock|settings-sheet|flora-splash/);
    for (const attr of ['height: 100vh', 'scroll-y="{{!locked}}"', 'enhanced="{{true}}"', 'show-scrollbar="{{false}}"',
      'bindscroll="onScroll"', 'bindscrolltolower="onReachBottom"', 'scroll-top="{{scrollTarget}}"', 'scroll-with-animation="{{animated}}"']) {
      assert.ok(markup.includes(attr), name + ' 缺少 ' + attr);
    }
  }
  const css = read('components/floating-dock/index.wxss');
  const dock = read('components/floating-dock/index.wxml');
  assert.match(css, /\.floating-dock\s*\{[^}]*width: 284px;[^}]*height: 56px;[^}]*padding: 4px;/);
  assert.match(css, /\.dock-tab\s*\{[^}]*flex: 0 0 92px;[^}]*width: 92px;[^}]*height: 48px;/);
  assert.match(css, /\.dock-slider\s*\{[^}]*top: 4px;[^}]*width: 92px;[^}]*height: 48px;[^}]*transition: left 220ms/);
  assert.match(css, /\.dock-slider-glass\s*\{[^}]*transition: transform 220ms[^}]*background: var\(--flora-dock-pill-bg\);/s);
  assert.match(css, /prefers-reduced-motion: reduce[^}]*\.dock-slider, \.dock-slider-glass[^}]*transition: none/);
  assert.doesNotMatch(css + dock, /--selected|\.dock-slider\s*\{[^}]*(?:left|transform):/);
  assert.ok(dock.includes('revision="{{selected}}-{{covered}}-{{concealed}}" change:revision="{{dock.sync}}"'));
  assert.equal(component('components/floating-dock').properties.selected.value, 1);
  const bottom = 'max(16px, calc(env(safe-area-inset-bottom) - 6px))';
  assert.ok(css.includes('--dock-bottom: ' + bottom) && css.includes('bottom: var(--dock-bottom)'));
  assert.ok(css.includes('height: calc(88px + var(--dock-bottom))'));
  for (const tab of ['huajian', 'tiaohua', 'wode']) {
    assert.ok(read('components/tab-' + tab + '/index.wxml').includes('dock-safe-pad'));
  }
  assert.ok(dock.includes('bindtouchcancel="{{dock.cancel}}"'));
  assert.doesNotMatch(css + dock + read('components/floating-dock/index.ts'), /arrival|420ms|dock-travel/);
  assert.ok(!fs.existsSync(nodePath.join(root, 'custom-tab-bar')));
  for (const rel of ['services/scene-picker.ts', 'utils/recipe-canvas.ts']) {
    assert.ok(!fs.existsSync(nodePath.join(root, rel)));
    assert.ok(fs.existsSync(nodePath.join(root, 'pkg-tiaohua', rel)));
  }
  for (const rel of fs.readdirSync(root, { recursive: true })) {
    if (!/\.(?:ts|wxml|wxs)$/.test(rel)) continue;
    const source = read(rel);
    assert.doesNotMatch(source, /wx\.switchTab|getTabBar|open-type="switchTab"/, rel);
    if (rel.startsWith('pkg-') || !rel.endsWith('.ts')) continue;
    for (const { fileName } of ts.preProcessFile(source).importedFiles) {
      const target = nodePath.posix.join(nodePath.posix.dirname(rel), fileName);
      assert.doesNotMatch(target, /^pkg-/, rel + ' 倒引 ' + target);
    }
  }
  const tabs = load('utils/tab-shell');
  const stack = getCurrentPages;
  const back = wx.navigateBack;
  try {
    global.getCurrentPages = () => [{}];
    for (const [name, tab] of [['huajian', 0], ['wode', 2]]) {
      page('pages/' + name).onLoad();
      assert.equal(route, '/pages/tiaohua/index?tab=' + tab);
      const linked = shellPage({ tab: String(tab) });
      assert.deepEqual(linked.data.mounted, [tab === 0, false, tab === 2]);
      assert.equal(linked.data.activeTab, tab);
    }
    tabs.goToTab(1, { speciesId: 'rose&tab=2' });
    assert.equal(route, '/pages/tiaohua/index');
    tabs.goToTab(1, { speciesId: 'rose' });
    assert.equal(route, '/pages/tiaohua/index?speciesId=rose');
    const shell = shellPage({ speciesId: 'rose' });
    await tick();
    assert.equal(shell.view().currentQuery().speciesId, 'rose');
    shell.view().onClearSpecies();
    await tick();
    shell.onHide();
    global.getCurrentPages = () => [shell, {}];
    wx.navigateBack = options => options.fail();
    tabs.goToTab(2);
    assert.equal(tabs.takeTabIntent(), undefined, '失败意图不可残留');
    shell.onShow();
    assert.equal(shell.view().currentQuery().speciesId, undefined);
    assert.equal(shell.data.activeTab, 1);
    shell.onSplashFinish();
    shell.view().onSelectForm(tap({ form: 'bouquet' }));
    await tick();
    shell.view().onScroll({ detail: { scrollTop: 151 } });
    assert.equal(shell.view().data.activeForm, 'bouquet');
    assert.equal(dockOffset(shell.data.activeTab), 92, '切花束并滚动后高亮仍在中槽');
    wx.navigateBack = ({ delta }) => assert.equal(delta, 1);
    page('pages/wode').onLoad();
    shell.onShow();
    assert.equal(shell.data.activeTab, 2);
    shell.onOpenSettings({ detail: { isLoggedIn: true, maskedPhone: '' } });
    shell.onDockIntent({ detail: { index: 0 } });
    assert.equal(shell.data.activeTab, 2);
    assert.equal(shell.view().data.locked, true);
    shell.onCloseSettings();
    shell.view().onScroll({ detail: { scrollTop: 64 } });
    shell.applyIntent({ tab: 0 });
    shell.releaseHidden();
    assert.equal(shell.view(2).data.renderList, false);
    assert.equal(shell.view(0).data.renderList, true);
    shell.applyIntent({ tab: 2 });
    assert.equal(shell.view().data.scrollTarget, 64);
    assert.deepEqual(shell.data.mounted, [true, true, true]);
    assert.equal(shell.view().data.renderList, true);
  } finally {
    global.getCurrentPages = stack;
    wx.navigateBack = back;
  }
}

async function memoryWarning() {
  const wall = tabView('huajian');
  await wall.activate();
  await drainPagination(wall);
  const anchor = wall.data.tiles[30].id;
  wall.onScroll({ detail: { scrollTop: 1500 } });
  wall.releaseNodes();
  assert.equal(wall.data.tiles.length, 63, '活动列表不可回收');
  wall.deactivate();
  wall.data._idleSince -= 61000;
  let measures = 0;
  wall.createSelectorQuery = () => ({
    selectAll(selector) { assert.equal(selector, '.tab-entry'); return this; },
    boundingClientRect(callback) {
      return { exec() {
        const offset = measures++ === 0 ? 1500 : 0;
        callback(wall.data.tiles.map((_, index) => {
          const top = wall.headerBottom() + Math.floor(index / 3) * 150 - offset;
          return { top, bottom: top + 144 };
        }));
      } };
    },
  });
  wall.releaseNodes();
  assert.equal(wall.data._bookmark.id, anchor);
  assert.equal(wall.data.tiles.length, 0);
  assert.equal(wall.data.renderList, false);
  await wall.activate();
  assert.equal(wall.data.tiles[30].id, anchor);
  assert.equal(wall.data.renderList, true);
  assert.equal(wall.data.scrollTarget, 1500);
  assert.equal(wall.data._bookmark, null);
  assert.equal(measures, 2);
}

async function lockedPetFilters() {
  const service = load('pkg-tiaohua/services/scene-picker');
  const { MOCK_DATA } = load('services/mock-data');
  const { removeSceneFilter } = load('pkg-tiaohua/services/scene-core');
  const selected = { recipient: 'elder', colorFamily: 'pink', form: 'all', petSafeOnly: true };
  const onlySafe = service.matchScenePickerBouquets(selected);
  assert.ok(onlySafe.totalMatched > 0);
  assert.ok(onlySafe.items.every(item => !item.matchReason.includes('猫狗友好')
    && item.matchReason.startsWith('适合送长辈')));
  const missing = load('config/catalog-constants').SCENE_FORM_OPTIONS.find(({ key }) =>
    key !== 'all' && !service.matchScenePickerBouquets({ ...selected, form: key }).totalMatched);
  assert.ok(missing);
  const query = { ...selected, form: missing.key };
  const options = service.computeSingleRelaxOptions(query, MOCK_DATA);
  assert.ok(options.some(o => o.key === 'form' && o.releaseCount === onlySafe.totalMatched));
  const allActive = { ...query, longLastingOnly: true, mildScentOnly: true };
  for (const key of ['form', 'color', 'longLastingOnly', 'mildScentOnly', 'recipient']) {
    assert.equal(removeSceneFilter(allActive, key).petSafeOnly, true);
  }
  const single = scenePickerComponent();
  await single.applyMatch(query);
  assert.deepEqual(single.data.singleRelaxOptions, options);
  assert.equal(single.data.activeFormScrollId, 'form-' + missing.key);
  await single.onRelaxSingleFilter(tap({ key: 'petSafeOnly' }));
  assert.equal(single.data.totalMatched, 0);
  await single.onRelaxSingleFilter(tap({ key: 'form' }));
  assert.equal(single.data.petSafeOnly, true);
  assert.equal(single.data.recipient, 'elder');
  assert.equal(single.data.totalMatched, onlySafe.totalMatched);
  assert.equal(single.data.activeFormScrollId, 'form-all');
  assert.deepEqual(single.data.singleRelaxOptions, []);
  const match = service.matchScenePickerBouquetsAsync;
  const toast = wx.showToast;
  const picker = scenePickerComponent();
  const empty = { items: [], totalMatched: 0, hasMore: false, offset: 0, limit: 12 };
  try {
    let message;
    wx.showToast = ({ title }) => { message = title; };
    const steps = [];
    service.matchScenePickerBouquetsAsync = async filter => { steps.push(filter); return empty; };
    picker.setData({
      recipient: 'elder',
      colorFamily: 'crimson',
      form: 'mini-bouquet',
      mildScentOnly: true,
      longLastingOnly: true,
      petSafeOnly: true,
    });
    await picker.onRelaxFilters();
    assert.deepEqual(
      steps.map(x => [x.form, x.longLastingOnly, x.mildScentOnly, x.colorFamily, x.recipient, x.petSafeOnly]),
      [
        ['all', true, true, 'crimson', 'elder', true],
        ['all', false, true, 'crimson', 'elder', true],
        ['all', false, false, 'crimson', 'elder', true],
        ['all', false, false, '', 'elder', true],
        ['all', false, false, '', '', true],
      ],
    );
    await picker.onRelaxFilters();
    assert.equal(steps.length, 5);
    assert.equal(message, '已保留养宠友好筛选，当前暂无更多可放宽条件');
    assert.equal(picker.data.petSafeOnly, true);
    let release;
    service.matchScenePickerBouquetsAsync = () => new Promise(resolve => { release = resolve; });
    picker.setData({ recommendations: [{ id: 'old' }], petSafeOnly: false });
    const stale = picker.onSelectForm(tap({ key: 'mini-bouquet' }));
    service.matchScenePickerBouquetsAsync = match;
    const latest = picker.onTogglePetSafe();
    assert.deepEqual(picker.data.recommendations, [], '更新开关同时清空旧结果');
    await latest;
    const active = picker.data.recommendations;
    release(await match({ recipient: '', colorFamily: '', form: 'all', petSafeOnly: false }, 12));
    await stale;
    assert.equal(picker.data.recommendations, active);
    assert.equal(picker.data.petSafeOnly, true);
    service.matchScenePickerBouquetsAsync = () => new Promise(resolve => { release = resolve; });
    picker.setData({ recipient: 'elder', colorFamily: 'pink', form: 'mini-bouquet', mildScentOnly: true, longLastingOnly: true });
    const relaxing = picker.onRelaxFilters();
    service.matchScenePickerBouquetsAsync = match;
    await picker.onSelectForm(tap({ key: 'hand-basket' }));
    release(empty);
    await relaxing;
    assert.equal(picker.data.form, 'hand-basket');
    assert.equal(picker.data.colorFamily, 'pink');
    assert.equal(picker.data.mildScentOnly, true);
    assert.equal(picker.data.longLastingOnly, true);
    assert.equal(picker.data.recipient, 'elder');
    assert.equal(picker.data.petSafeOnly, true);
  } finally {
    service.matchScenePickerBouquetsAsync = match;
    wx.showToast = toast;
  }
}

async function tabMist() {
  const now = Date.now;
  const start = now();
  const stack = getCurrentPages;
  const back = wx.navigateBack;
  let elapsed = 0;
  Date.now = () => start + elapsed;
  try {
    const host = shellPage();
    host.onSplashFinish();
    const mist = host.data.mistStyle;
    const home = host.view(1);
    assert.deepEqual(host.data.mounted, [false, true, false]);
    await tick();
    assert.equal(home.data.bouquets.length, 12);
    home.onScroll({ detail: { scrollTop: 151 } });
    const select = index => host.onDockIntent({ detail: { index } });
    elapsed = 6200;
    assert.match(load('utils/tab-mist').getTabMist().mistStyle, /--mist-a-delay:-6200ms;--mist-b-delay:-6200ms;/);
    select(0);
    assert.deepEqual(host.data.mounted, [true, true, false]);
    const wall = host.view(0);
    await tick();
    assert.equal(wall.data.tiles.length, 24);
    wall.onScroll({ detail: { scrollTop: 90 } });
    await home.onReachBottom();
    assert.equal(home.data.bouquets.length, 12, '失活不分页');
    for (let i = 0; i < 5; i++) { select(1); select(0); }
    assert.equal(host.view(), wall);
    assert.equal(host.view(1), home);
    assert.equal(wall.data._top, 90);
    assert.equal(home.data._top, 151);
    assert.equal(host.data.mistStyle, mist);
    elapsed = 12000;
    assert.match(load('utils/tab-mist').getTabMist().mistStyle, /--mist-a-delay:-480ms;--mist-b-delay:-2720ms;/);
    host.onHide();
    host.onShow();
    assert.equal(host.view(), wall, '普通分包返回恢复原视图');
    assert.equal(wall.data._top, 90);
    const tabs = load('utils/tab-shell');
    let delta;
    global.getCurrentPages = () => [host, {}, {}];
    wx.navigateBack = options => { delta = options.delta; };
    host.onHide();
    tabs.goToTab(1);
    assert.equal(delta, 2);
    host.onShow();
    assert.equal(host.view(), home);
    assert.equal(home.data._top, 151);
    assert.equal(tabs.takeTabIntent(), undefined);
    host.onDockIntent({ detail: { index: 1 } });
    assert.equal(home.data._top, 0);
    assert.equal(home.data.animated, true);
    home.onScroll({ detail: { scrollTop: 0 } });
    assert.equal(home.data.bouquets.length, 12);
    assert.equal(host.data.mistStyle, mist, '切换、滚动和返回均不重置唯一雾层');
  } finally {
    Date.now = now;
    global.getCurrentPages = stack;
    wx.navigateBack = back;
  }
}

function dockOffset(selected) {
  const markup = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.wxml'), 'utf8');
  const anchor = markup.match(/class="dock-slider"\s+style="left: \{\{(\d+) \+ selected \* (\d+)\}\}px;"/);
  assert.ok(anchor, '选中槽位由模板直接输出像素坐标');
  return Number(anchor[1]) + selected * Number(anchor[2]) - 4;
}

function checkDockGestures() {
  const dock = load('components/floating-dock/dock.wxs');
  const css = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.wxss'), 'utf8');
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
    for (const [from, to] of [[1, 0], [1, 2], [0, 2], [0, 1], [2, 0], [2, 1]]) {
      const state = {};
      let offset = 0, committed;
      const glass = { setStyle({ transform }) {
        const match = /^translate3d\((-?\d+)px, 0, 0\)$/.exec(transform);
        assert.ok(match, '禁止用空串清除位移');
        offset = Number(match[1]);
      } };
      const classes = new Set();
      const root = { addClass(c) { classes.add(c); }, removeClass(c) { classes.delete(c); } };
      const owner = {
        getState: () => state,
        selectComponent(sel) {
          if (sel === '.floating-dock') return root;
          assert.equal(sel, '.dock-slider-glass', '拖动不得改写外层槽位');
          return glass;
        },
        callMethod(name, { index }) { assert.equal(name, 'onDragCommit'); committed = index; },
      };
      const checkRest = selected => {
        assert.equal(classes.size, 0);
        assert.equal(offset, 0);
        assert.equal(dockOffset(selected) + offset, selected * 92);
      };
      const touch = index => ({ identifier: 1, pageX: windowWidth / 2 + (index - 1) * 92 });
      const preview = () => {
        dock.start({ currentTarget: { dataset: { selected: from } }, touches: [touch(from)] }, owner);
        dock.move({ touches: [touch(to)] }, owner);
        assert.deepEqual(classes, new Set(['dragging', 'previewing', 'preview-' + to]));
        assert.equal(dockOffset(from) + offset, 92 * to);
      };
      for (const edge of [0, 2]) {
        dock.start({ currentTarget: { dataset: { selected: from } }, touches: [touch(from)] }, owner);
        dock.move({ touches: [touch(edge === 0 ? -5 : 7)] }, owner);
        assert.equal(dockOffset(from) + offset, edge * 92, '超出边缘仍保留 4px 内边距');
        assert.deepEqual(classes, new Set(['dragging', 'previewing', 'preview-' + edge]));
        dock.cancel({}, owner);
        checkRest(from);
      }
      const revision = index => index + '-false-false';
      dock.sync(revision(from), undefined, owner);
      checkRest(from);
      preview();
      dock.finish({ changedTouches: [touch(to)] }, owner);
      assert.equal(committed, to);
      checkRest(to);
      dock.sync(revision(to), revision(from), owner);
      checkRest(to);
      committed = undefined;
      for (const interrupt of [
        () => dock.cancel({}, owner),
        () => dock.finish({ changedTouches: [] }, owner),
        () => dock.move({ touches: [touch(to), { identifier: 2 }] }, owner),
        () => dock.sync(from + '-true-false', revision(from), owner),
      ]) {
        preview();
        interrupt();
        dock.finish({ changedTouches: [touch(to)] }, owner);
        assert.equal(committed, undefined);
        checkRest(from);
      }
      preview();
      dock.sync(revision(to), revision(from), owner);
      checkRest(to);
      preview();
      owner.callMethod = () => { throw Error('提交失败'); };
      assert.throws(() => dock.finish({ changedTouches: [touch(to)] }, owner), /提交失败/);
      checkRest(from);
    }
  }
  delete wx.getWindowInfo;
  delete wx.getMenuButtonBoundingClientRect;
}

async function huajian() {
  checkDockGestures();
  const config = load('app.json');
  assert.equal(config.pages[0], 'pages/tiaohua/index');
  assert.equal(config.tabBar, undefined);
  assert.deepEqual(config.pages, ['pages/tiaohua/index', 'pages/huajian/index', 'pages/wode/index']);
  assert.deepEqual(config.preloadRule[config.pages[0]].packages, ['pkgTiaohua', 'pkgWode']);
  const dock = component('components/floating-dock');
  assert.deepEqual(dock.data.tabs.map(t => t.label), ['花鉴', '挑花', '我的']);
  for (const season of ['spring', 'summer', 'autumn', 'winter']) {
    dock.observers.season.call({ setData({ tabs }) {
      for (const [i, key] of ['botany', 'bloom', 'me'].entries()) {
        assert.equal(tabs[i].outlineIcon, '/assets/dock/outline-' + key + '.png');
        assert.equal(tabs[i].heroIcon, '/assets/dock/' + season + '-' + key + '.png');
        assert.ok(fs.existsSync(nodePath.join(__dirname, '../miniprogram', tabs[i].heroIcon)));
      }
    } }, season);
  }
  const events = [];
  const ctx = { ...dock.methods, data: { selected: 1 }, triggerEvent: (...args) => events.push(args) };
  ctx.onTabTap({ index: 1 });
  ctx.onDragCommit({ index: 2 });
  ctx.data.covered = true;
  ctx.onTabTap({ index: 0 });
  assert.equal(ctx.data.selected, 1);
  assert.deepEqual(events, [['scrolltop', { index: 1 }], ['select', { index: 2 }]]);
  // 1) 挑花：集中声明的 5 枚全新 3D 专题图标与无紫下划线独立入口
  const media = load('config/media');
  assert.deepEqual(media.TIAOHUA_KING_ICONS, {
    daily: '/assets/tiaohua/king-daily.png',
    festival: '/assets/tiaohua/king-festival.png',
    season: '/assets/tiaohua/king-season.png',
    cool: '/assets/tiaohua/king-cool.png',
    pet: '/assets/tiaohua/king-pet.png',
  });
  for (const iconPath of Object.values(media.TIAOHUA_KING_ICONS)) {
    assert.ok(fs.existsSync(require.resolve('../miniprogram' + iconPath)), iconPath);
  }
  assert.ok(!fs.existsSync(nodePath.join(__dirname, '../miniprogram/assets/tiaohua/king-hot.png')), '已清理废弃旧图标 king-hot.png');
  assert.ok(!fs.existsSync(nodePath.join(__dirname, '../miniprogram/assets/tiaohua/king-gift.png')), '已清理废弃旧图标 king-gift.png');
  const home = tabView('tiaohua');
  assert.deepEqual(home.data.kingTabs.map(t => t.key), ['daily', 'festival', 'season', 'cool', 'pet']);
  assert.deepEqual(home.data.kingTabs.map(t => t.label), ['日常见面', '节日限定', '当季花信', '冷感酷黑', '养宠友好']);
  assert.ok(home.data.kingTabs.every(t => t.icon.startsWith('/assets/tiaohua/king-')));
  const homeWxml = fs.readFileSync(require.resolve('../miniprogram/components/tab-tiaohua/index.wxml'), 'utf8');
  const homeWxss = fs.readFileSync(require.resolve('../miniprogram/components/tab-tiaohua/index.wxss'), 'utf8');
  assert.ok(!homeWxml.includes('当季花材') && !homeWxml.includes('精选花束'), '挑花已移除与花鉴重合的区块与多余标题');
  assert.ok(homeWxml.includes('king-zone') && homeWxml.includes('清空筛选'));
  assert.ok(!homeWxml.includes('king-bar') && !homeWxml.includes('activeKing') && !homeWxss.includes('.king-bar'),
    '挑花首页已彻底移除紫下划线与原地 activeKing 切换态');

  // 2) 花鉴：顶部 7 项「时令花历」横滑分类 + 1 行极轻找花胶囊 + 纯白无影植物志三列画册
  const wall = tabView('huajian');
  await wall.activate();
  const seasonApi = load('services/species');
  assert.deepEqual(seasonApi.HUAJIAN_SEASON_TABS.map(t => t.key),
    ['all', 'hot', 'spring', 'summer', 'autumn', 'winter', 'evergreen']);
  assert.deepEqual(seasonApi.HUAJIAN_SEASON_TABS.map(t => t.label),
    ['全部', '热门', '春花', '夏花', '秋韵', '冬枝', '四季常有']);
  assert.deepEqual(seasonApi.HUAJIAN_QUICK_FILTERS.map(t => t.key),
    ['petSafe', 'easyCare', 'longLasting', 'mildScent']);
  assert.deepEqual(seasonApi.HUAJIAN_COLOR_OPTIONS.map(t => t.key),
    ['pink', 'cream', 'peach', 'crimson', 'cool', 'green']);
  assert.deepEqual(wall.data.seasonTabs.map(t => t.key), seasonApi.HUAJIAN_SEASON_TABS.map(t => t.key));
  assert.deepEqual(wall.data.quickFilters.map(t => t.key), seasonApi.HUAJIAN_QUICK_FILTERS.map(t => t.key));
  assert.deepEqual(wall.data.colorOptions.map(t => t.key), seasonApi.HUAJIAN_COLOR_OPTIONS.map(t => t.key));
  assert.equal(wall.data.tiles.length, 24, '花鉴首屏分页 24 种');
  assert.equal(wall.data.totalCount, 63);
  await drainPagination(wall);
  assert.equal(wall.data.tiles.length, 63);
  assert.ok(!('collections' in wall.data) && !('filters' in wall.data)
    && !('categories' in wall.data) && !('petSafeOnly' in wall.data),
  '花鉴首页不再挂载专题、旧快捷筛选、旧分类与猫狗开关');
  const wallWxml = fs.readFileSync(require.resolve('../miniprogram/components/tab-huajian/index.wxml'), 'utf8');
  assert.ok(!wallWxml.includes('精选专题') && !wallWxml.includes('全部花材'));
  assert.ok(!wallWxml.includes('仅看猫狗友好') && !wallWxml.includes('pet-toggle') && !wallWxml.includes('pet-dot')
    && !wallWxml.includes('summary-count') && !wallWxml.includes('filter-row') && !wallWxml.includes('wall-count'),
  '花鉴已移除旧分类/顶部工程统计行/仅看猫狗开关/绿点');
  assert.ok(wallWxml.includes('搜花名、花语、颜色、养宠…') && !wallWxml.includes('星座'),
    '花鉴搜索占位文案对齐线上 22 键且使用规范中文省略号');
  assert.ok(wallWxml.includes('scroll-x') && wallWxml.includes('scroll-into-view')
    && wallWxml.includes('aria-role="tab"') && wallWxml.includes('aria-selected'),
  '时令花历支持横滑、scroll-into-view 定位与 tab 语义');
  assert.ok(wallWxml.includes('quick-filter-wrap') && wallWxml.includes('quick-filter-scroll')
    && wallWxml.includes('quick-chip') && !wallWxml.includes('quick-pill')
    && wallWxml.includes('quick-color-dot') && wallWxml.includes('onQuickFilter') && wallWxml.includes('onColorFamily')
    && wallWxml.includes('class="sample-img"') && wallWxml.includes('wall-footer'),
  '花鉴接入 1 行无框纯字轻筛（方案 A）+ 6 色圆点 + 类选择器 sample-img + 柔和页脚');
  assert.ok(wallWxml.includes('meaningShort') && !wallWxml.includes('petSafe ?')
    && !wallWxml.includes('class="dot"') && !wallWxml.includes('item.petSafe') && !wallWxml.includes('共 '),
  '花材卡片只展示花图（无绿点）、花名与短花语');
  const wallWxss = fs.readFileSync(require.resolve('../miniprogram/components/tab-huajian/index.wxss'), 'utf8');
  assert.ok(!wallWxss.includes('pet-dot') && !wallWxss.includes('.dot') && !wallWxss.includes('pet-toggle')
    && !wallWxss.includes('.sample image') && !wallWxss.includes('.quick-pill'),
  '花鉴样式已移除绿点、旧开关、旧药丸与标签选择器 .sample image');
  assert.match(wallWxss, /\.sample\s*\{[^}]*background-color:\s*var\(--bg\);/s,
    '花鉴单花标本采用纯白无影画布 #FFFFFF（彻底撤除灰底方盒）');
  assert.match(wallWxss, /\.wall\s*\{[^}]*padding:\s*0 16px;[^}]*gap:\s*20px 12px;/s,
    '花鉴网格严格对齐 16px 左右边距与 20px/12px 间距');
  assert.doesNotMatch(wallWxss, /\.quick-filter-scroll\s*\{[^}]*mask-image/s,
    '花鉴轻筛横滑 scroll-view 禁止挂 mask-image');
  assert.match(wallWxss, /\.quick-filter-wrap::after\s*\{[^}]*pointer-events:\s*none;/s,
    '花鉴轻筛右缘柔化由外层非滚动容器 ::after 独立渲染');
  assert.match(wallWxss, /\.catalog-page \.quick-chip\.active::after\s*\{[^}]*width:\s*12px;[^}]*height:\s*1\.5px;/s,
    '花鉴轻筛激活态采用 12px x 1.5px 极细圆角短底线');
  const speciesDetailWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxml'), 'utf8');
  assert.ok(speciesDetailWxml.includes('flora-badge--neutral') && !speciesDetailWxml.includes('flora-badge--lime')
    && speciesDetailWxml.includes("petPillLabel && petTone !== 'danger'")
    && speciesDetailWxml.includes('pet-pill--{{petTone}}') && speciesDetailWxml.includes('petPillLabel')
    && speciesDetailWxml.includes('pet-inline-tip--danger') && speciesDetailWxml.includes('id="pet-safety-anchor"')
    && speciesDetailWxml.includes('onJumpToPetSafety') && !speciesDetailWxml.includes('class="pet-note')
    && speciesDetailWxml.includes('careSteps'),
  '单花详情页剧毒单花顶部二合一去重（仅单条高辨识红条，不与胶囊重复），非剧毒保留中性供应标+养宠胶囊，含锚跳安全说明');
  assert.ok(speciesDetailWxml.includes('title="{{navTitle}}"') && speciesDetailWxml.includes('titleHidden="{{!showNavTitle}}"')
    && !speciesDetailWxml.includes('单花图鉴百科'),
  '单花详情顶栏去工具化，滚动超过花名后再柔和淡入当前花名');
  assert.ok(!speciesDetailWxml.includes('chip-row') && !speciesDetailWxml.includes('wiki-chip')
    && !speciesDetailWxml.includes('bindtap="onSelect"') && speciesDetailWxml.includes('specimen-box'),
  '花材详情页已移除顶部花名快速切换条');
  assert.ok(!speciesDetailWxml.includes('适配花器') && !speciesDetailWxml.includes('同色系平替')
    && !speciesDetailWxml.includes('flora-tag-iris') && speciesDetailWxml.includes('archive-gift-tag')
    && !speciesDetailWxml.includes('暂无关联花束')
    && speciesDetailWxml.includes('wx:if="{{related.length || relatedLoading || relatedFailed}}"'),
  '花材详情页花之档案改为暖纸轻胶囊，无关联花束时整块隐藏');
  assert.ok(speciesDetailWxml.includes('相关花束') && speciesDetailWxml.includes('mode="aspectFill"')
    && speciesDetailWxml.includes('related-thumb'),
  '花材详情页相关花束区块标题正确且封面使用 aspectFill 铺满');
  const speciesDetailTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.ts'), 'utf8');
  const speciesDetailWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxss'), 'utf8');
  const topNavWxss = fs.readFileSync(require.resolve('../miniprogram/components/top-nav/index.wxss'), 'utf8');
  assert.match(speciesDetailWxss, /\.specimen-box\s*\{[^}]*width:\s*100%;[^}]*background-color:\s*var\(--bg\);/s,
    '单花详情标本展台撤除 272×244 灰方盒回归全宽纯白画廊舞台');
  assert.match(speciesDetailWxss, /\.pet-safety-row--warn\s*\{[^}]*background-color:\s*#FFF8EC;/s,
    '买养百科 warn 态养宠安全卡使用极浅暖杏底与下方灰色急救招区分');
  assert.doesNotMatch(speciesDetailWxss, /\.pet-safety-row[^{]*\{[^}]*border-left/s,
    '养宠安全卡严禁使用侧边粗竖条');
  assert.match(topNavWxss, /\.back-circle\s*\{[^}]*rgba\(11,\s*5,\s*29,\s*0\.08\)/s,
    'top-nav 返回圈描边防纯白顶栏隐形');
  const bouquetDetailWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.wxml'), 'utf8');
  const bouquetDetailTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.ts'), 'utf8');
  const bouquetDetailJson = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.json'), 'utf8');
  const bouquetDetailWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.wxss'), 'utf8');
  assert.ok(!speciesDetailTs.includes('petSafe ?') && !speciesDetailTs.includes('careLevelOf'),
    '单花详情已移除用 petSafe 推断养护难度的错误逻辑');
  assert.ok(speciesDetailTs.includes('careDifficulty') && speciesDetailTs.includes('onScroll')
    && speciesDetailTs.includes('onPreviewSpecimen') && speciesDetailWxml.includes('scroll-into-view="{{scrollIntoViewId}}"'),
  '单花详情读取真实 careDifficulty、顶栏滚动态、scroll-into-view 与标本预览');
  assert.ok(speciesDetailWxml.includes('bordered="{{scrolled}}"') && !speciesDetailWxml.includes('bordered="{{true}}"'),
    '单花详情顶栏默认静止无横线');
  assert.ok(!speciesDetailWxml.includes('attr-cell') && speciesDetailWxml.includes('attr-strip')
    && !speciesDetailWxss.includes('.attr-cell') && !speciesDetailWxss.includes('.info-card'),
  '单花详情三项属性改为无框信息带且买养百科全部去框');
  assert.ok(speciesDetailWxml.includes('underline-tabs') && !speciesDetailWxml.includes('face-tabs'),
    '单花详情切换器改为极简文字下划线');
  assert.ok(speciesDetailWxml.includes('onPreviewSpecimen')
    && speciesDetailWxml.includes('aria-label="预览{{species.name}}标本大图"'),
  '标本展台绑定点击预览大图与无障碍标签');
  const giftIndex = speciesDetailWxml.indexOf('适合送谁');
  const zodiacIndex = speciesDetailWxml.indexOf('对应星座');
  const birthIndex = speciesDetailWxml.indexOf('传统诞生月');
  assert.ok(giftIndex >= 0 && giftIndex < zodiacIndex && zodiacIndex < birthIndex,
    '花之档案行序为 适合送谁 → 对应星座 → 传统诞生月');
  assert.ok(!speciesDetailWxml.includes('诞生月 / 代表季'),
    '花之档案行标题已由「诞生月 / 代表季」更新为「传统诞生月」');
  assert.ok(speciesDetailWxml.includes('wx:if="{{archive && archive.hasAny}}"')
    && speciesDetailWxml.includes('wx:if="{{archive.giftFor.length}}"')
    && speciesDetailWxml.includes('wx:if="{{archive.zodiac}}"')
    && speciesDetailWxml.includes('wx:if="{{archive.birthMonth}}"'),
  '花之档案整块及三行均具备 wx:if 缺省隐藏防御');
  assert.ok(!bouquetDetailWxml.includes('mist-orb') && !bouquetDetailTs.includes('mist-orb')
    && !bouquetDetailJson.includes('mist-orb') && !bouquetDetailJson.includes('"mist-orb"'),
  '花束详情已移除 mist-orb 组件引用');
  assert.ok(!bouquetDetailWxml.includes('360') && !bouquetDetailWxml.includes('spin-viewer')
    && !bouquetDetailJson.includes('spin-viewer') && !bouquetDetailTs.includes('spinAsset')
    && !bouquetDetailTs.includes('spinOpen') && !bouquetDetailWxss.includes('spin-entry'),
  '花束详情已彻底移除 360° 环看组件、入口与样式');
  assert.ok(!bouquetDetailWxml.includes('<top-nav') && !bouquetDetailJson.includes('top-nav'),
    '花束详情改为页内沉浸导航层并清理 top-nav 组件声明');
  assert.ok(bouquetDetailTs.includes('getNavMetrics') && bouquetDetailWxml.includes('detail-nav')
    && bouquetDetailWxml.includes('height: {{nav.totalHeaderHeight}}px')
    && bouquetDetailWxml.includes('padding-top: {{nav.statusBarHeight}}px')
    && bouquetDetailWxml.includes('padding-right: {{nav.rightSafePadding}}px')
    && bouquetDetailWxml.includes("isRootPage ? '回到挑花首页' : '返回'")
    && bouquetDetailTs.includes('getCurrentPages().length > 1')
    && bouquetDetailTs.includes("goToTab(1)"),
  '花束详情具备动态 nav 沉浸导航层与安全返回');
  const appWxss = fs.readFileSync(require.resolve('../miniprogram/app.wxss'), 'utf8');
  assert.ok(bouquetDetailWxss.includes('.detail-nav.scrolled')
    && bouquetDetailWxml.includes('flora-back-circle')
    && appWxss.includes('.flora-back-circle')
    && /\.flora-back-circle\s*\{[^}]*background: var\(--flora-surface-glass\)/.test(appWxss)
    && appWxss.includes('backdrop-filter: blur(12px)')
    && appWxss.includes('border: 1px solid rgba(11, 5, 29, 0.08)'),
  '花束详情未滚动透明导航与滚动后纯白细线样式完备');
  assert.ok(bouquetDetailWxml.includes('mode="aspectFill"')
    && !bouquetDetailWxml.includes('isExploded') && !bouquetDetailWxml.includes('花材拆解')
    && !bouquetDetailWxml.includes('花材与包材') && !bouquetDetailWxml.includes('花材清单')
    && !bouquetDetailWxml.includes('花材百科') && !bouquetDetailWxml.includes('相似灵感')
    && bouquetDetailWxml.includes('所用花材') && bouquetDetailWxml.includes('相似花束')
    && bouquetDetailWxss.includes('height: 100vw')
    && bouquetDetailWxss.includes('max-height: 440px')
    && bouquetDetailWxss.includes('max-width: 440px')
    && !bouquetDetailWxss.includes('height: calc(100vw + 24px)')
    && !bouquetDetailWxss.includes('.hero-frame-exploded')
    && !bouquetDetailWxss.includes('max-height: 410px'),
  '花束详情沉浸式 1:1 不裁切通栏头图，合并「所用花材」并改名「相似花束」且已移除爆炸图与包材文案');
  assert.ok(bouquetDetailWxml.includes('detail-sheet')
    && /\.detail-sheet\s*\{[^}]*margin-top:\s*-24px[^}]*border-radius:\s*var\(--flora-radius-xl\) var\(--flora-radius-xl\) 0 0[^}]*padding-top:\s*8px/s.test(bouquetDetailWxss),
  '花束详情白色圆角正文区上浮衔接头图');
  assert.ok(bouquetDetailWxml.includes('查看花束卡') && !bouquetDetailWxml.includes('生成微信配方卡')
    && bouquetDetailWxml.includes('flora-bottom-bar')
    && /\.flora-bottom-bar\s*\{[^}]*background-color:\s*var\(--surface\);[^}]*border-top:\s*1px solid var\(--border-soft\);[^}]*box-shadow:\s*0 -4px 16px rgba\(24,\s*20,\s*32,\s*0\.04\);/s.test(appWxss)
    && !appWxss.includes('.flora-bottom-bar::before'),
  '花束详情底部栏改纯白实底 + 1px 发丝线 + 轻投影并移除白色渐变遮罩');
  assert.ok(!bouquetDetailWxml.includes('onHeroImgLoad') && !bouquetDetailTs.includes('onHeroImgLoad')
    && !bouquetDetailTs.includes('frameClass') && !bouquetDetailWxss.includes('.portrait')
    && !bouquetDetailWxss.includes('.square') && !bouquetDetailWxss.includes('.landscape'),
  '花束详情已移除旧画幅切换逻辑与窄框样式');
  assert.ok(bouquetDetailWxml.includes('onPreview') && bouquetDetailTs.includes('onPreview'),
    '花束详情保留点击大图预览');
  const recipeWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-recipe-card/index.wxml'), 'utf8');
  const recipeTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-recipe-card/index.ts'), 'utf8');
  const recipeWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-recipe-card/index.wxss'), 'utf8');
  const recipeJson = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-recipe-card/index.json'), 'utf8');
  const overlayCommonTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/utils/overlay-common.ts'), 'utf8');
  assert.ok(recipeWxml.includes('<top-nav') && recipeWxml.includes('title="花束卡"')
    && recipeWxml.includes('showBack="{{true}}"') && recipeWxml.includes('bordered="{{scrolled}}"')
    && recipeTs.includes('onScroll') && recipeTs.includes('syncOverlayScroll(this, e, 8)')
    && overlayCommonTs.includes('top > scrolledThreshold')
    && !recipeWxml.includes('interceptBack') && !recipeWxml.includes('bordered="{{true}}"'),
  '花束卡顶部导航与滚动态细线同步');
  assert.ok(!recipeWxml.includes('editor-card') && !recipeWxml.includes('onFieldInput')
    && !recipeWxml.includes('onTogglePref') && !recipeWxml.includes('saveDraft')
    && !recipeTs.includes('onFieldInput') && !recipeTs.includes('onTogglePref')
    && !recipeTs.includes('saveDraft') && !recipeTs.includes('mergeGuestEdits')
    && !recipeTs.includes('formatRecipePlainText'),
  '花束卡已移除给花店要求表单与旧编辑逻辑');
  assert.ok(!recipeWxml.includes('mist-orb') && !recipeJson.includes('mist-orb')
    && !recipeTs.includes('mist-orb') && !recipeWxml.includes('配方卡') && !recipeTs.includes('配方卡'),
  '花束卡已移除 mist-orb 并统一花束卡命名');
  assert.ok(recipeWxml.includes('芙洛拉 · 花束卡')
    && recipeWxml.includes('>存相册</button>')
    && recipeWxml.includes("'分享'") && recipeWxml.includes('正在生成花束卡…')
    && !recipeWxml.includes('发给微信花店') && !recipeTs.includes('微信花店'),
  '花束卡品牌名与存相册/分享双按钮文案（对齐隐私政策）正确');
  assert.ok(recipeWxml.includes('flora-bottom-bar')
    && !appWxss.includes('.flora-bottom-bar::before')
    && !/\.bottom-bar\s*\{[^}]*border-top/s.test(recipeWxss)
    && !/\.photo-box\.cutout\s*\{[^}]*border:/s.test(recipeWxss)
    && !recipeWxss.includes('.editor-card') && !recipeWxss.includes('.pref-chip')
    && !recipeWxss.includes('.note-input') && !recipeWxss.includes('.order-fields')
    && !recipeWxss.includes('.save-draft'),
  '花束卡底栏复用纯白实底发丝线与去框清理完成');
  assert.ok(recipeWxml.includes('mode="aspectFit"')
    && recipeWxss.includes('aspect-ratio: 1 / 1')
    && !recipeWxss.includes('height: 248px')
    && !recipeWxml.includes('explodedUrl') && !recipeWxml.includes('花材拆解')
    && !recipeWxml.includes('recipeSummary.wrapping') && !recipeWxml.includes('>包装<')
    && recipeWxml.includes('photo-cover')
    && !recipeWxml.includes('selectedPrefs') && !recipeWxml.includes('wx:for="{{notes}}"')
    && !recipeTs.includes('getRecipeNotes') && !recipeTs.includes('notes:')
    && !recipeTs.includes('explodedUrl'),
  '花束卡为 1:1 正方形完整展示 aspectFit，且已彻底移除爆炸图、包装行与旧偏好标签');
  assert.ok(recipeWxml.includes('<flora-watermark')
    && bouquetDetailWxml.includes('<flora-watermark')
    && bouquetDetailWxml.includes('id="bouquetPreviewCanvas"')
    && bouquetDetailTs.includes('renderWatermarkedBouquetPreview')
    && bouquetDetailTs.includes('大图准备失败，请轻点重试')
    && !speciesDetailWxml.includes('<flora-watermark')
    && !fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.json'), 'utf8').includes('flora-watermark')
    && fs.readFileSync(require.resolve('../miniprogram/components/bouquet-card/index.wxml'), 'utf8').includes('<flora-watermark')
    && ['huajian', 'wode'].every(tab =>
      !/flora-watermark|<bouquet-card/.test(fs.readFileSync(require.resolve('../miniprogram/pages/' + tab + '/index.wxml'), 'utf8')))
    && fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/utils/recipe-canvas.ts'), 'utf8').includes('ctx.globalAlpha = 0.28;')
    && fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/utils/recipe-canvas.ts'), 'utf8').includes('brandIconMonoUrl')
    && fs.readFileSync(require.resolve('../miniprogram/components/flora-watermark/index.wxss'), 'utf8').includes('opacity: 0.28'),
  '花束详情/双列卡片/花束卡及离屏 Canvas 均接入 28% 单色右下角暗印，单花详情与花鉴三列保持纯白无印');
  const recipeCanvasTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/utils/recipe-canvas.ts'), 'utf8');
  const recipeRenderTs = recipeCanvasTs.slice(recipeCanvasTs.indexOf('export async function renderRecipeCardToTempFile'));
  assert.ok(recipeCanvasTs.includes('function fitImage')
    && recipeCanvasTs.includes('Math.min(w / image.width, h / image.height)')
    && recipeRenderTs.includes('芙洛拉 · 花束卡')
    && !recipeCanvasTs.includes('花束定制参考单')
    && recipeCanvasTs.includes('fitImage(ctx, image, x, y, w, h)')
    && recipeRenderTs.includes('const photoH = photoW;')
    && !recipeRenderTs.includes('photoH = 248')
    && !recipeCanvasTs.includes('explodedUrl')
    && !recipeCanvasTs.includes('花材拆解')
    && !recipeCanvasTs.includes('summary.wrapping')
    && !recipeRenderTs.includes('createRadialGradient')
    && !recipeRenderTs.includes('recipe.selectedPrefs')
    && !recipeRenderTs.includes('getRecipeNotes')
    && !recipeRenderTs.includes('selectedPrefs')
    && !recipeCanvasTs.includes('ctx.strokeStyle')
    && !recipeCanvasTs.includes('ctx.stroke()'),
  'Canvas 花束卡导出与页面预览 1:1 一致：新标题、1:1 正方形单正面成品图零裁切、去爆炸图/包装/彩球/旧标签');
  const scenePickerWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-scene-picker/index.wxml'), 'utf8');
  const scenePickerTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-scene-picker/index.ts'), 'utf8');
  const scenePickerWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-scene-picker/index.wxss'), 'utf8');
  const scenePickerJson = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-scene-picker/index.json'), 'utf8');
  assert.ok(!scenePickerWxml.includes('flora-top-wash') && !scenePickerTs.includes('flora-top-wash')
    && !scenePickerWxss.includes('flora-top-wash') && !scenePickerWxss.includes('--flora-wash'),
  '灵感挑花保持纯白画布不叠加流雾');
  assert.ok(!scenePickerWxml.includes('mist-orb') && !scenePickerJson.includes('mist-orb')
    && !scenePickerWxml.includes('compactTop')
    && !scenePickerWxml.includes('<input') && !scenePickerWxml.includes('<textarea')
    && !scenePickerWxml.includes('场景快选') && !scenePickerWxml.includes('查看花束卡')
    && !scenePickerWxml.includes('精选展示')
    && scenePickerWxml.includes('灵感挑花') && scenePickerWxml.includes('scroll-x')
    && scenePickerWxml.includes('对象') && scenePickerWxml.includes('花色') && scenePickerWxml.includes('形态')
    && scenePickerWxml.includes('color-dot')
    && scenePickerWxml.includes('猫狗友好') && scenePickerWxml.includes('淡雅低香') && scenePickerWxml.includes('耐放')
    && scenePickerWxml.includes('换序') && scenePickerWxml.includes('onLoadMore')
    && scenePickerWxml.includes('一键放宽条件')
    && scenePickerWxml.includes('mode="aspectFill"') && !scenePickerWxml.includes('mode="aspectFit"'),
  '灵感挑花采用 3 排横滑筛选、花色圆点、3 颗轻偏好、满幅 aspectFill 双列画册与分批续载');
  assert.ok(/grid-template-columns:\s*repeat\(2/.test(scenePickerWxss)
    && /\.rec-media\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/s.test(scenePickerWxss)
    && !/\.rec-card\s*\{[^}]*border:\s*1px/s.test(scenePickerWxss),
  '灵感挑花双列 1:1 无框画册卡片合规生效');

  const searchWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-search/index.wxml'), 'utf8');
  const searchTs = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-search/index.ts'), 'utf8');
  const searchWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-search/index.wxss'), 'utf8');
  assert.ok(searchTs.includes('养宠|猫|狗|宠物'), '搜索页仍支持搜养宠/猫狗');
  assert.ok(searchTs.includes('onScroll') && searchTs.includes('searched: false') && searchTs.includes('searched: true')
    && searchWxml.includes("search-inplace-header")
    && searchWxml.includes("scrolled ? 'scrolled' : ''")
    && !searchWxml.includes('<top-nav'),
  '搜索页统一紧凑顶栏、滚动浮线与 searched 状态就绪');
  assert.ok(searchWxml.includes('wx:if="{{!searched && !loading && !keyword}}"')
    && searchWxml.includes('大家都在搜')
    && searchWxml.includes('wx:if="{{!searched && !loading && keyword}}"')
    && searchWxml.includes('搜索「{{keyword}}」 ›') && searchWxml.includes('bindtap="onSearch"'),
  '搜索页热词随 searched 收放并提供输入中轻提示行');
  assert.ok(searchWxml.includes('mode="aspectFill"') && searchWxml.includes('mode="aspectFit"')
    && searchWxml.includes('species-img') && searchWxss.includes('mix-blend-mode: multiply')
    && !/\.res-row\s*\{[^}]*border:\s*1px/s.test(searchWxss)
    && /\.res-row\s*\{[^}]*min-height:\s*68px/s.test(searchWxss)
    && /\.res-thumb\s*\{[^}]*width:\s*56px[^}]*height:\s*56px/s.test(searchWxss)
    && searchWxss.includes('.res-row + .res-row::before')
    && !/\.hot-chip\s*\{[^}]*border:\s*1px/s.test(searchWxss)
    && !/\.search-box\s*\{[^}]*border:\s*1px/s.test(searchWxss),
  '搜索页无框胶囊、无框画廊结果行与满幅花束图/融合花鉴图完备');

  const loginWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/pages/login/index.wxml'), 'utf8');
  const loginTs = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/pages/login/index.ts'), 'utf8');
  const loginWxss = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/pages/login/index.wxss'), 'utf8');
  assert.ok(!loginWxml.includes('flora-top-wash') && !loginTs.includes('flora-top-wash')
    && !loginWxss.includes('flora-top-wash') && !loginWxss.includes('--flora-nav-surface')
    && loginWxml.includes('bordered="{{scrolled}}"') && loginTs.includes('onPageScroll')
    && loginTs.includes('e.scrollTop > 8'),
  '登录页收回流雾回归纯白画布并接入顶栏滚动态');
  assert.ok(!loginWxml.includes('getPhoneNumber') && !loginTs.includes('getPhoneNumber')
    && loginWxml.includes('open-type="chooseAvatar"') && loginWxml.includes('type="nickname"')
    && loginWxml.includes('policyAgreed') && loginWxml.includes('policyError')
    && loginWxml.includes('nicknameError') && loginWxml.includes('onTogglePolicy')
    && loginTs.includes('policyError') && loginTs.includes('nicknameError') && loginTs.includes('onLogout'),
  '登录页保留头像昵称能力、协议勾选拦截与退出流程且零手机号授权');
  assert.ok(!loginWxml.includes('收藏心仪花束') && !loginWxml.includes('brand-squircle')
    && !loginWxml.includes('openid-card') && !loginWxml.includes('记住定制偏好') && !loginWxml.includes('微信配方卡')
    && loginWxml.includes('轻点选择头像') && loginWxml.includes('login-skeleton')
    && loginWxml.includes('account-avatar--fallback') && loginWxml.includes('profileInitial')
    && !loginWxss.includes('--flora-border-input')
    && !loginWxss.includes('.benefits') && !loginWxss.includes('.openid-card')
    && /\.nick-input\s*\{[^}]*background-color:\s*var\(--surface-warm\)[^}]*border:\s*1\.5px solid transparent/s.test(loginWxss)
    && /\.nick-input\.is-focused\s*\{[^}]*border-color:\s*var\(--fg\)/s.test(loginWxss),
  '个人资料设置页极简画册对齐版无灰大盒、居中头像与柔灰无边输入域生效');
  assert.ok(/\.checkbox\s*\{[^}]*border:\s*1\.5px solid var\(--meta\)/s.test(loginWxss)
    && /\.checkbox\s*\{[^}]*background-color:\s*var\(--surface\)/s.test(loginWxss)
    && /\.avatar-img\s*\{[^}]*width:\s*76px;[^}]*height:\s*76px;/s.test(loginWxss),
  '登录页未选复选框边界对比度满足 >= 3:1 且居中 76px 圆形头像对齐编辑资料页');
  for (const tile of wall.data.tiles) {
    assert.ok(tile.meaningShort && tile.meaningShort.length >= 4 && tile.meaningShort.length <= 6, tile.id);
    assert.ok(tile.name && tile.imageUrl);
    assert.ok(!('petSafe' in tile), '花材卡片不再携带猫狗绿点标记');
  }

  const api = load('services/species');
  const all = await api.listSpecies();
  const bouquets = await catalog.listBouquets();
  assert.ok(bouquets.every(b => !('priceMax' in b) && !('spinAsset' in b)),
    '全量 bouquets 零 priceMax 与零 spinAsset');
  const assertValidJpeg = (absPath, label) => {
    assert.ok(fs.existsSync(absPath), label + ' 必须物理存在');
    const buf = fs.readFileSync(absPath);
    assert.ok(buf.length >= 4, label + ' 不得为空文件');
    assert.equal(buf[0], 0xff, label + ' 必须具备 JPEG SOI 魔数');
    assert.equal(buf[1], 0xd8, label + ' 必须具备 JPEG SOI 魔数');
  };
  assert.equal(new Set(bouquets.map(b => b.coverImageKey)).size, bouquets.length,
    '24 款花束封面 coverImageKey 必须互不重复（严禁张冠李戴复用旧图）');
  for (const b of bouquets) {
    assert.match(b.coverImageKey, /^tiaohua\/bouquet-[a-z0-9-]+\.jpg$/, b.id + ' 花束封面必须指向微信白名单兼容的 JPG 资源');
    assertValidJpeg(require.resolve('../miniprogram/assets/mock/' + b.coverImageKey), b.id + ' 花束封面图');
  }
  const tiaohuaDir = nodePath.resolve(__dirname, '../miniprogram/assets/mock/tiaohua');
  const tiaohuaFiles = fs.readdirSync(tiaohuaDir).filter(name => name !== '.DS_Store').sort();
  assert.equal(tiaohuaFiles.filter(name => /\.webp$/i.test(name)).length, 0,
    'miniprogram/assets/mock/tiaohua/ 不得存在 .webp（微信本地代码包白名单静默丢弃 .webp）');
  const expectedMockFiles = [
    ...bouquets.map(b => b.coverImageKey.replace(/^tiaohua\//, '')),
    ...all.map(sp => 'species-' + sp.id + '.jpg'),
  ].sort();
  assert.equal(expectedMockFiles.length, 87, '24 款花束 + 63 款单花共 87 张图鉴资产');
  assert.deepEqual(tiaohuaFiles, expectedMockFiles, 'tiaohua/ 目录下 87 张 JPG 必须与 24 花束 + 63 单花 1:1 完整闭合，零断链零孤儿');
  // 永久防回归断言：微信代码包硬编码后缀白名单不含 .webp，严禁 miniprogram/ 本地静态资产出现任何 .webp（WebP 仅限远端 HTTPS/COS）
  const localWebpFiles = [];
  const walkForWebp = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue;
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) walkForWebp(full);
      else if (/\.webp$/i.test(entry.name)) localWebpFiles.push(nodePath.relative(nodePath.resolve(__dirname, '..'), full));
    }
  };
  walkForWebp(nodePath.resolve(__dirname, '../miniprogram'));
  assert.deepEqual(localWebpFiles, [],
    '严禁 miniprogram/ 本地静态资产出现 .webp（微信 wxapkg 后缀白名单不支持本地 .webp，真机预览与发版会被静默丢弃；WebP 仅限远端 CloudBase/COS HTTPS 图）');
  // 校验孤立社区死代码与旧 AI 页面已彻底清理出小程序
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/pages/guanghua')), '未注册 pages/guanghua 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/pkg-guanghua')), '未使用的 pkg-guanghua 分包须已彻底移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/pkg-tiaohua/pages/form-category')), '无入口孤立页 form-category 须已彻底移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/pkg-tiaohua/pages/ai-advisor')), '旧 ai-advisor 页面须已替换为 scene-picker');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/mock/posts.ts')), 'mock/posts.ts 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/services/post.ts')), 'services/post.ts 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/types/post.ts')), 'types/post.ts 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/services/ai-advisor.ts')), 'services/ai-advisor.ts 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/mock/ai.ts')), 'mock/ai.ts 须已移除');
  assert.ok(!fs.existsSync(nodePath.resolve(__dirname, '../miniprogram/types/ai.ts')), 'types/ai.ts 须已移除');
  assert.equal(new Set(all.map(sp => sp.id)).size, 63);
  const requiredTextFields = [
    'category', 'name', 'latin', 'imageKey', 'vibe', 'season', 'vaseLife',
    'careDifficulty', 'scent', 'petLabel', 'meaning', 'meaningShort', 'story',
    'vaseStyling',
  ];
  const launchAdded19Ids = new Set([
    'amaranthus-green', 'anthurium-green', 'aspidistra-leaf', 'clematis-lavender',
    'dahlia-peach', 'dandelion-pink-preserved', 'eucalyptus-bleached',
    'gerbera-black-eye-pink', 'iris-lavender', 'mum-burgundy-pompon',
    'noble-fir', 'oncidium-yellow', 'orchid-pink', 'peony-sarah',
    'peperomia-argyreia', 'rose-champagne', 'rose-pink-avalanche',
    'sweet-pea-white', 'tagetes-marigold',
  ]);
  const launchPetSafeIds = new Set([
    'aspidistra-leaf', 'gerbera-black-eye-pink', 'orchid-pink', 'peperomia-argyreia',
    'rose-champagne', 'rose-pink-avalanche',
  ]);
  const petDb = new Map(require('../workbench/shared/pet-safety-db.json').map(row => [row.id, row]));
  assert.equal(all.filter(sp => launchAdded19Ids.has(sp.id)).length, 19);
  for (const sp of all) {
    for (const key of requiredTextFields) {
      assert.ok(typeof sp[key] === 'string' && sp[key].trim().length > 0, sp.id + ' ' + key + ' 不能为空');
    }
    assert.equal(sp.imageKey, 'tiaohua/species-' + sp.id + '.jpg', sp.id + ' imageKey 应指向 63 款小程序实拍图');
    assertValidJpeg(require.resolve('../miniprogram/assets/mock/' + sp.imageKey), sp.id + ' 单花标本图');
    assert.ok(Array.isArray(sp.orb) && sp.orb.length === 3 && sp.orb.every(hex => /^#[0-9A-Fa-f]{6}$/.test(hex)), sp.id + ' orb');
    assert.ok(Array.isArray(sp.tags) && sp.tags.length > 0 && sp.tags.every(tag => ['romantic', 'elder', 'minimal'].includes(tag)), sp.id + ' tags');
    assert.ok(Array.isArray(sp.alternatives) && sp.alternatives.length > 0
      && sp.alternatives.every(alt => alt.name && /^#[0-9A-Fa-f]{6}$/.test(alt.hex)), sp.id + ' alternatives');
    assert.ok(Array.isArray(sp.relatedBouquetIds), sp.id + ' relatedBouquetIds');
    assert.ok(sp.peakMonths.length && sp.peakMonths.every(m => Number.isInteger(m) && m >= 1 && m <= 12));
    assert.ok(sp.buyingTips.length && sp.rescueTips.length && sp.vaseStyling);
    assert.equal(sp.careSteps.length, 3);
    assert.ok(sp.meaningShort.length >= 4 && sp.meaningShort.length <= 6, sp.id + ' meaningShort');
    assert.ok(sp.story.length >= 35 && sp.story.length <= 65, sp.id + ' story');
    assert.ok(sp.zodiac === undefined || (typeof sp.zodiac === 'string' && sp.zodiac.trim().length >= 3),
      sp.id + ' zodiac 若存在须为合法非空星座');
    assert.ok(sp.birthMonth === undefined || (typeof sp.birthMonth === 'string' && sp.birthMonth.trim().length >= 4),
      sp.id + ' birthMonth 若存在须为合法传统诞生花');
    assert.ok(sp.giftFor.length >= 2 && sp.giftFor.length <= 3 && sp.giftFor.every(Boolean), sp.id + ' giftFor');
    const ids = bouquets.filter(b => b.speciesIds.includes(sp.id)).map(b => b.id);
    assert.deepEqual(sp.relatedBouquetIds, ids);
    const toxicity = petDb.get(sp.id);
    assert.ok(toxicity, sp.id + ' 缺少毒理档案');
    assert.equal(sp.petSafe, toxicity.catSafe && toxicity.dogSafe && toxicity.petSafe, sp.id);
    assert.equal(sp.petLabel, toxicity.petLabel, sp.id);
    if (launchAdded19Ids.has(sp.id)) {
      assert.ok(ids.length > 0, '首批补齐单花必须被真实花束引用: ' + sp.name);
      const row = petDb.get(sp.id);
      const safe = launchPetSafeIds.has(sp.id);
      assert.ok(row && row.names.includes(sp.name), sp.id + ' 必须按 ID 和名称命中毒理库');
      assert.deepEqual([row.catSafe, row.dogSafe, row.petSafe, sp.petSafe], [safe, safe, safe, safe], sp.id);
      assert.equal(sp.petLabel, row.petLabel, sp.id + ' 养宠提示必须与毒理库一致');
    }
  }

  // 传统花之档案口径回归：叶材零星座/除冬青外零诞生月 + 同属 100% 唯一零冲突
  const genusOf = latin => String(latin || '').split('·')[0].trim().split(/\s+/)[0].toLowerCase();
  const genusBirthMonths = new Map();
  const genusZodiacs = new Map();
  for (const sp of all) {
    const genus = genusOf(sp.latin);
    if (sp.category === 'foliage') {
      assert.equal(sp.zodiac, undefined, sp.id + ' 叶材严禁硬编对应星座');
      if (genus === 'ilex') {
        assert.equal(sp.birthMonth, '十二月诞生花', sp.id + ' 冬青应为十二月诞生花');
      } else {
        assert.equal(sp.birthMonth, undefined, sp.id + ' 非冬青叶材严禁填写诞生月');
      }
    }
    if (sp.birthMonth) {
      if (!genusBirthMonths.has(genus)) genusBirthMonths.set(genus, new Set());
      genusBirthMonths.get(genus).add(sp.birthMonth);
    }
    if (sp.zodiac) {
      if (!genusZodiacs.has(genus)) genusZodiacs.set(genus, new Set());
      genusZodiacs.get(genus).add(sp.zodiac);
    }
  }
  for (const [genus, set] of genusBirthMonths.entries()) {
    assert.equal(set.size, 1, `同属 ${genus} 的 birthMonth 存在冲突: ${[...set].join(', ')}`);
  }
  for (const [genus, set] of genusZodiacs.entries()) {
    assert.equal(set.size, 1, `同属 ${genus} 的 zodiac 存在冲突: ${[...set].join(', ')}`);
  }
  const roses = all.filter(sp => genusOf(sp.latin) === 'rosa');
  assert.ok(roses.length >= 13 && roses.every(sp => sp.birthMonth === '六月诞生花' && sp.zodiac === '金牛座 · 天秤座'),
    '全部玫瑰（Rosa 属）必须 100% 统一为六月诞生花 / 金牛座 · 天秤座');
  const carnations = all.filter(sp => /^Dianthus\s+caryophyllus\b/i.test(sp.latin));
  assert.ok(carnations.length >= 1 && carnations.every(sp => sp.birthMonth === '一月诞生花' && sp.zodiac === '摩羯座'),
    '全部康乃馨（Dianthus caryophyllus）必须 100% 统一为一月诞生花 / 摩羯座');
  const delphiniums = all.filter(sp => genusOf(sp.latin) === 'delphinium');
  assert.ok(delphiniums.length >= 1 && delphiniums.every(sp => sp.birthMonth === '七月诞生花' && sp.zodiac === '巨蟹座'),
    '全部飞燕草（Delphinium 属）必须 100% 统一为七月诞生花 / 巨蟹座');
  const mums = all.filter(sp => genusOf(sp.latin) === 'chrysanthemum');
  assert.ok(mums.length >= 2 && mums.every(sp => sp.birthMonth === '十一月诞生花' && sp.zodiac === '天蝎座'),
    '全部菊花（Chrysanthemum 属）必须 100% 统一为十一月诞生花 / 天蝎座');

  // P0/P1 养宠安全独立断言：petSafe:true 的花束必须 100% 真实猫狗友好
  const speciesById = new Map(all.map(sp => [sp.id, sp]));
  // 真实养护难度独立于 petSafe：63 款花材均由真实花艺常识配置，不再由养宠安全倒推。
  const expectedCareDifficulty = {
    pieris: '省心好养', eucalyptus: '省心好养', enkianthus: '省心好养', olive: '省心好养',
    nandina: '省心好养', carnation: '省心好养', lisianthus: '省心好养', orchid: '省心好养',
    sunflower: '省心好养',
    rose: '日常照料', spiraea: '日常照料', camellia: '日常照料', ranunculus: '日常照料',
    calla: '日常照料', chamomile: '日常照料',
    peony: '需多留意', tulip: '需多留意', hydrangea: '需多留意',
    'rose-cappuccino': '日常照料', 'rose-carola': '日常照料', delphinium: '需多留意',
    gypsophila: '省心好养', tweedia: '日常照料', lily: '日常照料',
  };
  assert.equal(all.length, 63, '小程序同步花材总数必须为 63 种');
  for (const sp of all) {
    assert.ok(['省心好养', '日常照料', '需多留意'].includes(sp.careDifficulty),
      sp.id + ' careDifficulty 必须为有效养护分级');
    if (sp.id in expectedCareDifficulty) {
      assert.equal(sp.careDifficulty, expectedCareDifficulty[sp.id], sp.id + ' careDifficulty 必须匹配真实养护难度');
    }
  }
  assert.equal(speciesById.get('rose').name, '荔枝玫瑰', 'rose 名称精修为荔枝玫瑰');
  assert.ok(speciesById.get('rose').latin.includes("Rosa 'Pink O'Hara'"), '荔枝玫瑰必须标明 Pink O\'Hara');
  assert.ok(speciesById.get('enkianthus').latin.startsWith('Enkianthus perulatus · '), '吊钟必须为日本吊钟 Enkianthus perulatus');
  assert.ok(speciesById.get('delphinium').latin.startsWith('Delphinium elatum · '), '切花飞燕草必须为高花翠雀 Delphinium elatum');
  assert.ok(speciesById.get('hydrangea-snowball').latin.startsWith('Viburnum macrocephalum · '), '青绿木绣球必须为中华木绣球而非欧洲雪球');
  assert.ok(speciesById.get('rose-luoshen').latin.includes("Rosa 'Mandala'"), '洛神玫瑰必须标明 Mandala');
  assert.equal(speciesById.get('peony').name, '奶白芍药');
  assert.equal(speciesById.get('eucalyptus').name, '银叶尤加利');
  assert.equal(speciesById.get('hydrangea').name, '雾蓝绣球');
  for (const sp of all) {
    assert.ok(sp.latin.includes(' · ') && !sp.latin.includes(' / '), sp.id + ' 学名必须为规范双段式且不含斜杠');
  }
  assert.equal(speciesById.get('rose-cappuccino').name, '卡布奇诺玫瑰');
  assert.equal(speciesById.get('rose-carola').name, '卡罗拉红玫瑰');
  assert.equal(speciesById.get('delphinium').name, '浅蓝飞燕草');
  assert.equal(speciesById.get('gypsophila').name, '白色满天星');
  assert.equal(speciesById.get('tweedia').name, '蓝星花');
  assert.equal(speciesById.get('lily').name, '白色香水百合');
  for (const id of ['rose-cappuccino', 'rose-carola']) {
    assert.equal(speciesById.get(id).petSafe, true, id + ' 必须为猫狗友好');
  }
  for (const id of ['delphinium', 'gypsophila', 'tweedia', 'lily']) {
    assert.equal(speciesById.get(id).petSafe, false, id + ' 必须明确标记为 petSafe=false');
  }
  assert.equal(speciesById.get('lily').petSafe, false, 'lily 严格 petSafe === false');
  assert.equal(speciesById.get('lily').petLabel, '对猫剧毒 · 养猫家庭严禁摆放');
  assert.equal(speciesById.get('gypsophila').petLabel, '养宠慎用 · 请远离猫狗');
  assert.equal(speciesById.get('delphinium').petLabel, '对猫狗有毒，请远离');
  assert.equal(speciesById.get('tweedia').petLabel, '养宠慎用 · 请远离猫狗');
  assert.match(petDb.get('tweedia').riskNote, /乳汁/);
  assert.equal(all.filter(sp => sp.petSafe).length, 25);
  assert.equal(speciesById.get('rose-ice-blue').petSafe, false);
  assert.match(speciesById.get('rose-ice-blue').careSteps.join(''), /喷色.*猫狗/);
  assert.equal(speciesById.get('rose-avalanche').petSafe, true);
  for (const id of ['rose-royal-blue', 'orchid-blue', 'rose-mint', 'rose-ice-blue']) {
    const r = petDb.get(id);
    assert.deepEqual([r.catSafe, r.dogSafe, r.petSafe, r.reasonCode], [false, false, false, 'processing'], id);
    assert.doesNotMatch(r.petLabel, /剧毒|友好/);
  }
  for (const id of ['gypsophila', 'gypsophila-pink', 'gypsophila-preserved']) {
    const r = petDb.get(id);
    assert.equal(r.petSafe, false);
    assert.equal(r.plantEvidence.cat, 'unknown');
    assert.doesNotMatch(r.riskNote + r.petLabel, /轻毒|皂苷/);
  }
  assert.equal(petDb.get('bells-of-ireland').latin, 'Moluccella laevis');
  assert.equal(petDb.get('campanula-unspecified').petSafe, false);
  assert.ok(speciesById.get('lily').careSteps.join('').includes('花药'), 'lily 养护步骤必须提醒去除花药');
  assert.ok(speciesById.get('lily').careSteps.join('').includes('养猫'), 'lily 养护步骤必须提醒养猫风险');
  const pinkRoseBasket = bouquets.find(b => b.id === 'pink-rose-basket');
  assert.deepEqual([...pinkRoseBasket.speciesIds].sort(),
    ['rose', 'rose-pink-avalanche'].sort(),
    'pink-rose-basket 必须关联 rose + rose-pink-avalanche');
  assert.ok(pinkRoseBasket.stems.some(stem => stem.speciesId === 'rose-pink-avalanche'), 'pink-rose-basket stems 必须包含粉红雪山玫瑰');
  assert.ok(bouquets.find(b => b.id === 'pink-gerbera-leaf').speciesIds.includes('gypsophila'),
    'pink-gerbera-leaf 必须关联 gypsophila');
  assert.ok(bouquets.find(b => b.id === 'ice-blue-rose-bouquet').speciesIds.includes('delphinium'),
    'ice-blue-rose-bouquet 必须关联 delphinium');
  for (const id of ['peony', 'tulip', 'hydrangea']) {
    assert.equal(speciesById.get(id).careDifficulty, '需多留意', id + ' 必须为需多留意');
  }
  for (const id of ['pieris', 'eucalyptus', 'carnation']) {
    assert.equal(speciesById.get(id).careDifficulty, '省心好养', id + ' 必须为省心好养');
  }
  assert.equal(speciesById.get('rose').petSafe, true, 'rose 仍为猫狗友好');
  assert.equal(speciesById.get('rose').careDifficulty, '日常照料', 'rose 猫狗友好但养护难度为日常照料');
  assert.equal(speciesById.get('eucalyptus').petSafe, false, 'eucalyptus 非猫狗友好');
  assert.equal(speciesById.get('eucalyptus').careDifficulty, '省心好养', 'eucalyptus 非猫狗友好但仍省心好养');
  for (const b of bouquets) {
    assert.ok(b.stems.length > 0, b.id + ' 必须包含通过 buildSpeciesStem 对齐的花材 stems');
    assert.deepEqual(b.stems.map(stem => stem.speciesId).sort(), [...b.speciesIds].sort(), b.id);
    assert.equal(b.petSafe, b.stems.every(stem => {
      const row = petDb.get(stem.speciesId);
      return row?.catSafe === true && row.dogSafe === true && row.petSafe === true;
    }), b.id + ' 必须按全配方逐项核对猫狗安全性');
    for (const stem of b.stems) {
      assert.equal(stem.petSafe, petDb.get(stem.speciesId).petSafe, b.id + ' 分卡判定已过期');
      assert.equal(stem.petLabel, petDb.get(stem.speciesId).petLabel, b.id + ' 分卡提示已过期');
      assert.notEqual(stem.role, 'wrapping', b.id + ' stems 不得包含包装项');
      assert.ok(stem.speciesId && speciesById.has(stem.speciesId), b.id + ' stem 必须关联已登记 speciesId');
      assert.ok(stem.careDifficulty && stem.careDifficulty.trim().length > 0,
        stem.id + ' 单材 careDifficulty 不能为空');
    }
  }
  const gerberaLeaf = bouquets.find(b => b.id === 'pink-gerbera-leaf');
  assert.equal(gerberaLeaf.petSafe, false, 'pink-gerbera-leaf 含白色满天星等非安全花材，不得标为养宠友好');
  const petSafeBouquets = bouquets.filter(b => b.petSafe === true);
  assert.equal(petSafeBouquets.length, 9, '首批 24 束应包含 9 款真实 100% 猫狗友好花束');
  assert.equal(new Set(petSafeBouquets.map(b => b.form)).size, 5, '9 款养宠友好花束覆盖 5 个形态（black-cone-red-rose 已纠偏归入抱抱桶）');
  assert.equal(bouquets.find(b => b.id === 'black-cone-red-rose').form, 'hug-bucket', 'black-cone-red-rose 须与真实库纠偏保持 hug-bucket 一致');
  assert.ok(petSafeBouquets.some(b => b.id === 'red-rose-wing-bucket'), 'red-rose-wing-bucket 必须维持 100% 养宠安全');
  assert.ok(petSafeBouquets.some(b => b.id === 'pink-rose-basket'), 'pink-rose-basket 必须维持 100% 养宠安全');
  const unsafeFlowerNames = [
    ...all.filter(sp => !sp.petSafe).map(sp => sp.name),
    '满天星',
    '银叶菊',
  ];
  for (const bouquet of petSafeBouquets) {
    assert.ok(bouquet.stems.length > 0, bouquet.id + ' 的 stems 不能为空');
    const stemSpeciesIds = new Set();
    for (const stem of bouquet.stems) {
      assert.notEqual(stem.role, 'wrapping', bouquet.id + ' stems 不应包含包装项');
      assert.ok(stem.speciesId, bouquet.id + ' 花材必须登记 speciesId: ' + stem.name);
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

  // 花鉴 7 个时令分类全部命中非空，且分页拼接与纯筛选函数结果 100% 一致
  const categoryCounts = {};
  for (const item of seasonApi.HUAJIAN_SEASON_TABS) {
    wall.onCategory(tap({ key: item.key }));
    await drainPagination(wall);
    assert.equal(wall.data.category, item.key);
    assert.equal(wall.data.scrollIntoTabId, 'season-tab-' + item.key);
    assert.ok(wall.data.tiles.length > 0, '花鉴时令分类非空: ' + item.key);
    const expected = seasonApi.filterSpeciesBySeason(all, item.key).map(sp => sp.id);
    assert.equal(wall.data.totalCount, expected.length, '花鉴总计准确: ' + item.key);
    assert.deepEqual(wall.data.tiles.map(t => t.id), expected, '花鉴时令分类命中: ' + item.key);
    categoryCounts[item.key] = wall.data.tiles.length;
  }
  assert.equal(categoryCounts.all, 63);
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
  for (const id of ['rose', 'carnation', 'lisianthus', 'eucalyptus', 'olive']) {
    assert.ok(idsOf('evergreen').includes(id), '四季常有包含 ' + id);
  }
  assert.ok(!idsOf('evergreen').includes('orchid'), '四季常有剔除 longLasting && cut-flower 误拉的季节性蝴蝶兰');

  // 「热门」按真实关联花束数降序，彻底剔除 0 束孤立花 pieris，且不随四季皮肤跳变
  wall.onCategory(tap({ key: 'hot' }));
  await drainPagination(wall);
  const hotExpected = seasonApi.filterSpeciesBySeason(all, 'hot').map(sp => sp.id);
  assert.ok(hotExpected.length >= 12 && hotExpected.length <= 16, 'Mock 63 热门降序取 12–16 种高频真花');
  assert.ok(!hotExpected.includes('pieris'), '热门彻底剔除 0 束孤立花 pieris 马醉木');
  for (const id of ['orchid', 'tulip', 'rose-carola', 'rose-avalanche', 'ranunculus', 'rose']) {
    assert.ok(hotExpected.includes(id), '热门包含高频真实关联花材 ' + id);
  }
  // 校验线上 384 池 >= 20 束真热度分支与降序排序
  const syntheticHot = seasonApi.filterSpeciesBySeason([
    { id: 'low', peakMonths: [3], season: '春', bouquetCount: 5 },
    { id: 'mid', peakMonths: [3], season: '春', bouquetCount: 20 },
    { id: 'top', peakMonths: [3], season: '春', bouquetCount: 88 },
  ], 'hot').map(sp => sp.id);
  assert.deepEqual(syntheticHot, ['top', 'mid'], '高热度池仅取 bouquetCount >= 20 且按降序排列');
  // 校验极暗黑玫瑰与炭黑兔尾草不再误落 cream
  assert.equal(seasonApi.resolveSpeciesColorFamily({
    orb: ['#1A1621', '#4C4354', '#334B32'], name: '厄瓜多尔黑玫瑰', vibe: '曜黑丝绒高冷焦点', category: 'cut-flower',
  }), 'cool', '厄瓜多尔黑玫瑰 #1A1621 归入 cool 不再误落 cream');
  assert.equal(seasonApi.resolveSpeciesColorFamily({
    orb: ['#5C5A63', '#D4D2D8', '#2E2D33'], name: '炭黑染兔尾草', vibe: '炭黑哑绒酷感风', category: 'foliage',
  }), 'cool', '炭黑染兔尾草 #5C5A63 归入 cool 不再误落 cream');

  const hotBySeason = {};
  for (const season of ['spring', 'summer', 'autumn', 'winter']) {
    app.setSeason(season);
    await wall.activate();
    await drainPagination(wall);
    const ids = wall.data.tiles.map(t => t.id);
    assert.ok(ids.length > 0, '热门非空: ' + season);
    assert.deepEqual(ids, hotExpected, '热门筛选固定稳定: ' + season);
    hotBySeason[season] = ids.join(',');
  }
  assert.equal(new Set(Object.values(hotBySeason)).size, 1, '热门在不同季节皮肤下结果完全一致');
  app.setSeason('spring');
  await wall.activate();
  await drainPagination(wall);
  assert.deepEqual(wall.data.tiles.map(t => t.id), hotExpected);

  // 轻筛胶囊（4 实用 + 6 色系圆点）单选、再点取消、组合筛选与清空重置
  wall.onCategory(tap({ key: 'all' }));
  await drainPagination(wall);
  for (const q of seasonApi.HUAJIAN_QUICK_FILTERS) {
    wall.onQuickFilter(tap({ key: q.key }));
    await drainPagination(wall);
    assert.equal(wall.data.quickFilter, q.key);
    assert.ok(wall.data.tiles.length > 0, '花鉴轻筛胶囊非空: ' + q.key);
    assert.ok(wall.data.tiles.every(t => seasonApi.matchesSpeciesQuickFilter(all.find(s => s.id === t.id), q.key)),
      '花鉴轻筛命中严格准确: ' + q.key);
    // 再点同一胶囊取消选中
    wall.onQuickFilter(tap({ key: q.key }));
    await drainPagination(wall);
    assert.equal(wall.data.quickFilter, '');
    assert.equal(wall.data.totalCount, 63);
  }
  for (const c of seasonApi.HUAJIAN_COLOR_OPTIONS) {
    wall.onColorFamily(tap({ key: c.key }));
    await drainPagination(wall);
    assert.equal(wall.data.colorFamily, c.key);
    assert.ok(wall.data.tiles.length > 0, '花鉴 6 色系圆点非空: ' + c.key);
    assert.ok(wall.data.tiles.every(t => seasonApi.resolveSpeciesColorFamily(all.find(s => s.id === t.id)) === c.key),
      '花鉴色系归类命中准确: ' + c.key);
    wall.onColorFamily(tap({ key: c.key }));
    await drainPagination(wall);
    assert.equal(wall.data.colorFamily, '');
  }
  // 组合筛选：春花 × 猫狗友好 × 柔粉 -> 清空轻筛仅清胶囊保留春花
  wall.onCategory(tap({ key: 'spring' }));
  await drainPagination(wall);
  wall.onQuickFilter(tap({ key: 'petSafe' }));
  await drainPagination(wall);
  wall.onColorFamily(tap({ key: 'pink' }));
  await drainPagination(wall);
  assert.equal(wall.data.category, 'spring');
  assert.equal(wall.data.quickFilter, 'petSafe');
  assert.equal(wall.data.colorFamily, 'pink');
  assert.ok(wall.data.tiles.length > 0, '组合筛选春花×猫狗友好×柔粉非空');
  wall.onClearQuickFilters();
  await drainPagination(wall);
  assert.equal(wall.data.category, 'spring', '清空轻筛保留当前时令');
  assert.equal(wall.data.quickFilter, '');
  assert.equal(wall.data.colorFamily, '');

  // 切换时令分类时如已滚动则平滑回顶
  wall.onScroll({ detail: { scrollTop: 80 } });
  assert.equal(wall.data.navSolid, true);
  const scrollBefore = wall.targets.length;
  wall.onCategory(tap({ key: 'all' }));
  await tick();
  assert.equal(wall.data.category, 'all');
  assert.equal(wall.data.tiles.length, 24, '花鉴首屏分页加载 24 种');
  assert.equal(wall.data.totalCount, 63);
  assert.equal(wall.data.hasMore, true);
  await drainPagination(wall);
  assert.equal(wall.data.tiles.length, 63);
  assert.equal(wall.targets.length, scrollBefore + 2, '切换分类时平滑回顶');
  assert.deepEqual(wall.targets.slice(scrollBefore), [[80, false], [0, true]]);
  wall.onScroll({ detail: { scrollTop: 0 } });
  assert.equal(wall.data.navSolid, false);
  wall.onReset();
  await drainPagination(wall);
  assert.equal(wall.data.category, 'all');
  assert.equal(wall.data.quickFilter, '');
  assert.equal(wall.data.colorFamily, '');
  assert.equal(wall.data.tiles.length, 63);

  // 3) 挑花 5 个金刚区入口：首屏分页 12 条 + 触底追加 24 条、命中非空、再次点击取消、与形态组合、空态重置
  await home.activate();
  await tick();
  assert.equal(home.data.bouquets.length, 12, '挑花首屏固定分页 12 条');
  assert.equal(home.data.totalCount, 24);
  assert.equal(home.data.hasMore, true);
  await drainPagination(home);
  assert.equal(home.data.bouquets.length, 24);
  assert.equal('activeKing' in home.data, false, '挑花首页不再维护 activeKing');
  // 首页点击 5 个 3D 专题图标直接进入独立全屏专题页，首页列表与滚动位 100% 原地保留
  const stackMod = load('utils/overlay-stack');
  const prevPagesForKing = global.getCurrentPages;
  try {
    stackMod.resetOverlayStackForTest();
    global.getCurrentPages = () => [{ route: 'pages/tiaohua/index' }];
    home.onScroll({ detail: { scrollTop: 320 } });
    const homeIdsBefore = home.data.bouquets.map(b => b.id);
    for (const key of ['daily', 'festival', 'season', 'cool', 'pet']) {
      home.onSelectKing(tap({ key }));
      const topEntry = stackMod.getOverlayStack().at(-1);
      assert.equal(topEntry.kind, 'collection');
      assert.equal(topEntry.motionType, 'fullscreen-airy');
      assert.equal(topEntry.params.channel, key);
      assert.equal(home.data._top, 320, '进入专题页不重置首页滚动位置');
      assert.deepEqual(home.data.bouquets.map(b => b.id), homeIdsBefore, '进入专题页不改写首页发现流');
      stackMod.popOverlay();
    }
    home.onScroll({ detail: { scrollTop: 0 } });
  } finally {
    stackMod.resetOverlayStackForTest();
    global.getCurrentPages = prevPagesForKing;
  }

  // 独立全屏专题组件 overlay-collection 5 频道 + 页内轻筛 + 触底分页 + 点卡 seed 跳详情 + 薄壳分享回归
  const collectionService = load('pkg-tiaohua/services/collection');
  const { COLLECTION_CHANNELS } = load('config/catalog-constants');
  {
    const query = collectionService.queryCollectionBouquets;
    const sample = { ...bouquets[0], dailyLight: true, subFilters: [], form: 'mini-bouquet' };
    assert.deepEqual(query([sample], [], { channel: 'daily' }).subTabs.map(t => t.key), ['all', 'bouquet']);
    const invalid = ['artificial', 'dried-preserved', undefined].map((materialType, i) =>
      ({ ...sample, id: 'invalid-' + i, materialType, petSafe: true }));
    for (const { key } of collectionService.COLLECTION_SUB_TABS.pet) {
      assert.equal(query(invalid, [], { channel: 'pet', subTab: key }).totalMatched, 0);
    }

    const variants = [
      { id: 'rose-autumn', peakMonths: [1, 2, 3, 4, 9, 10, 11] },
      { id: 'rosemary', peakMonths: [1, 2, 3, 4, 9, 10, 11] },
      { id: 'rose-evergreen', peakMonths: Array.from({ length: 12 }, (_, i) => i + 1) },
      { id: 'rose-spring', peakMonths: [3, 4, 5] },
      { id: 'dahlia-autumn', peakMonths: [8, 9, 10, 11] },
    ];
    const pool = variants.map(({ id }) => ({ ...sample, id, mainSpeciesIds: [id] }));
    const autumn = query(pool, variants, { channel: 'season', subTab: 'autumn' });
    assert.deepEqual(new Set(autumn.items.map(b => b.id)), new Set(['rose-autumn', 'dahlia-autumn']));
  }
  const channelItemSets = {};
  for (const ch of COLLECTION_CHANNELS) {
    const col = mountComponent('pkg-tiaohua/components/overlay-collection', {
      overlayMode: true,
      overlayKey: 'col-' + ch.key,
      channel: ch.key,
    }).attach();
    await tick();
    await tick();
    assert.equal(col.data.ready, true);
    assert.equal(col.data.channelKey, ch.key);
    assert.equal(col.data.channelMeta.title, ch.title);
    assert.ok(col.data.items.length > 0 && col.data.totalMatched >= col.data.items.length, ch.key + ' 首屏有真实花束');
    if (ch.key === 'season') {
      assert.equal(col.data.activeSubTab, app.globalData.season, '当季花信默认自动选中当前全局季节');
    } else {
      assert.equal(col.data.activeSubTab, 'all');
    }
    if (col.data.hasMore) {
      const beforeLen = col.data.items.length;
      await col.onLoadMore();
      assert.ok(col.data.items.length > beforeLen, ch.key + ' 触底续载增加花束');
    }
    assert.equal(col.data.items.length, col.data.totalMatched, ch.key + ' 翻完后总数精准一致');
    channelItemSets[ch.key] = new Set(col.data.items.map(i => i.id));
    assert.equal(col.data.activeSubTabScrollId, 'col-sub-' + col.data.activeSubTab);
    const groups = col.data.subTabs.filter(t => t.key !== 'all').map(({ key }) => {
      const page = collectionService.queryCollectionBouquets(bouquets, all, {
        channel: ch.key, subTab: key, limit: bouquets.length,
      });
      if (['daily', 'pet', 'season'].includes(ch.key)) assert.ok(page.totalMatched > 0, ch.key + '/' + key);
      return page.items.map(b => b.id);
    });
    if (ch.key !== 'season') assert.deepEqual(new Set(groups.flat()), channelItemSets[ch.key]);
    if (ch.key === 'pet') {
      assert.deepEqual(col.data.subTabs.map(t => t.key),
        ['all', 'bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase']);
      assert.deepEqual(col.data.subTabs.map(t => t.label),
        ['全部', '花束', '抱抱桶', '花盒', '花篮', '瓶插']);
      assert.equal(groups.flat().length, col.data.totalMatched);
      assert.ok(col.data.items.every(i => {
        const b = bouquets.find(b => b.id === i.id);
        return b.petSafe === true && b.materialType === 'fresh';
      }));
    }
    if (ch.key === 'daily') {
      const legacyColRe = /迷你小束|韩式手捧|法式自然|瓶插桌花|精致礼器|手捧花束|抱桶花盒|瓶插花篮/;
      assert.ok(col.data.subTabs.every(t => !legacyColRe.test(t.label)), '日常见面轻筛禁止残留旧词');
      assert.ok(col.data.subTabs.some(t => t.key === 'bouquet' && t.label === '花束'));
    }
    if (ch.key === 'cool') {
      const green = collectionService.queryCollectionBouquets(bouquets, all, { channel: 'cool', subTab: 'green' });
      assert.ok(green.items.some(b => b.id === 'noble-fir-bucket'));
    }
    // 切换页内轻筛子标签（基于动态 subTabs）
    const secondSub = col.data.subTabs[1];
    if (secondSub) {
      await col.onSelectSubTab(tap({ key: secondSub.key }));
      assert.equal(col.data.activeSubTab, secondSub.key);
      assert.equal(col.data.activeSubTabScrollId, 'col-sub-' + secondSub.key);
      const expectedSub = collectionService.queryCollectionBouquets(bouquets, all, {
        channel: ch.key,
        subTab: secondSub.key,
        season: ch.key === 'season' ? secondSub.key : app.globalData.season,
        offset: 0,
        limit: 12,
      }, { enabled: true, sessionId: col.data._sessionId });
      assert.deepEqual(col.data.items.map(i => i.id), expectedSub.items.map(i => i.id), ch.key + ':' + secondSub.key);
    }
    if (ch.key !== 'season') {
      await col.onResetSubTab();
      assert.equal(col.data.activeSubTabScrollId, 'col-sub-all');
    }
    // 滚动上报与点卡 seed 跳详情
    col.onScroll({ detail: { scrollTop: 96 } });
    assert.equal(col.data.scrolled, true);
    assert.ok(col.events.some(([ev, payload]) => ev === 'scrolltop' && payload.scrollTop === 96));
    col.detach();
  }
  // 日常与节日交集严格为 0
  for (const id of channelItemSets.daily) {
    assert.ok(!channelItemSets.festival.has(id), '日常见面与节日限定 0 重合: ' + id);
  }
  // 专题页点花束卡透传完整 seed 叠入全屏 bouquet-detail
  try {
    stackMod.resetOverlayStackForTest();
    global.getCurrentPages = () => [{ route: 'pages/tiaohua/index' }];
    const colTap = mountComponent('pkg-tiaohua/components/overlay-collection', {
      overlayMode: true,
      overlayKey: 'col-tap-seed',
      channel: 'cool',
    }).attach();
    await tick();
    await tick();
    const firstCard = colTap.data.items[0];
    colTap.onOpenBouquet(tap({ id: firstCard.id }));
    const opened = stackMod.getOverlayStack().at(-1);
    assert.equal(opened.kind, 'bouquet-detail');
    assert.equal(opened.params.id, firstCard.id);
    assert.equal(opened.seed.coverUrl, firstCard.coverUrl);
    assert.equal(opened.seed.name, firstCard.name);
    assert.equal(opened.seed.shortName, firstCard.shortName);
    assert.equal(opened.seed.badgeText, firstCard.badgeText);
    assert.equal(opened.seed.badgeTone, firstCard.badgeTone);
    colTap.detach();
  } finally {
    stackMod.resetOverlayStackForTest();
    global.getCurrentPages = prevPagesForKing;
  }
  {
    const page = thinPage('pkg-tiaohua/pages/collection');
    page.onLoad({ key: 'pet' });
    assert.equal(page.data.channel, 'pet');
    assert.ok(!('imageUrl' in page.onShareAppMessage()));
    const col = mountComponent('pkg-tiaohua/components/overlay-collection', { overlayMode: false });
    col.initChannel(page.data.channel);
    col.data.activeSubTab = 'korean-bouquet';
    await col.loadFirstPage();
    assert.equal(col.data.activeSubTab, 'all');
    assert.equal(col.data.activeSubTabScrollId, 'col-sub-all');
    assert.equal(col.data.totalMatched, channelItemSets.pet.size);
    const [, detail] = col.events.filter(([name]) => name === 'sharecover').at(-1);
    page.onShareCover({ detail });
    assert.ok(detail.imageUrl);
    assert.equal(page.onShareAppMessage().imageUrl, col.data.items[0].fallbackCoverUrl);
    page.onShareCover({ detail: { imageUrl: '' } });
    assert.ok(!('imageUrl' in page.onShareAppMessage()));
  }

  // 独立薄壳页面冷启、旧入参兼容（hot/gift -> festival）与 5 专题独立微信转发
  for (const ch of COLLECTION_CHANNELS) {
    const colPage = thinPage('pkg-tiaohua/pages/collection');
    colPage.onLoad({ channel: ch.key });
    assert.equal(colPage.data.ready, true);
    assert.equal(colPage.data.channel, ch.key);
    const share = colPage.onShareAppMessage();
    assert.equal(share.title, '芙洛拉 · ' + ch.title);
    assert.equal(share.path, '/pkg-tiaohua/pages/collection/index?channel=' + ch.key);
  }
  for (const legacy of ['hot', 'gift']) {
    const legacyPage = thinPage('pkg-tiaohua/pages/collection');
    legacyPage.onLoad({ channel: legacy });
    assert.equal(legacyPage.data.channel, 'festival', '旧入参 ' + legacy + ' 平滑映射至 festival');
  }

  assert.deepEqual(
    home.data.formTabs.map(t => t.id),
    ['all', 'bouquet', 'hug-bucket', 'gift-box', 'hand-basket', 'table-vase'],
    '挑花顶栏为推荐 + 5 大纯物理容器（6 枚一屏零截字）',
  );
  assert.deepEqual(
    home.data.formTabs.map(t => t.label),
    ['推荐', '花束', '抱抱桶', '花盒', '花篮', '瓶插'],
    '挑花顶栏文案为 6 枚直白中文容器名',
  );
  home.onSelectForm(tap({ form: 'bouquet' }));
  await drainPagination(home);
  assert.deepEqual(
    home.data.subFormTabs.map(t => [t.id, t.label, t.fullLabel]),
    [['all', '全部', '花束'], ['handheld', '小束', '小束'], ['standard', '中束', '中束']],
    'Mock 24 束下切入花束自动展示非空二级轻筛（全部/小束/中束）',
  );
  const expectedBouquetAll = await catalog.listRecommendedBouquetPage(
    { primaryForm: 'bouquet', subForm: 'all', season: home.data._currentSeason },
    null,
    30,
    { sessionId: home.data._sessionId },
  );
  assert.deepEqual(home.data.bouquets.map(b => b.id), expectedBouquetAll.items.map(b => b.id));
  assert.deepEqual(
    new Set(home.data.bouquets.map(b => b.id)),
    new Set(bouquets.filter(b => catalog.matchesPrimaryAndSubForm(b, 'bouquet', 'all')).map(b => b.id)),
  );
  home.onSelectSubForm(tap({ sub: 'handheld' }));
  await drainPagination(home);
  assert.equal(home.data.activeSubForm, 'handheld');
  assert.deepEqual(
    new Set(home.data.bouquets.map(b => b.id)),
    new Set(bouquets.filter(b => catalog.matchesPrimaryAndSubForm(b, 'bouquet', 'handheld')).map(b => b.id)),
  );
  // 大库（>50 束）严格防空桶阈值验证：开业花篮仅 1 束时花篮隐藏二级行，补齐满 4 束后自动点亮
  const mkSynthetic = (id, form, extra = {}) => ({ ...bouquets[0], id, form, wrappingStyle: '', sizeSpec: '', shortName: id, name: id, badgeText: '', ...extra });
  const bigCatalog = [
    ...Array.from({ length: 10 }, (_, i) => mkSynthetic('bh-' + i, 'mini-bouquet', { sizeTier: 'handheld' })),
    ...Array.from({ length: 20 }, (_, i) => mkSynthetic('bs-' + i, 'korean-bouquet', { sizeTier: 'standard' })),
    ...Array.from({ length: 5 }, (_, i) => mkSynthetic('bg-' + i, 'french-bouquet', { sizeTier: 'grand' })),
    ...Array.from({ length: 10 }, (_, i) => mkSynthetic('br-' + i, 'gift-box')),
    ...Array.from({ length: 4 }, (_, i) => mkSynthetic('bc-' + i, 'gift-box', { subForm: 'box-cake', shortName: '鲜花蛋糕盒' })),
    ...Array.from({ length: 10 }, (_, i) => mkSynthetic('kh-' + i, 'hand-basket')),
    mkSynthetic('ko-1', 'table-vase', { shortName: '粉蓝极光开业花架', subForm: 'basket-opening' }),
  ];
  assert.deepEqual(catalog.getVisibleSubFormTabs('bouquet', bigCatalog).map(t => t.id), ['all', 'handheld', 'standard', 'grand'], '大库花束三档均 >=4 完整展示');
  assert.deepEqual(catalog.getVisibleSubFormTabs('gift-box', bigCatalog).map(t => t.id), ['all', 'box-regular', 'box-cake'], '大库花盒礼盒与蛋糕花(4)均 >=4 立即展示');
  assert.deepEqual(catalog.getVisibleSubFormTabs('hand-basket', bigCatalog), [], '大库花篮开业花篮仅 1 束 (<4) 自动隐藏防空桶');
  assert.deepEqual(catalog.getVisibleSubFormTabs('hug-bucket', bigCatalog), [], '抱抱桶不设二级行');
  assert.deepEqual(catalog.getVisibleSubFormTabs('table-vase', bigCatalog), [], '瓶插不设二级行');
  const bigCatalogWith4Opening = [
    ...bigCatalog,
    mkSynthetic('ko-2', 'table-vase', { shortName: '鎏金开业花架', subForm: 'basket-opening' }),
    mkSynthetic('ko-3', 'table-vase', { shortName: '红金开业花架', subForm: 'basket-opening' }),
    mkSynthetic('ko-4', 'table-vase', { shortName: '奶油开业花架', subForm: 'basket-opening' }),
  ];
  assert.deepEqual(
    catalog.getVisibleSubFormTabs('hand-basket', bigCatalogWith4Opening).map(t => t.id),
    ['all', 'basket-hand', 'basket-opening'],
    '开业花篮补满 4 束后零改代码自动点亮花篮二级轻筛',
  );
  home.onResetFilters();
  await drainPagination(home);
  assert.equal(home.data.activeForm, 'all');
  assert.equal(home.data.activeSubForm, 'all');
  assert.deepEqual(home.data.subFormTabs, []);
  assert.equal(home.data.bouquets.length, 24);

  // 4) 花材详情：花语故事 / 买养百科 双面切换与数据完整
  const detail = page('species-detail');
  await detail.onLoad({ id: 'pieris' });
  assert.equal(detail.data.months.length, 12);
  assert.equal(detail.data.months.filter(m => m.current).length, 1);
  assert.ok(detail.data.foliage);
  assert.equal(detail.data.activeTab, 'story');
  assert.equal(detail.data.storyQuote, '静谧守望');
  assert.ok(detail.data.storyBody.includes('油亮深绿'));
  assert.deepEqual(detail.data.archive.giftFor, ['乔迁新居', '书房清供', '长久陪伴']);
  assert.equal(detail.data.archive.zodiac, '');
  assert.equal(detail.data.archive.birthMonth, '');
  assert.equal(detail.data.archive.hasAny, true);
  assert.ok(detail.data.attrs.scent && detail.data.attrs.vaseLife && detail.data.attrs.careLevel);
  assert.equal(detail.data.vaseLifeLabel, '水养期');
  assert.equal(detail.data.vaseLifeValue, '约 2–3 个月');
  assert.equal(detail.data.attrs.careLevel, '省心好养');
  assert.equal(detail.data.showAttrStrip, true);
  assert.equal(detail.data.scrolled, false);
  detail.onPageScroll({ scrollTop: 8 });
  assert.equal(detail.data.scrolled, false);
  detail.onPageScroll({ scrollTop: 9 });
  assert.equal(detail.data.scrolled, true);
  detail.onPageScroll({ scrollTop: 0 });
  assert.equal(detail.data.scrolled, false);
  detail.onPreviewSpecimen();
  assert.deepEqual(previewCall, { urls: [detail.data.imageUrl], current: detail.data.imageUrl });
  detail.onSwitchTab(tap({ tab: 'care' }));
  assert.equal(detail.data.activeTab, 'care');
  detail.onSwitchTab(tap({ tab: 'story' }));
  assert.equal(detail.data.activeTab, 'story');
  await detail.onLoad({ id: 'rose' });
  assert.equal(detail.data.storyQuote, '炽热偏爱');
  assert.equal(detail.data.archive.zodiac, '金牛座 · 天秤座');
  assert.equal(detail.data.archive.birthMonth, '六月诞生花');
  assert.equal(detail.data.archive.hasAny, true);
  assert.deepEqual(detail.data.archive.giftFor, ['恋人告白', '纪念日', '重要偏爱']);
  await detail.onLoad({ id: 'winterberry' });
  assert.equal(detail.data.archive.zodiac, '');
  assert.equal(detail.data.archive.birthMonth, '十二月诞生花');
  assert.equal(detail.data.archive.hasAny, true);
  await detail.onLoad({ id: 'rose' });
  assert.equal(detail.data.vaseLifeLabel, '瓶插期');
  assert.equal(detail.data.vaseLifeValue, '5–8 天');
  assert.equal(detail.data.attrs.careLevel, '日常照料');
  detail.onSwitchTab(tap({ tab: 'care' }));
  assert.equal(detail.data.activeTab, 'care');
  await detail.onLoad({ mode: 'stem', bouquetId: 'pink-rose-basket', stemId: 'pink-rose-basket-rose-1' });
  assert.equal(detail.data.months.length, 12, '花束单材继承 baseSpecies 花期');
  assert.ok(detail.data.buyingTips.length && detail.data.rescueTips.length, '花束单材继承 baseSpecies 买养贴士');
  assert.equal(detail.data.attrs.careLevel, '日常照料');
  assert.equal(detail.data.vaseLifeLabel, '瓶插期');
  assert.equal(detail.data.vaseLifeValue, '5–8 天');
  assert.equal(detail.data.showAttrStrip, true);

  // 5) 搜索支持星座 / 诞生月 / 花语 / 赠礼场景
  const searchPage = searchComponent();
  for (const keyword of ['养宠', '猫狗友好', '水养绿枝', '马醉木', '温柔百搭']) {
    searchPage.setData({ keyword });
    await searchPage.runSearch();
    const matches = searchPage.data.speciesResults;
    assert.ok(matches.length);
    if (/猫|宠/.test(keyword)) assert.deepEqual(matches.map(t => t.id), all.filter(sp => sp.petSafe).map(sp => sp.id));
    if (keyword === '水养绿枝') assert.equal(matches.length, all.filter(sp => sp.category === 'foliage').length);
  }
  for (const [keyword, mustInclude] of [
    ['金牛座', ['rose', 'rose-cappuccino', 'rose-carola', 'lily-of-the-valley']],
    ['摩羯座', ['carnation']],
    ['狮子座', ['sunflower']],
    ['一月', ['carnation']],
    ['六月', ['rose', 'rose-cappuccino', 'rose-carola', 'rose-avalanche', 'rose-ice-blue']],
    ['七月', ['delphinium']],
    ['十一月', ['mum-pingpong-green', 'mum-burgundy-pompon']],
    ['十二月', ['winterberry']],
    ['送妈妈', ['rose', 'camellia', 'carnation', 'hydrangea', 'nandina', 'sunflower', 'orchid']],
    ['感恩致谢', ['carnation']],
    ['闺蜜', ['tulip', 'ranunculus', 'lisianthus', 'rose-peach-avalanche']],
    ['炽热偏爱', ['rose']],
    ['古希腊', ['rose']],
    ['星河偏爱', ['rose-ice-blue']],
    ['红火顺遂', ['winterberry']],
  ]) {
    searchPage.setData({ keyword });
    await searchPage.runSearch();
    const gotIds = searchPage.data.speciesResults.map(t => t.id);
    for (const id of mustInclude) {
      assert.ok(gotIds.includes(id), keyword + ' 应命中 ' + id);
    }
  }

  // 6) 我的：四季流雾与重看四季开屏收归设置弹层，个人头极简化，收藏画廊复用高定 <bouquet-card>
  const wodeWxml = fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.wxml'), 'utf8');
  const wodeWxss = fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.wxss'), 'utf8');
  const wodeTs = fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.ts'), 'utf8');
  const wodeJson = JSON.parse(fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.json'), 'utf8'));
  assert.ok(!wodeWxml.includes('season-switcher') && !wodeWxss.includes('.season-switcher'));
  assert.ok(fs.readFileSync(require.resolve('../miniprogram/pages/tiaohua/index.wxml'), 'utf8').includes('bind:seasonchange="onSwitchSeason"'));
  assert.equal(wodeJson.usingComponents?.['bouquet-card'], '/components/bouquet-card/index', '我的页须复用高定 bouquet-card');
  assert.ok(wodeWxml.includes('收藏花束、随时查看和分享花束卡')
    && wodeWxml.includes('<bouquet-card')
    && wodeWxml.includes('bind:tap="onOpenBouquet"')
    && wodeWxml.includes('分享花艺名片')
    && wodeWxml.includes('profile-edit-link')
    && !wodeWxml.includes('花束卡 ›')
    && !wodeWxml.includes('重看开屏动画')
    && !wodeWxss.includes('24rpx')
    && !wodeWxml.includes('配方卡') && !wodeWxml.includes('配方备注')
    && !wodeWxml.includes('已写备注') && !wodeWxml.includes('note-badge')
    && !wodeWxss.includes('.note-badge') && !wodeTs.includes('hasNote'),
  '我的页收藏画廊复用 bouquet-card、移走底部重看开屏并零 24rpx 违规');
  const sheet = component('pkg-wode/components/settings-sheet');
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
  const sheetWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/components/settings-sheet/index.wxml'), 'utf8');
  assert.ok(sheetWxml.includes('四季流雾') && sheetWxml.includes('aria-pressed')
    && sheetWxml.includes('重看四季开屏') && sheetWxml.includes('bindtap="replaySplash"'),
  '设置弹层包含四季流雾切换与重看四季开屏入口');

  const me = shellPage({ tab: '2' });
  me.onSwitchSeason({ currentTarget: { dataset: {} }, detail: sheetEvent.detail });
  assert.equal(app.globalData.season, 'summer');
  assert.equal(store.get(STORAGE_KEYS.SEASON), 'summer');
  assert.equal(me.data.currentSeason, 'summer');
  assert.equal(me.data.seasonClass, 'season-summer');
  assert.equal(me.data.currentSeasonLabel, '夏 · 晴海暖阳');
  assert.equal(me.view(2).data.seasonClass, 'season-summer');
  await home.activate();
  assert.equal(home.data.seasonClass, 'season-summer');
  // 切换至夏季后，「当季花信」专题页自动默认选中夏花，并支持页内切四季
  const summerCol = mountComponent('pkg-tiaohua/components/overlay-collection', {
    overlayMode: true,
    overlayKey: 'col-summer-check',
    channel: 'season',
  }).attach();
  await tick();
  await tick();
  assert.equal(summerCol.data.activeSubTab, 'summer', '全局夏季时当季花信默认自动选中夏花');
  assert.deepEqual(
    summerCol.data.items.map(b => b.id),
    collectionService.queryCollectionBouquets(bouquets, all, { channel: 'season', subTab: 'summer', season: 'summer', offset: 0, limit: 12 }, { enabled: true, sessionId: summerCol.data._sessionId }).items.map(b => b.id),
  );
  for (const sKey of ['autumn', 'winter', 'spring']) {
    await summerCol.onSelectSubTab(tap({ key: sKey }));
    assert.equal(summerCol.data.activeSubTab, sKey);
    assert.deepEqual(
      summerCol.data.items.map(b => b.id),
      collectionService.queryCollectionBouquets(bouquets, all, { channel: 'season', subTab: sKey, season: sKey, offset: 0, limit: 12 }, { enabled: true, sessionId: summerCol.data._sessionId }).items.map(b => b.id),
    );
  }
  summerCol.detach();
  await wall.activate();
  assert.equal(wall.data.seasonClass, 'season-summer');
  wall.onCategory(tap({ key: 'hot' }));
  await drainPagination(wall);
  assert.deepEqual(wall.data.tiles.map(t => t.id),
    seasonApi.filterSpeciesBySeason(all, 'hot').map(sp => sp.id));
  assert.deepEqual(wall.data.tiles.map(t => t.id), hotExpected);
  wall.onCategory(tap({ key: 'all' }));
  await drainPagination(wall);
  for (const tab of [2, 1, 0]) {
    me.applyIntent({ tab });
    assert.equal(me.data.activeTab, tab);
    assert.equal(me.data.currentSeason, 'summer');
    assert.equal(me.view().data.seasonClass, 'season-summer');
  }
  me.onSwitchSeason({ currentTarget: { dataset: {} }, detail: { season: 'spring' } });
  assert.equal(app.globalData.season, 'spring');
  assert.equal(store.get(STORAGE_KEYS.SEASON), 'spring');
}

async function browse() {
  const home = tabView('tiaohua');
  let viewportTop = 0;
  home.createSelectorQuery = () => ({
    select(selector) { assert.equal(selector, '.tab-scroll'); return this; },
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
  await home.activate();
  await tick();
  assert.equal(home.data.bouquets.length, 12, '挑花首屏仅渲染 12 张卡');
  await drainPagination(home);
  assert.equal(home.data.bouquets.length, 24);
  const initialHeaderHeight = home.data.headerHeight;
  for (const [scrollTop, solid] of [[-5, false], [5, false], [10, false], [11, true], [1910, true], [12, true], [10, false]]) {
    home.onScroll({ detail: { scrollTop } });
    assert.equal(home.data.navSolid, solid);
    assert.equal(home.data.headerHeight, initialHeaderHeight, '上滑和回顶不改动顶栏占位');
  }
  function verifyReset() {
    assert.ok(home.targets.shift()[0] > 0);
    assert.deepEqual(home.targets.shift(), [0, true]);
    assert.equal(home.data._top, 0);
    assert.equal(home.data.navSolid, false);
    home.onScroll({ detail: { scrollTop: 32 } });
    assert.equal(home.data.navSolid, false, '回顶中间帧不能重新显示遮罩');
    home.onScroll({ detail: { scrollTop: 0 } });
    assert.equal(home.data.navSolid, false);
    assert.equal(home.data._top, 0);
  }
  home.onScroll({ detail: { scrollTop: 20 } });
  const stackForBrowse = load('utils/overlay-stack');
  const prevPagesBrowse = global.getCurrentPages;
  try {
    stackForBrowse.resetOverlayStackForTest();
    global.getCurrentPages = () => [{ route: 'pages/tiaohua/index' }];
    home.onSelectKing(tap({ key: 'festival' }));
    assert.equal(stackForBrowse.getOverlayStack().at(-1)?.kind, 'collection');
    assert.equal(stackForBrowse.getOverlayStack().at(-1)?.params.channel, 'festival');
    assert.equal(home.data._top, 20, '点专题图标打开浮层不改变首页滚动位');
    assert.equal(home.data.bouquets.length, 24, '点专题图标不清空首页发现精选');
    assert.equal(home.targets.length, 0, '点专题图标不触发首页回顶');
    stackForBrowse.closeAllOverlays();
  } finally {
    stackForBrowse.resetOverlayStackForTest();
    global.getCurrentPages = prevPagesBrowse;
  }
  home.onScroll({ detail: { scrollTop: 70 } });
  home.onSelectForm(tap({ form: 'bouquet' }));
  verifyReset();
  await drainPagination(home);
  const allBouquets = await catalog.listBouquets();
  assert.equal(home.data.bouquets.length, allBouquets.filter(item => catalog.matchesPrimaryAndSubForm(item, 'bouquet', 'all')).length);
  home.onScroll({ detail: { scrollTop: 80 } });
  assert.equal(home.data.navSolid, true);
  assert.deepEqual(home.data.formTabs, catalog.getPrimaryFormTabs());
  for (const { id } of home.data.formTabs.slice(2)) {
    home.onSelectForm(tap({ form: id }));
    if (id === 'hug-bucket') verifyReset();
    await drainPagination(home);
    assert.equal(home.data.scrollIntoTabId, 'form-tab-' + id);
    assert.equal(home.data.activeSubForm, 'all');
    const expectedForm = await catalog.listRecommendedBouquetPage(
      { primaryForm: id, subForm: 'all', season: home.data._currentSeason },
      null,
      30,
      { sessionId: home.data._sessionId },
    );
    assert.deepEqual(home.data.bouquets.map(item => item.id), expectedForm.items.map(item => item.id));
    assert.deepEqual(
      new Set(home.data.bouquets.map(item => item.id)),
      new Set(allBouquets.filter(item => catalog.matchesPrimaryAndSubForm(item, id, 'all')).map(item => item.id)),
    );
  }
  assert.equal(home.data.activeForm, 'table-vase');
  home.onScroll({ detail: { scrollTop: 80 } });
  home.onSelectForm(tap({ form: 'all' }));
  verifyReset();
  await drainPagination(home);
  viewportTop = 160;
  home.activate();
  assert.equal(home.data.navSolid, true);
  viewportTop = 0;
  home.activate();
  assert.equal(home.data.navSolid, false, '切回首页后按实际位置关闭遮罩');
  assert.equal(home.data.bouquets.length, 24);
  home.onSelectForm(tap({ form: 'bouquet' }));
  await drainPagination(home);
  assert.equal(home.data.catalogReady, true);
  assert.equal(home.data.bouquets.length, allBouquets.filter(item => catalog.matchesPrimaryAndSubForm(item, 'bouquet', 'all')).length);
  home.onResetFilters();
  await drainPagination(home);
  assert.equal(home.data.scrollIntoTabId, 'form-tab-all');
  assert.equal(home.data.bouquets.length, 24);
  const quantityPattern = /\d+\s*[枝支片扎朵把束]/;
  const validRoleLabels = new Set(['主花', '配花', '叶材']);
  const validFullFormPrefix = /^(小束|中束|大束|抱抱桶|礼盒花盒|蛋糕花盒|手提花篮|开业花篮|瓶插)(?: · |$)/;
  assert.equal(catalog.formatBouquetFormSpec({ form: 'mini-bouquet', sizeSpec: '迷你小号 · 约 26×38cm', speciesIds: ['tulip'] }), '小束 · 约 26×38cm', '小束前缀去重');
  assert.equal(catalog.formatBouquetFormSpec({ form: 'korean-bouquet', sizeSpec: '中号 · 约 34×42cm', speciesIds: ['rose'] }), '中束 · 约 34×42cm', '中束前缀去重');
  assert.equal(catalog.formatBouquetFormSpec({ form: 'korean-bouquet', sizeSpec: '超大号花束 · 约 48×56cm', speciesIds: ['rose'] }), '大束 · 约 48×56cm', '大束前缀去重');
  assert.equal(catalog.formatBouquetFormSpec({ form: 'table-vase', sizeSpec: '瓶插桌花 · 约 26×38cm' }), '瓶插 · 约 26×38cm', '瓶插前缀去重');
  assert.equal(catalog.formatBouquetFormSpec({ form: 'korean-bouquet', sizeSpec: '中束 · 中大号 · 约 38×45cm', speciesIds: ['rose'] }), '中束 · 约 38×45cm', '中束禁止双重前缀');
  assert.equal(catalog.formatBouquetFormSpec({ form: 'korean-bouquet', sizeSpec: '中号 · 约 34×42cm', sizeTierOverride: 'grand', speciesIds: ['rose'] }), '大束 · 约 34×42cm', '人工覆写档位生效');
  for (const item of await catalog.listBouquets()) {
    for (const stem of item.stems) {
      assert.ok(['quantity', 'count', 'countText'].every(key => !(key in stem)), item.id + ' stems 不应含数量属性');
      assert.ok(!quantityPattern.test(JSON.stringify(stem)), item.id + ' 单花分卡不得夹带数量词');
      if (stem.speciesId === 'noble-fir') assert.equal(stem.name, '诺贝松枝');
    }
    for (const key of ['main', 'secondary', 'foliage']) {
      const val = item.recipeSummary[key] || '';
      assert.ok(!quantityPattern.test(val), `${item.id} recipeSummary.${key} 不得含数量词：${val}`);
    }
    const detail = page('bouquet-detail');
    await detail.onLoad({ id: item.id });
    assert.equal('materials' in detail.data, false, '花束详情已合并重复的花材清单字段');
    assert.deepEqual(detail.data.craftMaterials, [], item.id + ' 鲜切/干花束不走工艺文字回退');
    const expectedSpec = catalog.formatBouquetFormSpec(item);
    assert.equal(detail.data.displaySizeSpec, expectedSpec, item.id + ' 详情规格行前缀去重一致');
    assert.match(expectedSpec, validFullFormPrefix, item.id + ' 详情规格须以直白完整中文形态名开头: ' + expectedSpec);
    assert.ok(!/^(桌面花艺|鲜花花盒|手捧花|瓶插桌花)\s*·/.test(expectedSpec) && !/(瓶插 · 瓶插|手提花篮 · 手提花篮|抱抱桶 · 抱抱桶|礼盒花盒 · 礼盒花盒|小束 · 小束|中束 · 中束|大束 · 大束)/.test(expectedSpec),
      item.id + ' 形态规格严禁重复拼接: ' + expectedSpec);
    const cardData = await catalog.getRecipeCardByBouquetId(item.id);
    assert.equal(cardData.sizeSpec, expectedSpec, item.id + ' 花束卡服务与详情规格口径 100% 一致');
    assert.ok(detail.data.coverUrl && detail.data.coverUrl.includes(item.coverImageKey));
    assert.ok(detail.data.stems.length);
    for (const s of detail.data.stems) {
      const cap = String(s.caption || '');
      assert.ok(!cap.includes('包装'), '所用花材不含包装项');
      assert.ok(!quantityPattern.test(cap),
        `${item.id} 所用花材 caption 不得含枝数或数量：${cap}`);
      if (item.stems.length) {
        assert.ok(validRoleLabels.has(cap), `${item.id} 所用花材 caption 仅显示角色：${cap}`);
      }
    }
    if (!item.stems.length) assert.ok(detail.data.stems.every(stem => item.speciesIds.includes(stem.id)));
  }
  const bouquetDetail = page('bouquet-detail');
  await bouquetDetail.onLoad({ id: 'marigold-sculpture' });
  assert.ok(bouquetDetail.data.nav.totalHeaderHeight >= bouquetDetail.data.nav.statusBarHeight);
  assert.ok(bouquetDetail.data.nav.statusBarHeight >= 0);
  assert.equal(bouquetDetail.data.scrolled, false);
  bouquetDetail.onPageScroll({ scrollTop: 200 });
  assert.equal(bouquetDetail.data.scrolled, false);
  bouquetDetail.onPageScroll({ scrollTop: 201 });
  assert.equal(bouquetDetail.data.scrolled, true);
  bouquetDetail.onPageScroll({ scrollTop: 0 });
  assert.equal(bouquetDetail.data.scrolled, false);
  assert.equal(typeof bouquetDetail.onHeroImgLoad, 'undefined', '不再按图片比例切换画幅');
  assert.equal(typeof bouquetDetail.onBack, 'function');
  const backBefore = backCount;
  pageStackLength = 2;
  bouquetDetail.onBack();
  assert.equal(backCount, backBefore + 1, '有上一页时安全返回上一页');
  pageStackLength = 1;
  bouquetDetail.onBack();
  assert.equal(route, '/pages/tiaohua/index', '无上一页时回到挑花首页');
  pageStackLength = 2;
  for (const kind of ['search', 'scene-picker', 'recipe-card', 'collection']) {
    const path = 'pkg-tiaohua/components/overlay-' + kind;
    const standalone = mountComponent(path);
    const before = backCount;
    standalone.onBack();
    assert.equal(backCount, before + 1);
    pageStackLength = 1;
    route = '';
    standalone.onBack();
    assert.equal(route, '/pages/tiaohua/index');
    pageStackLength = 2;
    const overlay = mountComponent(path, { overlayMode: true, overlayKey: kind });
    overlay.onBack();
    assert.deepEqual(overlay.events, [['close', { key: kind }]]);
  }
  const first = (await catalog.listBouquetPage()).items[0].id;
  const coldDetail = page('bouquet-detail');
  await coldDetail.onLoad({});
  assert.equal(coldDetail.data.bouquet.id, first);
  const coldRecipe = page('recipe-card');
  await coldRecipe.onLoad({});
  assert.equal(coldRecipe.data.recipe.bouquetId, first);
  const wmMod = load('pkg-tiaohua/utils/watermark-canvas');
  wmMod.clearWatermarkedPreviewCache();
  const wmCanvasStub = {
    width: 0,
    height: 0,
    getContext: () => ({ fillStyle: '', globalAlpha: 1, fillRect() {}, save() {}, restore() {}, drawImage() {} }),
    createImage: () => ({ width: 1200, height: 1200, set src(_u) { setImmediate(() => this.onload?.()); } }),
  };
  bouquetDetail.createSelectorQuery = () => ({
    select() { return this; },
    fields(_options, callback) { callback({ node: wmCanvasStub }); return this; },
    exec() { return this; },
  });
  previewCall = null;
  await bouquetDetail.onPreview();
  assert.deepEqual(previewCall, {
    urls: ['memory.png'],
    current: 'memory.png',
  }, '花束详情点击大图必须经离屏 Canvas 压印 Flora 水印后打开 previewImage，严禁传裸图 URL');
  assert.notEqual(previewCall.urls[0], bouquetDetail.data.coverUrl, '预览地址不得为无水印裸图');
  wmMod.clearWatermarkedPreviewCache();
  previewCall = null;
  let wmFailToast = '';
  const origToast = wx.showToast;
  wx.showToast = opts => { wmFailToast = opts.title || ''; };
  bouquetDetail.createSelectorQuery = () => ({
    select() { return this; },
    fields(_options, callback) { callback({ node: null }); return this; },
    exec() { return this; },
  });
  try {
    await bouquetDetail.onPreview();
    assert.equal(previewCall, null, '离屏水印合成异常时严禁回退裸图 URL 调用 previewImage');
    assert.equal(wmFailToast, '大图准备失败，请轻点重试');
  } finally {
    wx.showToast = origToast;
  }
  const species = page('species-detail');
  await species.onLoad({ id: 'rose' });
  species.onSeeAll();
  assert.ok(species.data.expanded);
  assert.equal(species.data.related.length, (await catalog.listBouquets({ speciesId: 'rose' })).length);
}

async function mediaSafety() {
  // 媒体路径解析：统一映射、严拒 HTTP / 任意外域 / 用户信息 / query / 片段 / 路径穿越
  const media = load('config/media');
  const sampleSha = 'a'.repeat(64);
  assert.equal(media.resolveMediaUrl('guanghua/bouquet-lychee-rose.jpg'),
    '/assets/mock/guanghua/bouquet-lychee-rose.jpg');
  assert.equal(media.resolveMediaUrl('http://cdn.flora.example.com/a.jpg'), '', '必须拒绝 HTTP 协议');
  assert.equal(media.resolveMediaUrl('https://cdn.flora.example.com/a.jpg'), '', '未配置或占位域名必须拒绝');
  assert.equal(media.resolveMediaUrl('https://evil.attacker.com/objects/' + sampleSha + '.jpg'), '', '任意外域必须拒绝');
  assert.equal(media.resolveMediaUrl('/assets/brand/flora-icon.png'), '/assets/brand/flora-icon.png');
  assert.equal(media.resolveMediaUrl('/pkg-guanghua/assets/../secret'), '');
  assert.equal(media.resolveMediaUrl('wxfile://tmp/flora/a.jpg'), 'wxfile://tmp/flora/a.jpg');
  assert.equal(media.resolveMediaUrl(''), '');
  for (const unsafe of [
    '../secret', 'guanghua/../secret', 'guanghua/./secret',
    'guanghua\\secret', 'guanghua/frame\\..\\secret', '/assets/../secret',
    '%2e%2e/secret', '.%2e/secret', '%2e%2e%2fsecret',
    '%252e%252e%252fsecret', '../secret%00.jpg', 'guanghua/frame%2',
    'cloud://wrong-env.wrong-bucket/objects/' + sampleSha + '.jpg',
    'javascript:alert(1)',
  ]) {
    assert.equal(media.resolveMediaUrl(unsafe), '', '路径穿越或恶意地址必须拒绝: ' + unsafe);
  }
  assert.equal(FEATURES.USE_MOCK_DATA, true);
  const prevOrigin = FEATURES.CLOUDBASE_MEDIA_ORIGIN;
  const prevEnv = FEATURES.CLOUDBASE_ENV_ID;
  const prevBuckets = FEATURES.CLOUDBASE_ALLOWED_BUCKETS;
  FEATURES.USE_MOCK_DATA = false;
  FEATURES.CLOUDBASE_ENV_ID = 'flora-prod-test';
  FEATURES.CLOUDBASE_MEDIA_ORIGIN = 'https://media.flora-tcb.qcloud.la';
  FEATURES.CLOUDBASE_ALLOWED_BUCKETS = ['flora-pub', 'flora-priv'];
  try {
    assert.equal(
      media.resolveMediaUrl(`objects/${sampleSha}.jpg`),
      `https://media.flora-tcb.qcloud.la/objects/${sampleSha}.jpg`,
    );
    assert.equal(
      media.resolveMediaUrl(`https://media.flora-tcb.qcloud.la/objects/${sampleSha}.webp`),
      `https://media.flora-tcb.qcloud.la/objects/${sampleSha}.webp`,
    );
    assert.equal(
      media.resolveMediaUrl(`cloud://flora-prod-test.flora-priv/private/avatars/${'b'.repeat(32)}/${'c'.repeat(32)}.jpg`),
      `cloud://flora-prod-test.flora-priv/private/avatars/${'b'.repeat(32)}/${'c'.repeat(32)}.jpg`,
    );
    assert.equal(media.resolveMediaUrl(`https://user@media.flora-tcb.qcloud.la/objects/${sampleSha}.jpg`), '', '拒绝 userinfo');
    assert.equal(media.resolveMediaUrl(`https://media.flora-tcb.qcloud.la/objects/${sampleSha}.jpg?token=1`), '', '拒绝未授权 query');
    assert.equal(media.resolveMediaUrl(`https://media.flora-tcb.qcloud.la/objects/${sampleSha}.jpg#frag`), '', '拒绝 fragment');
    assert.equal(media.resolveMediaUrl(`cloud://other-env.flora-priv/private/avatars/${'b'.repeat(32)}/${'c'.repeat(32)}.jpg`), '', '拒绝跨环境 fileID');
    assert.equal(media.resolveMediaUrl(`cloud://flora-prod-test.evil-bucket/objects/${sampleSha}.jpg`), '', '拒绝未授权 bucket');
  } finally {
    FEATURES.USE_MOCK_DATA = true;
    FEATURES.CLOUDBASE_MEDIA_ORIGIN = prevOrigin;
    FEATURES.CLOUDBASE_ENV_ID = prevEnv;
    FEATURES.CLOUDBASE_ALLOWED_BUCKETS = prevBuckets;
  }
}

async function search() {
  const s = searchComponent();
  const { MOCK_DATA } = load('services/mock-data');
  const { searchByIntent } = load('pkg-tiaohua/services/search-intent');
  const ids = items => items.map(item => item.id).sort();
  const safe = items => ids(items.filter(item => item.petSafe === true));
  assert.deepEqual(s.data.hotQueries, ['花束', '抱抱桶', '花盒', '瓶插', '蝴蝶兰', '郁金香', '芍药', '猫狗友好']);
  for (const keyword of ['猫狗友好', '猫狗', '猫狗安全', '养宠友好', '宠物友好']) {
    const { bouquets, species } = searchByIntent(keyword, MOCK_DATA);
    assert.deepEqual(ids(bouquets), safe(MOCK_DATA.bouquets));
    assert.deepEqual(ids(species), safe(MOCK_DATA.species));
    assert.equal(bouquets.length, 9);
    assert.deepEqual(ids((await catalog.listBouquetPage({ keyword })).items), ids(bouquets));
  }
  const sample = { ...MOCK_DATA.bouquets[0], name: '永生花 干花', petSafe: false };
  const fixture = { species: MOCK_DATA.species, bouquets: [
    { ...sample, id: 'fresh', materialType: 'fresh' },
    { ...sample, id: 'dried', materialType: 'dried-preserved' },
    { ...sample, id: 'fake', materialType: 'artificial' },
  ] };
  for (const term of ['干花', '永生花']) assert.deepEqual(ids(searchByIntent(term, fixture).bouquets), ['dried']);
  // 新旧物理形态词搜索召回（含蛋糕花/开业花篮/巨型花束/手捧花束 + 全部旧 8 词 100% 命中）
  const synSearchPool = {
    species: MOCK_DATA.species,
    bouquets: [
      ...MOCK_DATA.bouquets,
      { ...sample, id: 'syn-cake', form: 'gift-box', shortName: '玫瑰蛋糕花盒', name: '粉荔枝玫瑰鲜花蛋糕礼盒', subForm: 'box-cake' },
      { ...sample, id: 'syn-open', form: 'table-vase', shortName: '粉蓝极光开业花架', name: '开业大花架', subForm: 'basket-opening' },
      { ...sample, id: 'syn-grand', form: 'korean-bouquet', shortName: '99朵巨型玫瑰花束', name: '巨型红玫瑰花束', sizeTier: 'grand' },
    ],
  };
  for (const q of ['蛋糕花', '鲜花蛋糕', '蛋糕花盒']) assert.deepEqual(ids(searchByIntent(q, synSearchPool).bouquets), ['syn-cake'], q + ' 应精准命中蛋糕花');
  for (const q of ['开业花篮', '开业花架']) assert.deepEqual(ids(searchByIntent(q, synSearchPool).bouquets), ['syn-open'], q + ' 应精准命中开业花篮');
  for (const q of ['大束', '大花束', '大号花束', '巨型花束']) assert.deepEqual(ids(searchByIntent(q, synSearchPool).bouquets), ['syn-grand'], q + ' 应精准命中 grand');
  for (const q of ['小束', '小花束', '小号花束', '手捧花束']) assert.ok(searchByIntent(q, synSearchPool).bouquets.length > 0, q + ' 应命中 handheld');
  for (const q of ['中束', '中号花束', '标准花束']) assert.ok(searchByIntent(q, synSearchPool).bouquets.length > 0, q + ' 应命中 standard');
  for (const legacy of ['韩式', '法式', '迷你小束', '抱抱桶', '精致花盒', '瓶插桌花', '瓶插', '手提花篮', '创意花束', '折翼花束']) {
    assert.ok(searchByIntent(legacy, synSearchPool).bouquets.length > 0, '旧词/新别名 ' + legacy + ' 必须 100% 命中');
  }
  assert.deepEqual(ids(searchByIntent('耐放', MOCK_DATA).species), ids(MOCK_DATA.species.filter(sp => sp.longLasting === true)));
  assert.deepEqual(ids(searchByIntent('淡雅', MOCK_DATA).species), ids(MOCK_DATA.species.filter(load('utils/species-color').isMildScentSpecies)));
  assert.ok(searchByIntent('Peony', MOCK_DATA).species.some(sp => sp.name.includes('芍药')));
  await s.runSearch('猫狗 月球测试');
  assert.equal(s.data.empty, true);
  assert.deepEqual(s.data.suggestions, []);
  s.onClear();
  const original = MOCK_DATA.bouquets;
  try {
    MOCK_DATA.bouquets = Array.from({ length: 65 }, (_, i) => ({ ...sample, id: 'safe-' + i, petSafe: true }));
    await s.runSearch('猫狗');
    assert.equal(s.data.totalBouquetCount, 65);
    assert.equal(s.data.hasMoreBouquets, true);
    assert.equal(s.data.bouquetResults.length, 30);
    await Promise.all([s.onLoadMoreBouquets(), s.onLoadMoreBouquets()]);
    assert.equal(s.data.bouquetResults.length, 60);
    await s.onLoadMoreBouquets();
    assert.deepEqual(ids(s.data.bouquetResults), ids(MOCK_DATA.bouquets));
    assert.equal(s.data.hasMoreBouquets, false);
    await s.runSearch('猫狗');
    const stale = s.onLoadMoreBouquets();
    s.onClear();
    await stale;
    assert.equal(s.data.bouquetResults.length, 0);
  } finally {
    MOCK_DATA.bouquets = original;
  }
  assert.equal(s.data.searched, false);
  s.onScroll({ detail: { scrollTop: 8 } });
  assert.equal(s.data.scrolled, false);
  s.onScroll({ detail: { scrollTop: 9 } });
  assert.equal(s.data.scrolled, true);
  s.onScroll({ detail: { scrollTop: 0 } });
  assert.equal(s.data.scrolled, false);
  const query = keyword => { s.onInput(field('keyword', keyword)); return s.runSearch(); };
  // 校验新 5 形态高频热搜词、小红书热词及旧词别名全部精准命中
  assert.ok(s.data.hotQueries.includes('花束') && s.data.hotQueries.includes('抱抱桶') && s.data.hotQueries.includes('花盒') && s.data.hotQueries.includes('瓶插'), '热搜词同步为新 5 物理形态日常词');
  for (const hot of s.data.hotQueries) {
    await query(hot);
    assert.ok(s.data.bouquetResults.length, hot);
    assert.ok(s.data.bouquetResults.length > 0 || s.data.speciesResults.length > 0, '热搜词命中非空: ' + hot);
  }
  assert.deepEqual(s.data.searchHistory, [...s.data.hotQueries].reverse());
  const restored = searchComponent().attach();
  assert.deepEqual(restored.data.searchHistory, s.data.searchHistory);
  await restored.onPickHistory(tap({ q: '芍药' }));
  assert.equal(restored.data.searchHistory[0], '芍药');
  assert.equal(new Set(restored.data.searchHistory).size, 8);
  restored.onClearHistory();
  assert.deepEqual(wx.getStorageSync('flora_search_history_v1'), []);
  await withStorageFull(() => restored.runSearch('猫狗'));
  assert.equal(restored.data.bouquetResults.length, 9);
  for (const term of ['韩式手捧', '迷你小束', '法式自然', '抱抱桶', '精致花盒', '瓶插桌花', '手提花篮', '创意花束']) {
    await query(term);
    assert.ok(s.data.bouquetResults.length > 0, '新形态词搜出花束: ' + term);
  }
  const inventory = await catalog.listBouquets();
  for (const [term, form] of [['抱抱桶', 'hug-bucket'], ['花盒', 'gift-box']]) {
    await query(term);
    assert.deepEqual(s.data.bouquetResults.map(b => b.id).sort(),
      inventory.filter(b => b.form === form).map(b => b.id).sort(), term + ' 与拆分后的形态精确一致');
  }
  for (const [term, minCount] of [['手捧花', 8], ['桌花', 4], ['郁金香 手捧花', 1]]) {
    await query(term);
    assert.ok(s.data.bouquetResults.length >= minCount, `旧词别名命中 ${term}: ${s.data.bouquetResults.length}`);
  }
  assert.equal(s.data.searched, true);
  for (const keyword of ['蝴蝶兰', '生日', '送妈妈', '尤加利']) {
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
  assert.equal(s.data.searched, false, '清除后恢复热词区');
  s.onInput(field('keyword', '玫'));
  assert.equal(s.data.searched, false, '输入新词未提交时收起旧结果');
  assert.equal(s.data.bouquetResults.length, 0);
  assert.equal(s.data.keyword, '玫');

  // 竞态回归：模拟异步 setData 回调，onPickHot 后立刻输入未确认新词，不得提交新词
  const race = searchComponent();
  const deferredCallbacks = [];
  race.setData = function setData(changes, done) {
    Object.assign(this.data, changes);
    if (typeof done === 'function') deferredCallbacks.push(done);
  };
  const searchCalls = [];
  const runSearch = race.runSearch;
  race.runSearch = function trackedRunSearch(overrideKeyword) {
    searchCalls.push(overrideKeyword === undefined ? this.data.keyword : overrideKeyword);
    return runSearch.call(this, overrideKeyword);
  };
  race.onPickHot(tap({ q: '郁金香' }));
  race.onInput(field('keyword', '未确认'));
  for (const callback of deferredCallbacks.splice(0)) callback();
  await tick();
  await tick();
  assert.deepEqual(searchCalls, ['郁金香'], 'onPickHot 同步提交点击热词，不因延迟回调提交未确认输入');
  assert.equal(race.data.keyword, '未确认');
  assert.equal(race.data.searched, false, '竞态后维持未提交态');
  assert.equal(race.data.loading, false);
  assert.equal(race.data.bouquetResults.length, 0);
}

async function scenePicker() {
  const bouquets = await catalog.listBouquets();
  const species = await load('services/species').listSpecies();
  const sceneSvc = load('pkg-tiaohua/services/scene-picker');
  const stackApi = load('utils/overlay-stack');
  const byId = new Map(bouquets.map(b => [b.id, b]));
  const picker = scenePickerComponent({ overlayMode: true, overlayKey: 'picker-test' }).attach();
  await tick();
  assert.equal(picker.data.ready, true, '灵感挑花加载完成后立即可用');
  assert.equal(picker.data.recommendations.length, 12, '首屏默认直出 12 束灵感');
  assert.equal(picker.data.hasMore, true);
  assert.equal(picker.data.totalMatched, bouquets.length);

  // 0) 分批续载突破旧 6 束上限 + 滚动同步 overlay-host
  await picker.onLoadMore();
  assert.equal(picker.data.recommendations.length, bouquets.length, '下滑续载应突破旧 6 束上限直至全量展示');
  assert.equal(picker.data.hasMore, false);
  assert.equal(picker.data.scrolled, false);
  picker.onScroll({ detail: { scrollTop: 8 } });
  assert.equal(picker.data.scrolled, false);
  picker.onScroll({ detail: { scrollTop: 9 } });
  assert.equal(picker.data.scrolled, true);
  assert.deepEqual(picker.events.at(-1), ['scrolltop', { key: 'picker-test', scrollTop: 9 }]);
  picker.onScroll({ detail: { scrollTop: 0 } });
  assert.equal(picker.data.scrolled, false);

  // 1) 空 sceneConfig 下全部 5 对象与 6 花色均能召回真实结果（彻底杜绝 0 束回归）
  for (const recipient of ['lover', 'elder', 'friend', 'male', 'self']) {
    const res = sceneSvc.matchScenePickerBouquets(
      { recipient, colorFamily: '', form: 'all', petSafeOnly: false },
      bouquets,
      species,
      {},
    );
    assert.ok(res.totalMatched > 0 && res.items.length > 0, '空 sceneConfig 下对象必须召回真实花束: ' + recipient);
  }
  for (const colorFamily of ['pink', 'cream', 'peach', 'crimson', 'cool', 'green']) {
    const res = sceneSvc.matchScenePickerBouquets(
      { recipient: '', colorFamily, form: 'all', petSafeOnly: false },
      bouquets,
      species,
      {},
    );
    assert.ok(res.totalMatched > 0 && res.items.length > 0, '空 sceneConfig 下花色必须召回真实花束: ' + colorFamily);
  }

  // 2) 对象 / 花色 / 形态单选与再点恢复全部
  await picker.onSelectRecipient(tap({ key: 'elder' }));
  assert.equal(picker.data.recipient, 'elder');
  assert.ok(picker.data.recommendations.length > 0);
  await picker.onSelectRecipient(tap({ key: 'elder' }));
  assert.equal(picker.data.recipient, '', '再次点击当前对象恢复全部');

  await picker.onSelectColor(tap({ key: 'pink' }));
  assert.equal(picker.data.colorFamily, 'pink');
  assert.ok(picker.data.recommendations.length > 0);
  await picker.onSelectColor(tap({ key: 'pink' }));
  assert.equal(picker.data.colorFamily, '', '再次点击当前花色恢复全部');

  // 3) 换序按钮触发微震动并递增 shuffleSeed 重排高分灵感
  const prevVibrate = wx.vibrateShort;
  const vibCalls = [];
  wx.vibrateShort = opts => vibCalls.push(opts);
  try {
    const beforeShuffleIds = picker.data.recommendations.map(card => card.id);
    await picker.onShuffle();
    assert.equal(picker.data.shuffleSeed, 1);
    assert.deepEqual(vibCalls, [{ type: 'light' }], '点击换序应触发轻触感反馈');
    const afterShuffleIds = picker.data.recommendations.map(card => card.id);
    assert.notDeepEqual(afterShuffleIds, beforeShuffleIds, '换序应重排首屏高分花束顺序');
  } finally {
    if (prevVibrate === undefined) delete wx.vibrateShort;
    else wx.vibrateShort = prevVibrate;
  }

  // 4) 猫狗友好 / 淡雅低香 / 耐放与严格养宠锁定放宽
  await picker.onTogglePetSafe();
  assert.equal(picker.data.petSafeOnly, true);
  assert.ok(picker.data.recommendations.length > 0);
  assert.ok(picker.data.recommendations.every(card => byId.get(card.id)?.petSafe === true && card.showPetBadge === true),
    '开启猫狗友好后必须 100% 仅返回 petSafe === true 且展示安全绿轻标');

  assert.deepEqual(
    picker.data.formOptions.map(o => o.label),
    ['全部', '花束', '抱抱桶', '花盒', '花篮', '瓶插'],
    '灵感挑花第 3 排形态同步为全部 + 5 大纯物理容器',
  );
  await picker.onSelectForm(tap({ key: 'bouquet' }));
  assert.ok(picker.data.recommendations.length > 0);
  assert.ok(picker.data.recommendations.every(card => catalog.matchesPrimaryAndSubForm(byId.get(card.id), 'bouquet', 'all') && byId.get(card.id)?.petSafe === true));
  await picker.onSelectForm(tap({ key: 'hand-basket' }));
  await picker.onToggleMildScent();
  await picker.onToggleLongLasting();
  assert.equal(picker.data.recommendations.length, 0, '严苛组合无完全匹配时返回空数组供温和放宽引导');
  await picker.onRelaxFilters();
  assert.equal(picker.data.petSafeOnly, true, '一键放宽条件绝对锁定 petSafeOnly 永不关闭');
  assert.ok(picker.data.recommendations.length > 0, '放宽条件后立即召回安全推荐');
  assert.ok(picker.data.recommendations.every(card => byId.get(card.id)?.petSafe === true),
    '放宽条件后仍严格保证 100% 猫狗友好');

  // 5) 点卡打包 seed 跳 bouquet-detail 且仅传 id
  const pickCard = picker.data.recommendations[0];
  const pickId = pickCard.id;
  const parseQuery = url => Object.fromEntries(url.split('?')[1].split('&').map(kv => {
    const idx = kv.indexOf('=');
    return [kv.slice(0, idx), kv.slice(idx + 1)];
  }));
  const prevGetPages = global.getCurrentPages;
  try {
    stackApi.resetOverlayStackForTest();
    global.getCurrentPages = () => [{ route: 'pages/tiaohua/index' }];
    picker.onOpenDetail(tap({ id: pickId }));
    const entry = stackApi.getOverlayStack().at(-1);
    assert.equal(entry.kind, 'bouquet-detail');
    assert.deepEqual(entry.params, { id: pickId }, '跳 bouquet-detail 仅传 id');
    assert.deepEqual(entry.seed, {
      coverUrl: pickCard.coverUrl,
      hdCoverUrl: pickCard.fallbackCoverUrl,
      name: pickCard.name,
      shortName: pickCard.shortName,
      badgeText: pickCard.badgeText,
      badgeTone: pickCard.badgeTone,
    }, '点卡必须透传完整 seed 保障零白闪展开');
  } finally {
    stackApi.resetOverlayStackForTest();
    global.getCurrentPages = prevGetPages;
  }

  picker.onOpenDetail(tap({ id: pickId }));
  assert.deepEqual(parseQuery(route), { id: pickId });
  const detail = page('bouquet-detail');
  await detail.onLoad({ ...parseQuery(route), greeting: '%INVALID' });
  detail.onOpenRecipeCard();
  assert.deepEqual(parseQuery(route), { bouquetId: pickId });
  assert.equal((await openRecipe(parseQuery(route))).data.recipe.bouquetId, pickId);

  await picker.onResetFilters();
  assert.equal(picker.data.hasActiveFilters, false);
  assert.equal(picker.data.shuffleSeed, 0);
  picker.detach();
}

// 同时记录文字和图片绘制范围，检查长备注的高度与图片比例（按 3x DPR 还原逻辑像素）。
function fakeCanvas() {
  const { RECIPE_CANVAS_SPEC } = load('pkg-tiaohua/utils/recipe-canvas');
  const dpr = RECIPE_CANVAS_SPEC.pixelRatio;
  const lines = [];
  const ctx = {
    measureText: text => ({ width: Array.from(text).length * parseFloat((ctx.font.match(/(\d+(?:\.\d+)?)px/) || [0, 12])[1]) }),
    fillText(text, x, y) {
      assert.ok(y > 0 && y + 12 <= canvas.height / dpr, text);
      const w = ctx.measureText(text).width;
      assert.ok(ctx.textAlign === 'right' ? x - w >= 0 : x + w <= canvas.width / dpr, text);
      lines.push(text);
    },
    drawImage(image, x, y, w, h) {
      assert.ok(Math.abs(w / h - image.width / image.height) < 0.001);
    },
    createRadialGradient: () => ({ addColorStop() {} }),
    scale() {}, save() {}, restore() {}, arc() {}, arcTo() {}, moveTo() {},
    beginPath() {}, closePath() {}, clip() {}, fill() {}, fillRect() {}, stroke() {},
  };
  const canvas = {
    getContext: () => ctx,
    createImage: () => ({ width: 480, height: 720, set src(url) { this.onload(); } }),
  };
  return { canvas, lines };
}

async function renderedText(recipe) {
  const { canvas, lines } = fakeCanvas();
  await renderRecipeCardToTempFile(canvas, recipe);
  return lines.join('');
}

function stubRecipeExportCanvas(card) {
  const { canvas } = fakeCanvas();
  card.createSelectorQuery = () => ({
    select() { return this; },
    fields(_options, callback) { callback({ node: canvas }); return this; },
    exec() { return this; },
  });
}

async function recipes() {
  // 首次打开本机应为 0 收藏、0 自动登录；通过详情页直接本机收藏两款花束验证零强登闭环
  store.delete(STORAGE_KEYS.SESSION);
  store.delete(STORAGE_KEYS.SAVED_BOUQUETS);
  assert.equal((await account.getUserSession()).isLoggedIn, false, '首次打开默认干净访客态，不自动登录');
  assert.deepEqual(await account.listSavedBouquets(), [], '首次打开默认零预置收藏');

  route = '';
  for (const id of ['tulip-moss-box', 'marigold-sculpture']) {
    const detail = page('bouquet-detail');
    await detail.onLoad({ id });
    await detail.onToggleSave();
    assert.equal(detail.data.isSaved, true, '未设置资料也可直接本机收藏: ' + id);
    assert.equal(route, '', '点击收藏严禁强制跳转登录页');
  }

  const initial = await account.listSavedBouquets();
  assert.equal(initial.length, 2, '用户主动收藏后共 2 款本机收藏');
  const savedId = initial[0].bouquetId;
  const otherId = initial[1].bouquetId;
  const original = initial[0];
  const savedRecord = async id => (await account.listSavedBouquets()).find(item => item.bouquetId === id);
  const savedBouquet = await catalog.getBouquetById(savedId);
  assert.ok(savedBouquet);

  // 1) 从挑花详情进入未收藏款式：直接查看花束卡，无收藏切换条
  const direct = await openRecipe({ bouquetId: 'ice-blue-rose-bouquet' });
  assert.equal(direct.data.recipe.bouquetId, 'ice-blue-rose-bouquet');
  assert.equal(direct.data.fromSaved, false);
  assert.equal(direct.data.history.length, 0);
  assert.equal(direct.data.scrolled, false);
  direct.onPageScroll({ scrollTop: 8 });
  assert.equal(direct.data.scrolled, false);
  direct.onPageScroll({ scrollTop: 9 });
  assert.equal(direct.data.scrolled, true);
  direct.onPageScroll({ scrollTop: 0 });
  assert.equal(direct.data.scrolled, false);

  // 2) 未设置资料态从「我的 · 收藏」进入：仍可直接展示顶部横滑切换条与已收藏花束卡
  const card = await openRecipe({ source: 'saved', bouquetId: savedId });
  assert.equal(card.data.fromSaved, true);
  assert.equal(card.data.loggedIn, false, '未设置资料也可打开本机收藏花束卡');
  assert.equal(card.data.recipe.bouquetId, savedId);
  assert.equal(card.data.history.length, initial.length);
  assert.deepEqual(card.data.history.map(item => item.id), initial.map(item => item.bouquetId));
  assert.equal('notes' in card.data, false, '花束卡不再挂载旧备注标签数据');
  await card.onSwitch(tap({ id: otherId }));
  assert.equal(card.data.recipe.bouquetId, otherId);
  await card.onSwitch(tap({ id: savedId }));
  assert.equal(card.data.recipe.bouquetId, savedId);

  // 3) 旧链接和历史收藏中的额外字段均忽略，浏览不会改写原记录。
  const legacy = { ...original, customGreeting: '旧版收藏内容', cardMessage: '旧字段' };
  store.set(STORAGE_KEYS.SAVED_BOUQUETS, [legacy, ...initial.slice(1)]);
  try {
    const preview = await openRecipe({ bouquetId: savedId, greeting: '%INVALID' });
    assert.deepEqual(preview.data.recipe, card.data.recipe);
    assert.doesNotMatch(JSON.stringify(preview.data), /greeting|cardMessage|旧版收藏内容|%INVALID/i);
    assert.deepEqual(await savedRecord(savedId), legacy);
  } finally {
    store.set(STORAGE_KEYS.SAVED_BOUQUETS, initial);
  }

  // 4) Canvas 2D 导出：保存、分享与失败重试
  albumWrites.length = 0;
  sharePaths.length = 0;
  albumShouldFail = false;
  stubRecipeExportCanvas(card);
  await card.onSave();
  assert.deepEqual(albumWrites, ['memory.png']);
  await card.onShare();
  assert.deepEqual(sharePaths, ['memory.png']);
  albumShouldFail = true;
  await card.onSave();
  assert.equal(card.data.retryAction, 'save');
  assert.equal(card.data.exporting, false);
  albumShouldFail = false;
  await card.onRetry();
  assert.equal(card.data.retryAction, '');
  assert.deepEqual(albumWrites, ['memory.png', 'memory.png']);

  // 5) 取消收藏与撤销
  await card.onRemove();
  assert.equal(await savedRecord(savedId), undefined);
  assert.equal(card.data.undoName, savedBouquet.shortName);
  assert.equal(card.data.recipe.bouquetId, otherId);
  await card.onUndo();
  assert.deepEqual(await savedRecord(savedId), original);
  assert.equal(card.data.recipe.bouquetId, savedId);
  assert.equal(card.data.undoName, '');
  assert.equal((await account.listSavedBouquets()).length, initial.length);

  // 6) 清空收藏后从收藏入口进入展示友好空态（不强制登录）
  const savedBackup = store.get(STORAGE_KEYS.SAVED_BOUQUETS);
  store.delete(STORAGE_KEYS.SAVED_BOUQUETS);
  const emptySaved = page('recipe-card');
  emptySaved.onLoad({ source: 'saved', bouquetId: savedId });
  await tick();
  assert.equal(emptySaved.data.recipe, null);
  assert.equal(emptySaved.data.ready, true);
  assert.equal(emptySaved.data.history.length, 0);
  store.set(STORAGE_KEYS.SAVED_BOUQUETS, savedBackup);

  // 7) Canvas 导出与预览同口径：保留花期标签，不再绘制旧备注/偏好标签
  const long = await catalog.getRecipeCardByBouquetId('marigold-sculpture', {
    customNote: '花'.repeat(200), selectedPrefs: catalog.getRecipePrefOptions(),
  });
  const exported = await renderedText(long);
  assert.ok(exported.includes('芙洛拉 · 花束卡'));
  const historical = { ...long, greeting: '旧版内容'.repeat(30), cardMessage: '旧卡片' };
  assert.equal(await renderedText(historical), exported);
  assert.ok(
    exported.includes(long.recipeSummary.main) && !/\d+\s*[枝支片扎朵把束]/.test(exported),
    '花束卡 Canvas 导出仅含纯品种名、零数量词',
  );
  const { formatRecipePlainText } = load('pkg-tiaohua/utils/recipe-canvas');
  const plainText = formatRecipePlainText(long);
  assert.equal(formatRecipePlainText(historical), plainText);
  assert.ok(
    plainText.includes(long.recipeSummary.main) && !/\d+\s*[枝支片扎朵把束]/.test(plainText),
    '花束卡纯文本格式化仅含纯品种名、零数量词',
  );
  assert.ok(exported.includes(long.vaseLife), '保留花期标签');
  assert.ok(!exported.includes(long.customNote) && !exported.includes('预算：'), '不再绘制旧备注标签');
  assert.ok(!exported.includes('允许当日同色系微调'), '不再绘制旧偏好标签');
}

async function withStorageFull(run) {
  const write = wx.setStorageSync;
  wx.setStorageSync = () => { throw Error('存储空间不足'); };
  try { await run(); } finally { wx.setStorageSync = write; }
}

async function profileAndLogin() {
  // 1) 未设置资料态下，「我的」页直接展示本机收藏花束
  store.delete(STORAGE_KEYS.SESSION);
  const me = tabView('wode');
  await me.refresh();
  assert.equal(me.data.isLoggedIn, false, '未设置资料时处于访客态');
  assert.equal(me.data.profile, null);
  assert.equal(me.data.savedCards.length, 2, '未设置资料时「我的」页依然完整展示本机收藏');

  // 2) 个人资料设置页：校验未勾选协议拦截、存储满兜底、成功设置本机花艺名片
  const toast = wx.showToast;
  const messages = [];
  wx.showToast = ({ title }) => messages.push(title);
  try {
    const login = page('pkg-wode/pages/login');
    await login.refresh();
    assert.equal(login.data.profile, null);
    assert.equal(login.data.scrolled, false);
    login.onPageScroll({ scrollTop: 8 });
    assert.equal(login.data.scrolled, false);
    login.onPageScroll({ scrollTop: 9 });
    assert.equal(login.data.scrolled, true);
    login.onPageScroll({ scrollTop: 0 });
    assert.equal(login.data.scrolled, false);
    login.onNicknameInput(field('nickname', '花间小满'));
    await login.onOpenIdLogin();
    assert.ok(login.data.policyError, '未勾选协议必须拦截');
    login.onTogglePolicy();
    await withStorageFull(async () => {
      await login.onOpenIdLogin();
      assert.ok(login.data.policyError);
      assert.ok(!(await account.getUserSession()).isLoggedIn);
    });
    await login.onOpenIdLogin();
    const created = await account.getUserSession();
    assert.equal(created.isLoggedIn, true);
    assert.equal(created.profile.nickname, '花间小满');
    assert.equal(login.data.avatarFallback, true, '空头像走淡鸢尾紫圆底首字兜底而非品牌 Logo');
    assert.equal(login.data.avatarUrl, '');
    assert.equal(login.data.profileInitial, '花');
    login.setData({ avatarUrl: 'https://example.invalid/broken.jpg', avatarFallback: false });
    login.onAvatarError();
    assert.equal(login.data.avatarFallback, true, '头像加载失败回退淡鸢尾紫圆底首字头像');
    assert.equal(login.data.avatarUrl, '');

    // 3) 编辑资料与退出资料状态（无修改不触发保存；退出后本机收藏仍保留）
    const editor = page('pkg-wode/pages/profile-edit');
    await editor.refresh();
    const before = editor.data.profile;
    assert.equal(editor.data.dirty, false, '刚打开编辑页无未保存修改');
    const toastCountBeforeIdleSave = messages.length;
    await editor.onSaveProfile();
    assert.equal(messages.length, toastCountBeforeIdleSave, '无修改态点击保存不发起保存');
    editor.onBioInput(field('bio', '喜欢浅蓝绣球'));
    editor.onPickCity(tap({ city: '杭州 · 西湖' }));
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

    // 3b) 花艺名片 Canvas 1:1 导出回归（12px 圆角裁切、简介齐左、清透流雾、次要灰字与零虚线印章）
    const { renderNamecard } = load('pkg-wode/utils/namecard-canvas');
    const { getSeasonMeta } = load('config/seasons');
    const { CANVAS_COLORS } = load('utils/canvas-tokens');
    const ncDraws = [];
    const ncStops = [];
    let ncClips = 0;
    let ncArcTos = 0;
    let ncDashes = 0;
    const ncCtx = {
      font: '12px sans-serif',
      fillStyle: '#FFFFFF',
      strokeStyle: '#000000',
      lineWidth: 1,
      textBaseline: 'top',
      globalAlpha: 1,
      measureText: t => ({ width: Array.from(String(t)).length * 8 }),
      fillText(text, x, y) { ncDraws.push({ text, x, y, fillStyle: this.fillStyle }); },
      drawImage() {},
      createLinearGradient: () => ({ addColorStop(offset, color) { ncStops.push({ offset, color }); } }),
      scale() {}, save() {}, restore() {}, arc() {}, moveTo() {}, beginPath() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {},
      arcTo() { ncArcTos += 1; },
      clip() { ncClips += 1; },
      setLineDash() { ncDashes += 1; },
    };
    const ncCanvas = {
      width: 0,
      height: 0,
      getContext: () => ncCtx,
      createImage: () => ({ width: 200, height: 200, set src(v) { this._s = v; queueMicrotask(() => this.onload?.()); } }),
    };
    const ncPath = await renderNamecard(
      ncCanvas,
      editor.data.profile,
      [{ shortName: '浅粉郁金香', coverUrl: '/assets/mock/bouquets/tulip-moss-box.jpg' }],
      2,
      getSeasonMeta('spring'),
    );
    assert.equal(ncPath, 'memory.png');
    assert.ok(ncClips >= 2 && ncArcTos >= 4, '名片三联花束图须使用圆角路径 clip 裁切 12px 圆角');
    assert.equal(ncDashes, 0, '名片落款严禁残留双层 dashed 虚线圆印章');
    assert.ok(ncStops.some(s => s.color === '#FCEBF2') && ncStops.some(s => s.color === '#F8FBF3'),
      '名片导出流雾须对齐前端清透色阶 #FCEBF2 / #F8FBF3 消除发黄绿偏色');
    const nickDraw = ncDraws.find(d => d.text === '花间小满');
    const bioDraw = ncDraws.find(d => d.text === '喜欢浅蓝绣球');
    const countDraw = ncDraws.find(d => d.text === '已收藏 2 款花束配方');
    assert.ok(nickDraw && bioDraw && nickDraw.x === bioDraw.x, '名片导出简介须与昵称齐左对齐');
    assert.ok(countDraw && countDraw.fillStyle === CANVAS_COLORS.inkSecondary, '名片底部收藏计数须使用次要灰字 CANVAS_COLORS.inkSecondary');
    await account.logout();
    const guest = await account.getUserSession();
    assert.equal(guest.profile, null);
    assert.ok(!guest.accessToken && !guest.lastProfile);
    assert.equal((await account.listSavedBouquets()).length, 2, '退出资料状态不清空用户本机收藏');

    // 4) 重新设置后可恢复之前编辑过的城市与简介
    const relogin = page('pkg-wode/pages/login');
    await relogin.refresh();
    relogin.onNicknameInput(field('nickname', '花间小满'));
    relogin.onTogglePolicy();
    await relogin.onOpenIdLogin();
    const { profile } = await account.getUserSession();
    assert.equal(profile.city, '杭州 · 西湖');
    assert.equal(profile.bio, '喜欢浅蓝绣球');
  } finally { wx.showToast = toast; }
}

async function curationAndSimilar() {
  const baseBouquet = (await catalog.listBouquets())[0];
  assert.ok(baseBouquet);
  const makeItem = (id, overrides = {}) => ({
    ...baseBouquet,
    clusterKey: undefined,
    id,
    shortName: id,
    name: id,
    stems: [],
    ...overrides,
  });

  // 构造高重复数据集：16 束同主花 + 同包装色/风格（含 2 款 primary + 14 款 variant）
  // + 3 束同主花不同包装色/风格（验证详情页相似灵感优先召回同簇异包装）
  // + 10 束多形态多色系互补款
  const crowdedSameWrap = Array.from({ length: 16 }, (_, idx) =>
    makeItem(`crowd-${idx + 1}`, {
      form: 'korean-bouquet',
      speciesIds: ['rose'],
      clusterKey: 'korean-bouquet::rose',
      wrappingPalette: 'blush-pink',
      wrappingStyle: 'korean-matte',
      toneLabel: '柔粉奶白',
      shelfTier: idx === 5 || idx === 11 ? 'primary' : 'variant',
    }),
  );
  const sameClusterDiffWrap = [
    makeItem('alt-wrap-1', {
      form: 'korean-bouquet',
      speciesIds: ['rose'],
      clusterKey: 'korean-bouquet::rose',
      wrappingPalette: 'cream-white',
      wrappingStyle: 'french-minimal',
      toneLabel: '奶白清雅',
      shelfTier: 'variant',
    }),
    makeItem('alt-wrap-2', {
      form: 'korean-bouquet',
      speciesIds: ['rose'],
      clusterKey: 'korean-bouquet::rose',
      wrappingPalette: 'dark-black',
      wrappingStyle: 'organza-lace',
      toneLabel: '高级曜黑',
      shelfTier: 'variant',
    }),
    makeItem('alt-wrap-3', {
      form: 'korean-bouquet',
      speciesIds: ['rose'],
      clusterKey: 'korean-bouquet::rose',
      wrappingPalette: 'kraft-oat',
      wrappingStyle: 'korean-matte',
      toneLabel: '复古牛皮',
      shelfTier: 'variant',
    }),
  ];
  const diverse = [
    makeItem('div-bucket', { form: 'hug-bucket', speciesIds: ['peony'], wrappingPalette: 'cream-white', wrappingStyle: 'hatbox-bucket', toneLabel: '奶白杏粉' }),
    makeItem('div-basket', { form: 'hand-basket', speciesIds: ['hydrangea'], wrappingPalette: 'natural-rattan', wrappingStyle: 'rattan-basket', toneLabel: '雾蓝森绿' }),
    makeItem('div-box', { form: 'gift-box', speciesIds: ['tulip'], wrappingPalette: 'pastel-blue', wrappingStyle: 'acrylic-case', toneLabel: '晴空淡蓝' }),
    makeItem('div-table', { form: 'table-vase', speciesIds: ['calla'], wrappingPalette: 'bare-stem', wrappingStyle: 'ceramic-vase', toneLabel: '极简白绿' }),
    makeItem('div-mini', { form: 'mini-bouquet', speciesIds: ['sunflower'], wrappingPalette: 'kraft-oat', wrappingStyle: 'french-minimal', toneLabel: '元气暖黄' }),
    makeItem('div-lav', { form: 'korean-bouquet', speciesIds: ['lisianthus'], wrappingPalette: 'lavender', wrappingStyle: 'organza-lace', toneLabel: '香芋浅紫' }),
    makeItem('div-mint', { form: 'french-bouquet', speciesIds: ['ranunculus'], wrappingPalette: 'mint-sage', wrappingStyle: 'french-minimal', toneLabel: '清透薄荷' }),
    makeItem('div-red', { form: 'creative-bouquet', speciesIds: ['carnation'], wrappingPalette: 'crimson-red', wrappingStyle: 'faux-fur', toneLabel: '复古正红' }),
    makeItem('div-clear', { form: 'hand-basket', speciesIds: ['orchid'], wrappingPalette: 'clear-acrylic', wrappingStyle: 'acrylic-case', toneLabel: '冰透白绿' }),
    makeItem('div-dark', { form: 'mini-bouquet', speciesIds: ['chamomile'], wrappingPalette: 'dark-black', wrappingStyle: 'korean-matte', toneLabel: '酷感黑金' }),
  ];

  // 1) deriveBouquetClusterKey 规范性校验
  assert.equal(catalog.deriveBouquetClusterKey(diverse[0]), 'hug-bucket::peony');
  assert.equal(catalog.deriveBouquetClusterKey(crowdedSameWrap[0]), 'korean-bouquet::rose');

  // 2) strictClusterCap=true：前 8 张相邻零撞 clusterKey / 零连撞 wrappingPalette、同簇前排限流 <= 2、主推优先、确定性稳定
  const datasetForShelf = [...crowdedSameWrap, ...diverse];
  const rankedStrict = catalog.rankBouquetsForShelf(datasetForShelf, { strictClusterCap: true });
  const rankedStrictAgain = catalog.rankBouquetsForShelf(datasetForShelf, { strictClusterCap: true });
  assert.equal(rankedStrict.length, datasetForShelf.length, '打散排序不得丢弃任何花束');
  assert.deepEqual(rankedStrict.map(b => b.id), rankedStrictAgain.map(b => b.id), '打散排序必须确定性稳定');

  const top8 = rankedStrict.slice(0, 8);
  for (let i = 1; i < top8.length; i++) {
    assert.notEqual(
      catalog.deriveBouquetClusterKey(top8[i]),
      catalog.deriveBouquetClusterKey(top8[i - 1]),
      `前 8 张第 ${i - 1}/${i} 张不得相邻撞 clusterKey`,
    );
    assert.notEqual(
      top8[i].wrappingPalette,
      top8[i - 1].wrappingPalette,
      `前 8 张第 ${i - 1}/${i} 张不得相邻撞 wrappingPalette`,
    );
  }
  const frontSequence = rankedStrict.slice(0, 12);
  const crowdedInFront = frontSequence.filter(b => catalog.deriveBouquetClusterKey(b) === 'korean-bouquet::rose');
  assert.ok(crowdedInFront.length <= 2, '同簇前排主序列最多露面 2 款，实际=' + crowdedInFront.length);
  assert.deepEqual(
    crowdedInFront.map(b => b.id).sort(),
    ['crowd-12', 'crowd-6'],
    '同簇前排应优先保留 shelfTier=primary 的代表款',
  );

  // 3) strictClusterCap=false（形态/金刚区筛选）：全量保留不截断，同时仍做滑动窗口打散
  const rankedOpen = catalog.rankBouquetsForShelf(datasetForShelf, { strictClusterCap: false });
  assert.equal(rankedOpen.length, datasetForShelf.length);
  for (let i = 1; i < 6; i++) {
    assert.notEqual(
      catalog.deriveBouquetClusterKey(rankedOpen[i]),
      catalog.deriveBouquetClusterKey(rankedOpen[i - 1]),
      '非截断模式前排仍应尽量打散相邻同簇',
    );
  }

  // 4) pickSimilarBouquets：优先召回同簇异包装变体，严格排除自身
  const datasetForSimilar = [...crowdedSameWrap, ...sameClusterDiffWrap, ...diverse];
  const similarSynth = catalog.pickSimilarBouquets('crowd-1', datasetForSimilar, 4);
  assert.equal(similarSynth.length, 4);
  assert.ok(similarSynth.every(b => b.id !== 'crowd-1'), '相似灵感必须严格排除自身');
  assert.deepEqual(
    similarSynth.slice(0, 3).map(b => b.id),
    ['alt-wrap-1', 'alt-wrap-2', 'alt-wrap-3'],
    '相似灵感必须优先召回同 clusterKey 且包装色系/风格不同的变体',
  );

  // 5) 详情页「相似花束」UI、无包装文案透传与 10 层页面栈安全跳转
  const detailWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.wxml'), 'utf8');
  const detailJson = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.json'), 'utf8');
  const cardModelTs = fs.readFileSync(require.resolve('../miniprogram/components/bouquet-card/model.ts'), 'utf8');
  assert.ok(detailWxml.includes('相似花束') && !detailWxml.includes('相似灵感')
    && detailWxml.includes('<bouquet-card') && detailWxml.includes('onOpenSimilarBouquet'));
  // P0-1 回归：bouquet-card 组件发出的事件名是 tap，详情页必须用 bind:tap 绑定，否则相似花束卡片点不动
  assert.ok(detailWxml.includes('bind:tap="onOpenSimilarBouquet"') && !detailWxml.includes('bind:select'),
    'P0-1 相似花束卡片必须以 bind:tap 绑定 onOpenSimilarBouquet');
  {
    const cardDef = component('components/bouquet-card');
    let emitted;
    cardDef.methods.onTap.call({ data: { item: { id: 'tulip-moss-box' } }, triggerEvent: (name, detail) => { emitted = { name, detail }; } });
    assert.deepEqual(emitted, { name: 'tap', detail: { id: 'tulip-moss-box' } }, 'P0-1 bouquet-card 发出 tap 事件与 { id } 载荷');
    const cardWxml = fs.readFileSync(require.resolve('../miniprogram/components/bouquet-card/index.wxml'), 'utf8');
    assert.ok(cardWxml.includes('catchtap="onTap"'));
  }
  assert.ok(detailJson.includes('"/components/bouquet-card/index"'));
  assert.ok(!cardModelTs.includes('wrappingPalette') && !cardModelTs.includes('wrappingStyle'), 'bouquet-card/model.ts 零透传包装字段');
  assert.ok(!cardModelTs.includes('materialType'), 'bouquet-card/model.ts 零透传 materialType');

  // 6) 三档材质默认隔离：materialType='artificial' 在 listBouquets / rankBouquetsForShelf / pickSimilarBouquets 全部排除，且不外泄至卡片模型
  const { MOCK_BOUQUETS } = load('mock/bouquets');
  const { toCard } = load('components/bouquet-card/model');
  const artificialBouquet = makeItem('art-craft-test', {
    form: 'korean-bouquet',
    speciesIds: [],
    stems: [],
    petSafe: false,
    materialType: 'artificial',
    clusterKey: 'korean-bouquet::rose',
    wrappingPalette: 'cream-white',
    wrappingStyle: 'organza-lace',
    stemsSummary: '皱纹纸玫瑰 · 蕾丝丝带',
    recipeSummary: { main: '仿真工艺花材（不入花鉴）', secondary: '', foliage: '' },
  });
  const cardFromArtificial = toCard(artificialBouquet, 'test');
  assert.ok(!('materialType' in cardFromArtificial), 'toCard 不得外泄 materialType 到前台卡片模型');

  const rankedWithArtificialStrict = catalog.rankBouquetsForShelf([...datasetForShelf, artificialBouquet], { strictClusterCap: true });
  const rankedWithArtificialOpen = catalog.rankBouquetsForShelf([...datasetForShelf, artificialBouquet], { strictClusterCap: false });
  assert.ok(rankedWithArtificialStrict.every(b => b.id !== 'art-craft-test'), 'rankBouquetsForShelf(strict) 必须排除 artificial 花束');
  assert.ok(rankedWithArtificialOpen.every(b => b.id !== 'art-craft-test'), 'rankBouquetsForShelf(open) 必须排除 artificial 花束');
  assert.deepEqual(catalog.rankBouquetsForShelf([artificialBouquet]), [], '单款 artificial 传入 rankBouquetsForShelf 应返回空数组');

  const similarWithArtificial = catalog.pickSimilarBouquets('crowd-1', [...datasetForSimilar, artificialBouquet], 12);
  assert.ok(similarWithArtificial.every(b => b.id !== 'art-craft-test'), 'pickSimilarBouquets 即使同簇也必须排除 artificial 花束');

  MOCK_BOUQUETS.push(artificialBouquet);
  try {
    const listedAll = await catalog.listBouquets();
    const listedForm = await catalog.listBouquets({ form: 'bouquet' });
    assert.ok(listedAll.every(b => b.id !== 'art-craft-test'), 'listBouquets() 默认必须排除 artificial 花束');
    assert.ok(listedForm.every(b => b.id !== 'art-craft-test'), 'listBouquets({ form }) 必须排除 artificial 花束');
    const artificialDetail = page('bouquet-detail');
    await artificialDetail.onLoad({ id: 'art-craft-test' });
    assert.equal(artificialDetail.data.bouquet.id, 'art-craft-test', '直接访问 artificial 详情页不报错');
    assert.deepEqual(artificialDetail.data.stems, [], 'artificial 详情页跳过花鉴单花回退查询');
    assert.deepEqual(
      artificialDetail.data.craftMaterials,
      [{ role: '材质', content: '仿真工艺花材（不入花鉴）' }],
      'artificial 详情页在「所用花材」区块优雅回退展示纯文字工艺材质说明',
    );
    route = '';
    artificialDetail.onOpenStemSpecies(tap({ id: 'rose' }));
    assert.equal(route, '', 'artificial 详情页不生成假植物跳转链');
    const staleStem = MOCK_BOUQUETS.find(b => b.stems.length).stems[0];
    Object.assign(artificialBouquet, { stems: [staleStem], speciesIds: [staleStem.speciesId], petSafe: true });
    await artificialDetail.onLoad({ id: artificialBouquet.id });
    assert.deepEqual(artificialDetail.data.stems, [], '历史仿真任务携带单花也只展示工艺摘要');
    assert.equal(artificialDetail.data.craftMaterials.length, 1);
    assert.equal(artificialDetail.data.pet.tone, 'warn');
    assert.equal(artificialDetail.data.pet.speciesId, '');
    artificialDetail.onOpenStemSpecies(tap({ id: staleStem.id }));
    assert.equal(route, '', '仿真花禁止使用历史分卡跳转单花');
  } finally {
    const idx = MOCK_BOUQUETS.findIndex(b => b.id === 'art-craft-test');
    if (idx >= 0) MOCK_BOUQUETS.splice(idx, 1);
  }

  const detail = page('bouquet-detail');
  await detail.onLoad({ id: 'marigold-sculpture' });
  assert.equal(detail.data.similarBouquets.length, 4, '花束详情并行拉取 4 款相似灵感');
  assert.ok(detail.data.similarBouquets.every(card => card.id !== 'marigold-sculpture'), '详情页相似灵感排除自身');
  for (const card of detail.data.similarBouquets) {
    assert.ok(!('wrappingPalette' in card) && !('wrappingStyle' in card) && !('clusterKey' in card), '卡片模型不得透传内部策展字段');
  }
  const nextSimilarId = detail.data.similarBouquets[0].id;
  route = '';
  redirectRoute = '';
  pageStackLength = 3;
  detail.onOpenSimilarBouquet({ detail: { id: nextSimilarId } });
  assert.equal(route, '/pkg-tiaohua/pages/bouquet-detail/index?id=' + encodeURIComponent(nextSimilarId));
  assert.equal(redirectRoute, '', '页面栈 < 8 时使用 navigateTo');
  pageStackLength = 8;
  detail.onOpenSimilarBouquet({ detail: { id: nextSimilarId } });
  assert.equal(redirectRoute, '/pkg-tiaohua/pages/bouquet-detail/index?id=' + encodeURIComponent(nextSimilarId), '页面栈 >= 8 时改用 redirectTo 避免撞 10 层上限');
  pageStackLength = 2;
}

// P0-8 回归：养宠提示严格基于真实 petSafe 与花材明细，绝不误导安全，花束详情与花束卡同口径。
async function petSafety() {
  const {
    getBouquetPetNote,
    getSpeciesPetDetail,
    petPillLabelOf,
    petToneOf,
    PET_SAFE_TEXT,
    SPECIES_PET_SAFE_DETAIL,
  } = load('pkg-tiaohua/utils/pet-safety');
  const species = await load('services/species').listSpecies();
  const byId = new Map(species.map(sp => [sp.id, sp]));
  const bouquets = await catalog.listBouquets();
  const banned = /最|绝对|100%|完全|无毒|零风险|放心/;

  // 单花紧凑短标 petPillLabelOf 全档位 + 详情安全说明断言（绝不张冠李戴）
  assert.equal(petPillLabelOf('对猫狗友好', true), '猫狗友好');
  assert.equal(petPillLabelOf('养宠建议高处摆放', false), '猫狗慎用');
  assert.equal(petPillLabelOf('对猫狗有毒 · 请高处摆放', false), '猫狗慎用');
  assert.equal(petPillLabelOf('对猫剧毒 · 养猫家庭严禁摆放', false), '对猫剧毒');
  assert.equal(petPillLabelOf('对猫狗剧毒 · 严禁接触', false), '猫狗剧毒');
  assert.equal(petPillLabelOf('对猫狗剧毒 · 养宠家庭严禁摆放', false), '猫狗剧毒');
  assert.equal(petPillLabelOf('对猫狗剧毒 · 严禁接触', true), '猫狗剧毒');
  assert.equal(petPillLabelOf('', true), '猫狗慎用');
  assert.doesNotMatch(getSpeciesPetDetail('对猫狗友好', false), /友好/);
  assert.doesNotMatch(getSpeciesPetDetail('', true), /友好/);
  assert.match(getSpeciesPetDetail('对猫剧毒', true), /对猫剧毒.*请勿/);
  assert.equal(getSpeciesPetDetail('对猫狗友好', true), SPECIES_PET_SAFE_DETAIL);
  for (const sp of species) {
    const pill = petPillLabelOf(sp.petLabel, sp.petSafe);
    const tone = petToneOf(sp.petLabel, sp.petSafe);
    const detailText = getSpeciesPetDetail(sp.petLabel, sp.petSafe);
    assert.ok(!banned.test(pill + detailText), sp.id + ' 单花养宠文案不得含绝对化用语');
    if (tone === 'success') {
      assert.equal(pill, '猫狗友好', sp.id);
      assert.equal(detailText, SPECIES_PET_SAFE_DETAIL, sp.id);
    } else if (tone === 'warn') {
      assert.equal(pill, '猫狗慎用', sp.id);
      assert.ok(detailText.includes(sp.petLabel), sp.id);
    } else {
      assert.equal(pill, /对猫剧毒/.test(sp.petLabel) && !/对猫狗剧毒/.test(sp.petLabel) ? '对猫剧毒' : '猫狗剧毒', sp.id);
      assert.ok(detailText.includes(sp.petLabel), sp.id);
    }
  }

  let risky = 0;
  function checkPetRoute(detail, id) {
    for (const handler of ['onTapPetPill', 'onOpenPetSpecies']) {
      route = '';
      detail[handler]();
      assert.equal(route, id ? '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(id) : '', handler);
    }
  }
  for (const b of bouquets) {
    const note = getBouquetPetNote(b, species);
    const detail = page('bouquet-detail');
    await detail.onLoad({ id: b.id });
    const card = await openRecipe({ bouquetId: b.id });
    assert.deepEqual(detail.data.pet, note, b.id);
    assert.deepEqual(card.data.pet, note, b.id);
    const output = fakeCanvas();
    await renderRecipeCardToTempFile(output.canvas, card.data.recipe, { pet: card.data.pet });
    assert.ok(output.lines.join('').includes(note.short), b.id + ' 导出必须完整保留养宠提示');
    const riskySpecies = b.speciesIds.map(id => byId.get(id)).filter(sp => sp && !sp.petSafe);
    assert.ok(!banned.test(note.text + note.short + note.pillLabel + note.compactText), b.id + ' 养宠文案不得含绝对化用语');
    if (b.petSafe && riskySpecies.length === 0) {
      assert.equal(note.tone, 'success', b.id);
      assert.equal(note.pillLabel, '养宠友好', b.id);
      assert.equal(note.compactText, '', b.id + ' 安全束不展示顶部整行提醒');
      assert.equal(note.text, PET_SAFE_TEXT);
      assert.ok(note.text.includes('猫狗友好') && note.text.includes('避免') && note.text.includes('大量啃食'));
      assert.equal(note.speciesId, '');
      assert.match(note.short, /猫狗友好.*避免大量啃食/);
    } else {
      risky++;
      assert.notEqual(note.tone, 'success', b.id + ' 含风险花材绝不显示友好');
      assert.equal(note.pillLabel, note.tone === 'danger' ? '含剧毒花材' : '猫狗慎用', b.id);
      assert.ok(note.compactText.length > 0 && !note.compactText.includes('友好'), b.id);
      assert.ok(!note.text.includes('友好') && !note.short.includes('友好'), b.id);
      assert.ok(note.text.includes('养宠家庭') && note.text.includes('点下方单花看详情'), b.id);
      assert.ok(note.short.startsWith('养宠留意'), b.id);
      assert.match(note.short, /猫狗|对猫剧毒/, b.id);
      const worst = byId.get(note.speciesId);
      assert.ok(worst && riskySpecies.includes(worst) && note.text.includes(worst.name) && note.compactText.includes(worst.name), b.id + ' 指向真实风险花材');
      assert.match(note.compactText, /请远离猫狗|严禁接触/, b.id);
      checkPetRoute(detail, worst.id);
      assert.equal(note.tone, riskySpecies.some(sp => petToneOf(sp.petLabel, false) === 'danger') ? 'danger' : 'warn', b.id);
      if (/有毒/.test(worst.petLabel)) assert.ok(note.text.includes('有毒') || note.text.includes('轻毒'), b.id);
    }
  }
  assert.equal(risky, 15, '24 款中 15 款含猫狗需留意花材');
  // 数据不一致时从严：整束标 petSafe 但含风险花材 → 仍按风险提示
  const lily = { id: 'lily-test', name: '百合', petSafe: false, petLabel: '对猫剧毒 · 养猫家庭严禁摆放' };
  const rose = { id: 'rose-test', name: '玫瑰', petSafe: true, petLabel: '对猫狗友好' };
  assert.notEqual(getBouquetPetNote({ materialType: 'dried-preserved', petSafe: true,
    speciesIds: ['rose-test'], stems: [] }, [rose]).tone, 'success');
  const mixed = getBouquetPetNote({ petSafe: true, speciesIds: ['rose-test', 'lily-test'], stems: [] }, [rose, lily]);
  assert.equal(mixed.tone, 'danger');
  assert.equal(mixed.pillLabel, '含剧毒花材');
  assert.ok(mixed.compactText.includes('百合（对猫剧毒）') && mixed.compactText.includes('严禁接触'));
  assert.ok(mixed.text.includes('百合（对猫剧毒）') && mixed.text.includes('不建议摆放') && !mixed.text.includes('友好'));
  const multi = getBouquetPetNote({ petSafe: false, speciesIds: ['lily', 'gypsophila'], stems: [] }, species);
  assert.match(multi.compactText, /对猫剧毒.*2 种需留意花材.*请勿摆放.*严禁接触/);
  const gloriosa = require('../workbench/shared/pet-safety-db.json').find(row => row.id === 'gloriosa-red');
  assert.equal(petPillLabelOf(gloriosa.petLabel, gloriosa.petSafe), '猫狗剧毒');
  const both = getBouquetPetNote({ petSafe: false, speciesIds: ['lily', 'lily-of-the-valley'], stems: [] }, species);
  assert.equal(both.speciesId, 'lily-of-the-valley');
  assert.match(both.compactText, /铃兰（对猫狗剧毒）/);
  for (const id of ['lily', 'lily-sorbonne', 'lily-of-the-valley']) {
    const sp = byId.get(id);
    const danger = getBouquetPetNote({ petSafe: true, speciesIds: ['rose'], stems: [
      { id: 'extra', speciesId: id, name: sp.name, petSafe: true },
    ] }, species);
    assert.equal(danger.tone, 'danger', id);
    assert.equal(danger.pillLabel, '含剧毒花材', id);
    assert.ok(danger.compactText.includes(sp.name) && danger.compactText.includes('严禁接触'), id);
    assert.equal(danger.speciesId, id);
    const simulated = page('bouquet-detail');
    simulated.setData({ pet: danger });
    checkPetRoute(simulated, id);
    assert.ok(danger.short.includes(sp.petLabel.split(' · ')[0]) && danger.short.includes('请勿摆放'));
    const output = fakeCanvas();
    await renderRecipeCardToTempFile(output.canvas, (await openRecipe({ bouquetId: bouquets[0].id })).data.recipe, { pet: danger });
    assert.ok(output.lines.join('').includes(danger.short), id);
  }
  for (const speciesIds of [[], ['rose', 'missing']]) {
    const missing = getBouquetPetNote({ petSafe: true, speciesIds, stems: [] }, species);
    assert.equal(missing.tone, 'warn');
    assert.equal(missing.pillLabel, '猫狗慎用');
    assert.ok(missing.compactText.length > 0 && !/友好/.test(missing.text + missing.short + missing.compactText));
  }
  const conflict = getBouquetPetNote({ petSafe: true, speciesIds: [rose.id], stems: [
    { id: 'conflict', speciesId: rose.id, name: rose.name, petSafe: false },
  ] }, [rose]);
  assert.equal(conflict.tone, 'warn');
  assert.equal(conflict.pillLabel, '猫狗慎用');
  assert.equal(conflict.speciesId, '', '冲突时不能跳到标记友好的单花档案');
  const dangerStem = { ...lily, role: 'main', speciesId: rose.id };
  const stricter = getBouquetPetNote({ petSafe: true, speciesIds: [rose.id], stems: [dangerStem] }, [rose]);
  assert.equal(stricter.tone, 'danger');
  assert.doesNotMatch(stricter.compactText, /友好|查看/);
  const unlinked = page('bouquet-detail');
  unlinked.setData({ pet: stricter });
  checkPetRoute(unlinked, '');
  const unknown = getBouquetPetNote({ petSafe: false, speciesIds: [], stems: [] }, []);
  assert.equal(unknown.tone, 'warn');
  assert.equal(unknown.pillLabel, '猫狗慎用');
  assert.ok(!unknown.text.includes('友好') && !unknown.compactText.includes('友好'));
  const stemOnly = getBouquetPetNote({ petSafe: true, speciesIds: [], stems: [{ id: 's1', name: '飞燕草', petSafe: false, petLabel: '对猫狗有毒 · 请高处摆放' }] }, []);
  assert.equal(stemOnly.tone, 'warn');
  assert.equal(stemOnly.pillLabel, '猫狗慎用');
  assert.ok(stemOnly.text.includes('飞燕草（对猫狗有毒）') && stemOnly.compactText.includes('飞燕草（对猫狗有毒）'));

  // 单花详情：三档胶囊短标 + 剧毒提示 + 点击锚点通过 scroll-into-view 定位下方安全说明
  const lilyDetail = page('species-detail');
  await lilyDetail.onLoad({ id: 'lily' });
  assert.equal(lilyDetail.data.petTone, 'danger');
  assert.equal(lilyDetail.data.petPillLabel, '对猫剧毒');
  assert.ok(lilyDetail.data.petSafetyDetail.includes('对猫剧毒'));
  lilyDetail.onJumpToPetSafety();
  assert.equal(lilyDetail.data.activeTab, 'care', '点击养宠胶囊切至买养百科定位安全区');
  assert.equal(lilyDetail.data.petSafetyFlash, true);
  assert.equal(lilyDetail.data.scrollIntoViewId, 'pet-safety-anchor', '通过 scroll-view 的 scroll-into-view 定位养宠安全锚点');
  assert.equal(lilyDetail.data.scrollAnimated, true);
  lilyDetail.onJumpToPetSafety();
  assert.equal(lilyDetail.data.scrollIntoViewId, 'pet-safety-anchor');
  lilyDetail.onUnload();
  assert.equal(lilyDetail.petFlashTimer, undefined);

  const stemDetail = page('species-detail');
  stemDetail.speciesMap = byId;
  const stem = { ...byId.get('rose'), role: 'main', speciesId: 'lily' };
  stemDetail.showEntry(stem);
  assert.equal(stemDetail.data.petPillLabel, '对猫剧毒');
  assert.match(stemDetail.data.petSafetyDetail, /严禁摆放/);
  stemDetail.showEntry({ ...stem, speciesId: 'missing' });
  assert.equal(stemDetail.data.petTone, 'warn');
  assert.doesNotMatch(stemDetail.data.petSafetyDetail, /友好/);
  stemDetail.showEntry({ ...stem, speciesId: 'rose', petLabel: '对猫狗剧毒 · 严禁接触' });
  assert.equal(stemDetail.data.petPillLabel, '猫狗剧毒');
  stemDetail.showEntry({ ...stem, petSafe: false, petLabel: gloriosa.petLabel });
  assert.equal(stemDetail.data.petPillLabel, '猫狗剧毒', '同级冲突不能丢掉对狗的警告');

  const valleyDetail = page('species-detail');
  await valleyDetail.onLoad({ id: 'lily-of-the-valley' });
  assert.equal(valleyDetail.data.petTone, 'danger');
  assert.equal(valleyDetail.data.petPillLabel, '猫狗剧毒');

  const roseSpDetail = page('species-detail');
  await roseSpDetail.onLoad({ id: 'rose' });
  assert.equal(roseSpDetail.data.petTone, 'success');
  assert.equal(roseSpDetail.data.petPillLabel, '猫狗友好');
  assert.equal(roseSpDetail.data.petSafetyDetail, SPECIES_PET_SAFE_DETAIL);

  // 花束详情：养宠风险提示单一收敛（安全束仅绿胶囊；慎用/剧毒隐藏胶囊仅保留唯一可点提示条）
  const detailWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-bouquet-detail/index.wxml'), 'utf8');
  assert.ok(!detailWxml.includes('class="pet-note')
    && detailWxml.includes("pet && pet.tone === 'success'")
    && detailWxml.includes("pet && pet.tone !== 'success' && pet.compactText")
    && detailWxml.includes('pet-pill--{{pet.tone}}')
    && detailWxml.includes('{{pet.pillLabel}}')
    && detailWxml.includes('pet-inline-tip--{{pet.tone}}')
    && detailWxml.includes('{{pet.compactText}}')
    && detailWxml.includes('bindtap="onTapPetPill"')
    && detailWxml.includes('bindtap="onOpenPetSpecies"'));
  const riskyDetail = page('bouquet-detail');
  await riskyDetail.onLoad({ id: 'calla-green-cascade' });
  assert.equal(riskyDetail.data.pet.tone, 'warn');
  assert.equal(riskyDetail.data.pet.pillLabel, '猫狗慎用');
  assert.ok(riskyDetail.data.pet.compactText.includes('绿掌'));
  assert.equal(riskyDetail.data.pet.speciesId, 'anthurium-green');
  route = '';
  riskyDetail.onOpenPetSpecies();
  assert.equal(route, '/pkg-tiaohua/pages/species-detail/index?id=anthurium-green');
  route = '';
  riskyDetail.onTapPetPill();
  assert.equal(route, '/pkg-tiaohua/pages/species-detail/index?id=anthurium-green', '风险束点击胶囊同样直达单花详情');
  const safeDetail = page('bouquet-detail');
  await safeDetail.onLoad({ id: 'red-rose-wing-bucket' });
  assert.equal(safeDetail.data.pet.tone, 'success');
  assert.equal(safeDetail.data.pet.pillLabel, '养宠友好');
  assert.equal(safeDetail.data.pet.compactText, '');
  assert.equal(safeDetail.data.pet.text, PET_SAFE_TEXT);
  route = '';
  safeDetail.onOpenPetSpecies();
  assert.equal(route, '', '安全束提示不跳转');
  const toastPrev = wx.showToast;
  const petToasts = [];
  wx.showToast = opts => petToasts.push(opts.title);
  try {
    safeDetail.onTapPetPill();
    assert.equal(route, '', '安全束点击胶囊不跳转');
    assert.equal(petToasts.at(-1), PET_SAFE_TEXT, '安全束点击胶囊弹出克制友好轻提示');
  } finally {
    wx.showToast = toastPrev;
  }
  // P0-3：16 字长标题降一档字号
  const longName = page('bouquet-detail');
  await longName.onLoad({ id: 'pink-gerbera-leaf' });
  assert.equal(longName.data.nameLong, true);
  assert.equal(safeDetail.data.nameLong, safeDetail.data.bouquet.name.length >= 15);

  // 花束卡：预览与导出图同口径绘制养宠标签
  const recipeWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-recipe-card/index.wxml'), 'utf8');
  assert.ok(recipeWxml.includes('{{pet.short}}') && recipeWxml.includes('flora-tag-{{pet.tone}}'));
  const riskyCard = await openRecipe({ bouquetId: 'ice-blue-rose-bouquet' });
  assert.equal(riskyCard.data.pet.tone, 'warn');
  assert.equal(riskyCard.data.pet.short, '养宠留意：浅蓝飞燕草，请远离猫狗');
  const { canvas, lines } = fakeCanvas();
  await renderRecipeCardToTempFile(canvas, riskyCard.data.recipe, { pet: riskyCard.data.pet });
  assert.ok(lines.join('').includes('养宠留意：浅蓝飞燕草，请远离猫狗'), '导出图绘制养宠标签');
  const safeCard = await openRecipe({ bouquetId: 'red-rose-wing-bucket' });
  assert.equal(safeCard.data.pet.tone, 'success');
}

// Wave 2 (P1×18) 回归：徽章统一、摘要缩写、单花毒理分级与拉丁斜体、输入框令牌三处同步、搜索自动弹键盘。
async function wave2Polish() {
  const { formatStemsBrief, toCard } = load('components/bouquet-card/model');
  assert.equal(formatStemsBrief('黑心重瓣粉非洲菊 · 白色满天星 · 西瓜皮椒草 · 羽衣甘蓝'), '黑心重瓣粉非洲菊 等 4 种');
  assert.equal(formatStemsBrief('卡罗拉红玫瑰 · 银叶尤加利'), '卡罗拉红玫瑰 · 银叶尤加利');
  const bouquets = await catalog.listBouquets();
  for (const b of bouquets) {
    const card = toCard(b, 'p1');
    assert.ok(card.stemsBrief.length > 0 && card.stemsBrief.length <= 16, b.id + ' stemsBrief: ' + card.stemsBrief);
  }
  const appWxss = fs.readFileSync(require.resolve('../miniprogram/app.wxss'), 'utf8');
  assert.ok(appWxss.includes('.flora-badge--lime') && appWxss.includes('.flora-badge--blush')
    && appWxss.includes('.flora-badge--neutral') && appWxss.includes('.pet-pill--success')
    && appWxss.includes('.pet-pill--warn') && appWxss.includes('.pet-pill--danger')
    && appWxss.includes('.pet-inline-tip--warn') && appWxss.includes('.pet-inline-tip--danger')
    && appWxss.includes('.flora-empty') && appWxss.includes('.flora-skeleton') && appWxss.includes('.pet-note'));
  // P1-14：--flora-border-input 令牌三处 1:1 同步
  const tokensCss = fs.readFileSync(require.resolve('../docs/design-system/tokens.css'), 'utf8');
  const tokensJson = JSON.parse(fs.readFileSync(require.resolve('../docs/design-system/tokens.json'), 'utf8'));
  const tokensWxss = fs.readFileSync(require.resolve('../miniprogram/styles/tokens.wxss'), 'utf8');
  assert.ok(tokensCss.includes('--flora-border-input: #8D8799;')
    && tokensWxss.includes('--flora-border-input: #8D8799;')
    && tokensJson.themes.light['border-input'] === '#8D8799');
  const luminance = (hex, opacity = 1) => hex.slice(1).match(/../g).reduce((total, pair, i) => {
    const c = opacity * parseInt(pair, 16) / 255 + (1 - opacity);
    return total + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  for (const bg of ['#FFFFFF', '#F6F6F8']) {
    assert.ok((luminance(bg) + 0.05) / (luminance(tokensJson.themes.light['border-input']) + 0.05) >= 3, bg);
  }
  // 读取实装色值，按压态整层与白色画布合成后仍须符合 AA。
  const colors = new Map([...tokensWxss.matchAll(/(--[\w-]+):\s*(#[\da-f]{6});/gi)].map(m => [m[1], m[2]]));
  const rule = selector => appWxss.split(selector + ' {')[1].split('}')[0];
  const pressed = Number(rule('.pet-pill.is-pressed').match(/opacity:\s*([\d.]+)/)[1]);
  for (const selector of ['.flora-badge--neutral', '.pet-pill--success', '.pet-pill--warn', '.pet-pill--danger']) {
    const css = rule(selector);
    const fg = colors.get(css.match(/\scolor: var\((--[\w-]+)\)/)[1]);
    const bg = colors.get(css.match(/background-color: var\((--[\w-]+)\)/)[1]);
    for (const alpha of selector.startsWith('.pet-pill') ? [1, pressed] : [1]) {
      assert.ok((luminance(bg, alpha) + 0.05) / (luminance(fg, alpha) + 0.05) >= 4.5, selector + ' opacity=' + alpha);
    }
  }
  assert.ok(tokensWxss.includes('--flora-fade-white: rgba(255, 255, 255, 0.96)'));
  // P1-4 & P1-5：单花详情拉丁学名拆分 + 百合剧毒分级 danger + 顶栏滚动淡入当前花名
  const spDetail = page('species-detail');
  await spDetail.onLoad({ id: 'lily' });
  assert.equal(spDetail.data.petTone, 'danger');
  assert.equal(spDetail.data.navTitle, '白色香水百合');
  assert.equal(spDetail.data.showNavTitle, false, '顶部静止时单花详情顶栏标题静默隐藏');
  spDetail.onScroll({ detail: { scrollTop: 300 } });
  assert.equal(spDetail.data.showNavTitle, true, '滚动超过花名后顶栏柔和淡入当前花名');
  spDetail.onScroll({ detail: { scrollTop: 40 } });
  assert.equal(spDetail.data.showNavTitle, false, '滚回顶部后顶栏标题重新隐藏');
  assert.ok(spDetail.data.latinName.length > 0 && spDetail.data.cultivarCn.length > 0);
  const roseDetail = page('species-detail');
  await roseDetail.onLoad({ id: 'rose' });
  assert.equal(roseDetail.data.petTone, 'success');
  // P1-13：无关键词进搜索页自动聚焦弹键盘
  const freshSearch = searchComponent().attach();
  assert.equal(freshSearch.data.focus, true);
  // P1-15：资料编辑键盘适配状态切换
  const editor = page('pkg-wode/pages/profile-edit');
  editor.onFieldFocus(tap({ field: 'bio' }));
  assert.equal(editor.data.kbOpen, true);
  assert.equal(editor.data.focusedField, 'bio');
  editor.onBlurBio();
  assert.equal(editor.data.kbOpen, false);
}

// Wave 3 (P2×14) 回归：令牌同步、Canvas 3x 与统一色表、底栏类名平滑显隐、统一安全区、登录默认人像与 SVG 图标。
async function wave3Polish() {
  const tokensCss = fs.readFileSync(require.resolve('../docs/design-system/tokens.css'), 'utf8');
  const tokensWxss = fs.readFileSync(require.resolve('../miniprogram/styles/tokens.wxss'), 'utf8');
  for (const token of ['--text-2xs:', '--text-md:', '--text-display-sm:', '--flora-shadow-pill:', '--flora-fade-white:']) {
    assert.ok(tokensCss.includes(token) && tokensWxss.includes(token), '令牌双向同步: ' + token);
  }
  const { RECIPE_CANVAS_SPEC } = load('pkg-tiaohua/utils/recipe-canvas');
  const { CANVAS_DPR, CANVAS_COLORS } = load('utils/canvas-tokens');
  assert.equal(CANVAS_DPR, 3);
  assert.equal(RECIPE_CANVAS_SPEC.pixelRatio, 3);
  assert.equal(RECIPE_CANVAS_SPEC.colors.canvas, CANVAS_COLORS.canvas);
  const dockWxml = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.wxml'), 'utf8');
  assert.ok(!dockWxml.includes('wx:if="{{!covered}}"') && dockWxml.includes("covered ? 'is-covered' : ''"));
  const loginPage = page('pkg-wode/pages/login');
  assert.equal(loginPage.data.previewUrl, '', 'P2-11 登录页默认头像使用中性人像轮廓而非品牌图标');
  const loginWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/pages/login/index.wxml'), 'utf8');
  assert.ok(loginWxml.indexOf('policy-row') < loginWxml.indexOf('policyError')
    && loginWxml.indexOf('policyError') < loginWxml.indexOf('onOpenIdLogin'),
  'P2-11 协议未勾选错误提示紧贴协议行下方且在登录按钮之前');
  const appWxss = fs.readFileSync(require.resolve('../miniprogram/app.wxss'), 'utf8');
  assert.ok(appWxss.includes('284x56') && appWxss.includes('calc(56px + max(16px') && !appWxss.includes('284x60') && !appWxss.includes('216x60'));
}

// 单花详情页花语诗笺 · 方案 1 三色 1:1:1 均衡动态花雾背景全量 63 款回归与对比度门禁。
async function storyMist() {
  const { buildStoryMistStyle, FALLBACK_ORB, parseHex, relLum } = load('pkg-tiaohua/utils/story-mist');
  const { MOCK_SPECIES } = load('mock/species');
  assert.equal(MOCK_SPECIES.length, 63, 'MOCK_SPECIES 应包含全量 63 款单花');

  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  const BLOB_RE = /^background:radial-gradient\(closest-side, rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0\.\d+\) 0%, rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0\.\d+\) 44%, rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0\.\d+\) 74%, rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0\) 100%\);$/;

  const checkResult = (res, label) => {
    assert.match(res.borderColor, HEX_RE, label + ' borderColor 须为 6 位 hex');
    assert.match(res.ruleColor, HEX_RE, label + ' ruleColor 须为 6 位 hex');
    assert.equal(res.cardStyle, `border-color:${res.borderColor};`, label + ' cardStyle');
    assert.equal(res.ruleStyle, `background-color:${res.ruleColor};`, label + ' ruleStyle');
    assert.equal(res.pigments.length, 3, label + ' pigments length');
    assert.equal(res.alphas.length, 3, label + ' alphas length');
    for (const p of res.pigments) {
      assert.match(p, HEX_RE, label + ' pigment hex');
      assert.ok(relLum(parseHex(p)) >= 0.56, label + ' pigment 相对亮度需 >= 0.56: ' + p);
    }
    for (const style of [res.blobAStyle, res.blobBStyle, res.blobCStyle]) {
      assert.match(style, BLOB_RE, label + ' blob style 格式合法');
      assert.ok(!/NaN|undefined|var\(/.test(style), label + ' blob style 不含 NaN/undefined/var()');
    }
    const alphaSpread = Math.max(...res.alphas) - Math.min(...res.alphas);
    assert.ok(alphaSpread <= 0.03 + 1e-9, `${label} 三团透明度差值须 <= 0.03，实际=${alphaSpread.toFixed(4)}`);
    assert.ok(res.worstCaseContrast.eyebrow >= 4.5, `${label} 眉标对比度须 >= 4.5，实际=${res.worstCaseContrast.eyebrow.toFixed(2)}`);
    assert.ok(res.worstCaseContrast.body >= 4.5, `${label} 正文对比度须 >= 4.5，实际=${res.worstCaseContrast.body.toFixed(2)}`);
    assert.ok(res.worstCaseContrast.quote >= 7.0, `${label} 金句对比度须 >= 7.0，实际=${res.worstCaseContrast.quote.toFixed(2)}`);
  };

  // 1) null / undefined / 空数组 / 非法 hex 兜底至春季三色，零抛错、零 NaN
  const expectedFallback = buildStoryMistStyle(FALLBACK_ORB);
  checkResult(expectedFallback, 'fallback-spring');
  assert.equal(expectedFallback.isWhiteFlower, false);
  for (const invalid of [null, undefined, [], ['#FFB3C7'], ['#ZZZZZZ', '#123', ''], ['#FFB3C7', 'not-hex', '#79AE7A']]) {
    const out = buildStoryMistStyle(invalid);
    assert.deepEqual(out, expectedFallback, '非法 orb 兜底应与春季三色完全一致');
    checkResult(out, 'invalid-' + JSON.stringify(invalid));
  }

  // 2) 全量 63 款遍历校验与最低对比度统计
  let minEyebrow = { value: Infinity, id: '', name: '' };
  let minBody = { value: Infinity, id: '', name: '' };
  let minQuote = { value: Infinity, id: '', name: '' };
  const byId = new Map();

  for (const sp of MOCK_SPECIES) {
    const res = buildStoryMistStyle(sp.orb);
    checkResult(res, sp.id);
    byId.set(sp.id, { sp, res });
    if (res.worstCaseContrast.eyebrow < minEyebrow.value) {
      minEyebrow = { value: res.worstCaseContrast.eyebrow, id: sp.id, name: sp.name };
    }
    if (res.worstCaseContrast.body < minBody.value) {
      minBody = { value: res.worstCaseContrast.body, id: sp.id, name: sp.name };
    }
    if (res.worstCaseContrast.quote < minQuote.value) {
      minQuote = { value: res.worstCaseContrast.quote, id: sp.id, name: sp.name };
    }
  }

  // 3) 6 款典型纯白花必须触发白花模式且三团颜料绝不为 #FFFFFF 透明失效
  for (const id of ['lily-of-the-valley', 'orchid', 'sweet-pea-white', 'rose-avalanche', 'lily', 'calla']) {
    const entry = byId.get(id);
    assert.ok(entry, '应存在典型纯白花: ' + id);
    assert.equal(entry.res.isWhiteFlower, true, id + ' 必须触发白花模式');
    assert.equal(entry.res.pigments[0], '#ECDDC4', id + ' pigA 应为暖奶杏 #ECDDC4');
    assert.ok(entry.res.pigments.every(hex => hex !== '#FFFFFF'), id + ' 不得出现 #FFFFFF 失效雾团');
  }
  assert.equal(byId.get('sweet-pea-white').res.pigments[1], '#DCE4DF', 'sweet-pea-white orb[1]=#FFFFFF 应回退护瓣淡雾绿 #DCE4DF');

  // 4) 单花详情页 wired 状态校验（默认态、常规花材、stem 兜底）
  const spPage = page('species-detail');
  assert.deepEqual(spPage.data.storyMist, expectedFallback, 'species-detail 初始 storyMist 应为春季安全兜底');
  await spPage.onLoad({ id: 'mum-burgundy-pompon' });
  assert.deepEqual(spPage.data.storyMist, byId.get('mum-burgundy-pompon').res, 'species-detail onLoad 应注入对应花材的动态花雾');
  const stemPage = page('species-detail');
  stemPage.speciesMap = new Map(MOCK_SPECIES.map(sp => [sp.id, sp]));
  const baseSweetPea = MOCK_SPECIES.find(sp => sp.id === 'sweet-pea-white');
  stemPage.showEntry({ ...baseSweetPea, role: 'main', speciesId: 'sweet-pea-white', orb: [] });
  assert.deepEqual(stemPage.data.storyMist, byId.get('sweet-pea-white').res, 'stem 模式缺 orb 时应回退 baseSpecies.orb');
  stemPage.showEntry({ ...baseSweetPea, role: 'main', speciesId: 'missing', orb: [] });
  assert.deepEqual(stemPage.data.storyMist, expectedFallback, 'stem 模式无对应 species 时安全回退春季三色');

  // 5) 模板与样式兼容红线校验
  const wxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxml'), 'utf8');
  const wxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxss'), 'utf8');
  assert.ok(wxml.includes('wx:if="{{storyQuote || storyBody}}"')
    && wxml.includes('style="{{storyMist.cardStyle}}"')
    && wxml.includes('class="story-mist-layer" aria-hidden="true"')
    && wxml.includes('style="{{storyMist.blobAStyle}}"')
    && wxml.includes('style="{{storyMist.blobBStyle}}"')
    && wxml.includes('style="{{storyMist.blobCStyle}}"')
    && wxml.includes('class="story-content"')
    && wxml.includes('style="{{storyMist.ruleStyle}}"'),
  'species-detail/index.wxml 必须完整绑定诗笺花雾层与内容层');
  assert.ok(wxss.includes('prefers-reduced-motion')
    && wxss.includes('.story-mist-blob { animation: none !important; }')
    && !/filter\s*:\s*blur/i.test(wxss)
    && !/\binset\s*:/i.test(wxss),
  'species-detail/index.wxss 须支持 prefers-reduced-motion 且禁止使用 filter: blur 与 inset:');

  console.log(
    `  [storyMist 63/63] min eyebrow=${minEyebrow.value.toFixed(2)} (${minEyebrow.name}/${minEyebrow.id}), `
    + `body=${minBody.value.toFixed(2)} (${minBody.name}/${minBody.id}), `
    + `quote=${minQuote.value.toFixed(2)} (${minQuote.name}/${minQuote.id})`,
  );
}

// 单花详情页同属品种圆图切换器 · cultivar-group 全量 63 款 + 48 stem + 交互与样式门禁。
async function cultivarGroup() {
  const {
    extractGenus,
    getCultivarSiblings,
    buildCultivarSwitcherItems,
  } = load('pkg-tiaohua/utils/cultivar-group');
  const { resolveMediaUrl } = load('config/media');
  const { MOCK_SPECIES } = load('mock/species');
  const { MOCK_BOUQUETS } = load('mock/bouquets');

  assert.equal(MOCK_SPECIES.length, 63, 'MOCK_SPECIES 应包含全量 63 款单花');

  // 1) extractGenus 规范化与边界兜底
  assert.equal(extractGenus("Rosa 'Pink O'Hara' · 荔枝玫瑰"), 'Rosa');
  assert.equal(extractGenus('  rosa  hybrida · 玫瑰'), 'Rosa');
  assert.equal(extractGenus('PAEONIA lactiflora'), 'Paeonia');
  for (const invalid of [null, undefined, '', '   ', ' · 玫瑰', '123玫瑰', '中文属名 · 花']) {
    assert.equal(extractGenus(invalid), '', '空或非法拉丁名应返回空串: ' + JSON.stringify(invalid));
  }

  // 2) 全量 63 款精准聚合为 9 个多品种属（30 款）与 33 款独苗
  const expectedMultiGenera = {
    Rosa: 13,
    Paeonia: 3,
    Chrysanthemum: 2,
    Eucalyptus: 2,
    Eustoma: 2,
    Gerbera: 2,
    Lilium: 2,
    Phalaenopsis: 2,
    Tulipa: 2,
  };
  const multiByGenus = new Map();
  let multiCount = 0;
  let singletonCount = 0;

  for (const sp of MOCK_SPECIES) {
    const genus = extractGenus(sp.latin);
    assert.ok(genus.length > 0, sp.id + ' 应提取出有效属名');
    const siblings = getCultivarSiblings(MOCK_SPECIES, sp.id);
    if (siblings.length >= 2) {
      multiCount++;
      multiByGenus.set(genus, siblings.map(item => item.id));
      assert.equal(siblings.length, expectedMultiGenera[genus], `${sp.id} 所属 ${genus} 数量应精准匹配`);
      // 保持 allSpecies 原顺序
      const positions = siblings.map(item => MOCK_SPECIES.findIndex(raw => raw.id === item.id));
      for (let i = 1; i < positions.length; i++) {
        assert.ok(positions[i] > positions[i - 1], `${genus} 兄弟顺序必须与 MOCK_SPECIES 保持一致`);
      }
      // 渲染项校验：id 唯一、名称与图片非空、且恰好 1 项 active === true
      const items = buildCultivarSwitcherItems(siblings, sp.id, resolveMediaUrl);
      assert.equal(items.length, siblings.length);
      assert.equal(new Set(items.map(item => item.id)).size, items.length, `${genus} id 必须唯一`);
      assert.equal(items.filter(item => item.active).length, 1, `${sp.id} 必须恰好 1 项激活`);
      assert.equal(items.find(item => item.active)?.id, sp.id);
      for (const item of items) {
        assert.equal(item.domId, 'cultivar-' + item.id);
        assert.ok(item.name && item.name.trim().length > 0, item.id + ' 名称非空');
        assert.ok(item.imageUrl && item.imageUrl.startsWith('/assets/mock/'), item.id + ' 图片非空');
      }
    } else {
      singletonCount++;
      assert.deepEqual(siblings, [], sp.id + ' 独苗必须返回 []');
      assert.ok(!(genus in expectedMultiGenera), sp.id + ' 不应落入多品种属');
    }
  }
  assert.equal(multiByGenus.size, 9, '多品种属总数应为 9 个');
  assert.equal(multiCount, 30, '多品种属覆盖单花总数应为 30 款');
  assert.equal(singletonCount, 33, '独苗单花总数应为 33 款');
  for (const [genus, count] of Object.entries(expectedMultiGenera)) {
    assert.equal(multiByGenus.get(genus)?.length, count, `${genus} 应有 ${count} 款`);
  }

  // 3) MOCK_BOUQUETS 全部 48 个 stem 映射无报错（25 个命中多品种属 >= 2，23 个返回 []）
  let totalStems = 0;
  let stemMultiHits = 0;
  let stemSingletons = 0;
  for (const b of MOCK_BOUQUETS) {
    for (const stem of b.stems) {
      totalStems++;
      const siblings = getCultivarSiblings(MOCK_SPECIES, stem.speciesId || '');
      if (siblings.length >= 2) {
        stemMultiHits++;
        const items = buildCultivarSwitcherItems(siblings, stem.speciesId || '', resolveMediaUrl);
        assert.equal(items.filter(item => item.active).length, 1, `${b.id}/${stem.id} 应唯一命中自身`);
      } else {
        stemSingletons++;
        assert.deepEqual(siblings, [], `${b.id}/${stem.id} 非多品种应返回 []`);
      }
    }
  }
  assert.equal(totalStems, 48, 'MOCK_BOUQUETS 应含 48 个 stem');
  assert.equal(stemMultiHits, 25, '48 个 stem 中应有 25 个命中多品种属');
  assert.equal(stemSingletons, 23, '48 个 stem 中应有 23 个返回 []');

  // 4) 空 ID / 未知 ID / 缺失拉丁名安全返回 [] 不抛错
  assert.deepEqual(getCultivarSiblings(MOCK_SPECIES, ''), []);
  assert.deepEqual(getCultivarSiblings(MOCK_SPECIES, 'unknown-species-id'), []);
  assert.deepEqual(getCultivarSiblings([], 'rose'), []);
  const brokenSpecies = [
    { ...MOCK_SPECIES[0], id: 'no-latin-1', latin: '' },
    { ...MOCK_SPECIES[1], id: 'no-latin-2', latin: '   ' },
  ];
  assert.deepEqual(getCultivarSiblings(brokenSpecies, 'no-latin-1'), []);

  // 5) 单花详情页集成交互：横滑/居中切换、滚动渐隐、原地切换保留 tab、清理 petFlashTimer 与 stem 跳回
  const prevVibrate = wx.vibrateShort;
  const vibrateCalls = [];
  wx.vibrateShort = opts => vibrateCalls.push(opts);
  try {
    // 5a) 玫瑰 13 款：首进居中估算 + 无动画 + 左右白雾渐隐
    const rosePage = page('species-detail');
    await rosePage.onLoad({ id: 'rose-luoshen' });
    assert.equal(rosePage.data.cultivarOptions.length, 13);
    assert.equal(rosePage.data.cultivarScrollable, true);
    assert.equal(rosePage.data.cultivarScrollAnimated, false);
    assert.ok(rosePage.data.cultivarScrollLeft > 0, '中段玫瑰首次进入应自动居中滚动');
    assert.equal(rosePage.data.cultivarFadeLeft, true);
    assert.equal(rosePage.data.cultivarFadeRight, true);

    // 滚动监听：仅在布尔值变化时才 setData
    let scrollSetDataCalls = 0;
    const origSetData = rosePage.setData.bind(rosePage);
    rosePage.setData = function trackedSetData(changes, done) {
      scrollSetDataCalls++;
      return origSetData(changes, done);
    };
    rosePage.onCultivarScroll({ detail: { scrollLeft: 180, scrollWidth: 768 } });
    assert.equal(scrollSetDataCalls, 0, '左右遮罩布尔值未变化时不触发多余 setData');
    rosePage.onCultivarScroll({ detail: { scrollLeft: 0, scrollWidth: 768 } });
    assert.equal(scrollSetDataCalls, 1);
    assert.equal(rosePage.data.cultivarFadeLeft, false);
    assert.equal(rosePage.data.cultivarFadeRight, true);
    rosePage.onCultivarScroll({ detail: { scrollLeft: 425, scrollWidth: 768 } });
    assert.equal(scrollSetDataCalls, 2);
    assert.equal(rosePage.data.cultivarFadeLeft, true);
    assert.equal(rosePage.data.cultivarFadeRight, false);
    rosePage.setData = origSetData;

    // 切至买养百科并触发 petFlashTimer，再点击当前同款不刷新，点击另一品种原地切换并清 timer、保留 care tab
    rosePage.onSwitchTab(tap({ tab: 'care' }));
    rosePage.onJumpToPetSafety();
    assert.ok(rosePage.petFlashTimer !== undefined);
    const vibBefore = vibrateCalls.length;
    await rosePage.onSelectCultivar(tap({ id: 'rose-luoshen' }));
    assert.equal(vibrateCalls.length, vibBefore, 'flower 模式下重复点击当前品种不重复刷新');
    route = '';
    await rosePage.onSelectCultivar(tap({ id: 'rose-pink-avalanche' }));
    assert.equal(route, '', '切换同属品种原地刷新不压新页面栈');
    assert.equal(rosePage.data.species.id, 'rose-pink-avalanche');
    assert.equal(rosePage.data.activeTab, 'care', '切换同属品种保留当前 tab');
    assert.equal(rosePage.petFlashTimer, undefined, '切换同属品种清理旧 petFlashTimer');
    assert.equal(rosePage.data.petSafetyFlash, false);
    assert.equal(rosePage.data.cultivarScrollAnimated, true);
    assert.equal(rosePage.data.cultivarFadeLeft, true);
    assert.equal(rosePage.data.cultivarFadeRight, false);
    assert.deepEqual(vibrateCalls.at(-1), { type: 'light' });

    // 5b) 芍药 3 款：居中静排不横滑
    const peonyPage = page('species-detail');
    await peonyPage.onLoad({ id: 'peony' });
    assert.equal(peonyPage.data.cultivarOptions.length, 3);
    assert.equal(peonyPage.data.cultivarScrollable, false);
    assert.equal(peonyPage.data.cultivarScrollLeft, 0);
    assert.equal(peonyPage.data.cultivarFadeLeft, false);
    assert.equal(peonyPage.data.cultivarFadeRight, false);

    // 5c) 独苗：完全隐藏切换器
    const singlePage = page('species-detail');
    await singlePage.onLoad({ id: 'hydrangea' });
    assert.deepEqual(singlePage.data.cultivarOptions, []);
    assert.equal(singlePage.data.cultivarScrollable, false);

    // 5d) stem 模式：映射对应属，且点击同属自身可跳回完整 FlowerSpecies
    const stemPage = page('species-detail');
    await stemPage.onLoad({ mode: 'stem', bouquetId: 'pink-rose-basket', stemId: 'pink-rose-basket-rose-1' });
    assert.equal(stemPage.data.cultivarOptions.length, 13);
    assert.equal(stemPage.data.cultivarOptions.find(item => item.active)?.id, 'rose');
    await stemPage.onSelectCultivar(tap({ id: 'rose' }));
    assert.equal('role' in stemPage.data.species, false, 'stem 模式点击同属自身应切换为完整单花档案');
    assert.equal(stemPage.data.species.id, 'rose');
  } finally {
    if (prevVibrate === undefined) delete wx.vibrateShort;
    else wx.vibrateShort = prevVibrate;
  }

  // 6) 静态模板与样式红线校验
  const wxml = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxml'), 'utf8');
  const wxss = fs.readFileSync(require.resolve('../miniprogram/pkg-tiaohua/components/overlay-species-detail/index.wxss'), 'utf8');
  const specimenIdx = wxml.indexOf('class="specimen-box"');
  const switcherIdx = wxml.indexOf('class="cultivar-switcher"');
  const headIdx = wxml.indexOf('class="wiki-head"');
  assert.ok(specimenIdx >= 0 && switcherIdx > specimenIdx && headIdx > switcherIdx,
    'cultivar-switcher 必须位于 specimen-box 正下方、wiki-head 正上方');
  assert.ok(wxml.includes('wx:if="{{cultivarOptions.length >= 2}}"')
    && wxml.includes('cultivar-row cultivar-row--centered')
    && wxml.includes('cultivar-scroll-wrap')
    && wxml.includes('bindscroll="onCultivarScroll"')
    && wxml.includes('bindtap="onSelectCultivar"')
    && wxml.includes('cultivar-fade-left')
    && wxml.includes('cultivar-fade-right'),
  'species-detail/index.wxml 必须完整渲染同属品种圆图切换器');
  assert.ok(!/\binset\s*:/i.test(wxss)
    && !/filter\s*:\s*blur/i.test(wxss)
    && wxss.includes('mix-blend-mode: multiply')
    && wxss.includes('prefers-reduced-motion'),
  'species-detail/index.wxss 无 inset:、无 filter: blur、含 mix-blend-mode: multiply 与 prefers-reduced-motion');
}

// 四季「晨雾绽放」开屏入场页调度引擎、静态资产、组件行为与底栏协同回归。
async function splash() {
  const splashFile = require.resolve('../miniprogram/utils/splash.ts');
  const reloadSplash = () => {
    delete require.cache[splashFile];
    return load('utils/splash');
  };

  // 1) 4 朵透明 PNG8 主花资产物理存在、合法 PNG、8-bit 索引透明、合计 <= 204800 字节（200 KiB）
  const media = load('config/media');
  const seasons = ['spring', 'summer', 'autumn', 'winter'];
  assert.deepEqual(Object.keys(media.SPLASH_BLOOM_ASSETS).sort(), [...seasons].sort());
  let totalSplashBytes = 0;
  for (const s of seasons) {
    const assetPath = media.SPLASH_BLOOM_ASSETS[s];
    assert.ok(assetPath.startsWith('/assets/brand/splash/') && assetPath.endsWith('.png'), s + ' PNG8 路径规范');
    const absPath = require.resolve('../miniprogram' + assetPath);
    const stat = fs.statSync(absPath);
    assert.ok(stat.isFile() && stat.size > 0, assetPath + ' 必须存在且非空');
    const buf = fs.readFileSync(absPath);
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], assetPath + ' 必须具备合法 PNG 魔数');
    assert.equal(buf[25], 3, assetPath + ' 必须为 8-bit 索引 PNG（colorType=3）以控体积');
    totalSplashBytes += stat.size;
  }
  assert.ok(totalSplashBytes <= 204800, `4 张开屏 PNG8 合计须 <= 204800 B (200 KiB)，实际=${totalSplashBytes} B`);

  // 2) resolveSplashMode 全分支 + getLocalDateKey 本地时区格式 + 四季色值对齐
  const splashUtil = reloadSplash();
  assert.deepEqual(splashUtil.SPLASH_DURATIONS, {
    full: 3100,
    fullExitStart: 2150,
    fullRevealDelay: 210,
    fullReveal: 480,
    fullFlight: 730,
    fullHandoff: 220,
    short: 1250,
    shortExitStart: 630,
    shortRevealDelay: 120,
    shortReveal: 300,
    shortFlight: 440,
    shortHandoff: 180,
    skipRevealDelay: 80,
    skipReveal: 200,
    skipFlight: 260,
    skipHandoff: 120,
    skipExit: 380,
  });
  assert.equal(
    splashUtil.SPLASH_DURATIONS.fullExitStart + splashUtil.SPLASH_DURATIONS.fullFlight + splashUtil.SPLASH_DURATIONS.fullHandoff,
    splashUtil.SPLASH_DURATIONS.full
  );
  assert.ok(
    splashUtil.SPLASH_DURATIONS.fullExitStart + splashUtil.SPLASH_DURATIONS.fullRevealDelay + splashUtil.SPLASH_DURATIONS.fullReveal <
    splashUtil.SPLASH_DURATIONS.fullExitStart + splashUtil.SPLASH_DURATIONS.fullFlight,
    'full 模式首页与底栏须在交接前浮现到位'
  );
  assert.equal(
    splashUtil.SPLASH_DURATIONS.shortExitStart + splashUtil.SPLASH_DURATIONS.shortFlight + splashUtil.SPLASH_DURATIONS.shortHandoff,
    splashUtil.SPLASH_DURATIONS.short
  );
  assert.ok(
    splashUtil.SPLASH_DURATIONS.shortExitStart + splashUtil.SPLASH_DURATIONS.shortRevealDelay + splashUtil.SPLASH_DURATIONS.shortReveal <
    splashUtil.SPLASH_DURATIONS.shortExitStart + splashUtil.SPLASH_DURATIONS.shortFlight,
    'short 模式首页与底栏须在交接前浮现到位'
  );
  assert.equal(
    splashUtil.SPLASH_DURATIONS.skipFlight + splashUtil.SPLASH_DURATIONS.skipHandoff,
    splashUtil.SPLASH_DURATIONS.skipExit
  );
  assert.ok(
    splashUtil.SPLASH_DURATIONS.skipRevealDelay + splashUtil.SPLASH_DURATIONS.skipReveal < splashUtil.SPLASH_DURATIONS.skipExit,
    'skip 模式首页与底栏须在退场结束前浮现到位'
  );
  const { SEASON_CONFIG } = load('config/seasons');
  const expectedSeasonPalettes = {
    spring: { mistA: '#F7C5DA', mistB: '#E0EDC8' },
    summer: { mistA: '#9BC2FA', mistB: '#FDE096' },
    autumn: { mistA: '#F5C882', mistB: '#EA9E9E' },
    winter: { mistA: '#D6C1F0', mistB: '#B9E8DF' },
  };
  assert.equal(SEASON_CONFIG.summer.label, '夏 · 晴海暖阳');
  assert.equal(SEASON_CONFIG.autumn.label, '秋 · 银杏红枫');
  assert.deepEqual(splashUtil.SPLASH_SEASON_PALETTES, expectedSeasonPalettes);
  // 防漂移守卫：SPLASH_SEASON_PALETTES、SEASON_CONFIG 与 tokens.wxss / tokens.css / tokens.json 四季色值 100% 一致
  const mixWithWhite = (hex, ratio) => {
    const rgb = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
    return '#' + rgb.map(c => Math.round(c * ratio + 255 * (1 - ratio)).toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const tokensWxss = fs.readFileSync(require.resolve('../miniprogram/styles/tokens.wxss'), 'utf8');
  const tokensCss = fs.readFileSync(require.resolve('../docs/design-system/tokens.css'), 'utf8');
  const tokensJson = JSON.parse(fs.readFileSync(require.resolve('../docs/design-system/tokens.json'), 'utf8'));
  const readCssBlock = (source, selectorRegex) => {
    const match = source.match(selectorRegex);
    assert.ok(match, '缺失选择器块: ' + selectorRegex);
    return match[1];
  };
  const readToken = (block, name) => {
    const match = block.match(new RegExp(name + ':\\s*(#[0-9A-Fa-f]{6})\\s*;'));
    assert.ok(match, '缺失 Token: ' + name);
    return match[1].toUpperCase();
  };
  const readRawToken = (block, name) => {
    const match = block.match(new RegExp(name + ':\\s*([^;]+);'));
    assert.ok(match, '缺失 Token: ' + name);
    return match[1].trim();
  };
  const wxssBlocks = {
    spring: readCssBlock(tokensWxss, /\.flora-page,\s*\.flora-theme-root\s*\{([\s\S]*?)\n\}/),
    summer: readCssBlock(tokensWxss, /\.season-summer\s*\{([\s\S]*?)\n\}/),
    autumn: readCssBlock(tokensWxss, /\.season-autumn\s*\{([\s\S]*?)\n\}/),
    winter: readCssBlock(tokensWxss, /\.season-winter\s*\{([\s\S]*?)\n\}/),
  };
  const cssBlocks = {
    spring: readCssBlock(tokensCss, /:root\s*\{([\s\S]*?)\n\}/),
    summer: readCssBlock(tokensCss, /\[data-season="summer"\]\s*\{([\s\S]*?)\n\}/),
    autumn: readCssBlock(tokensCss, /\[data-season="autumn"\]\s*\{([\s\S]*?)\n\}/),
    winter: readCssBlock(tokensCss, /\[data-season="winter"\]\s*\{([\s\S]*?)\n\}/),
  };
  assert.equal(tokensJson.meta.version, '2.4.0');
  assert.equal(tokensJson.seasonalWash.summer.label, '夏 · 晴海暖阳');
  assert.equal(tokensJson.seasonalWash.autumn.label, '秋 · 银杏红枫');
  for (const s of seasons) {
    assert.deepEqual(
      splashUtil.SPLASH_SEASON_PALETTES[s],
      { mistA: SEASON_CONFIG[s].washStart, mistB: SEASON_CONFIG[s].washMid },
      s + ' 开屏色板须与 SEASON_CONFIG 100% 一致'
    );
    assert.equal(readToken(wxssBlocks[s], '--flora-wash-start'), SEASON_CONFIG[s].washStart, s + ' tokens.wxss wash-start 须与 SEASON_CONFIG 一致');
    assert.equal(readToken(wxssBlocks[s], '--flora-wash-mid'), SEASON_CONFIG[s].washMid, s + ' tokens.wxss wash-mid 须与 SEASON_CONFIG 一致');
    assert.equal(readToken(wxssBlocks[s], '--flora-wash-start-tint'), mixWithWhite(SEASON_CONFIG[s].washStart, 0.34), s + ' tokens.wxss wash-start-tint 须匹配 34% 白底混色');
    assert.equal(readToken(wxssBlocks[s], '--flora-wash-mid-tint'), mixWithWhite(SEASON_CONFIG[s].washMid, 0.22), s + ' tokens.wxss wash-mid-tint 须匹配 22% 白底混色');
    assert.equal(readToken(cssBlocks[s], '--flora-wash-start'), SEASON_CONFIG[s].washStart, s + ' docs/design-system/tokens.css wash-start 须与 SEASON_CONFIG 一致');
    assert.equal(readToken(cssBlocks[s], '--flora-wash-mid'), SEASON_CONFIG[s].washMid, s + ' docs/design-system/tokens.css wash-mid 须与 SEASON_CONFIG 一致');
    assert.equal(readRawToken(wxssBlocks[s], '--flora-dock-pill-bg'), readRawToken(cssBlocks[s], '--flora-dock-pill-bg'), s + ' dock-pill-bg 须在 wxss 与 css 同步');
    assert.equal(readRawToken(wxssBlocks[s], '--flora-dock-pill-border'), readRawToken(cssBlocks[s], '--flora-dock-pill-border'), s + ' dock-pill-border 须在 wxss 与 css 同步');
    assert.equal(tokensJson.seasonalWash[s].light['wash-start'], SEASON_CONFIG[s].washStart, s + ' tokens.json wash-start 须与 SEASON_CONFIG 一致');
    assert.equal(tokensJson.seasonalWash[s].light['wash-mid'], SEASON_CONFIG[s].washMid, s + ' tokens.json wash-mid 须与 SEASON_CONFIG 一致');
    assert.equal(tokensJson.seasonalWash[s].light['dock-pill-bg'], readRawToken(wxssBlocks[s], '--flora-dock-pill-bg'), s + ' tokens.json dock-pill-bg 须与 tokens.wxss 一致');
    assert.equal(tokensJson.seasonalWash[s].light['dock-pill-border'], readRawToken(wxssBlocks[s], '--flora-dock-pill-border'), s + ' tokens.json dock-pill-border 须与 tokens.wxss 一致');
  }
  const springMist = splashUtil.buildSplashMistStyles('spring');
  assert.ok(springMist.mistAStyle.includes('radial-gradient(closest-side') && springMist.mistAStyle.includes('0.78'));
  assert.ok(springMist.mistBStyle.includes('radial-gradient(closest-side') && springMist.mistBStyle.includes('0.72'));
  assert.ok(springMist.topTintStyle.includes('linear-gradient(180deg'));
  const summerMist = splashUtil.buildSplashMistStyles('summer');
  assert.ok(
    summerMist.mistAStyle.includes('155,194,250') && summerMist.mistBStyle.includes('253,224,150'),
    '夏季开屏晨雾须同步晴海暖阳纯蓝黄 RGB (155,194,250 / 253,224,150)'
  );
  assert.equal(splashUtil.getLocalDateKey(new Date(2026, 0, 5, 0, 15, 0)), '2026-01-05');
  assert.equal(splashUtil.getLocalDateKey(new Date(2026, 11, 31, 23, 55, 0)), '2026-12-31');
  assert.match(splashUtil.getLocalDateKey(), /^\d{4}-\d{2}-\d{2}$/);

  const { resolveSplashMode } = splashUtil;
  // 首次打开 -> full
  assert.equal(resolveSplashMode(null, '2026-12-25', { alreadyHandledThisLaunch: false, replayRequested: false }), 'full');
  assert.equal(resolveSplashMode({ seenIntro: false, lastShownDay: '' }, '2026-12-25', { alreadyHandledThisLaunch: false, replayRequested: false }), 'full');
  // 同日再次打开 -> none
  assert.equal(resolveSplashMode({ seenIntro: true, lastShownDay: '2026-12-25' }, '2026-12-25', { alreadyHandledThisLaunch: false, replayRequested: false }), 'none');
  // 跨日首次打开 -> short
  assert.equal(resolveSplashMode({ seenIntro: true, lastShownDay: '2026-12-24' }, '2026-12-25', { alreadyHandledThisLaunch: false, replayRequested: false }), 'short');
  // 同次启动切 Tab -> none
  assert.equal(resolveSplashMode(null, '2026-12-25', { alreadyHandledThisLaunch: true, replayRequested: false }), 'none');
  assert.equal(resolveSplashMode({ seenIntro: true, lastShownDay: '2026-12-24' }, '2026-12-25', { alreadyHandledThisLaunch: true, replayRequested: false }), 'none');
  // 重播请求优先级最高 -> full
  assert.equal(resolveSplashMode({ seenIntro: true, lastShownDay: '2026-12-25' }, '2026-12-25', { alreadyHandledThisLaunch: true, replayRequested: true }), 'full');

  // 3) 运行态存储流转：首次 full -> 同次启动 none -> 模拟冷启同日 none -> 模拟跨日 short -> 重播消费
  const savedSplashState = store.get(STORAGE_KEYS.SPLASH_STATE);
  try {
    store.delete(STORAGE_KEYS.SPLASH_STATE);
    const day1 = new Date(2026, 11, 25, 9, 0, 0);
    const day2 = new Date(2026, 11, 26, 9, 0, 0);
    let mod = reloadSplash();
    assert.equal(mod.consumeStartupSplashMode(day1), 'full');
    assert.deepEqual(store.get(STORAGE_KEYS.SPLASH_STATE), { seenIntro: true, lastShownDay: '2026-12-25' });
    assert.equal(mod.consumeStartupSplashMode(day1), 'none');
    assert.equal(mod.consumeStartupSplashMode(day2), 'none', '同次启动内不重复触发');

    // 模拟当天再次冷启动
    mod = reloadSplash();
    assert.equal(mod.consumeStartupSplashMode(day1), 'none');

    // 模拟次日首次冷启动
    mod = reloadSplash();
    assert.equal(mod.consumeStartupSplashMode(day2), 'short');
    assert.deepEqual(store.get(STORAGE_KEYS.SPLASH_STATE), { seenIntro: true, lastShownDay: '2026-12-26' });

    // 分包重播意图只消费一次。
    const tabs = load('utils/tab-shell');
    const stack = getCurrentPages;
    global.getCurrentPages = () => [{ route: tabs.SHELL_ROUTE }, {}];
    assert.equal(tabs.takeTabIntent(), undefined);
    mod.requestSplashReplay();
    assert.deepEqual(tabs.takeTabIntent(), { tab: 1, scrollTop: true, replaySplash: true, speciesId: undefined });
    assert.equal(tabs.takeTabIntent(), undefined);
    global.getCurrentPages = stack;

    store.delete(STORAGE_KEYS.SPLASH_STATE);
    reloadSplash();
    const overlays = load('utils/overlay-stack');
    overlays.openOverlay('collection', { channel: 'pet' });
    assert.equal(overlays.getOverlayStack().length, 1);
    const home = shellPage();
    assert.equal(overlays.getOverlayStack().length, 0);
    assert.equal(home.data.overlayActive, false);
    const concealed = () => ['enter', 'exiting'].includes(home.data.splashPhase);
    await tick();
    assert.equal(home.data.splashVisible, true);
    assert.equal(home.data.splashPhase, 'enter', '开屏拉起进入 enter 阶段（底层晨雾 + 前景隐匿）');
    assert.equal(home.data.splashMode, 'full');
    assert.equal(home.view(1).data.catalogReady, true, '开屏不阻塞挑花目录数据加载');
    assert.equal(concealed(), true, '开屏拉起时隐藏底栏');

    home.onShow();
    assert.equal(concealed(), true, 'enter 阶段 onShow 保持底栏隐藏');
    home.onSplashPhaseChange({ detail: { phase: 'exiting', skipExit: false } });
    assert.equal(home.data.splashPhase, 'exiting');
    assert.equal(home.data.splashSkipExit, false);

    home.onSplashPhaseChange({ detail: { phase: 'reveal', revealMs: 480 } });
    assert.equal(home.data.splashPhase, 'reveal', 'reveal 阶段首页与底栏在雾前同步浮现');
    assert.equal(home.data.splashRevealMs, 480);
    assert.deepEqual([concealed(), home.data.splashRevealMs], [false, 480], 'reveal 节点同步唤起底栏并传递浮现时长');

    home.onSplashPhaseChange({ detail: { phase: 'handoff', handoffMs: 220 } });
    assert.equal(home.data.splashPhase, 'handoff', 'handoff 阶段同层 z-index:0 晨雾与顶雾互补交接');
    assert.equal(home.data.splashHandoffMs, 220);

    home.onSplashFinish();
    assert.equal(home.data.splashVisible, false);
    assert.equal(home.data.splashPhase, 'idle', 'finish 归于稳态 idle');
    assert.equal(concealed(), false, 'finish 后底栏保持可见');

    // 同次启动再次 onLoad（startupMode === 'none'）直接处于 idle，零隐藏延迟
    const homeIdle = shellPage();
    assert.equal(homeIdle.data.splashVisible, false);
    assert.equal(homeIdle.data.splashPhase, 'idle', 'none 模式首帧即 idle，零隐匿');

    const prevSeason = app.globalData.season;
    app.globalData.season = 'autumn';
    const catalogView = home.view();
    catalogView.onScroll({ detail: { scrollTop: 180 } });
    home.applyIntent({ tab: 2 });
    home.onShow();
    assert.equal(concealed(), false, '我的页显示底栏');
    global.getCurrentPages = () => [home];
    home.onOpenSettings({ detail: { isLoggedIn: false, maskedPhone: '' } });
    assert.equal(home.data.settingsOpen, true, '我的页打开设置弹窗');
    const settingsDef = component('pkg-wode/components/settings-sheet');
    const replayCtx = {
      triggerEvent(name) {
        if (name === 'close') home.onCloseSettings();
      },
    };
    settingsDef.methods.replaySplash.call(replayCtx);
    global.getCurrentPages = stack;
    assert.equal(home.data.settingsOpen, false, '设置弹窗点击重看四季开屏后自动收起');
    assert.equal(home.data.activeTab, 1);
    assert.equal(catalogView.data.navSolid, false, '重看开屏必须关闭遮罩');
    assert.equal(catalogView.data._top, 0);
    assert.deepEqual(catalogView.targets, [[180, false], [0, false]]);
    assert.equal(home.data.splashVisible, true);
    assert.equal(home.data.splashPhase, 'enter');
    assert.equal(home.data.splashMode, 'full');
    assert.equal(home.data.splashSeason, 'autumn', '重看开屏动画同步最新四季主题');
    assert.ok(home.data.splashMist.mistAStyle.includes('245,200,130') && home.data.splashMist.mistBStyle.includes('234,158,158'), '底层晨雾同步切换秋季银杏红枫色板');
    assert.equal(concealed(), true);
    home.onHide();
    assert.equal(home.data.splashVisible, false);
    assert.equal(home.data.splashPhase, 'idle', 'onHide 必须复位 splashPhase=idle 防卡死');
    assert.equal(concealed(), false, 'onHide 立即恢复底栏防止卡死');

    // onUnload 兜底同样复位全部开屏阶段与底栏
    home.openSplash('short', 'summer');
    assert.equal(home.data.splashPhase, 'enter');
    overlays.openOverlay('collection', { channel: 'daily' });
    home.onUnload();
    assert.equal(overlays.getOverlayStack().length, 0);
    overlays.openOverlay('collection', { channel: 'pet' });
    const replay = shellPage({ replaySplash: '1' });
    assert.equal(overlays.getOverlayStack().length, 0);
    assert.equal(replay.data.splashVisible, true);
    replay.onUnload();
    assert.equal(home.data.splashVisible, false);
    assert.equal(home.data.splashPhase, 'idle');
    assert.equal(concealed(), false);

    homeIdle.applyIntent({ tab: 0 });
    assert.equal(homeIdle.data.splashPhase, 'idle', '花鉴页显示底栏');
    app.globalData.season = prevSeason;
  } finally {
    if (savedSplashState === undefined) store.delete(STORAGE_KEYS.SPLASH_STATE);
    else store.set(STORAGE_KEYS.SPLASH_STATE, savedSplashState);
    reloadSplash();
  }

  // 5) 组件行为：full 可跳过、short 不可跳过、phasechange 派发与幂等、detached 清理四类定时器无泄漏
  const splashComp = component('components/flora-splash');
  let finishedCount = 0;
  const phaseEvents = [];
  const ctx = {
    properties: { visible: true, mode: 'full', season: 'winter', replayKey: 1 },
    data: { ...splashComp.data },
    setData(changes) { Object.assign(this.data, changes); },
    triggerEvent(name, detail) {
      if (name === 'finish') finishedCount++;
      if (name === 'phasechange') phaseEvents.push(detail);
    },
    ...splashComp.methods,
  };
  splashComp.observers['visible, mode, season, replayKey'].call(ctx, true, 'full', 'winter', 1);
  assert.equal(ctx.data.activeMode, 'full');
  assert.equal(ctx.data.seasonClass, 'season-winter');
  assert.equal(ctx.data.bloomSrc, '/assets/brand/splash/winter-anemone.png');
  assert.equal(ctx.data.wordmarkSrc, '/assets/brand/flora-wordmark-en.png');
  assert.ok(ctx.exitTimer !== undefined && ctx.revealTimer !== undefined && ctx.handoffTimer !== undefined && ctx.finishTimer !== undefined, '四类定时器存于组件实例字段');
  assert.ok(!('exitTimer' in ctx.data) && !('revealTimer' in ctx.data) && !('handoffTimer' in ctx.data) && !('finishTimer' in ctx.data), '定时器绝不塞进 data');
  ctx.onSkip();
  assert.equal(ctx.data.exiting, true);
  assert.equal(ctx.data.skipExit, true);
  assert.equal(ctx.exitTimer, undefined, '跳过立即取消自动退场定时器');
  assert.ok(ctx.revealTimer !== undefined && ctx.handoffTimer !== undefined && ctx.finishTimer !== undefined, '跳过后仍调度 reveal/handoff/finish');
  ctx.beginReveal(200);
  ctx.beginReveal(200);
  ctx.beginHandoff(120);
  ctx.beginHandoff(120);
  assert.deepEqual(phaseEvents, [
    { phase: 'exiting', skipExit: true },
    { phase: 'reveal', revealMs: 200 },
    { phase: 'handoff', handoffMs: 120 },
  ], 'phasechange 按阶段幂等派发且携带准确时长');
  splashComp.lifetimes.detached.call(ctx);
  assert.equal(ctx.exitTimer, undefined);
  assert.equal(ctx.revealTimer, undefined);
  assert.equal(ctx.handoffTimer, undefined);
  assert.equal(ctx.finishTimer, undefined, 'detached 彻底清理全部定时器');
  assert.equal(finishedCount, 0);

  // short 模式调用 onSkip 无效
  splashComp.observers['visible, mode, season, replayKey'].call(ctx, true, 'short', 'summer', 2);
  assert.equal(ctx.data.activeMode, 'short');
  assert.equal(ctx.data.seasonClass, 'season-summer');
  ctx.onSkip();
  assert.equal(ctx.data.skipExit, false, 'short 模式禁止跳过');
  splashComp.lifetimes.detached.call(ctx);

  // 6) 源码静态守卫：底层 z-index:0 晨雾 + 纯透明前景壳 + 首页独立上浮 + 零 filter:blur / 零弹性曲线
  const splashWxml = fs.readFileSync(require.resolve('../miniprogram/components/flora-splash/index.wxml'), 'utf8');
  const splashWxss = fs.readFileSync(require.resolve('../miniprogram/components/flora-splash/index.wxss'), 'utf8');
  const splashTs = fs.readFileSync(require.resolve('../miniprogram/components/flora-splash/index.ts'), 'utf8');
  assert.ok(splashTs.includes('BRAND_ASSETS.wordmarkEn')
    && !splashTs.includes('wordmarkCn')
    && !splashTs.includes('SHORT_EXIT_MS')
    && !splashWxml.includes('wordmarkCn')
    && !splashWxml.includes('芙洛拉')
    && !splashWxml.includes('慢选一束花'),
  'flora-splash 极致画廊版仅使用英文 Flora 字标，无中文标、无 slogan 且零组件硬编码时长');
  assert.ok(splashWxml.includes("wx:if=\"{{activeMode === 'full'}}\"")
    && !splashWxml.includes('splash-bg')
    && !splashWxml.includes('splash-mist-layer')
    && splashWxml.includes('splash-stage')
    && splashWxml.includes('splash-skip-wrap')
    && splashWxml.includes('bindtap="onSkip"')
    && splashWxml.includes('>跳过<'),
  'flora-splash 为纯透明前景壳，零白幕布、零前层雾，仅保留主花/Flora/跳过胶囊');
  assert.ok(splashWxss.includes('background: transparent')
    && splashWxss.includes('z-index: 9999')
    && !splashWxss.includes('.splash-bg')
    && !splashWxss.includes('.splash-mist-layer')
    && splashWxss.includes('width: 370rpx') && splashWxss.includes('height: 370rpx')
    && splashWxss.includes('width: 250rpx') && splashWxss.includes('height: 102rpx')
    && splashWxss.includes('margin-top: 32rpx')
    && splashWxss.includes('prefers-reduced-motion')
    && !/filter\s*:\s*blur/i.test(splashWxss)
    && !splashWxss.includes('--ease-dock-spring'),
  'flora-splash 尺寸比例、零 filter:blur、无弹性曲线与无障碍适配完备');
  assert.ok(splashTs.includes('detached()') && splashTs.includes('clearTimeout')
    && splashTs.includes("triggerEvent('phasechange'")
    && !splashWxml.includes('bindload'),
  'flora-splash 具备 detached 清理定时器、phasechange 派发且不依赖 bindload 保底倒计时');

  const dockTs = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.ts'), 'utf8');
  const dockWxml = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.wxml'), 'utf8');
  const dockWxss = fs.readFileSync(require.resolve('../miniprogram/components/floating-dock/index.wxss'), 'utf8');
  const tiaohuaTs = fs.readFileSync(require.resolve('../miniprogram/pages/tiaohua/index.ts'), 'utf8');
  const tiaohuaWxml = fs.readFileSync(require.resolve('../miniprogram/pages/tiaohua/index.wxml'), 'utf8');
  const tiaohuaWxss = fs.readFileSync(require.resolve('../miniprogram/pages/tiaohua/index.wxss'), 'utf8');
  const viewMarkup = fs.readFileSync(require.resolve('../miniprogram/components/tab-tiaohua/index.wxml'), 'utf8');
  const viewStyles = fs.readFileSync(require.resolve('../miniprogram/components/tab-tiaohua/index.wxss'), 'utf8');
  const wodeWxml = fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.wxml'), 'utf8');
  const wodeWxss = fs.readFileSync(require.resolve('../miniprogram/components/tab-wode/index.wxss'), 'utf8');
  const sheetWxml = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/components/settings-sheet/index.wxml'), 'utf8');
  const sheetTs = fs.readFileSync(require.resolve('../miniprogram/pkg-wode/components/settings-sheet/index.ts'), 'utf8');
  assert.ok(dockTs.includes('concealed: Boolean') && dockWxml.includes("concealed ? 'is-hidden' : ''")
    && dockWxml.includes('--dock-reveal-ms')
    && dockWxss.includes('translate3d(0, 12px, 0)')
    && !dockWxss.includes('24rpx')
    && !/\.dock-root\.is-hidden\s*\{[^}]*visibility:\s*hidden/s.test(dockWxss),
  'components/floating-dock 具备与 reveal 同步的 12px 上浮柔显过渡、零 24rpx 且不破坏点击弹性曲线');
  assert.ok(tiaohuaWxml.includes('<flora-splash') && tiaohuaWxml.includes('splash-lock')
    && tiaohuaWxml.includes('splash-back-mist')
    && tiaohuaWxml.includes('splash-top-tint')
    && tiaohuaWxml.includes('splash-mist-track--a')
    && tiaohuaWxml.includes('splash-mist-track--b')
    && viewMarkup.includes('catalog-main')
    && viewMarkup.includes('is-splash-concealed')
    && viewMarkup.includes('is-splash-revealing')
    && tiaohuaWxml.includes('bind:phasechange="onSplashPhaseChange"')
    && tiaohuaWxml.includes('is-splash-holding') && tiaohuaWxml.includes('is-splash-handoff')
    && /\.splash-back-mist\s*\{[^}]*z-index:\s*0/s.test(tiaohuaWxss)
    && tiaohuaWxss.includes('cubic-bezier(0.32, 0.08, 0.24, 1)')
    && viewStyles.includes('.catalog-header.is-splash-concealed')
    && viewStyles.includes('.catalog-main.is-splash-concealed')
    && viewStyles.includes('.catalog-header.is-splash-revealing')
    && viewStyles.includes('.catalog-main.is-splash-revealing')
    && !/filter\s*:\s*blur/i.test(tiaohuaWxss)
    && !tiaohuaWxss.includes('--ease-dock-spring')
    && tiaohuaWxss.includes('prefers-reduced-motion')
    && tiaohuaTs.includes('onHide()') && tiaohuaTs.includes('onUnload()') && tiaohuaTs.includes('closeSplash()')
    && tiaohuaTs.includes('onSplashPhaseChange(') && tiaohuaTs.includes('splashRevealMs: ms')
    && tiaohuaWxml.includes("concealed=\"{{splashPhase === 'enter' || splashPhase === 'exiting'}}\"")
    && tiaohuaWxml.includes('reveal-ms="{{splashVisible ? splashRevealMs : 0}}"'),
  '底层 z-index:0 晨雾、首页独立隐现上浮、底栏同步柔浮、零 filter:blur 与全路径防卡死完备');
  assert.ok(!wodeWxml.includes('重看开屏动画') && !wodeWxss.includes('24rpx')
    && sheetWxml.includes('重看四季开屏') && sheetWxml.includes('bindtap="replaySplash"')
    && sheetTs.includes('requestSplashReplay()') && sheetTs.includes("triggerEvent('close')"),
  '重看四季开屏已收归设置弹窗且自动收起，我的页零底部漂浮入口与零 24rpx 违规');
}

async function localCacheCleanup() {
  const kept = ['flora_session_v1', 'flora_saved_bouquets_v1', 'flora_season_v1', 'flora_splash_state_v1', 'flora_category'];
  const cleared = ['flora_cat_ptr_env_s4', 'flora_cat_obj_env_s4_ver_hash', 'flora_cat_old', 'flora_search_history_v1', STORAGE_KEYS.LIKED_POST_IDS, 'flora_feedback_draft_v1'];
  const virtualCatFiles = new Map([
    ['wxfile://usr/flora_cat_cache/bouquets_' + 'a'.repeat(64) + '.json', '{}'],
    ['wxfile://usr/flora_cat_cache/species_' + 'b'.repeat(64) + '.json', '{}'],
  ]);
  const origEnv = wx.env;
  const origFs = wx.getFileSystemManager;
  wx.env = { USER_DATA_PATH: 'wxfile://usr' };
  wx.getFileSystemManager = () => ({
    readdir({ dirPath, success }) {
      const prefix = dirPath.replace(/\/+$/, '') + '/';
      const files = [...virtualCatFiles.keys()]
        .filter(p => p.startsWith(prefix))
        .map(p => p.slice(prefix.length));
      success?.({ files });
    },
    readFile({ filePath, success, fail }) {
      if (virtualCatFiles.has(filePath)) success?.({ data: virtualCatFiles.get(filePath) });
      else fail?.({ errMsg: 'ENOENT' });
    },
    writeFile({ filePath, data, success }) {
      virtualCatFiles.set(filePath, String(data));
      success?.();
    },
    unlink({ filePath, success }) {
      virtualCatFiles.delete(filePath);
      success?.();
    },
    mkdir({ success }) { success?.(); },
  });
  try {
    for (const key of [...kept, ...cleared]) store.set(key, { key });
    assert.equal(await account.clearLocalCache(), true);
    assert.deepEqual([...store], kept.map(key => [key, { key }]));
    assert.equal(virtualCatFiles.size, 0, 'clearLocalCache 必须联动清理 flora_cat_cache 索引缓存文件');
    assert.equal(await account.clearLocalCache(), false);

    // 仅存在目录文件缓存时同样返回 true 并清干净，且 4 项核心键毫发无损
    virtualCatFiles.set('wxfile://usr/flora_cat_cache/similar_' + 'c'.repeat(64) + '.json', '{}');
    assert.equal(await account.clearLocalCache(), true);
    assert.equal(virtualCatFiles.size, 0);
    assert.deepEqual([...store], kept.map(key => [key, { key }]));

    const remove = wx.removeStorageSync;
    try {
      store.set(cleared[0], '');
      wx.removeStorageSync = () => {};
      await assert.rejects(account.clearLocalCache(), /缓存清理失败/);
    } finally {
      wx.removeStorageSync = remove;
      store.clear();
    }
  } finally {
    if (origEnv === undefined) delete wx.env;
    else wx.env = origEnv;
    if (origFs === undefined) delete wx.getFileSystemManager;
    else wx.getFileSystemManager = origFs;
  }
}

async function speedAndWatermarkEngine() {
  const crypto = require('node:crypto');
  const { sha256Text } = load('utils/sha256');
  const wmMod = load('pkg-tiaohua/utils/watermark-canvas');

  // 1) sha256Text 预分配 Uint8Array 标准向量、emoji 代理对与 512KB 大文本字节级一致
  const vectors = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['芙洛拉 Flora 🌸💐🌷', crypto.createHash('sha256').update('芙洛拉 Flora 🌸💐🌷', 'utf8').digest('hex')],
  ];
  for (const [input, expected] of vectors) {
    assert.equal(sha256Text(input), expected, 'sha256Text 标准向量必须 100% 字节一致');
  }
  const bigChunk = '芙洛拉Flora花束索引{"id":"bq-001","emoji":"🌷🌸"}'.repeat(10000);
  assert.equal(
    sha256Text(bigChunk),
    crypto.createHash('sha256').update(bigChunk, 'utf8').digest('hex'),
    'sha256Text 大文本输出必须与 Node crypto.createHash 完全一致',
  );

  // 2) 花束详情页第 0ms seed 透传 + 防 160ms 闪灰延迟卸载 + bouquet.stems 剔除 relatedBouquetIds 瘦身
  const hdUrl = '/assets/mock/tiaohua/bouquet-tulip-moss-box.jpg';
  const seedUrl = '/assets/mock/tiaohua/bouquet-marigold-sculpture.jpg';
  const detail = mountComponent('pkg-tiaohua/components/overlay-bouquet-detail', {
    overlayMode: true,
    overlayKey: 'bq-speed-test',
    bouquetId: 'tulip-moss-box',
    seed: {
      coverUrl: seedUrl,
      hdCoverUrl: hdUrl,
      name: '白郁金香苔藓花盒',
      shortName: '白郁金香苔藓盒',
    },
  });
  detail.attach();
  assert.equal(detail.data.seedCoverUrl, seedUrl, '第 0ms 即刻展示缩略图 seed');
  assert.equal(detail.data.coverUrl, hdUrl, '第 0ms 并行启动高清 coverUrl');
  assert.equal(detail.data.hdCoverReady, false);
  detail.onCoverImageLoad();
  assert.equal(detail.data.hdCoverReady, true, '高清图 load 后立刻进入淡入');
  assert.equal(detail.data.seedCoverUrl, seedUrl, '淡入未完成前不得立即清空底层 seed 防闪灰');
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(detail.data.seedCoverUrl, '', '220ms 淡入完毕后再安全卸载底层 seed');
  await tick();
  assert.ok(detail.data.bouquet, '详情加载完成');
  assert.ok(
    detail.data.bouquet.stems.every(s => Array.isArray(s.relatedBouquetIds) && s.relatedBouquetIds.length === 0),
    'setData({ bouquet }) 必须剔除 stems[].relatedBouquetIds 瘦身传输',
  );

  // 3) 离屏 2D Canvas 水印 1:1 比例绘制 + JPG 导出 + LRU 缓存命中 + 失败绝不返裸图
  wmMod.clearWatermarkedPreviewCache();
  const drawCalls = [];
  let exportCount = 0;
  let lastExportOpts = null;
  const origCanvasToTemp = wx.canvasToTempFilePath;
  const fakeCtx = {
    fillStyle: '',
    globalAlpha: 1,
    fillRect() {},
    save() {},
    restore() {},
    drawImage(img, x, y, w, h) {
      drawCalls.push({ src: img.src, x, y, w, h, alpha: this.globalAlpha });
    },
  };
  const fakeCanvasNode = {
    width: 0,
    height: 0,
    getContext: () => fakeCtx,
    createImage() {
      let _src = '';
      const img = {
        width: 1200,
        height: 1200,
        onload: null,
        onerror: null,
        set src(v) {
          _src = v;
          if (v.includes('wordmark-en')) { img.width = 368; img.height = 150; }
          else if (v.includes('icon-mono')) { img.width = 128; img.height = 128; }
          setImmediate(() => img.onload?.());
        },
        get src() { return _src; },
      };
      return img;
    },
  };
  const scope = {
    createSelectorQuery() {
      return {
        select() { return this; },
        fields(_opts, cb) { cb({ node: fakeCanvasNode }); return this; },
        exec() { return this; },
      };
    },
  };
  wx.canvasToTempFilePath = (opts) => {
    exportCount += 1;
    lastExportOpts = opts;
    opts.success?.({ tempFilePath: 'wxfile://tmp/wm_out_' + exportCount + '.jpg' });
  };
  try {
    const out1 = await wmMod.renderWatermarkedBouquetPreview(scope, '#bouquetPreviewCanvas', hdUrl);
    assert.equal(out1, 'wxfile://tmp/wm_out_1.jpg');
    assert.equal(fakeCanvasNode.width, 1200);
    assert.equal(fakeCanvasNode.height, 1200);
    assert.equal(lastExportOpts.fileType, 'jpg');
    assert.equal(lastExportOpts.quality, 0.92);
    const wmDraws = drawCalls.filter(c => c.alpha === 0.28);
    assert.equal(wmDraws.length, 2, '水印层必须同时绘制 flora-icon-mono 与 flora-wordmark-en 且 alpha=0.28');
    const iconDraw = wmDraws.find(c => c.src.includes('flora-icon-mono.png'));
    const wordDraw = wmDraws.find(c => c.src.includes('flora-wordmark-en.png'));
    assert.ok(iconDraw && iconDraw.w === 58 && iconDraw.h === 58, '1200px 宽图标须精确为 58x58');
    assert.ok(wordDraw && wordDraw.w === 110 && wordDraw.h === 45, '1200px 宽英文字标须精确为 110x45');

    // LRU 命中：二次调用零重绘、0ms 返回同路径
    const out2 = await wmMod.renderWatermarkedBouquetPreview(scope, '#bouquetPreviewCanvas', hdUrl);
    assert.equal(out2, out1);
    assert.equal(exportCount, 1, 'LRU 命中必须免重绘');

    // 任意异常必须抛错，严禁返裸图
    wmMod.clearWatermarkedPreviewCache();
    wx.canvasToTempFilePath = (opts) => opts.fail?.(new Error('export failed'));
    await assert.rejects(
      wmMod.renderWatermarkedBouquetPreview(scope, '#bouquetPreviewCanvas', hdUrl),
      /export failed|导出失败/,
      '导出失败必须抛错，绝不返回无水印原图 URL',
    );
  } finally {
    wx.canvasToTempFilePath = origCanvasToTemp;
    wmMod.clearWatermarkedPreviewCache();
    detail.detach();
  }
}

// 微信个人主体首发提审合规防回流全仓扫描：零 AI 话术、零自由聊天框、零预置测试账号、零孤立社区死页。
async function personalSubjectCompliance() {
  const nodePath = require('node:path');
  const mpRoot = nodePath.resolve(__dirname, '../miniprogram');

  // 1) app.json 路由白名单与禁用分包检查
  const appJson = JSON.parse(fs.readFileSync(nodePath.join(mpRoot, 'app.json'), 'utf8'));
  const subRoots = (appJson.subpackages || []).map(s => s.root);
  assert.deepEqual(subRoots, ['pkg-tiaohua', 'pkg-wode'], '个人主体仅保留 pkg-tiaohua 与 pkg-wode 两个分包');
  const tiaohuaSub = appJson.subpackages.find(s => s.root === 'pkg-tiaohua');
  assert.ok(tiaohuaSub.pages.includes('pages/scene-picker/index'), 'pkg-tiaohua 必须注册 scene-picker');
  assert.ok(tiaohuaSub.pages.includes('pages/collection/index'), 'pkg-tiaohua 必须注册 collection');
  assert.ok(tiaohuaSub.pages.includes('pages/search/index'), 'pkg-tiaohua 必须注册 search');
  assert.ok(!tiaohuaSub.pages.includes('pages/ai-advisor/index'), '严禁恢复 ai-advisor');
  assert.ok(!tiaohuaSub.pages.includes('pages/form-category/index'), '严禁恢复孤立页 form-category');

  // 2) 首页「✦ 灵感挑花」入口与合法文案检查
  const tiaohuaWxml = fs.readFileSync(nodePath.join(mpRoot, 'components/tab-tiaohua/index.wxml'), 'utf8');
  assert.ok(tiaohuaWxml.includes('灵感挑花') && tiaohuaWxml.includes('aria-label="打开灵感挑花向导"') && !tiaohuaWxml.includes('场景快选'),
    '首页顶栏必须展示「灵感挑花」并具备准确无障碍标签');
  const legal = thinPage('pkg-wode/pages/legal');
  legal.onLoad({ doc: 'privacy' });
  assert.equal(legal.data.policyVersion, 'v1.0');
  assert.equal(legal.data.scrolled, false);
  legal.onPageScroll({ scrollTop: 9 });
  assert.equal(legal.data.scrolled, true);
  legal.onPageScroll({ scrollTop: 0 });
  assert.equal(legal.data.scrolled, false);
  const privacy = legal.data.sections.map(s => s.body).join(' ');
  for (const token of ['开屏动画已看状态', '最近搜索记录', '清除本地缓存', 'JPEG', 'PNG', '不读取微信好友列表或群信息']) {
    assert.ok(privacy.includes(token), token);
  }
  assert.ok(!privacy.includes('删除全部云端账号数据'));
  const legalTs = fs.readFileSync(nodePath.join(mpRoot, 'pkg-wode/pages/legal/index.ts'), 'utf8');
  assert.ok(legalTs.includes('灵感挑花与花束灵感参考')
    && !legalTs.includes('场景快选')
    && legalTs.includes('不构成兽医诊疗建议')
    && legalTs.includes('本机微信小程序存储')
    && !/\bAI\b|人工智能|智能顾问|大模型/.test(legalTs),
  '协议与隐私政策须含灵感挑花、养宠科普免责、本机存储说明且零 AI 措辞');

  // 3) 递归扫描 miniprogram/ 文本源码防回流
  const bannedVisibleAi = /\bAI\b|AI\s*帮挑|人工智能|花艺顾问|智能顾问|大模型/;
  const bannedDeadRef = /pkg-guanghua|\/pages\/guanghua\/|form-category|ai-advisor|林听晚|MOCK_DEFAULT_PROFILE|MOCK_INITIAL_SAVED_BOUQUETS/;
  const walkSource = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue;
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSource(full);
        continue;
      }
      if (!/\.(wxml|ts|json)$/.test(entry.name)) continue;
      const rel = nodePath.relative(mpRoot, full);
      const text = fs.readFileSync(full, 'utf8');
      assert.ok(!bannedDeadRef.test(text), '禁止残留死路由或虚构默认账号: ' + rel);
      if (entry.name.endsWith('.wxml')) {
        assert.ok(!bannedVisibleAi.test(text), 'WXML 严禁出现面向用户的 AI 话术: ' + rel);
      } else if (entry.name.endsWith('.ts') && !rel.startsWith('config/')) {
        // 剥离注释后检查面向用户 TS 源码（允许内部数据契约字段名 aiReason，禁止独立 AI 展示文案）
        const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.ok(!bannedVisibleAi.test(stripped), 'TS 面向用户文案严禁出现 AI 话术: ' + rel);
      }
    }
  };
  walkSource(mpRoot);

  // 4) 场景快选页面与组件零自由文本输入框
  const pickerWxml = fs.readFileSync(nodePath.join(mpRoot, 'pkg-tiaohua/pages/scene-picker/index.wxml'), 'utf8');
  const pickerCompWxml = fs.readFileSync(nodePath.join(mpRoot, 'pkg-tiaohua/components/overlay-scene-picker/index.wxml'), 'utf8');
  assert.ok(!/<input\b|<textarea\b/i.test(pickerWxml + pickerCompWxml), '场景快选严禁引入自由文本输入框');
}

// 里程碑 2（模块 3 顶部空气水彩雾双态柔化 + 模块 4 P1 五项真机瑕疵 + 模块 5 P2 五项提速与全站微交互）回归
async function milestone2Polish() {
  const read = rel => fs.readFileSync(nodePath.resolve(__dirname, '../miniprogram', rel), 'utf8');

  // === 模块 3：7 阶非线性空气水彩雾 + 双态交界柔化 ===
  const appWxss = read('app.wxss');
  const shellWxss = read('pages/tiaohua/index.wxss');
  const headerWxss = read('components/tab-tiaohua/catalog-header.wxss');
  const wodeWxss = read('components/tab-wode/index.wxss');
  for (const stop of ['0%', '28%', '48%', '66%', '80%', '91%', '100%']) {
    assert.ok(appWxss.includes(stop) && shellWxss.includes(stop), '7 阶缓出节点缺失: ' + stop);
  }
  assert.ok(appWxss.includes('-webkit-mask-image:') && appWxss.includes('opacity: 0.78')
    && appWxss.includes('opacity: 0.75') && appWxss.includes('saturate(0.84)'),
  '外层空气水彩雾需柔化色团饱和度与不透明度并兼容 iOS WebView 蒙版前缀');
  assert.ok(headerWxss.includes('calc(100% - 36px)') && !headerWxss.includes('visibility: hidden')
    && headerWxss.includes('.header-mist-veil.veil-step-0 { opacity: 0; }')
    && headerWxss.includes('.header-mist-veil.veil-step-6 { opacity: 1; }'),
  '目录吸顶遮罩需升级为 36px 多阶柔化、移除 visibility 秒灭并按 scrollStep 分段映射');
  assert.ok(wodeWxss.includes('calc(100% - 16px)') && wodeWxss.includes('bottom: -8px')
    && wodeWxss.includes('rgba(11, 5, 29, 0.08)') && !wodeWxss.includes('visibility: hidden')
    && wodeWxss.includes('.me-veil.veil-step-0 { opacity: 0; }')
    && wodeWxss.includes('.me-veil.veil-step-6 { opacity: 1; }'),
  '我的页吸顶遮罩收紧渐隐不切字、设置圆圈可见描边并移除 visibility 秒灭');
  for (const rel of ['components/tab-tiaohua/index.wxml', 'components/tab-huajian/index.wxml', 'components/tab-wode/index.wxml']) {
    assert.ok(read(rel).includes('veil-step-{{scrollStep}}'), rel + ' 须绑定 scrollStep 双态遮罩');
  }
  const scrollProbe = tabView('tiaohua');
  scrollProbe.resumeScroll();
  for (const [top, step] of [[0, 0], [4, 0], [8, 1], [16, 3], [28, 6], [80, 6], [0, 0]]) {
    scrollProbe.onScroll({ detail: { scrollTop: top } });
    assert.equal(scrollProbe.data.scrollStep, step, 'scrollTop=' + top + ' -> scrollStep=' + step);
  }

  // === 模块 4：P1 五项高感知真机瑕疵 ===
  // 1) 末排底距清零修复
  assert.ok(appWxss.includes('padding-bottom: calc(56px + max(16px, calc(env(safe-area-inset-bottom) - 6px)) + 28px);'),
    '三视图统一底部安全留白恒为 56 + bottom + 28px');
  const tiaohuaWxss = read('components/tab-tiaohua/index.wxss');
  assert.ok(!/\.catalog-wrap\s*\{[^}]*\bpadding\s*:/s.test(tiaohuaWxss)
    && tiaohuaWxss.includes('padding-top:') && tiaohuaWxss.includes('padding-left:') && tiaohuaWxss.includes('padding-right:'),
  '挑花货架拆分内边距绝不覆盖 dock-safe-pad 底部安全距');

  // 2) 换季游标绑定与失败原位重试（挑花 + 花鉴）
  const prevSeason = app.globalData.season;
  const origListBq = catalog.listRecommendedBouquetPage;
  const speciesSvc = load('services/species');
  const origListSp = speciesSvc.listSpeciesPage;
  try {
    const bqTab = tabView('tiaohua');
    await bqTab.activate();
    assert.equal(bqTab.data.bouquets.length, 12);
    // 模拟外部换季但未经过 activate 触发翻页：必须校验查询指纹并重建有效分页而非 40001 卡死
    bqTab.data._currentSeason = 'winter';
    await bqTab.onReachBottom();
    assert.equal(bqTab.data.bouquets.length, 12, '游标指纹失配时自动重建首页分页');
    assert.equal(bqTab.data.loadMoreFailed, false);
    // 模拟翻页网络失败 -> 展示原位重试 -> 重试成功
    catalog.listRecommendedBouquetPage = async () => { throw new Error('network down'); };
    await bqTab.onReachBottom();
    assert.equal(bqTab.data.loadMoreFailed, true, '翻页失败必须置 loadMoreFailed=true 供原位重试');
    assert.equal(bqTab.data.bouquets.length, 12, '翻页失败不丢已有花束');
    catalog.listRecommendedBouquetPage = origListBq;
    await bqTab.onRetryLoadMore();
    assert.equal(bqTab.data.loadMoreFailed, false);
    assert.equal(bqTab.data.bouquets.length, 24, '原位重试成功接续加载第二页');

    const spTab = tabView('huajian');
    await spTab.activate();
    assert.equal(spTab.data.tiles.length, 24);
    speciesSvc.listSpeciesPage = async () => { throw new Error('network down'); };
    await spTab.onReachBottom();
    assert.equal(spTab.data.loadMoreFailed, true, '花鉴翻页失败提供原位重试');
    assert.equal(spTab.data.tiles.length, 24);
    speciesSvc.listSpeciesPage = origListSp;
    await spTab.onRetryLoadMore();
    assert.equal(spTab.data.loadMoreFailed, false);
    assert.equal(spTab.data.tiles.length, 48, '花鉴原位重试成功接续加载');
  } finally {
    catalog.listRecommendedBouquetPage = origListBq;
    speciesSvc.listSpeciesPage = origListSp;
    app.globalData.season = prevSeason;
  }

  // 3) 「我的」收藏列表增量对账不跳顶（24 条翻两页后删除第 22 条再新增 1 条）
  const savedBackup = store.get(STORAGE_KEYS.SAVED_BOUQUETS);
  try {
    store.delete(STORAGE_KEYS.SAVED_BOUQUETS);
    account.resetCloudUserStateForTest();
    const allBq = await catalog.listBouquets();
    for (const b of allBq.slice(0, 24)) {
      await account.setBouquetSaved(b.id, true);
    }
    const wodeTab = tabView('wode');
    await wodeTab.activate();
    assert.equal(wodeTab.data.savedCards.length, 20);
    await wodeTab.onReachBottom();
    assert.equal(wodeTab.data.savedCards.length, 24);
    wodeTab.onScroll({ detail: { scrollTop: 1840 } });
    const removedId = wodeTab.data.savedCards[21].bouquetId;
    wodeTab.deactivate();
    await account.setBouquetSaved(removedId, false);
    await wodeTab.activate();
    assert.equal(wodeTab.data.savedCards.length, 23, '取消第 22 条收藏返回后增量原地移除，绝不截断为 20 条');
    assert.ok(!wodeTab.data.savedCards.some(c => c.bouquetId === removedId));
    assert.equal(wodeTab.data._top, 1840, '增量对账返回保持原滚动位置不跳顶');
    wodeTab.deactivate();
    await account.setBouquetSaved(removedId, true);
    await wodeTab.activate();
    assert.equal(wodeTab.data.savedCards.length, 24, '新增收藏头插保留已翻过列表');
    assert.equal(wodeTab.data.savedCards[0].bouquetId, removedId, '新增收藏头插至首位');
  } finally {
    if (savedBackup === undefined) store.delete(STORAGE_KEYS.SAVED_BOUQUETS);
    else store.set(STORAGE_KEYS.SAVED_BOUQUETS, savedBackup);
  }

  // 4) 卡片稳定 key、防白闪缓存命中零重播与骨架等高占位
  const { toCard } = load('components/bouquet-card/model');
  const sampleBq = (await catalog.listBouquets())[0];
  assert.equal(toCard(sampleBq, 'all').key, sampleBq.id, '卡片 key 必须为纯稳定 id');
  assert.equal(toCard(sampleBq, 'bouquet').key, sampleBq.id);
  assert.ok(read('components/tab-tiaohua/index.wxml').includes('wx:key="id"')
    && read('components/tab-tiaohua/index.wxml').includes('skel-badge')
    && read('pkg-tiaohua/components/overlay-bouquet-detail/index.wxml').includes('wx:key="id"')
    && read('components/tab-huajian/index.wxml').includes('sample-skel'),
  '卡片使用稳定 wx:key="id"，骨架补齐徽章与花鉴纯白标本等高占位');
  const cardDef = component('components/bouquet-card');
  const cardCtx = {
    data: structuredClone(cardDef.data),
    setData(patch) { Object.assign(this.data, patch); },
    triggerEvent() {},
    ...cardDef.methods,
  };
  const firstCard = toCard(sampleBq, '');
  cardCtx.data.item = firstCard;
  cardDef.properties.item.observer.call(cardCtx, firstCard);
  assert.equal(cardCtx.data.imgAnimate, true, '未命中缓存首图允许柔和淡入');
  assert.equal(cardCtx.data.imgLoaded, false);
  cardCtx.onImageLoad();
  assert.equal(cardCtx.data.imgLoaded, true);
  // 再次渲染同 URL（命中缓存）：零延迟零重播
  const cardCtx2 = {
    data: structuredClone(cardDef.data),
    setData(patch) { Object.assign(this.data, patch); },
    triggerEvent() {},
    ...cardDef.methods,
  };
  cardCtx2.data.item = firstCard;
  cardDef.properties.item.observer.call(cardCtx2, firstCard);
  assert.equal(cardCtx2.data.imgLoaded, true, '命中缓存图片直接就绪零延迟');
  assert.equal(cardCtx2.data.imgAnimate, false, '命中缓存图片零重播淡入');
  // 相同地址不复位 fallback
  cardCtx2.data.imgFallback = true;
  cardDef.properties.item.observer.call(cardCtx2, { ...firstCard });
  assert.equal(cardCtx2.data.imgFallback, true, '图片地址未变不复位回退状态');

  // 5) 灵动岛与小屏顶栏稳定
  const navMod = load('utils/nav');
  const prevWinInfo = wx.getWindowInfo;
  const prevMenuBtn = wx.getMenuButtonBoundingClientRect;
  try {
    navMod.invalidateNavMetricsCache();
    wx.getWindowInfo = () => ({ windowWidth: 393, statusBarHeight: 59, screenHeight: 852, safeArea: { bottom: 818 } });
    wx.getMenuButtonBoundingClientRect = () => ({ top: 0, height: 0, width: 0, right: 0 });
    const fallbackNav = navMod.getNavMetrics();
    assert.equal(fallbackNav.capsuleHeight, 32, '胶囊异常时安全兜底');
    // 随后系统返回合法灵动岛胶囊矩形，因上次未缓存必须立刻拿到真实尺寸
    wx.getMenuButtonBoundingClientRect = () => ({ top: 63, height: 32, width: 87, right: 383 });
    const realNav = navMod.getNavMetrics();
    assert.equal(realNav.navBarHeight, 40, '非法胶囊不入缓存，合法后立刻重测生效');
  } finally {
    if (prevWinInfo === undefined) delete wx.getWindowInfo;
    else wx.getWindowInfo = prevWinInfo;
    if (prevMenuBtn === undefined) delete wx.getMenuButtonBoundingClientRect;
    else wx.getMenuButtonBoundingClientRect = prevMenuBtn;
    navMod.invalidateNavMetricsCache();
  }
  const topNavWxml = read('components/top-nav/index.wxml');
  const topNavWxss = read('components/top-nav/index.wxss');
  assert.ok(!topNavWxml.includes('bordered ? 1 : 0')
    && topNavWxss.includes('border-bottom: 1px solid transparent;')
    && topNavWxss.includes('border-bottom-color: var(--border-soft);'),
  'top-nav 恒定 1px 透明底边切色消除 1px 抖动');

  // === 模块 5：P2 五项提速与全站微交互 ===
  // 1) 详情页分阶段快出 + 失败原位重试 + 宽屏 1:1 不硬裁
  const origSimilar = catalog.listSimilarBouquets;
  const origBySpecies = catalog.listBouquetsBySpecies;
  try {
    catalog.listSimilarBouquets = async () => { throw new Error('similar fail'); };
    const bqDetail = page('bouquet-detail');
    await bqDetail.onLoad({ id: 'marigold-sculpture' });
    assert.ok(bqDetail.data.bouquet && bqDetail.data.stems.length > 0, '相似推荐失败不阻塞花束主体与花材');
    assert.equal(bqDetail.data.similarFailed, true);
    catalog.listSimilarBouquets = origSimilar;
    await bqDetail.onRetrySimilar();
    assert.equal(bqDetail.data.similarFailed, false);
    assert.equal(bqDetail.data.similarBouquets.length, 4, '相似花束原位重试成功');
    assert.ok(read('pkg-tiaohua/components/overlay-bouquet-detail/index.wxss').includes('max-width: 440px'),
      '宽屏花束详情主图容器锁定 1:1 最大宽度防上下硬裁');

    catalog.listBouquetsBySpecies = async () => { throw new Error('related fail'); };
    const spDetail = page('species-detail');
    await spDetail.onLoad({ id: 'rose' });
    assert.equal(spDetail.data.species.id, 'rose', '关联花束失败不阻塞单花档案');
    assert.equal(spDetail.data.relatedFailed, true);
    catalog.listBouquetsBySpecies = origBySpecies;
    await spDetail.onRetryRelated();
    assert.equal(spDetail.data.relatedFailed, false);
    assert.ok(spDetail.data.related.length > 0, '单花关联花束原位重试成功');
  } finally {
    catalog.listSimilarBouquets = origSimilar;
    catalog.listBouquetsBySpecies = origBySpecies;
  }

  // 2) 花束卡普通预览秒开（不调用 listSavedBouquets）+ 收藏切换失败保留当前卡与重试
  const origListSaved = account.listSavedBouquets;
  const origGetRecipe = catalog.getRecipeCardByBouquetId;
  let listSavedCalls = 0;
  try {
    account.listSavedBouquets = async () => { listSavedCalls += 1; return origListSaved(); };
    const directCard = await openRecipe({ bouquetId: 'marigold-sculpture' });
    assert.equal(listSavedCalls, 0, '普通详情进花束卡绝不调用 listSavedBouquets 遍历全部收藏');
    assert.equal(directCard.data.recipe.bouquetId, 'marigold-sculpture');

    // 从收藏进入，模拟切换失败保留当前卡片并可原位重试
    await account.setBouquetSaved('tulip-moss-box', true);
    await account.setBouquetSaved('marigold-sculpture', true);
    const savedCard = await openRecipe({ source: 'saved', bouquetId: 'marigold-sculpture' });
    const currentId = savedCard.data.recipe.bouquetId;
    const otherId = savedCard.data.history.find(h => h.id !== currentId).id;
    catalog.getRecipeCardByBouquetId = async () => { throw new Error('switch fail'); };
    await savedCard.onSwitch(tap({ id: otherId }));
    assert.equal(savedCard.data.recipe.bouquetId, currentId, '切换失败必须保留当前花束卡');
    assert.equal(savedCard.data.switchFailedId, otherId);
    catalog.getRecipeCardByBouquetId = origGetRecipe;
    await savedCard.onRetrySwitch();
    assert.equal(savedCard.data.recipe.bouquetId, otherId, '切换失败原位重试成功');
    assert.equal(savedCard.data.switchFailedId, '');
  } finally {
    account.listSavedBouquets = origListSaved;
    catalog.getRecipeCardByBouquetId = origGetRecipe;
  }

  // 3) 搜索来源排序、已展示/总计口径、空态推荐容错与场景快选「精选展示」文案
  const searchHua = searchComponent({ scope: 'huajian' }).attach();
  assert.equal(searchHua.data.speciesFirst, true, '从花鉴进搜索优先展示单花');
  const searchTiao = searchComponent({ scope: 'tiaohua' }).attach();
  assert.equal(searchTiao.data.speciesFirst, false, '从挑花进搜索优先展示花束');
  const origListBq2 = catalog.listBouquetPage;
  try {
    catalog.listBouquetPage = async (...args) => {
      if (!args[0]?.keyword && args[2] === 3) throw new Error('suggestions fail');
      return origListBq2(...args);
    };
    await searchTiao.runSearch('月球测试空态容错');
    assert.equal(searchTiao.data.failed, false, '空态推荐失败不得覆盖已成功的搜索');
    assert.equal(searchTiao.data.empty, true);
    assert.deepEqual(searchTiao.data.suggestions, []);
  } finally {
    catalog.listBouquetPage = origListBq2;
  }
  assert.ok(read('pkg-tiaohua/components/overlay-search/index.wxml').includes('已展示')
    && read('pkg-tiaohua/components/overlay-scene-picker/index.wxml').includes('已看完这批')
    && read('pkg-tiaohua/components/overlay-scene-picker/index.wxml').includes('{{totalMatched}} 束'),
  '搜索已展示/总计口径与灵感挑花计数及尾注文案到位');

  // 4) 全站图片单次回退与终态重试占位 + 徽章防溢
  await searchTiao.runSearch('玫瑰');
  const firstSearchBq = searchTiao.data.bouquetResults[0];
  searchTiao.onBouquetImageError(tap({ id: firstSearchBq.id, list: 'bouquetResults' }));
  // Mock 下 coverUrl === fallbackCoverUrl 时直接进入终态错误占位并支持重试
  assert.equal(searchTiao.data.bouquetResults[0].imageError, true);
  searchTiao.onRetryBouquetImage(tap({ id: firstSearchBq.id, list: 'bouquetResults' }));
  assert.equal(searchTiao.data.bouquetResults[0].imageError, false);
  assert.equal(searchTiao.data.bouquetResults[0].retryTick, 1);
  assert.ok(appWxss.includes('max-width: 100%') && appWxss.includes('text-overflow: ellipsis'),
    '货架徽章具备窄屏防溢省略保护');

  // 5) 全站克制微交互与轻触感反馈
  const prevVibrate = wx.vibrateShort;
  const vibCalls = [];
  wx.vibrateShort = opts => vibCalls.push(opts);
  try {
    const dockDef = component('components/floating-dock');
    const dockCtx = {
      data: { selected: 1, covered: false, concealed: false },
      triggerEvent() {},
    };
    dockDef.methods.onTabTap.call(dockCtx, { index: 0 });
    dockDef.methods.onTabTap.call(dockCtx, { index: 1 });
    assert.equal(vibCalls.length, 2, '底栏切换与回顶触发轻触感反馈');
    assert.deepEqual(vibCalls[0], { type: 'light' });

    const bqDetail = page('bouquet-detail');
    await bqDetail.onLoad({ id: 'marigold-sculpture' });
    const vibBefore = vibCalls.length;
    await bqDetail.onToggleSave();
    assert.equal(vibCalls.length, vibBefore + 1, '收藏点击触发轻触感反馈');
    assert.equal(bqDetail.data.favPop, true, '收藏点击触发星标弹性缩放动效');
    bqDetail.onUnload();
  } finally {
    if (prevVibrate === undefined) delete wx.vibrateShort;
    else wx.vibrateShort = prevVibrate;
  }
  assert.ok(read('components/bouquet-card/index.wxss').includes('scale(0.985)')
    && read('components/tab-huajian/index.wxss').includes('scale(0.985)')
    && read('components/tab-wode/index.wxss').includes('scale(0.985)')
    && read('pkg-tiaohua/components/overlay-bouquet-detail/index.wxss').includes('favStarPop'),
  '全站按压反馈与收藏星标动效样式完备');
}

async function overlayTransitionsStage2() {
  const stackApi = load('utils/overlay-stack');
  const tabs = load('utils/tab-shell');
  const prevGetPages = global.getCurrentPages;
  const prevNavigateTo = wx.navigateTo;
  const prevRedirectTo = wx.redirectTo;
  const prevNavigateBack = wx.navigateBack;
  const prevVibrate = wx.vibrateShort;
  const prevCreateSelectorQuery = wx.createSelectorQuery;

  const navCalls = [];
  const redirectCalls = [];
  const vibCalls = [];
  let localBackCount = 0;

  try {
    stackApi.resetOverlayStackForTest();
    wx.navigateTo = ({ url }) => { navCalls.push(url); route = url; };
    wx.redirectTo = ({ url }) => { redirectCalls.push(url); redirectRoute = url; route = url; };
    wx.navigateBack = () => { localBackCount += 1; };
    wx.vibrateShort = opts => vibCalls.push(opts);

    // 1) 全部 6 类高频主体验浮层全开 + 100% 边到边全屏画册微浮柔展与原位搜索动效映射
    assert.deepEqual(stackApi.DEFAULT_OVERLAY_MOTION, {
      search: 'in-place',
      'scene-picker': 'fullscreen-airy',
      collection: 'fullscreen-airy',
      'bouquet-detail': 'fullscreen-airy',
      'species-detail': 'fullscreen-airy',
      'recipe-card': 'fullscreen-airy',
    });
    assert.deepEqual(stackApi.OVERLAY_ENTER_DURATION_MS, { 'in-place': 240, 'fullscreen-airy': 320 });
    assert.deepEqual(stackApi.OVERLAY_LEAVE_DURATION_MS, { 'in-place': 180, 'fullscreen-airy': 240 });
    assert.equal(stackApi.OVERLAY_LEAVE_BUFFER_MS, 60);
    assert.equal(stackApi.OVERLAY_DRAG_LEAVE_MS, 240);
    assert.deepEqual(stackApi.OVERLAY_ENABLED_KINDS, {
      search: true,
      'scene-picker': true,
      collection: true,
      'bouquet-detail': true,
      'species-detail': true,
      'recipe-card': true,
    });

    // 2) 全链路 6 层深跳 + seed 首帧透传 + 底层主页安静禁交互（不缩窄不变黑边）+ 多层 .is-under 轻暗纱
    const host = shellPage();
    host.onSplashFinish();
    global.getCurrentPages = () => [host];

    const homeTab = tabView('tiaohua');
    const wallTab = tabView('huajian');
    const wodeTab = host.view(2) || (host.applyIntent({ tab: 2 }), host.view(2));
    host.applyIntent({ tab: 1 });

    homeTab.onOpenSearch();
    const s1 = stackApi.getOverlayStack().at(-1);
    assert.equal(s1.kind, 'search');
    assert.equal(s1.motionType, 'in-place');
    assert.equal(host.data.overlayActive, true);
    assert.equal('overlayCardActive' in host.data, false, '全屏安静模式不再维护旧卡片退让状态');
    stackApi.updateOverlayScrollTop(s1.key, 110);

    // 搜索浮层模式延迟 220ms 聚焦（第 0ms 不抢跑拉起键盘）
    const searchComp = searchComponent({ overlayMode: true, overlayKey: s1.key, scope: 'tiaohua' }).attach();
    assert.equal(searchComp.data.focus, false, '搜索浮层第 0ms 不抢跑弹键盘');
    await searchComp.runSearch('万寿菊');
    const firstSearchBq = searchComp.data.bouquetResults[0] || { id: 'marigold-sculpture', name: '测试花束', coverUrl: '/assets/mock/test.jpg' };
    searchComp.onOpenBouquet(tap({ id: firstSearchBq.id }));
    const s2 = stackApi.getOverlayStack().at(-1);
    assert.equal(s2.kind, 'bouquet-detail');
    assert.equal(s2.motionType, 'fullscreen-airy');
    assert.equal(host.data.overlayActive, true);
    assert.ok(s2.seed && s2.seed.coverUrl && s2.seed.name, '搜索进花束详情透传 seed 封面与标题');
    stackApi.updateOverlayScrollTop(s2.key, 260);
    searchComp.detach();

    // 花束详情首帧即时消费 seed（零「正在加载花束…」白板）
    const bqComp = mountComponent('pkg-tiaohua/components/overlay-bouquet-detail', {
      overlayMode: true,
      overlayKey: s2.key,
      bouquetId: s2.params.id,
      seed: s2.seed,
    }).attach();
    assert.equal(bqComp.data.seedCoverUrl, s2.seed.coverUrl, '花束详情首帧即消费 seedCoverUrl');
    assert.equal(bqComp.data.seedName, s2.seed.name, '花束详情首帧即消费 seedName');
    assert.ok(bqComp.events.some(([ev]) => ev === 'ready'), '浮层组件挂载即上报 ready 卸下主包垫底壳');
    await bqComp.loadBouquet('marigold-sculpture');
    bqComp.onOpenStemSpecies(tap({ id: bqComp.data.stems[0].id }));
    const s3 = stackApi.getOverlayStack().at(-1);
    assert.equal(s3.kind, 'species-detail');
    assert.equal(s3.motionType, 'fullscreen-airy');
    assert.ok(s3.seed && s3.seed.coverUrl && s3.seed.name, '花束详情点所用花材透传 seed');
    stackApi.updateOverlayScrollTop(s3.key, 420);

    const spComp = mountComponent('pkg-tiaohua/components/overlay-species-detail', {
      overlayMode: true,
      overlayKey: s3.key,
      speciesId: 'rose',
      seed: s3.seed,
    }).attach();
    assert.equal(spComp.data.seedCoverUrl, s3.seed.coverUrl, '单花百科首帧即消费 seed 标本图');
    assert.equal(spComp.data.seedName, s3.seed.name, '单花百科首帧即消费 seed 花名');
    await spComp.loadSpecies({ id: 'rose' });
    spComp.onOpenBouquet(tap({ id: 'tulip-moss-box' }));
    const s4 = stackApi.getOverlayStack().at(-1);
    assert.equal(s4.kind, 'bouquet-detail');
    stackApi.updateOverlayScrollTop(s4.key, 190);

    const bqComp2 = mountComponent('pkg-tiaohua/components/overlay-bouquet-detail', { overlayMode: true, overlayKey: s4.key, bouquetId: 'tulip-moss-box' });
    await bqComp2.loadBouquet('tulip-moss-box');
    bqComp2.onOpenSimilarBouquet({ detail: { id: 'ice-blue-rose-bouquet', seed: { coverUrl: '/c.jpg', name: '冰蓝玫瑰' } } });
    const s5 = stackApi.getOverlayStack().at(-1);
    assert.equal(s5.kind, 'bouquet-detail');
    assert.equal(s5.seed.name, '冰蓝玫瑰');
    stackApi.updateOverlayScrollTop(s5.key, 88);

    bqComp2.onOpenRecipeCard();
    const s6 = stackApi.getOverlayStack().at(-1);
    assert.equal(s6.kind, 'recipe-card');
    assert.equal(s6.motionType, 'fullscreen-airy');
    assert.ok(s6.seed && s6.seed.coverUrl && s6.seed.name, '花束详情进花束卡透传 seed');
    assert.equal(s6.seed.subtitle, bqComp2.data.displaySizeSpec, '详情进花束卡首帧 seed 规格与详情 100% 一致（零跳字）');
    const syncedRecipe = mountComponent('pkg-tiaohua/components/overlay-recipe-card', {
      overlayMode: true,
      overlayKey: 'recipe-sync-spec',
      bouquetId: 'tulip-moss-box',
      seed: s6.seed,
    }).attach();
    assert.equal(syncedRecipe.data.seedSizeSpec, bqComp2.data.displaySizeSpec, '花束卡第 0 帧 seedSizeSpec 与详情一致');
    assert.equal(syncedRecipe.data.seedCompactSizeSpec, '礼盒花盒 · 约 30×30cm', '花束卡第 0 帧长尺寸精简保留 cm 单位');
    await syncedRecipe.initRecipe({ bouquetId: 'tulip-moss-box' });
    assert.equal(syncedRecipe.data.displaySizeSpec, bqComp2.data.displaySizeSpec, '花束卡完整态 displaySizeSpec 与首帧 seed 零跳字一致');
    assert.equal(syncedRecipe.data.compactSizeSpec, '礼盒花盒 · 约 30×30cm', '花束卡顶栏长尺寸精简省略冗余器型词并完整保留 cm');
    const tulipCard = await catalog.getRecipeCardByBouquetId('tulip-moss-box');
    const tulipCanvas = fakeCanvas();
    await renderRecipeCardToTempFile(tulipCanvas.canvas, tulipCard);
    assert.ok(tulipCanvas.lines.includes('礼盒花盒 · 约 30×30cm'), '离屏 1:1 导出长图长尺寸同步精简并完整保留 cm');
    const marigoldDetail = page('bouquet-detail');
    await marigoldDetail.onLoad({ id: 'marigold-sculpture' });
    assert.equal(marigoldDetail.data.displaySizeSpec, '瓶插 · 约 30×44cm', '旧 sizeSpec 前缀「桌面花艺」自动去重为「瓶插」');
    const marigoldCard = await catalog.getRecipeCardByBouquetId('marigold-sculpture');
    assert.equal(marigoldCard.sizeSpec, '瓶插 · 约 30×44cm', '花束卡服务口径与详情一致');
    const syncCanvas = fakeCanvas();
    await renderRecipeCardToTempFile(syncCanvas.canvas, marigoldCard);
    assert.ok(syncCanvas.lines.includes('瓶插 · 约 30×44cm'), '离屏 1:1 导出长图规格文字与详情/花束卡四处 100% 一致');
    assert.deepEqual(
      syncCanvas.lines.filter(l => l.includes('30×44cm')),
      ['瓶插 · 约 30×44cm'],
      '离屏导出长图规格行绝不出现重复旧前缀',
    );
    syncedRecipe.detach();

    assert.equal(stackApi.getOverlayStack().length, 6, '6 层深跳正常压栈');
    assert.deepEqual(stackApi.getOverlayStackSnapshot().visibleWindow.map(x => x.key), [s5.key, s6.key], 'DOM 仅挂载栈顶 2 层窗口');

    // 第 7 层继续压入 bouquet-detail -> 智能淘汰最旧同类型 s2，栈深恒 <= 6
    const s7 = stackApi.openOverlay('bouquet-detail', { id: 'red-rose-wing-bucket' });
    assert.equal(stackApi.getOverlayStack().length, 6, '超限智能淘汰保持栈深 <= 6');
    assert.ok(!stackApi.getOverlayStack().some(x => x.key === s2.key), '优先淘汰最旧同类型 bouquet-detail');
    assert.equal(stackApi.getOverlayStack().at(-1).key, s7.key);

    // 防连点防重：260ms 内连续打开同一浮层复用栈顶不重复压栈
    const s7Dup = stackApi.openOverlay('bouquet-detail', { id: 'red-rose-wing-bucket' });
    assert.equal(s7Dup.key, s7.key, '260ms 内连点同一浮层防重');
    assert.equal(stackApi.getOverlayStack().length, 6);

    // 逐层出栈验证下层滚动位快照精确恢复
    stackApi.popOverlay(); // pop s7
    stackApi.popOverlay(); // pop s6
    stackApi.popOverlay(); // pop s5
    stackApi.popOverlay(); // pop s4
    const backSnap = stackApi.getOverlayStackSnapshot();
    assert.deepEqual(backSnap.visibleWindow.map(x => x.key), [s1.key, s3.key]);
    assert.equal(backSnap.visibleWindow[0].scrollTop, 110, '搜索层滚动位恢复');
    assert.equal(backSnap.visibleWindow[1].scrollTop, 420, '单花详情层滚动位恢复');
    stackApi.closeAllOverlays();

    // 3) 组件态 overlay-recipe-card 离屏 Canvas 2D 查询显式绑定 .in(this) + seed 首帧渲染 + 去登录返回保留浮层栈
    const recipeOverlay = mountComponent('pkg-tiaohua/components/overlay-recipe-card', {
      overlayMode: true,
      overlayKey: 'recipe-in-this',
      bouquetId: 'marigold-sculpture',
      seed: { coverUrl: '/assets/mock/seed.jpg', name: '种子花束名', subtitle: '直径约 30cm' },
    }).attach();
    assert.equal(recipeOverlay.data.seedCoverUrl, '/assets/mock/seed.jpg', '花束卡首帧即渲染 seed 封面');
    assert.equal(recipeOverlay.data.seedName, '种子花束名', '花束卡首帧即渲染 seed 标题');
    await recipeOverlay.initRecipe({ bouquetId: 'marigold-sculpture' });
    const { canvas } = fakeCanvas();
    let capturedScope = null;
    let capturedSelector = '';
    wx.createSelectorQuery = () => ({
      in(scope) { capturedScope = scope; return this; },
      select(sel) { capturedSelector = sel; return this; },
      fields(_opts, cb) { cb({ node: canvas }); return this; },
      exec() { return this; },
    });
    const beforeAlbum = albumWrites.length;
    await recipeOverlay.onSave();
    assert.equal(capturedScope, recipeOverlay, '组件态离屏画布查询必须显式绑定 .in(this)');
    assert.equal(capturedSelector, '#recipeExportCanvas');
    assert.equal(albumWrites.length, beforeAlbum + 1, '组件态花束卡长图导出保存成功');

    // 去登录走原生页，返回宿主页保留当前浮层栈并广播刷新
    const rEntry = stackApi.openFloraRoute('recipe-card', { source: 'saved', bouquetId: 'marigold-sculpture' });
    assert.equal(rEntry.mode, 'overlay');
    recipeOverlay.onLogin();
    assert.equal(navCalls.at(-1), '/pkg-wode/pages/login/index', '花束卡去登录保持原生路由');
    const tickBefore = host.data.overlayRefreshTick;
    host.onShow();
    assert.equal(stackApi.getOverlayStack().length, 1, '登录返回宿主页保留原花束卡浮层');
    assert.equal(host.data.overlayRefreshTick, tickBefore + 1);
    stackApi.closeAllOverlays();

    // 4) 我的页点收藏开浮层（透传 seed 进花束详情） + 关闭浮层后 tab-wode 增量对账且稳停原滚动位不跳顶
    await account.setBouquetSaved('tulip-moss-box', true);
    await account.setBouquetSaved('marigold-sculpture', true);
    host.applyIntent({ tab: 2 });
    await tick();
    await tick();
    const wodeView = host.view(2);
    wodeView.onScroll({ detail: { scrollTop: 145 } });
    wodeView.onOpenBouquet({ detail: { id: 'marigold-sculpture' } });
    assert.equal(stackApi.getOverlayStack().at(-1).kind, 'bouquet-detail');
    assert.equal(stackApi.getOverlayStack().at(-1).params.id, 'marigold-sculpture');
    assert.ok(stackApi.getOverlayStack().at(-1).seed?.coverUrl, '我的页收藏卡进花束详情透传 seed');
    await account.setBouquetSaved('marigold-sculpture', false);
    stackApi.popOverlay();
    await tick();
    await tick();
    assert.equal(host.data.overlayActive, false);
    assert.ok(!wodeView.data.savedCards.some(c => c.bouquetId === 'marigold-sculpture'), '关闭浮层回「我的」实时同步收藏变更');
    assert.equal(wodeView.data._top, 145, '关闭浮层回「我的」稳停原滚动位不跳顶');

    // 5) 多层叠压状态 + animationend 防冒泡 + 退场 +60ms 安全余量 + WXS「静止全屏 ↔ 下拉瞬时圆角」双态手势契约
    const hostComp = mountComponent('components/overlay-host').attach();
    const card1 = stackApi.openOverlay('bouquet-detail', { id: 'tulip-moss-box' });
    const card2 = stackApi.openOverlay('species-detail', { id: 'rose' });
    assert.equal(hostComp.data.topMotion, 'fullscreen-airy');
    assert.equal(hostComp.data.visibleWindow.length, 2);
    assert.equal(hostComp.data.visibleWindow[0].isUnder, true, '多层叠压下层浮层挂 is-under 轻暗纱');
    assert.equal(hostComp.data.visibleWindow[1].isTop, true, '栈顶浮层挂 is-top');

    // onOverlayReady 必须推迟至当前更新周期外批量落盘，杜绝 [Component] recursive update detected
    hostComp.onOverlayReady({ detail: { key: card2.key } });
    assert.equal(Boolean(hostComp.data.readyMap[card2.key]), false, 'onOverlayReady 同步阶段不嵌套 setData');
    await tick();
    assert.equal(hostComp.data.readyMap[card2.key], true, 'onOverlayReady 下一微任务/nextTick 准确标记就绪');

    // 子组件动画冒泡绝不误杀入场
    hostComp.onLayerAnimationEnd({
      currentTarget: { id: 'overlay-layer-' + card2.key, dataset: { key: card2.key } },
      target: { id: 'child-spinner' },
      detail: { animationName: 'floraPulse' },
    });
    assert.equal(stackApi.getOverlayStack().find(x => x.key === card2.key).phase, 'entering', '子组件动画冒泡绝不误杀入场');
    hostComp.onLayerAnimationEnd({
      currentTarget: { id: 'overlay-layer-' + card2.key, dataset: { key: card2.key } },
      target: { id: 'overlay-layer-' + card2.key },
      detail: { animationName: 'overlayAiryEnter' },
    });
    assert.equal(stackApi.getOverlayStack().find(x => x.key === card2.key).phase, 'open', '宿主自身入场动画结束正常结算');

    // WXS overlay-drag.wxs「静止全屏 ↔ 下拉瞬时圆角」与松手不回弹直出退场验证
    const dragWxs = load('components/overlay-host/overlay-drag.wxs');
    const makeMockNode = () => ({
      classes: new Set(),
      style: {},
      styleHistory: [],
      addClass(c) { this.classes.add(c); },
      removeClass(c) { this.classes.delete(c); },
      setStyle(s) { this.style = { ...this.style, ...s }; this.styleHistory.push({ ...s }); },
    });
    const wxsState = {};
    const topNode = makeMockNode();
    const scrimNode = makeMockNode();
    const underNode = makeMockNode();
    const underVeilNode = makeMockNode();
    const wxsMethods = [];
    const wxsOwner = {
      getState: () => wxsState,
      selectComponent(sel) {
        if (sel === '.overlay-scrim') return scrimNode;
        if (sel === '.overlay-layer.is-under') return underNode;
        if (sel === '.overlay-layer.is-under .overlay-under-veil') return underVeilNode;
        if (sel === '.overlay-layer.is-top') return topNode;
        return null;
      },
      callMethod(name, payload) { wxsMethods.push([name, payload]); },
    };

    // 5a) scrollTop > 2（atTop=0）或搜索页（in-place）时下拉绝不误触
    const dsScrolled = { key: card2.key, motion: 'fullscreen-airy', isTop: 1, leaving: 0, atTop: 0 };
    dragWxs.start({ instance: topNode, currentTarget: { dataset: dsScrolled }, touches: [{ identifier: 1, clientX: 180, clientY: 160 }] }, wxsOwner);
    dragWxs.move({ touches: [{ identifier: 1, clientX: 180, clientY: 320 }] }, wxsOwner);
    assert.equal(topNode.styleHistory.length, 0, '内容未回顶时 WXS 绝不劫持下拉');

    const dsSearch = { key: 'search-99', motion: 'in-place', isTop: 1, leaving: 0, atTop: 1 };
    dragWxs.start({ instance: topNode, currentTarget: { dataset: dsSearch }, touches: [{ identifier: 1, clientX: 180, clientY: 160 }] }, wxsOwner);
    dragWxs.move({ touches: [{ identifier: 1, clientX: 180, clientY: 320 }] }, wxsOwner);
    assert.equal(topNode.styleHistory.length, 0, '搜索页不启用下拉关闭手势防止误触');

    // 5b) 回顶（atTop=1）小幅下拉未达阈值松手 -> 动态浮现圆角与轻微缩，松手显式归零 translate3d(0px, 0, 0) + border-radius: 0px
    const dsTop = { key: card2.key, motion: 'fullscreen-airy', isTop: 1, leaving: 0, atTop: 1 };
    const nowOrig = Date.now;
    let fakeTime = 30000;
    Date.now = () => fakeTime;
    try {
      dragWxs.start({ instance: topNode, currentTarget: { dataset: dsTop }, touches: [{ identifier: 1, clientX: 180, clientY: 160 }] }, wxsOwner);
      fakeTime += 260;
      dragWxs.move({ touches: [{ identifier: 1, clientX: 181, clientY: 220 }] }, wxsOwner);
      assert.ok(topNode.style.transform.startsWith('translate3d(0px, ') && topNode.style.transform.includes('scale('),
        'WXS 下拉实时驱动位移与轻柔微缩');
      assert.ok(parseFloat(topNode.style['border-radius']) > 0 && parseFloat(topNode.style['border-radius']) <= 24,
        'WXS 下拉实时渐进浮现 0 -> 24px 瞬时圆角');
      assert.ok(Number(scrimNode.style.opacity) < 1, 'WXS 轻柔柔幕透明度随下拉减弱');
      assert.equal(underNode.styleHistory.length, 0, '多级深跳下层全屏页保持安静不动，绝不缩窄');
      assert.ok(Number(underVeilNode.style.opacity) < 1, 'WXS 下层轻暗纱同步减淡');
      dragWxs.finish({ changedTouches: [{ identifier: 1 }] }, wxsOwner);
      assert.equal(topNode.style.transform, 'translate3d(0px, 0, 0)', '取消下拉必须显式归零 translate3d(0px, 0, 0)');
      assert.equal(topNode.style['border-radius'], '0px', '取消下拉必须显式归零 border-radius: 0px 严丝合缝贴回全屏');
      assert.ok(!wxsMethods.some(([m]) => m === 'onWxsDragDismiss'));

      // 5c) 越过 96px 关闭阈值松手 -> 绝不先重置 y=0，直接从当前位置顺势滑出至 100%，并通知逻辑层收尾
      topNode.styleHistory.length = 0;
      dragWxs.start({ instance: topNode, currentTarget: { dataset: dsTop }, touches: [{ identifier: 2, clientX: 180, clientY: 140 }] }, wxsOwner);
      fakeTime += 220;
      dragWxs.move({ touches: [{ identifier: 2, clientX: 182, clientY: 280 }] }, wxsOwner);
      dragWxs.finish({ changedTouches: [{ identifier: 2 }] }, wxsOwner);
      assert.ok(!topNode.styleHistory.some(s => s.transform === 'translate3d(0px, 0, 0)'), '松手关闭绝不回弹到 y=0');
      assert.equal(topNode.style.transform, 'translate3d(0px, 100%, 0) scale(0.96)', '松手关闭直接顺势滑出至 100%');
      assert.equal(topNode.style['border-radius'], '24px', '松手滑出保持 24px 圆角态');
      assert.ok(topNode.style.transition.includes('240ms cubic-bezier(0.32, 0.72, 0, 1)'));
      assert.equal(underNode.styleHistory.length, 0, '下层全屏页全程安静不动');
      assert.deepEqual(wxsMethods.at(-1), ['onWxsDragDismiss', { key: card2.key }]);

      const vibBefore = vibCalls.length;
      hostComp.onWxsDragDismiss({ key: card2.key });
      assert.equal(vibCalls.length, vibBefore + 1, '拖拽关闭触发轻触感反馈');
      const leaving2 = stackApi.getOverlayStack().find(x => x.key === card2.key);
      assert.equal(leaving2.phase, 'leaving');
      assert.equal(leaving2.leavingMode, 'drag', '拖拽退场标记 leavingMode=drag 避免重复播 CSS 退场');
      stackApi.finishPopOverlay(card2.key);
      dragWxs.sync(hostComp.data.dragSyncTick, 0, wxsOwner);
      assert.equal(wxsState.dismissing, false);
      stackApi.finishPopOverlay(card1.key);
    } finally {
      Date.now = nowOrig;
    }

    // 5d) 退场定时器 +60ms 安全余量验证
    const origSetTimeout = global.setTimeout;
    const leaveDelays = [];
    global.setTimeout = (fn, ms) => { leaveDelays.push(ms); return origSetTimeout(fn, ms); };
    try {
      const card3 = stackApi.openOverlay('scene-picker');
      hostComp.dismissOverlay(card3.key, 'default');
      assert.equal(leaveDelays.at(-1), stackApi.OVERLAY_LEAVE_DURATION_MS['fullscreen-airy'] + stackApi.OVERLAY_LEAVE_BUFFER_MS,
        '退场清理定时器必须包含 +60ms 安全余量');
      stackApi.finishPopOverlay(card3.key);
    } finally {
      global.setTimeout = origSetTimeout;
    }

    // 6) 独立薄页面壳冷启兼容 + 10 层页面栈保护 + 懒加载熔断回退 + top-nav 浮层模式
    const thinBq = thinPage('pkg-tiaohua/pages/bouquet-detail');
    thinBq.onLoad({ id: 'tulip-moss-box' });
    assert.deepEqual(thinBq.data, { ready: true, bouquetId: 'tulip-moss-box' });
    assert.deepEqual(thinBq.onShareAppMessage(), {
      title: '芙洛拉 · 花束详情',
      path: '/pkg-tiaohua/pages/bouquet-detail/index?id=tulip-moss-box',
    });
    thinBq.selectComponent = () => ({ data: { bouquet: { id: 'tulip-moss-box', name: '苔藓郁金香礼盒' }, coverUrl: '/assets/mock/cover.jpg' } });
    assert.deepEqual(thinBq.onShareAppMessage(), {
      title: '芙洛拉 · 苔藓郁金香礼盒',
      path: '/pkg-tiaohua/pages/bouquet-detail/index?id=tulip-moss-box',
      imageUrl: '/assets/mock/cover.jpg',
    });
    const thinSp = thinPage('pkg-tiaohua/pages/species-detail');
    thinSp.onLoad({ mode: 'stem', bouquetId: 'tulip-moss-box', stemId: 'st-1', speciesId: 'tulip' });
    assert.deepEqual(thinSp.data, { ready: true, speciesId: 'tulip', mode: 'stem', bouquetId: 'tulip-moss-box', stemId: 'st-1' });
    assert.deepEqual(thinSp.onShareAppMessage(), {
      title: '芙洛拉 · 单花图鉴',
      path: '/pkg-tiaohua/pages/species-detail/index?mode=stem&bouquetId=tulip-moss-box&stemId=st-1&speciesId=tulip',
    });
    const thinRc = thinPage('pkg-tiaohua/pages/recipe-card');
    thinRc.onLoad({ source: 'saved', bouquetId: 'tulip-moss-box' });
    assert.deepEqual(thinRc.data, { ready: true, bouquetId: 'tulip-moss-box', source: 'saved' });
    assert.deepEqual(thinRc.onShareAppMessage(), {
      title: '芙洛拉 · 花束卡',
      path: '/pkg-tiaohua/pages/recipe-card/index?bouquetId=tulip-moss-box',
    });
    for (const shell of [thinBq, thinRc]) {
      shell.onLoad({ bouquetId: 'first' });
      assert.equal(shell.data.bouquetId, 'first');
      shell.onLoad({ id: 'second', bouquetId: 'first' });
      assert.equal(shell.data.bouquetId, 'second');
    }
    const thinSearch = thinPage('pkg-tiaohua/pages/search');
    thinSearch.onLoad({ scope: 'huajian', keyword: '玫瑰' });
    assert.deepEqual(thinSearch.data, { ready: true, scope: 'huajian', initialKeyword: '玫瑰' });
    assert.deepEqual(thinSearch.onShareAppMessage(), {
      title: '芙洛拉 · 搜索「玫瑰」',
      path: '/pkg-tiaohua/pages/search/index?scope=huajian&keyword=%E7%8E%AB%E7%91%B0',
    });
    const thinPicker = thinPage('pkg-tiaohua/pages/scene-picker');
    thinPicker.onLoad();
    assert.equal(thinPicker.data.seasonClass, '');
    assert.deepEqual(thinPicker.onShareAppMessage(), {
      title: '芙洛拉 · 灵感挑花',
      path: '/pkg-tiaohua/pages/scene-picker/index',
    });
    const thinCol = thinPage('pkg-tiaohua/pages/collection');
    thinCol.onLoad({ channel: 'pet' });
    assert.equal(thinCol.data.ready, true);
    assert.equal(thinCol.data.channel, 'pet');
    assert.deepEqual(thinCol.onShareAppMessage(), {
      title: '芙洛拉 · 养宠友好',
      path: '/pkg-tiaohua/pages/collection/index?channel=pet',
    });

    // top-nav 在冷启单页态自动切换回首页图标，页面栈 > 1 或浮层态保持返回箭头
    const navRoot = mountComponent('components/top-nav', { overlayMode: false, showBack: true });
    global.getCurrentPages = () => [{ route: 'pkg-tiaohua/pages/scene-picker/index' }];
    navRoot.syncRootState();
    assert.equal(navRoot.data.isRootPage, true);
    global.getCurrentPages = () => [{}, {}];
    navRoot.syncRootState();
    assert.equal(navRoot.data.isRootPage, false);

    global.getCurrentPages = () => [{ route: 'pkg-tiaohua/pages/bouquet-detail/index' }];
    assert.equal(stackApi.openFloraRoute('species-detail', { id: 'rose' }).mode, 'navigate', '冷启独立页时自动走原生跳转');
    global.getCurrentPages = () => Array.from({ length: 8 }, () => ({ route: 'pkg-tiaohua/pages/bouquet-detail/index' }));
    assert.equal(stackApi.openFloraRoute('species-detail', { id: 'rose' }).mode, 'redirect', '独立页栈深 >= 8 强制降级 redirectTo');
    assert.equal(redirectCalls.at(-1), '/pkg-tiaohua/pages/species-detail/index?id=rose');

    // top-nav overlayMode 返回触发事件而非 wx.navigateBack
    const navOverlay = mountComponent('components/top-nav', { overlayMode: true, showBack: true });
    navOverlay.onBackTap();
    assert.equal(localBackCount, 0);
    assert.deepEqual(navOverlay.events, [['back', undefined]]);
    const navNative = mountComponent('components/top-nav', { overlayMode: false, showBack: true });
    global.getCurrentPages = () => [{}, {}];
    navNative.onBackTap();
    assert.equal(localBackCount, 1);

    // 触发 wx.onLazyLoadError 熔断后自动回退 wx.navigateTo
    global.getCurrentPages = () => [host];
    wallTab.onOpenSpecies(tap({ id: 'rose' }));
    assert.equal(stackApi.getOverlayStack().at(-1).kind, 'species-detail');
    tabs.goToTab(0);
    assert.equal(stackApi.getOverlayStack().length, 0);
    stackApi.markLazyLoadFallback('subpackage_timeout');
    assert.equal(stackApi.openFloraRoute('bouquet-detail', { id: 'tulip-moss-box' }).mode, 'navigate');
    assert.equal(navCalls.at(-1), '/pkg-tiaohua/pages/bouquet-detail/index?id=tulip-moss-box');

    hostComp.detach();
    host.onUnload();
    assert.ok(wodeTab);
  } finally {
    stackApi.resetOverlayStackForTest();
    global.getCurrentPages = prevGetPages;
    wx.navigateTo = prevNavigateTo;
    wx.redirectTo = prevRedirectTo;
    wx.navigateBack = prevNavigateBack;
    if (prevVibrate === undefined) delete wx.vibrateShort;
    else wx.vibrateShort = prevVibrate;
    if (prevCreateSelectorQuery === undefined) delete wx.createSelectorQuery;
    else wx.createSelectorQuery = prevCreateSelectorQuery;
  }
}

async function wodeStaleCacheDefense() {
  const read = rel => fs.readFileSync(nodePath.resolve(__dirname, '../miniprogram', rel), 'utf8');
  const wodeWxml = read('components/tab-wode/index.wxml');
  const editWxml = read('pkg-wode/pages/profile-edit/index.wxml');
  const loginWxml = read('pkg-wode/pages/login/index.wxml');
  assert.ok(wodeWxml.includes('binderror="onAvatarError"') && wodeWxml.includes('profileAvatarFallback'),
    'tab-wode 头像必须绑定 binderror 兜底与优雅默认占位');
  assert.ok(wodeWxml.includes('{{savedTotal}} 款') && !wodeWxml.includes('savedTotal || savedCards.length'),
    'tab-wode 收藏计数必须直接展示对账后的有效 savedTotal');
  assert.ok(editWxml.includes('binderror="onAvatarError"') && editWxml.includes('binderror="onDraftAvatarError"'),
    'profile-edit 名片头像与编辑头像均须绑定 binderror 兜底');
  assert.ok(loginWxml.includes('binderror="onAvatarError"') && loginWxml.includes('binderror="onPreviewAvatarError"'),
    'login 页头像展示与选图预览均须绑定 binderror 兜底');

  const sessionBackup = store.get(STORAGE_KEYS.SESSION);
  const savedBackup = store.get(STORAGE_KEYS.SAVED_BOUQUETS);
  const origGetFs = wx.getFileSystemManager;
  const makeRec = id => ({ bouquetId: id, savedAt: '2026-12-08T10:00:00.000Z', selectedPrefs: [], customNote: '' });

  try {
    // 1) 注入旧缓存已下线 Mock 头像 guanghua/customer-received-tulip.jpg -> 源头安全回退，绝不发红错请求
    store.set(STORAGE_KEYS.SESSION, {
      isLoggedIn: true,
      identityReady: true,
      hasProfile: true,
      policyAgreed: true,
      updatedAt: '2026-12-08T10:00:00.000Z',
      profile: {
        id: 'legacy-u1',
        nickname: '花友旧档',
        avatarKey: 'guanghua/customer-received-tulip.jpg',
        city: '上海 · 静安',
        bio: '旧版缓存资料',
        authMode: 'openid_profile',
      },
    });
    const sanitizedSession = await account.getUserSession();
    assert.equal(sanitizedSession.isLoggedIn, true);
    assert.equal(sanitizedSession.profile.avatarKey, '', '旧缓存已废弃 guanghua/ 头像必须在服务层源头置空回退');

    const me = tabView('wode');
    await me.refresh();
    assert.equal(me.data.profileAvatarUrl, '/assets/brand/flora-icon.png', 'tab-wode 绝不请求已清理的 guanghua/ 头像路径');
    assert.equal(me.data.profileAvatarFallback, false);

    const editor = page('pkg-wode/pages/profile-edit');
    await editor.refresh();
    assert.equal(editor.data.avatarUrl, '/assets/brand/flora-icon.png', '名片预览头像自动回退品牌默认图');
    assert.equal(editor.data.draftAvatarUrl, '/assets/brand/flora-icon.png', '编辑页头像预览同步回退品牌默认图');

    const loginPage = page('pkg-wode/pages/login');
    await loginPage.refresh();
    assert.equal(loginPage.data.avatarUrl, '', '登录页已登录空头像不再用品牌 Logo 充当用户头像');
    assert.equal(loginPage.data.avatarFallback, true, '登录页已登录空头像切换为淡鸢尾紫圆底首字头像');
    assert.equal(loginPage.data.profileInitial, '花', '登录页首字头像取昵称首字');

    // 2) 运行期失效本地路径触发 binderror -> 立即清除坏 URL 回退品牌图，极端二次失败再退首字优雅圆标
    store.set(STORAGE_KEYS.SESSION, {
      isLoggedIn: true,
      identityReady: true,
      hasProfile: true,
      policyAgreed: true,
      updatedAt: '2026-12-08T10:00:00.000Z',
      profile: {
        id: 'legacy-u2',
        nickname: '小满花房',
        avatarKey: 'wxfile://usr/stale-avatar-missing.jpg',
        city: '杭州 · 西湖',
        bio: '',
        authMode: 'openid_profile',
      },
    });
    await me.refresh();
    assert.equal(me.data.profileAvatarUrl, 'wxfile://usr/stale-avatar-missing.jpg', '无 fs 探针时合法 wxfile:// 正常透传');
    me.onAvatarError();
    assert.equal(me.data.profileAvatarUrl, '/assets/brand/flora-icon.png', 'binderror 触发后立即清除坏 URL 并回退默认品牌头像');
    assert.equal(me.data.profileAvatarFallback, false);
    me.onAvatarError();
    assert.equal(me.data.profileAvatarFallback, true, '默认图标异常时优雅降级首字圆标，绝不出现空白灰圈');
    assert.equal(me.data.profileInitial, '小');

    await editor.refresh();
    assert.equal(editor.data.avatarUrl, 'wxfile://usr/stale-avatar-missing.jpg');
    editor.onAvatarError();
    assert.equal(editor.data.avatarUrl, '/assets/brand/flora-icon.png', '名片头像 binderror 清除坏 URL');
    editor.onDraftAvatarError();
    assert.equal(editor.data.draftAvatarUrl, '/assets/brand/flora-icon.png', '编辑头像 binderror 清除坏 URL');

    // 若运行环境提供 FileSystemManager.accessSync 且文件已不存在，读取会话阶段即提前过滤失效 wxfile://
    wx.getFileSystemManager = () => ({
      accessSync(filePath) {
        if (filePath.includes('stale-avatar-missing')) throw new Error('ENOENT');
      },
    });
    const fsCheckedSession = await account.getUserSession();
    assert.equal(fsCheckedSession.profile.avatarKey, '', '本机已删除的 wxfile:// 头像应在读取阶段安全回退');
    delete wx.getFileSystemManager;

    // 3) 注入 4 条失效旧收藏 ID -> tab-wode 标题计数与空态完全自洽（0 款 + 空态），且不误删原始存储
    const staleIds = ['lychee', 'bucket-rose', 'cappuccino', 'cake-peach'];
    store.set(STORAGE_KEYS.SAVED_BOUQUETS, staleIds.map(makeRec));
    account.resetCloudUserStateForTest();
    const meStale = tabView('wode');
    await meStale.refresh();
    assert.equal(meStale.data.savedCards.length, 0, '4 条失效旧 ID 过滤后展示空态');
    assert.equal(meStale.data.savedHasMore, false);
    assert.equal(meStale.data.savedTotal, 0, '全失效时标题计数必须为 0 款，严禁出现「4 款 + 空态」矛盾');
    assert.equal(store.get(STORAGE_KEYS.SAVED_BOUQUETS).length, 4, '不破坏性删除本地原始收藏记录，避免跨环境误删');

    await editor.refresh();
    assert.equal(editor.data.tiles.length, 0, '名片页 4 条失效旧 ID 过滤后不展示残缺卡片');
    assert.equal(editor.data.total, 0, '名片页底部收藏总数同步扣除失效 ID，绝不展示「已收藏 4 款」');

    // 4) 混合场景（2 失效 + 2 有效）-> 精确扣除失效旧 ID
    store.set(STORAGE_KEYS.SAVED_BOUQUETS, [
      makeRec('lychee'),
      makeRec('tulip-moss-box'),
      makeRec('cake-peach'),
      makeRec('marigold-sculpture'),
    ]);
    account.resetCloudUserStateForTest();
    await meStale.refresh();
    assert.equal(meStale.data.savedCards.length, 2);
    assert.equal(meStale.data.savedTotal, 2, '2 失效 + 2 有效时精确显示 2 款');
    assert.equal(meStale.data.savedHasMore, false);
    await editor.refresh();
    assert.equal(editor.data.tiles.length, 2);
    assert.equal(editor.data.total, 2, '名片页混合收藏计数同样精确为 2 款');

    // 5) 多页分页场景：含部分失效 ID（25 条：首页 2 失效 + 18 有效，次页 1 失效 + 4 有效）与全有效 24 条
    const allBq = await catalog.listBouquets();
    const valid22 = allBq.slice(0, 22).map(b => b.id);
    const pagedMixed = [
      makeRec('lychee'),
      ...valid22.slice(0, 18).map(makeRec),
      makeRec('bucket-rose'),
      makeRec('cappuccino'),
      ...valid22.slice(18, 22).map(makeRec),
    ];
    store.set(STORAGE_KEYS.SAVED_BOUQUETS, pagedMixed);
    account.resetCloudUserStateForTest();
    const mePaged = tabView('wode');
    await mePaged.activate();
    assert.equal(mePaged.data.savedCards.length, 18, '多页首屏过滤 2 条失效 ID 后展示 18 张有效卡');
    assert.equal(mePaged.data.savedHasMore, true, '多页首屏仍有下一页');
    assert.equal(mePaged.data.savedTotal, 23, '多页未加载完时扣除已知 2 条失效 ID，暂计 23 款');
    await mePaged.onReachBottom();
    assert.equal(mePaged.data.savedCards.length, 22, '翻完末页后展示全部 22 张有效卡');
    assert.equal(mePaged.data.savedHasMore, false);
    assert.equal(mePaged.data.savedTotal, 22, '加载完毕后精确收敛为 22 款有效收藏');

    store.set(STORAGE_KEYS.SAVED_BOUQUETS, allBq.slice(0, 24).map(b => makeRec(b.id)));
    account.resetCloudUserStateForTest();
    const meValidMulti = tabView('wode');
    await meValidMulti.activate();
    assert.equal(meValidMulti.data.savedCards.length, 20);
    assert.equal(meValidMulti.data.savedHasMore, true);
    assert.equal(meValidMulti.data.savedTotal, 24, '正常多页有效收藏总数保持完整 24 款');
    await meValidMulti.onReachBottom();
    assert.equal(meValidMulti.data.savedCards.length, 24);
    assert.equal(meValidMulti.data.savedHasMore, false);
    assert.equal(meValidMulti.data.savedTotal, 24);
  } finally {
    if (origGetFs === undefined) delete wx.getFileSystemManager;
    else wx.getFileSystemManager = origGetFs;
    if (sessionBackup === undefined) store.delete(STORAGE_KEYS.SESSION);
    else store.set(STORAGE_KEYS.SESSION, sessionBackup);
    if (savedBackup === undefined) store.delete(STORAGE_KEYS.SAVED_BOUQUETS);
    else store.set(STORAGE_KEYS.SAVED_BOUQUETS, savedBackup);
    account.resetCloudUserStateForTest();
  }
}

async function privacyRefuseUx() {
  const origSaveAlbum = wx.saveImageToPhotosAlbum;
  const origShowToast = wx.showToast;
  const origShowModal = wx.showModal;
  const origOpenSetting = wx.openSetting;
  const origGetSetting = wx.getSetting;
  const toasts = [];
  let modalCalls = 0;
  let openSettingCalls = 0;
  let getSettingCalls = 0;
  let saveAttempts = [];

  const resetSpy = () => {
    toasts.length = 0;
    modalCalls = 0;
    openSettingCalls = 0;
    getSettingCalls = 0;
    saveAttempts = [];
  };

  try {
    wx.showToast = opts => { toasts.push(opts); };
    wx.showModal = async () => { modalCalls += 1; return { confirm: true, cancel: false }; };
    wx.openSetting = async () => { openSettingCalls += 1; return { authSetting: { 'scope.writePhotosAlbum': true } }; };
    wx.getSetting = async () => { getSettingCalls += 1; return { authSetting: { 'scope.writePhotosAlbum': false } }; };

    // 1) 花束配方卡：隐私弹窗拒绝（errno 104 / privacy 文案）先于系统相册权限判断，严禁误弹去设置弹窗
    const card = await openRecipe({ bouquetId: 'tulip-moss-box' });
    stubRecipeExportCanvas(card);
    for (const err of [
      { errno: 104, errMsg: 'saveImageToPhotosAlbum:fail privacy permission is not authorized' },
      { errMsg: 'saveImageToPhotosAlbum:fail privacy scope not agreed' },
    ]) {
      resetSpy();
      wx.saveImageToPhotosAlbum = () => Promise.reject(err);
      await card.onSave();
      assert.deepEqual(toasts, [{ title: '需同意隐私指引后才能保存图片', icon: 'none' }], '花束卡隐私拒绝提示友好');
      assert.equal(modalCalls, 0, '花束卡隐私拒绝严禁弹出系统设置弹窗');
      assert.equal(openSettingCalls, 0, '花束卡隐私拒绝严禁调用 wx.openSetting');
      assert.equal(card.data.retryAction, '', '花束卡隐私拒绝不挂失败重试态');
      assert.equal(card.data.exporting, false);
    }

    // 花束配方卡：系统相册权限被拒仍保留引导打开设置页并重试保存
    resetSpy();
    wx.saveImageToPhotosAlbum = ({ filePath }) => {
      saveAttempts.push(filePath);
      if (saveAttempts.length === 1) return Promise.reject({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' });
      return Promise.resolve();
    };
    await card.onSave();
    assert.equal(modalCalls, 1, '花束卡系统相册被拒仍弹出引导弹窗');
    assert.equal(openSettingCalls, 1, '花束卡系统相册被拒仍调用 wx.openSetting');
    assert.equal(saveAttempts.length, 2, '授权后自动重试保存花束卡');
    assert.deepEqual(toasts, [{ title: '花束卡已保存', icon: 'success' }]);

    // 2) 个人名片：隐私弹窗拒绝（errno 104 / privacy 文案）直接友好提示，不笼统报导出失败
    const editor = page('pkg-wode/pages/profile-edit');
    editor.setData({
      profile: {
        id: 'u-privacy-test',
        nickname: '测试花友',
        avatarKey: '',
        city: '上海 · 静安',
        bio: '',
        authMode: 'openid_profile',
      },
      posterPath: 'memory.png',
    });
    editor.restore();
    for (const err of [
      { errno: 104, errMsg: 'saveImageToPhotosAlbum:fail privacy permission is not authorized' },
      { errMsg: 'saveImageToPhotosAlbum:fail privacy permission is not authorized' },
    ]) {
      resetSpy();
      wx.saveImageToPhotosAlbum = () => Promise.reject(err);
      await editor.exportCard(tap({ action: 'save' }));
      assert.deepEqual(toasts, [{ title: '需同意隐私指引后才能保存图片', icon: 'none' }], '名片隐私拒绝提示友好');
      assert.equal(getSettingCalls, 0, '名片隐私拒绝不误走 getSetting');
      assert.equal(modalCalls, 0, '名片隐私拒绝严禁弹出系统设置弹窗');
      assert.equal(openSettingCalls, 0, '名片隐私拒绝严禁调用 wx.openSetting');
      assert.equal(editor.data.exporting, false);
    }

    // 个人名片：系统相册权限被拒仍保留引导打开设置页并重试保存
    resetSpy();
    wx.saveImageToPhotosAlbum = ({ filePath }) => {
      saveAttempts.push(filePath);
      if (saveAttempts.length === 1) return Promise.reject({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' });
      return Promise.resolve();
    };
    await editor.exportCard(tap({ action: 'save' }));
    assert.equal(getSettingCalls, 1, '名片系统相册被拒正常查询设置');
    assert.equal(modalCalls, 1, '名片系统相册被拒仍弹出引导弹窗');
    assert.equal(openSettingCalls, 1, '名片系统相册被拒仍调用 wx.openSetting');
    assert.equal(saveAttempts.length, 2, '授权后自动重试保存名片');
    assert.deepEqual(toasts, [{ title: '名片已存入相册', icon: 'success' }]);

    // 3) chooseAvatar 在用户拒绝或取消（空 avatarUrl）时静默安全返回
    const loginPage = page('pkg-wode/pages/login');
    loginPage.onChooseAvatar({ detail: { avatarUrl: '' } });
    assert.equal(loginPage.data.selectedAvatar, '');
    assert.equal(loginPage.data.previewUrl, '');
    editor.onChooseAvatar({ detail: { avatarUrl: '' } });
    assert.equal(editor.data.draftAvatarKey, '');
    assert.equal(editor.data.dirty, false);
  } finally {
    wx.saveImageToPhotosAlbum = origSaveAlbum;
    wx.showToast = origShowToast;
    wx.showModal = origShowModal;
    wx.openSetting = origOpenSetting;
    if (origGetSetting === undefined) delete wx.getSetting;
    else wx.getSetting = origGetSetting;
  }
}

async function recEngineCoreAndCollections() {
  const recBridge = load('services/rec-bridge');
  const recCal = load('pkg-tiaohua/services/rec-calendar');
  const recProf = load('pkg-tiaohua/services/rec-profile');
  const recEng = load('pkg-tiaohua/services/rec-engine');
  const colSvc = load('pkg-tiaohua/services/collection');
  const { MOCK_DATA } = load('services/mock-data');

  const cleanup = () => {
    store.clear();
    recBridge.setPersonalizationEnabled(true);
    recBridge.clearRecMemoryState();
    recEng.resetRecEngineForTest();
  };

  try {
    cleanup();

    // 1) 缓冲事件在 require.async 就绪后自动冲刷 & 异步加载单飞缓存
    recBridge.recordRecSignal({
      type: 'detail_deep',
      bouquetId: MOCK_DATA.bouquets[0].id,
      colorFamily: 'pink',
      form: MOCK_DATA.bouquets[0].form,
      speciesIds: MOCK_DATA.bouquets[0].speciesIds,
    });
    recBridge.recordRecImpressions([MOCK_DATA.bouquets[1].id, MOCK_DATA.bouquets[2].id]);
    const [e1, e2] = await Promise.all([recBridge.loadRecEngine(), recBridge.loadRecEngine()]);
    assert.ok(e1 && e1 === e2, 'require.async 加载分包引擎必须单飞缓存');
    const persistedProfile = store.get(recBridge.REC_PROFILE_KEY);
    const persistedImps = store.get(recBridge.REC_IMPRESSIONS_KEY);
    assert.ok(persistedProfile && JSON.stringify(persistedProfile).length < 8192, '画像必须落盘且 < 8 KB');
    assert.ok(persistedImps && persistedImps[MOCK_DATA.bouquets[1].id], '早期曝光必须自动冲刷落盘');

    // 2) 10 大送花节日日历回放：情人节、母亲节、圣诞节与平时
    assert.deepEqual(recCal.getMothersDayDate(2027), [5, 9], '2027 母亲节应为 5 月第 2 个周日 5/9');
    const valFests = recCal.getActiveFestivals(new Date(2027, 1, 10));
    assert.ok(valFests.some(f => f.key === 'valentines'), '2027-02-10 应命中情人节预热窗');
    const momFests = recCal.getActiveFestivals(new Date(2027, 4, 8));
    assert.ok(momFests.some(f => f.key === 'mothers-day'), '2027-05-08 应命中母亲节预热窗');
    const xmasFests = recCal.getActiveFestivals(new Date(2026, 11, 22));
    assert.ok(xmasFests.some(f => f.key === 'christmas'), '2026-12-22 应命中圣诞节预热窗');
    const plainFests = recCal.getActiveFestivals(new Date(2026, 9, 15));
    assert.equal(plainFests.length, 0, '平时 2026-10-15 不应误触节庆');
    const spMap = new Map(MOCK_DATA.species.map(s => [s.id, s]));
    const strictXmas = { ...MOCK_DATA.bouquets[0], wrappingStyle: 'christmas-knit', shortName: '圣诞松枝冬青束' };
    const mildXmas = { ...MOCK_DATA.bouquets[0], wrappingStyle: 'korean-matte', wrappingPalette: 'crimson-red', shortName: '酒红丝绒束', mainSpeciesIds: [], speciesIds: [] };
    assert.equal(recCal.scoreBouquetFestival(strictXmas, spMap, 'green', 'christmas'), 1.0, '严格圣诞冬青/包装应得 1.0');
    assert.equal(recCal.scoreBouquetFestival(mildXmas, spMap, 'crimson', 'christmas'), 0.55, '延伸酒红圣诞应得 0.55 防刷屏');

    // 3) 人工主推排期窗口与首屏强推上限 3 席
    assert.equal(recCal.getActiveEditorialBoost({ editorialBoost: 2, editorialStartDate: '2026-10-01', editorialEndDate: '2026-10-31' }, '2026-10-15'), 2);
    assert.equal(recCal.getActiveEditorialBoost({ editorialBoost: 2, editorialStartDate: '2026-10-20', editorialEndDate: '2026-10-31' }, '2026-10-15'), 0);
    assert.equal(recCal.getActiveEditorialBoost({ editorialBoost: 2, editorialStartDate: '2026-09-01', editorialEndDate: '2026-10-10' }, '2026-10-15'), 0);

    cleanup();
    const plantPool = MOCK_DATA.bouquets.filter(b => b.materialType !== 'artificial');
    const withEditorial = plantPool.map((b, i) => (
      i < 6
        ? { ...b, editorialBoost: 2, editorialStartDate: '2026-10-01', editorialEndDate: '2026-10-31' }
        : i === 6
          ? { ...b, editorialBoost: 2, editorialStartDate: '2026-09-01', editorialEndDate: '2026-09-30' }
          : b
    ));
    const edTop12 = recEng.rankBouquetSlice({
      scopeKey: 'test-ed-cap', sessionId: 1, catalogVersion: 'v-ed',
      bouquets: withEditorial, species: MOCK_DATA.species,
      offset: 0, limit: 12, personalized: false, now: new Date(2026, 9, 15),
    }).items;
    const activeEd2Count = edTop12.filter(b => recCal.getActiveEditorialBoost(b, '2026-10-15') === 2).length;
    assert.ok(activeEd2Count <= 3, `首屏 12 张中人工强推(+2)不得超过 3 席，实际 ${activeEd2Count}`);

    // 4) 行为信号金字塔：bounce 0 影响、recipe_save/favorite 退让自身并拉升 similarIndex 邻居、曝光疲劳下次刷新降权
    cleanup();
    const now = new Date(2026, 9, 15, 12, 0, 0);
    recProf.recordProfileSignal({ type: 'bounce', bouquetId: plantPool[0].id, colorFamily: 'pink', form: plantPool[0].form, ts: now.getTime() });
    recProf.recordProfileSignal({ type: 'detail_dwell', dwellMs: 1800, bouquetId: plantPool[0].id, colorFamily: 'pink', ts: now.getTime() });
    assert.equal(recProf.hasProfileSignals(recProf.loadRecProfile(now.getTime()), now.getTime()), false, '<2.5s 跳出必须 0 影响');

    const seedBq = plantPool[plantPool.length - 1];
    const nb1 = plantPool[plantPool.length - 2];
    const nb2 = plantPool[plantPool.length - 3];
    const simMap = { [seedBq.id]: [nb1.id, nb2.id] };

    const beforeOrder = recEng.rankBouquetSlice({
      scopeKey: 'test-sim', sessionId: 10, catalogVersion: 'v-sim',
      bouquets: plantPool, species: MOCK_DATA.species, similarMap: simMap,
      offset: 0, limit: plantPool.length, personalized: true, now,
    }).items.map(b => b.id);
    const nb1RankBefore = beforeOrder.indexOf(nb1.id);

    recProf.recordProfileSignal({
      type: 'recipe_save', bouquetId: seedBq.id, form: seedBq.form,
      speciesIds: seedBq.mainSpeciesIds || seedBq.speciesIds, wrappingStyle: seedBq.wrappingStyle,
      ts: now.getTime(),
    });
    recEng.clearSessionCache();
    const afterOrder = recEng.rankBouquetSlice({
      scopeKey: 'test-sim', sessionId: 10, catalogVersion: 'v-sim',
      bouquets: plantPool, species: MOCK_DATA.species, similarMap: simMap,
      offset: 0, limit: plantPool.length, personalized: true, now,
    }).items.map(b => b.id);
    const nb1RankAfter = afterOrder.indexOf(nb1.id);
    assert.ok(nb1RankAfter < nb1RankBefore || nb1RankAfter <= 5, `导出配方卡后 similarIndex 邻居应跃升 (${nb1RankBefore} -> ${nb1RankAfter})`);
    assert.ok(recProf.getConvertedPenalty(recProf.loadRecProfile(now.getTime()), seedBq.id, now.getTime()) < 0, '已导出原花束应获礼貌退让降权');

    // unfavorite 温和撤回不产生负分惩罚
    recProf.recordProfileSignal({ type: 'unfavorite', bouquetId: seedBq.id, form: seedBq.form, ts: now.getTime() + 1000 });
    assert.equal(recProf.getConvertedPenalty(recProf.loadRecProfile(now.getTime() + 1000), seedBq.id, now.getTime() + 1000), 0);
    for (const entry of Object.values(recProf.loadRecProfile(now.getTime() + 1000).form)) {
      assert.ok(entry.s >= 0 && entry.l >= 0, 'unfavorite 不得压负惩罚同类');
    }

    // 曝光未点在下次刷新降权，24h 半衰期自动回血
    cleanup();
    const basePage1 = recEng.rankBouquetSlice({
      scopeKey: 'test-imp', sessionId: 20, catalogVersion: 'v-imp',
      bouquets: plantPool, species: MOCK_DATA.species,
      offset: 0, limit: plantPool.length, personalized: true, now,
    }).items.map(b => b.id);
    const firstExposed = basePage1[0];
    recProf.recordProfileImpressions([firstExposed, firstExposed, firstExposed], now.getTime());
    assert.ok(recProf.getImpressionFatiguePenalty(recProf.loadRecImpressions(), firstExposed, now.getTime()) < -0.5);
    assert.equal(recProf.getImpressionFatiguePenalty(recProf.loadRecImpressions(), firstExposed, now.getTime() + 10 * 24 * 3600 * 1000), 0, '曝光疲劳应自动回血绝不永久拉黑');
    recEng.clearSessionCache();
    const afterImp = recEng.rankBouquetSlice({
      scopeKey: 'test-imp', sessionId: 20, catalogVersion: 'v-imp',
      bouquets: plantPool, species: MOCK_DATA.species,
      offset: 0, limit: plantPool.length, personalized: true, now,
    }).items.map(b => b.id);
    assert.ok(afterImp.indexOf(firstExposed) > 0, '多次曝光未点后下次刷新应降权让位');

    // 5) 关闭个性化开关切纯时令模式（不受画像影响）+ clearLocalCache 清理画像与曝光但保留显式关闭的开关
    cleanup();
    recBridge.setPersonalizationEnabled(false);
    assert.equal(recBridge.isPersonalizationEnabled(), false);
    assert.equal(store.get(recBridge.REC_ENABLED_KEY), false);
    const nonPersClean = recEng.rankBouquetSlice({
      scopeKey: 'test-off', sessionId: 30, catalogVersion: 'v-off',
      bouquets: plantPool, species: MOCK_DATA.species, similarMap: simMap,
      offset: 0, limit: 12, personalized: false, now,
    }).items.map(b => b.id);
    // 强写画像与曝光，确认 personalized=false 时完全零影响
    recProf.recordProfileSignal({ type: 'recipe_save', bouquetId: seedBq.id, colorFamily: 'crimson', form: seedBq.form, ts: now.getTime() });
    recProf.recordProfileImpressions([nonPersClean[0], nonPersClean[1]], now.getTime());
    recEng.clearSessionCache();
    const nonPersWithProfile = recEng.rankBouquetSlice({
      scopeKey: 'test-off', sessionId: 30, catalogVersion: 'v-off',
      bouquets: plantPool, species: MOCK_DATA.species, similarMap: simMap,
      offset: 0, limit: 12, personalized: false, now,
    }).items.map(b => b.id);
    assert.deepEqual(nonPersWithProfile, nonPersClean, '关闭个性化开关后排序必须 100% 不受画像与曝光影响');

    assert.ok(store.has(recBridge.REC_PROFILE_KEY) && store.has(recBridge.REC_IMPRESSIONS_KEY));
    assert.equal(await account.clearLocalCache(), true);
    assert.equal(store.has(recBridge.REC_PROFILE_KEY), false, 'clearLocalCache 必须清除画像');
    assert.equal(store.has(recBridge.REC_IMPRESSIONS_KEY), false, 'clearLocalCache 必须清除曝光记录');
    assert.equal(store.get(recBridge.REC_ENABLED_KEY), false, 'clearLocalCache 必须保留显式关闭的个性化开关');
    assert.equal(recBridge.isPersonalizationEnabled(), false);

    // 6) listRecommendedBouquetPage 锁序全翻 + pinnedPrefixIds 第 2 页无缝衔接 + 5 大专题统一引擎
    cleanup();
    const p1 = await catalog.listRecommendedBouquetPage({}, null, 12, { sessionId: 101, now });
    const p2 = await catalog.listRecommendedBouquetPage({}, p1.nextCursor, 12, { sessionId: 101, now });
    const allMockRec = [...p1.items, ...p2.items];
    assert.equal(new Set(allMockRec.map(b => b.id)).size, allMockRec.length, 'Mock 推荐流连续翻页 0 重复');
    assert.equal(allMockRec.length, plantPool.length, 'Mock 推荐流全翻 0 漏束');

    const pinned = plantPool.slice(0, 12).map(b => b.id);
    const handoffP2 = recEng.rankBouquetSlice({
      scopeKey: 'test-pin', sessionId: 102, catalogVersion: 'v-pin',
      bouquets: plantPool, species: MOCK_DATA.species,
      offset: 12, limit: 12, pinnedPrefixIds: pinned, personalized: true, now,
    }).items.map(b => b.id);
    assert.ok(handoffP2.every(id => !pinned.includes(id)), 'pinnedPrefixIds 续排第 2 页必须 0 重复');

    const petCol = colSvc.queryCollectionBouquets(MOCK_DATA.bouquets, MOCK_DATA.species, { channel: 'pet', limit: 50 }, { enabled: true, sessionId: 1, now });
    assert.ok(petCol.items.every(b => b.materialType === 'fresh' && b.petSafe === true), 'pet 专题接入推荐引擎后必须 100% fresh && petSafe');
    const dailyCol = colSvc.queryCollectionBouquets(MOCK_DATA.bouquets, MOCK_DATA.species, { channel: 'daily', limit: 50 }, { enabled: true, sessionId: 1, now });
    const festCol = colSvc.queryCollectionBouquets(MOCK_DATA.bouquets, MOCK_DATA.species, { channel: 'festival', limit: 50 }, { enabled: true, sessionId: 1, now });
    const dailySet = new Set(dailyCol.items.map(b => b.id));
    assert.ok(festCol.items.every(b => !dailySet.has(b.id)), 'daily 与 festival 专题接入推荐引擎后必须严格 0 交集');
  } finally {
    cleanup();
  }
}

async function recUiWiringRegression() {
  const recBridge = load('services/rec-bridge');
  const recEng = load('pkg-tiaohua/services/rec-engine');
  const recProf = load('pkg-tiaohua/services/rec-profile');
  const cleanup = () => {
    recBridge.clearRecMemoryState();
    recEng.resetRecEngineForTest();
    store.delete(recBridge.REC_PROFILE_KEY);
    store.delete(recBridge.REC_IMPRESSIONS_KEY);
    store.delete(recBridge.REC_ENABLED_KEY);
  };
  cleanup();
  try {
    // 1) tab-tiaohua 下拉刷新：刷入未点曝光、递增 sessionId、重排第 1 页并恢复 isRefreshing；负值 scrollTop 忽略
    const tab = tabView('tiaohua');
    await tab.activate();
    await tick();
    assert.ok(tab.data.catalogReady && tab.data.bouquets.length > 0, 'tab-tiaohua 应通过推荐流完成首屏加载');
    const firstId = tab.data.bouquets[0].id;
    const secondId = tab.data.bouquets[1]?.id;
    // 模拟点击第 1 束（进入已点集合，不应计入曝光疲劳）
    tab.onOpenBouquet({ detail: { id: firstId } });
    // 负值回弹抖动不得改变顶栏滚动态
    tab.onScroll({ detail: { scrollTop: -36 } });
    assert.equal(tab.data.scrollStep, 0, 'scrollTop < 0 负值抖动须被忽略');
    const sidBefore = tab.data._sessionId;
    await tab.onPullRefresh();
    await tick();
    assert.equal(tab.data.isRefreshing, false, 'onPullRefresh 结束后应恢复 isRefreshing=false');
    assert.ok(tab.data._sessionId > sidBefore, 'onPullRefresh 应递增 sessionId');
    const impAfterPull = recProf.loadRecImpressions();
    assert.ok(!impAfterPull[firstId], '已点击卡片不应记入曝光未点疲劳');
    if (secondId) assert.ok(impAfterPull[secondId]?.c >= 1, '曝光未点卡片应在下拉刷新时刷入 recordRecImpressions');

    // 单次下滑翻页严格 0 重复
    const seen = new Set(tab.data.bouquets.map((b) => b.id));
    await tab.onReachBottom();
    await tick();
    assert.equal(new Set(tab.data.bouquets.map((b) => b.id)).size, tab.data.bouquets.length, 'tab-tiaohua 触底翻页 0 重复');
    assert.ok(tab.data.bouquets.length >= seen.size);

    // 2) settings-sheet 开关切换联动 tab-tiaohua 重排
    const sheet = mountComponent('pkg-wode/components/settings-sheet', { visible: true }).attach();
    assert.equal(sheet.data.personalizationEnabled, true);
    const sidBeforeToggle = tab.data._sessionId;
    sheet.onTogglePersonalization();
    assert.equal(sheet.data.personalizationEnabled, false);
    assert.equal(recBridge.isPersonalizationEnabled(), false);
    assert.ok(sheet.events.some(([ev, d]) => ev === 'personalizationchange' && d?.enabled === false));
    // 模拟从「我的」切回「挑花」tab
    await tab.activate();
    await tick();
    assert.ok(tab.data._sessionId > sidBeforeToggle, '关闭个性化回到挑花页后应自动递增 sessionId 并刷新');
    sheet.onTogglePersonalization();
    assert.equal(recBridge.isPersonalizationEnabled(), true);
    tab.deactivate();

    // 3) overlay-collection 顶栏右侧「换一批」微图标：刷入曝光、递增 sessionId、并同步 syncShareCover
    const col = mountComponent('pkg-tiaohua/components/overlay-collection', {
      channel: 'daily',
      overlayMode: false,
    }).attach();
    await tick();
    assert.ok(col.data.ready && col.data.items.length > 0, 'overlay-collection 应接入推荐流加载首屏');
    const colSidBefore = col.data._sessionId;
    const shareEventsBefore = col.events.filter(([ev]) => ev === 'sharecover').length;
    await col.onShuffleBatch();
    await tick();
    assert.ok(col.data._sessionId > colSidBefore, 'overlay-collection 点击换一批应递增 sessionId');
    const shareEventsAfter = col.events.filter(([ev]) => ev === 'sharecover');
    assert.ok(shareEventsAfter.length > shareEventsBefore, 'overlay-collection 换一批后应同步触发 sharecover');
    assert.equal(shareEventsAfter[shareEventsAfter.length - 1][1]?.imageUrl, col.data.items[0]?.fallbackCoverUrl);
    col.detach();

    // 4) overlay-bouquet-detail 收藏与停留时长信号回传（不重复上报）
    cleanup();
    const { MOCK_DATA } = load('services/mock-data');
    const detail = mountComponent('pkg-tiaohua/components/overlay-bouquet-detail', {
      bouquetId: MOCK_DATA.bouquets[0].id,
      overlayMode: true,
    }).attach();
    await tick();
    detail.data._openedAt = Date.now() - 9000;
    detail.detach();
    await load('services/rec-bridge').loadRecEngine();
    assert.equal(recProf.hasProfileSignals(recProf.loadRecProfile(), Date.now()), true, '详情停留 >= 8s 退出后应写入画像');
  } finally {
    cleanup();
  }
}

async function feedbackPageAndEntries() {
  const appJson = JSON.parse(fs.readFileSync(nodePath.resolve(__dirname, '../miniprogram/app.json'), 'utf8'));
  const wodeSub = appJson.subpackages.find(s => s.root === 'pkg-wode');
  assert.ok(wodeSub.pages.includes('pages/feedback/index'), 'pkg-wode 必须注册 pages/feedback/index');

  // 1) 双入口跳转验证：settings-sheet 与 tab-wode
  route = '';
  const sheet = mountComponent('pkg-wode/components/settings-sheet', { visible: true }).attach();
  sheet.feedback();
  assert.ok(sheet.events.some(([ev]) => ev === 'close'), 'settings-sheet.feedback 须先关闭设置弹窗');
  assert.equal(route, '/pkg-wode/pages/feedback/index', 'settings-sheet 须跳转至反馈页');

  route = '';
  const wode = tabView('wode');
  wode.onOpenFeedback();
  assert.equal(route, '/pkg-wode/pages/feedback/index', 'tab-wode 底部入口须跳转至反馈页');

  // 2) 反馈页草稿保存/恢复、分类取消与 Mock 提交回执
  store.clear();
  const fb = thinPage('pkg-wode/pages/feedback');
  fb.onLoad();
  assert.equal(fb.data.canSubmit, false);
  fb.onToggleCategory({ currentTarget: { dataset: { category: 'feature' } } });
  assert.equal(fb.data.category, 'feature');
  fb.onToggleCategory({ currentTarget: { dataset: { category: 'feature' } } });
  assert.equal(fb.data.category, '', '再次点击已选分类须支持取消');
  fb.onToggleCategory({ currentTarget: { dataset: { category: 'flower' } } });
  fb.onContentInput({ detail: { value: '希望新增更多春季球根花束搭配建议' } });
  fb.onContactInput({ detail: { value: 'wx_flora_fan' } });
  assert.equal(fb.data.canSubmit, true);
  assert.equal(fb.data.contentLength, 16);
  fb.onHide();
  assert.ok(store.has('flora_feedback_draft_v1'), '离开页面时草稿须持久化至 flora_feedback_draft_v1');

  const reloaded = thinPage('pkg-wode/pages/feedback');
  reloaded.onLoad();
  assert.equal(reloaded.data.category, 'flower');
  assert.equal(reloaded.data.content, '希望新增更多春季球根花束搭配建议');
  assert.equal(reloaded.data.contact, 'wx_flora_fan');
  assert.equal(reloaded.data.canSubmit, true);

  await reloaded.onSubmit();
  assert.equal(reloaded.data.submitted, true);
  assert.equal(reloaded.data.submittedMode, 'mock');
  assert.equal(store.has('flora_feedback_draft_v1'), false, '提交成功后须自动清空本地草稿');

  // 3) 隐私政策已补全「意见反馈与联系信息」段落
  const legal = thinPage('pkg-wode/pages/legal');
  legal.onLoad({ doc: 'privacy' });
  assert.ok(legal.data.sections.some(s => s.heading === '意见反馈与联系信息'), '隐私政策须包含意见反馈与联系信息段');
  store.clear();
}

(async () => {
  console.log('--- [Mock 进程] 离线全流程与合规自检 (USE_MOCK_DATA=true) ---');
  for (const test of [localCacheCleanup, speedAndWatermarkEngine, recEngineCoreAndCollections, recUiWiringRegression, feedbackPageAndEntries, tabMist, shellContracts, memoryWarning, lockedPetFilters, mediaSafety, huajian, browse, curationAndSimilar, petSafety, wave2Polish, wave3Polish, storyMist, cultivarGroup, splash, search, scenePicker, recipes, profileAndLogin, wodeStaleCacheDefense, personalSubjectCompliance, privacyRefuseUx, milestone2Polish, overlayTransitionsStage2]) {
    await test();
    console.log('✓ [Mock] ' + test.name);
  }
  if (!process.argv.includes('--mock-only')) {
    console.log('--- [Cloud 进程] 独立子进程 CloudBase 双模式与安全契约自检 (USE_MOCK_DATA=false) ---');
    execFileSync(process.execPath, [nodePath.join(__dirname, 'check-flows-cloud.mjs')], { stdio: 'inherit' });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
