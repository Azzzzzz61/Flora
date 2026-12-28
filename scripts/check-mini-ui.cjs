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
}

module.exports = { checkMiniUi };
