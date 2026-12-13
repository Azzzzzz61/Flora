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
let route, clipboard, alertEnabled, keepDraft, backCount = 0;
global.wx = {
  getStorageSync: key => structuredClone(store.get(key)),
  setStorageSync: (key, value) => store.set(key, structuredClone(value)),
  removeStorageSync: key => store.delete(key),
  showToast() {},
  pageScrollTo() {},
  navigateTo: ({ url }) => { route = url; },
  navigateBack: () => { backCount++; },
  setClipboardData: ({ data }) => { clipboard = data; },
  enableAlertBeforeUnload: () => { alertEnabled = true; },
  disableAlertBeforeUnload: () => { alertEnabled = false; },
  showModal: async () => ({ confirm: keepDraft, cancel: !keepDraft }),
  canvasToTempFilePath: ({ success }) => success({ tempFilePath: 'memory.png' }),
};
global.getApp = () => ({ globalData: { season: 'spring' } });
let definition;
global.Page = page => { definition = page; };

const load = path => require('../miniprogram/' + path);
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

async function browse() {
  const home = page('pages/tiaohua');
  home.onShow();
  await home.onLoad();
  await tick();
  assert.equal(home.data.bouquets.length, 14);
  for (const [scrollTop, compact] of [[63, false], [64, true], [280, true], [257, true], [256, false]]) {
    home.onShelfScroll({ detail: { scrollTop } });
    assert.equal(home.data.compact, compact);
  }
  home.compactHeight = 525;
  for (const [scrollTop, compact] of [[1910, true], [1820, true], [1775, true], [1751, false]]) {
    home.onShelfScroll({ detail: { scrollTop, scrollHeight: 2300 } });
    assert.equal(home.data.compact, compact, '快速滑到底不应触发回滑');
  }
  home.onTapSpotlightSpecies(tap({ speciesId: 'tulip' }));
  assert.equal(home.data.bouquets.length, 2);
  home.onShow();
  assert.equal(home.data.activeSpeciesId, 'tulip');
  home.onShelfScroll({ detail: { scrollTop: 700, scrollHeight: 2300 } });
  home.onSelectForm(tap({ form: 'bouquet' }));
  assert.equal(home.data.activeSpeciesId, '');
  assert.equal(home.data.bouquets.length, 5);
  assert.equal(home.data.compact, false);
  // 切换分类后列表变短产生的旧 scrollTop 回弹，不应误触折叠态。
  home.onShelfScroll({ detail: { scrollTop: 360, scrollHeight: 880 } });
  assert.equal(home.data.compact, false);
  home.onShelfScroll({ detail: { scrollTop: 0, scrollHeight: 880 } });
  home.onShelfScroll({ detail: { scrollTop: 80, scrollHeight: 880 } });
  assert.equal(home.data.compact, true);
  home.onUnload();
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
  for (const test of [browse, search, advisor, recipes, profileAndLogin, guestMerge, greetingRetry]) {
    await test();
    console.log('✓ ' + test.name);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
