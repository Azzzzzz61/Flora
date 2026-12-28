// 源码和云端裁剪包使用同一组界面约束，避免只验证其中一份。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function checkMiniUi(root, extension) {
  const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
  const removed = /贺卡|cardMessage|greeting|手写.*卡|祝福语|换一句|剪[贴切]板|setClipboardData/i;
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (/\.(?:ts|js|json|wxml|wxs|wxss|svg|txt)$/i.test(file)) {
      assert.doesNotMatch(read(file), removed, file + ' 仍含已移除的贺卡内容');
    }
  }

  const dock = read('components/floating-dock/index.wxml');
  const css = read('components/floating-dock/index.wxss');
  assert.doesNotMatch(dock, /wx:if|wx:elif|\shidden="/);
  assert.match(dock, /floating-dock selected-{{selected}}/);
  assert.match(dock, /class="dock-slider-glass">\s*<image wx:for="{{tabs}}"[^>]+class="dock-hero-ico hero-{{index}}"[^>]+src="{{item.heroIcon}}"/);
  assert.match(dock, /wx:for="{{tabs}}"[^>]+class="dock-tab tab-{{index}}"[^>]+>\s*<view class="dock-rest">\s*<image\s+class="dock-outline-ico"\s+src="{{item.outlineIcon}}"[^>]+>\s*<text class="dock-label">{{item.label}}<\/text>/);
  assert.match(css, /\.dock-rest\s*\{[^}]*display: flex/);
  assert.match(css, /\.dock-hero-ico\s*\{[^}]*display: none;[^}]*width: 42px;[^}]*height: 42px/);
  assert.match(css, /\.dock-outline-ico\s*\{[^}]*width: 22px;[^}]*height: 22px/);
  assert.match(css, /\.dock-label\s*\{[^}]*font-size: 10.5px/);

  // 取实际显隐规则，逐一验证静止与拖动预览的槽位集合。
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*?display:\s*(block|none|flex);[^{}]*\}/g)]
    .flatMap(([, selectors, display]) => selectors.split(',').map(s => [s.trim(), display]));
  const slots = [0, 1, 2];
  for (const active of slots) {
    for (const prefix of ['.selected-' + active + ':not(.previewing)', '.preview-' + active]) {
      const heroes = slots.filter(i => rules.some(([s, d]) => s === prefix + ' .hero-' + i && d === 'block'));
      const rest = slots.filter(i => !rules.some(([s, d]) => s === prefix + ' .tab-' + i + ' .dock-rest' && d === 'none'));
      assert.deepEqual(heroes, [active], prefix + ' 仅当前槽显示彩色大图');
      assert.deepEqual(rest, slots.filter(i => i !== active), prefix + ' 其余两槽显示线框与文字');
    }
  }
  for (const key of ['botany', 'bloom', 'me']) {
    assert.ok(fs.statSync(path.join(root, 'assets/dock/outline-' + key + '.png')).size > 0);
  }

  const recipe = read('pkg-tiaohua/pages/recipe-card/index.wxml');
  const recipeWxss = read('pkg-tiaohua/pages/recipe-card/index.wxss');
  const canvas = read('pkg-tiaohua/utils/recipe-canvas.' + extension);
  for (const token of ['recipe.name', 'recipe.recipeSummary.main', 'recipe.recipeSummary.secondary',
    'recipe.recipeSummary.foliage', 'recipe.vaseLife', 'pet.short', 'recipeExportCanvas']) {
    assert.ok(recipe.includes(token), '花束卡缺少 ' + token);
  }
  assert.match(recipe, /mode="aspectFit"/, '花束卡封面图需完整展示零裁切');
  assert.match(recipeWxss, /aspect-ratio:\s*1\s*\/\s*1/, '花束卡封面图框需为 1:1 正方形');
  assert.doesNotMatch(recipeWxss, /height:\s*248px/, '花束卡封面图框禁止固定 248px 裁切高度');
  assert.match(recipe, /{{pet.short}}<\/text>\s*<\/view>\s*<\/view>\s*<view class="ticket-footer">/);
  assert.match(canvas, /renderRecipeCardToTempFile/);
  assert.match(canvas, /const photoH = photoW;/, '花束卡导出图封面框需为 1:1 正方形');
  assert.match(canvas, /fitImage\(ctx, image, x, y, w, h\);/, '花束卡导出图封面需零裁切完整绘制');
  assert.match(canvas, /const footerTop = y \+ rowH \+ 14;/, '花束卡页脚紧接末行标签');

  // 花束详情主图与白卡片上叠圆角抽屉式无缝衔接 + 公共底部栏纯白实底发丝线（零白雾渐变）
  const appWxss = read('app.wxss');
  const detailWxss = read('pkg-tiaohua/pages/bouquet-detail/index.wxss');
  const profileEditWxss = read('pkg-wode/pages/profile-edit/index.wxss');
  assert.match(detailWxss, /\.hero-media\s*\{[^}]*height:\s*100vw;[^}]*max-height:\s*440px;[^}]*background-color:\s*var\(--surface-warm\);/s,
    '花束详情头图外层需保持 100vw/440px 与 #F6F6F8 影棚底色且不额外增高留空带');
  assert.doesNotMatch(detailWxss, /height:\s*calc\(100vw\s*\+\s*24px\)/,
    '花束详情禁止在主图下方增加 24px 空底色带导致圆角露白与水平横缝');
  assert.match(detailWxss, /\.hero-frame-cover\s*\{[^}]*max-width:\s*440px;[^}]*height:\s*100%;[^}]*background-color:\s*var\(--surface-warm\);/s,
    '花束详情主图容器需铺满头图高度使白卡片圆角直接上叠主图底边');
  assert.match(detailWxss, /\.detail-sheet\s*\{[^}]*margin-top:\s*-24px;[^}]*border-radius:\s*var\(--flora-radius-xl\)\s+var\(--flora-radius-xl\)\s+0\s+0;[^}]*background-color:\s*var\(--surface\);/s,
    '花束详情白卡片需保持 -24px 上叠圆角抽屉式衔接');
  assert.match(appWxss, /\.flora-bottom-bar\s*\{[^}]*background-color:\s*var\(--surface\);[^}]*border-top:\s*1px solid var\(--border-soft\);[^}]*box-shadow:\s*0 -4px 16px rgba\(24,\s*20,\s*32,\s*0\.04\);/s,
    '公共底部操作栏需为纯白实底 + 1px 发丝线 + 轻向上投影');
  assert.doesNotMatch(appWxss, /\.flora-bottom-bar::before/,
    '公共底部操作栏禁止残留上方白色渐变伪元素');
  assert.doesNotMatch(detailWxss + recipeWxss, /\.bottom-bar::before/,
    '花束详情与花束卡底部栏禁止添加渐变遮罩伪元素');
  assert.match(profileEditWxss, /\.actions\s*\{[^}]*background:\s*var\(--bg\);[^}]*border-top:\s*1px solid var\(--border-soft\);[^}]*box-shadow:\s*0 -4px 16px rgba\(24,\s*20,\s*32,\s*0\.04\);/s,
    '编辑资料底部操作栏需同步纯白实底 + 1px 发丝线 + 轻向上投影');

  // 路线 B2 阶段 1：多级浮层宿主容器、分包异步占位、景深微退与薄页面壳约束
  const overlayHostJson = JSON.parse(read('components/overlay-host/index.json'));
  const overlayHostWxss = read('components/overlay-host/index.wxss');
  const shellWxml = read('pages/tiaohua/index.wxml');
  const shellWxss = read('pages/tiaohua/index.wxss');
  assert.equal(overlayHostJson.usingComponents?.['overlay-search'], '/pkg-tiaohua/components/overlay-search/index');
  assert.equal(overlayHostJson.usingComponents?.['overlay-scene-picker'], '/pkg-tiaohua/components/overlay-scene-picker/index');
  assert.equal(overlayHostJson.componentPlaceholder?.['overlay-search'], 'view', 'overlay-search 必须声明合法异步占位');
  assert.equal(overlayHostJson.componentPlaceholder?.['overlay-scene-picker'], 'view', 'overlay-scene-picker 必须声明合法异步占位');
  for (const token of ['.overlay-motion--in-place', '.overlay-motion--gallery-zoom', '.overlay-motion--bottom-sheet', 'prefers-reduced-motion: reduce']) {
    assert.ok(overlayHostWxss.includes(token), 'overlay-host 缺少动效样式 ' + token);
  }
  assert.equal(shellWxml.split('<overlay-host').length, 2, '宿主页仅存在一份 overlay-host');
  assert.match(shellWxss, /\.shell-underlay--receded\s*\{[^}]*transform:\s*scale\(0\.985\);[^}]*pointer-events:\s*none;/s,
    '宿主页开启浮层时底层容器必须施加景深微退与禁交互');
  assert.match(read('pkg-tiaohua/pages/search/index.wxml'), /<overlay-search\b[^>]*overlay-mode="\{\{false\}\}"/,
    '独立搜索页须作为薄壳复用 overlay-search');
  assert.match(read('pkg-tiaohua/pages/scene-picker/index.wxml'), /<overlay-scene-picker\b[^>]*overlay-mode="\{\{false\}\}"/,
    '独立场景快选页须作为薄壳复用 overlay-scene-picker');
}

module.exports = { checkMiniUi };
