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
  const tokensWxss = read('styles/tokens.wxss');
  assert.doesNotMatch(dock, /wx:if|wx:elif|\shidden="/);
  assert.match(dock, /floating-dock selected-{{selected}}/);
  assert.match(dock, /class="dock-slider-glass">\s*<image wx:for="{{tabs}}"[^>]+class="dock-hero-ico hero-{{index}}"[^>]+src="{{item.heroIcon}}"/);
  assert.match(dock, /wx:for="{{tabs}}"[^>]+class="dock-tab tab-{{index}}"[^>]+>\s*<view class="dock-rest">\s*<image\s+class="dock-outline-ico"\s+src="{{item.outlineIcon}}"[^>]+>\s*<text class="dock-label">{{item.label}}<\/text>/);
  assert.match(css, /\.floating-dock\s*\{[^}]*width: 284px;[^}]*height: 56px;[^}]*padding: 4px;[^}]*background: rgba\(255, 255, 255, 0\.90\);/s);
  assert.match(css, /\.dock-slider\s*\{[^}]*top: 4px;[^}]*width: 92px;[^}]*height: 48px;/s);
  assert.match(css, /\.dock-slider-glass\s*\{[^}]*width: 92px;[^}]*height: 48px;[^}]*background: var\(--flora-dock-pill-bg\);[^}]*var\(--flora-dock-pill-border\)/s);
  assert.match(css, /\.dock-tab\s*\{[^}]*flex: 0 0 92px;[^}]*width: 92px;[^}]*height: 48px;/s);
  assert.match(css, /\.dock-rest\s*\{[^}]*display: flex/);
  assert.match(css, /\.dock-hero-ico\s*\{[^}]*display: none;[^}]*width: 36px;[^}]*height: 36px/);
  assert.match(css, /\.dock-outline-ico\s*\{[^}]*width: 21px;[^}]*height: 21px/);
  assert.match(css, /\.dock-label\s*\{[^}]*font-size: 10px;[^}]*font-weight: 500;[^}]*line-height: 12px;/s);
  assert.ok(!css.includes('24rpx') && !css.includes('color-mix('), 'floating-dock 禁止残留 24rpx 或不兼容的 color-mix()');
  assert.ok(!tokensWxss.includes('color-mix('), 'tokens.wxss 禁止使用微信 WebView 不兼容的 color-mix()');
  for (const blockRe of [
    /\.flora-page,\s*\.flora-theme-root\s*\{([\s\S]*?)\n\}/,
    /\.season-summer\s*\{([\s\S]*?)\n\}/,
    /\.season-autumn\s*\{([\s\S]*?)\n\}/,
    /\.season-winter\s*\{([\s\S]*?)\n\}/,
  ]) {
    const m = tokensWxss.match(blockRe);
    assert.ok(m, 'tokens.wxss 缺少四季变量块: ' + blockRe);
    assert.match(m[1], /--flora-dock-pill-bg:\s*linear-gradient\(135deg,\s*rgba\(/, '四季变量须显式声明 rgba --flora-dock-pill-bg');
    assert.match(m[1], /--flora-dock-pill-border:\s*rgba\(/, '四季变量须显式声明 rgba --flora-dock-pill-border');
  }
  const summerBlock = tokensWxss.match(/\.season-summer\s*\{([\s\S]*?)\n\}/)[1];
  const autumnBlock = tokensWxss.match(/\.season-autumn\s*\{([\s\S]*?)\n\}/)[1];
  const seasonsSrc = read('config/seasons.' + extension);
  assert.ok(
    summerBlock.includes('--flora-wash-start: #9BC2FA;')
      && summerBlock.includes('--flora-wash-mid: #FDE096;')
      && summerBlock.includes('--flora-wash-start-tint: #DDEAFD;')
      && summerBlock.includes('--flora-wash-mid-tint: #FFF8E8;')
      && summerBlock.includes('rgba(155, 194, 250, 0.34)')
      && summerBlock.includes('rgba(253, 224, 150, 0.38)')
      && summerBlock.includes('rgba(155, 194, 250, 0.44)')
      && !summerBlock.includes('#9BD8F4')
      && !summerBlock.includes('#FBEFA8'),
    'tokens.wxss 夏季主题须同步为「晴海暖阳」(#9BC2FA + #FDE096)',
  );
  assert.ok(
    seasonsSrc.includes('夏 · 晴海暖阳')
      && seasonsSrc.includes('#9BC2FA')
      && seasonsSrc.includes('#FDE096')
      && !seasonsSrc.includes('晴空柠阳')
      && !seasonsSrc.includes('#9BD8F4')
      && !seasonsSrc.includes('#FBEFA8'),
    'config/seasons 夏季主题须同步为「夏 · 晴海暖阳」(#9BC2FA + #FDE096)',
  );
  assert.ok(
    autumnBlock.includes('--flora-wash-start: #F5C882;')
      && autumnBlock.includes('--flora-wash-mid: #EA9E9E;')
      && autumnBlock.includes('rgba(245, 200, 130, 0.38)')
      && autumnBlock.includes('rgba(234, 158, 158, 0.36)')
      && autumnBlock.includes('rgba(245, 200, 130, 0.46)')
      && !autumnBlock.includes('#F5C68A')
      && !autumnBlock.includes('#C5DEC6'),
    'tokens.wxss 秋季主题须同步为「银杏红枫」(#F5C882 + #EA9E9E)',
  );
  assert.ok(
    seasonsSrc.includes('秋 · 银杏红枫')
      && seasonsSrc.includes('#F5C882')
      && seasonsSrc.includes('#EA9E9E')
      && !seasonsSrc.includes('金桂松雾')
      && !seasonsSrc.includes('#F5C68A')
      && !seasonsSrc.includes('#C5DEC6'),
    'config/seasons 秋季主题须同步为「秋 · 银杏红枫」(#F5C882 + #EA9E9E)',
  );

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

  const recipe = read('pkg-tiaohua/components/overlay-recipe-card/index.wxml');
  const recipeWxss = read('pkg-tiaohua/components/overlay-recipe-card/index.wxss');
  const detailWxml = read('pkg-tiaohua/components/overlay-bouquet-detail/index.wxml');
  const tabWxss = read('components/tab-tiaohua/index.wxss');
  const headerWxss = read('components/tab-tiaohua/catalog-header.wxss');
  assert.match(read('components/tab-tiaohua/index.wxml'), /<view class="catalog-page\b/);
  assert.match(tabWxss, /\.catalog-page \.form-tab\s*\{/);
  assert.doesNotMatch(tabWxss, /^\s*\.form-tab\b/m, '挑花形态标签样式须限定在 .catalog-page 内');
  assert.match(headerWxss, /\.scene-inline-pill\s*\{[^}]*background-color:\s*var\(--flora-accent-iris-soft\);[^}]*color:\s*var\(--fg\);/s,
    '挑花首页「灵感挑花」入口须采用方案 E1 柔雾淡鸢尾轻胶囊（#F2EEFF + #0B051D 墨字）');
  assert.match(headerWxss, /\.scene-spark\s*\{[^}]*color:\s*var\(--flora-accent-iris\);/s,
    '挑花首页「灵感挑花」星芒须采用品牌鸢尾紫 var(--flora-accent-iris)');
  assert.doesNotMatch(headerWxss, /\.scene-inline-pill\s*\{[^}]*--flora-cta-bg/s,
    '挑花首页「灵感挑花」入口禁止退回纯黑实底胶囊');
  const canvas = read('pkg-tiaohua/utils/recipe-canvas.' + extension);
  for (const token of ['recipe.name', 'displaySizeSpec', 'compactSizeSpec', 'recipe.recipeSummary.main', 'recipe.recipeSummary.secondary',
    'recipe.recipeSummary.foliage', 'recipe.vaseLife', 'pet.short', 'recipeExportCanvas']) {
    assert.ok(recipe.includes(token), '花束卡缺少 ' + token);
  }
  assert.ok(detailWxml.includes('{{displaySizeSpec}}') && !detailWxml.includes('{{bouquet.sizeSpec}}'),
    '花束详情规格行必须经防重复形态格式化后展示 displaySizeSpec');
  assert.doesNotMatch(
    (headerWxss + tabWxss).replace(/\/\*[\s\S]*?\*\//g, ''),
    /\.form-tabs-scroll\s*\{[^}]*mask-image/s,
    '目录顶栏横滑 scroll-view 禁止挂 mask-image / -webkit-mask-image，避免高分屏文字发糊',
  );
  assert.match(recipe, /mode="aspectFit"/, '花束卡封面图需完整展示零裁切');
  assert.match(recipeWxss, /aspect-ratio:\s*1\s*\/\s*1/, '花束卡封面图框需为 1:1 正方形');
  assert.doesNotMatch(recipeWxss, /height:\s*248px/, '花束卡封面图框禁止固定 248px 裁切高度');
  assert.match(recipe, /{{pet.short}}<\/text>\s*<\/view>\s*<\/view>\s*<view class="ticket-footer">/);
  assert.match(canvas, /renderRecipeCardToTempFile/);
  assert.match(canvas, /createSelectorQuery\(\)\.in\(/, '组件化花束卡离屏画布查询必须显式绑定 .in(this)');
  assert.match(canvas, /const photoH = photoW;/, '花束卡导出图封面框需为 1:1 正方形');
  assert.match(canvas, /fitImage\(ctx, image, x, y, w, h\);/, '花束卡导出图封面需零裁切完整绘制');
  assert.match(canvas, /const footerTop = y \+ rowH \+ 14;/, '花束卡页脚紧接末行标签');

  // 花束详情主图与白卡片上叠圆角抽屉式无缝衔接 + 公共底部栏纯白实底发丝线（零白雾渐变）
  const appWxss = read('app.wxss');
  const detailWxss = read('pkg-tiaohua/components/overlay-bouquet-detail/index.wxss');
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

  // 全部 6 类全屏画册浮层宿主容器、零拖拽条、安全区对齐、WXS 动态圆角下拉、floating-dock 解耦与薄页面壳复用约束
  const overlayHostJson = JSON.parse(read('components/overlay-host/index.json'));
  const shellJson = JSON.parse(read('pages/tiaohua/index.json'));
  assert.equal(shellJson.usingComponents?.['settings-sheet'], '/pkg-wode/components/settings-sheet/index',
    'settings-sheet 必须从 pkg-wode 分包异步引入');
  assert.equal(shellJson.componentPlaceholder?.['settings-sheet'], 'view',
    'settings-sheet 必须声明合法异步占位');
  const overlayHostWxml = read('components/overlay-host/index.wxml');
  const overlayHostWxss = read('components/overlay-host/index.wxss');
  const overlayDragWxs = read('components/overlay-host/overlay-drag.wxs');
  const shellWxml = read('pages/tiaohua/index.wxml');
  const shellWxss = read('pages/tiaohua/index.wxss');
  const topNavWxml = read('components/top-nav/index.wxml');
  const speciesWxml = read('pkg-tiaohua/components/overlay-species-detail/index.wxml');
  const pickerWxml = read('pkg-tiaohua/components/overlay-scene-picker/index.wxml');
  const collectionWxml = read('pkg-tiaohua/components/overlay-collection/index.wxml');
  const collectionWxss = read('pkg-tiaohua/components/overlay-collection/index.wxss');
  const collectionJson = read('pkg-tiaohua/components/overlay-collection/index.json');
  for (const kind of ['search', 'scene-picker', 'collection', 'bouquet-detail', 'species-detail', 'recipe-card']) {
    const compName = 'overlay-' + kind;
    assert.equal(overlayHostJson.usingComponents?.[compName], `/pkg-tiaohua/components/${compName}/index`);
    assert.equal(overlayHostJson.componentPlaceholder?.[compName], 'view', compName + ' 必须声明合法异步占位');
    assert.match(
      read(`pkg-tiaohua/pages/${kind}/index.wxml`),
      new RegExp(`<${compName}\\b[^>]*overlay-mode="\\{\\{false\\}\\}"`),
      `独立页 pkg-tiaohua/pages/${kind} 须作为薄壳复用 ${compName}`,
    );
  }
  for (const token of [
    '.overlay-motion--in-place',
    '.overlay-motion--fullscreen-airy',
    '@keyframes overlayScrimIn',
    '@keyframes overlayInPlaceEnter',
    '@keyframes overlayAiryEnter',
    'cubic-bezier(0.16, 1, 0.3, 1)',
    'cubic-bezier(0.32, 0.72, 0, 1)',
    'prefers-reduced-motion: reduce',
    '--nav-total-height',
  ]) {
    assert.ok(overlayHostWxss.includes(token), 'overlay-host 缺少动效或全屏对齐样式 ' + token);
  }
  assert.match(overlayHostWxss, /\.overlay-layer\s*\{[^}]*top:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;[^}]*border-radius:\s*0;/s,
    '全部 5 类浮层静止态必须严格 100% 边到边全屏（top: 0; border-radius: 0）');
  assert.match(overlayHostWxss, /\.overlay-seed-shell\s*\{[^}]*top:\s*0;[^}]*border-radius:\s*0;/s,
    '主包 seed 垫底壳必须同步 100% 全屏零圆角');
  assert.doesNotMatch(overlayHostWxml + overlayHostWxss, /sheet-drag-bar|--sheet-top|overlay-motion--stacked-card/,
    '全屏模式禁止残留顶部拖拽小条、顶部黑缝变量或旧半屏卡片样式');
  assert.doesNotMatch(detailWxss, /\.detail-shell\.overlay-mode\s+\.detail-nav/,
    '花束详情全屏浮层禁止覆盖紧凑顶栏高度，必须按 getNavMetrics() 对齐胶囊中线');
  assert.doesNotMatch(speciesWxml + recipe + pickerWxml + collectionWxml, /compactTop/,
    '单花详情、花束卡、灵感挑花与专题页全屏浮层必须取消 compactTop，恢复完整状态栏安全区');
  assert.ok(topNavWxml.includes('padding-top: {{statusBarHeight}}px;') && !topNavWxml.includes('compactTop'),
    'top-nav 必须始终遵循 statusBarHeight 严防撞灵动岛与微信胶囊');
  assert.ok(overlayHostWxml.includes('src="./overlay-drag.wxs"')
    && overlayHostWxml.includes('bindtouchstart="{{drag.start}}"')
    && overlayHostWxml.includes('bindtouchmove="{{drag.move}}"')
    && overlayHostWxml.includes('bindtouchend="{{drag.finish}}"')
    && overlayHostWxml.includes('overlay-seed-shell'),
  'overlay-host 必须接入 WXS 视图层联动拖拽与主包 seed 垫底壳');
  assert.ok(overlayDragWxs.includes("fullscreen-airy")
    && overlayDragWxs.includes("translate3d(0px, 0, 0)")
    && overlayDragWxs.includes("'border-radius': '0px'")
    && overlayDragWxs.includes("translate3d(0px, 100%, 0)")
    && overlayDragWxs.includes("onWxsDragDismiss"),
  'overlay-drag.wxs 须覆盖 4 类全屏页、显式归零 translate3d(0px, 0, 0) 与 border-radius: 0px 并支持松手直出退场');
  assert.equal(shellWxml.split('<overlay-host').length, 2, '宿主页仅存在一份 overlay-host');
  const underlayEndIdx = shellWxml.indexOf('</view>\n  <floating-dock');
  const dockIdx = shellWxml.indexOf('<floating-dock');
  assert.ok(underlayEndIdx > 0 && dockIdx > underlayEndIdx,
    '<floating-dock> 必须解耦移出 .shell-underlay，作为同级兄弟节点避免双重缩放与毛玻璃重光栅化');
  assert.doesNotMatch(shellWxml + shellWxss, /shell--has-card|shell-underlay--receded|scale\(0\.94\)/,
    '全屏浮层打开时底层主页保持安静原貌，严禁缩窄变黑边或切圆角');
  assert.match(shellWxss, /\.shell-underlay--covered\s*\{[^}]*pointer-events:\s*none;/s,
    '全屏浮层打开时底层主页须维持安静禁交互状态');

  // 灵感挑花全站更名 + 高定画册排版与零红线约束（TS 源码与 Cloud 扁平 JS 包同口径验证）
  const tiaohuaWxml = read('components/tab-tiaohua/index.wxml');
  assert.equal(JSON.parse(read('app.json')).__usePrivacyCheck__, true);
  assert.match(read('pkg-tiaohua/pages/collection/index.wxml'), /bind:sharecover="onShareCover"/);
  const legalSrc = read(`pkg-wode/pages/legal/index.${extension}`);
  for (const token of ['policyVersion', 'v1.0', '核验身份后将在 15 个工作日内完成处理', '最近搜索记录', '开屏动画已看状态']) {
    assert.ok(legalSrc.includes(token), '协议缺少 ' + token);
  }
  const pickerWxss = read('pkg-tiaohua/components/overlay-scene-picker/index.wxss');
  const pickerJson = read('pkg-tiaohua/components/overlay-scene-picker/index.json');
  assert.ok(
    tiaohuaWxml.includes('灵感挑花')
      && tiaohuaWxml.includes('aria-label="打开灵感挑花向导"')
      && !tiaohuaWxml.includes('场景快选'),
    '首页顶栏入口必须统一更名为「灵感挑花」并配置准确无障碍标签',
  );
  assert.ok(
    legalSrc.includes('灵感挑花') && !legalSrc.includes('场景快选'),
    '协议与隐私政策文案必须统一更名为「灵感挑花」',
  );
  for (const token of [
    'title="灵感挑花"',
    'scroll-x',
    '对象',
    '花色',
    '形态',
    'color-dot',
    '猫狗友好',
    '淡雅低香',
    '耐放',
    '换序',
    'onLoadMore',
    '已看完这批',
    '一键放宽条件',
    'mode="aspectFill"',
  ]) {
    assert.ok(pickerWxml.includes(token), '灵感挑花模板缺少 ' + token);
  }
  assert.doesNotMatch(
    pickerWxml,
    /场景快选|查看花束卡|精选展示|<input\b|<textarea\b|flora-top-wash|mist-orb|mode="aspectFit"|\bAI\b|人工智能|智能顾问|花艺顾问|大模型/i,
    '灵感挑花模板违反纯点选高定画册或零 AI/零流雾红线',
  );
  assert.ok(!pickerJson.includes('mist-orb'), '灵感挑花组件禁止声明 mist-orb');
  assert.match(pickerWxss, /grid-template-columns:\s*repeat\(2/, '灵感挑花必须采用双列画册网格');
  assert.match(pickerWxss, /\.rec-media\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/s, '灵感挑花卡片封面须为 1:1 正方形');
  assert.ok(
    pickerWxss.includes('.color-dot')
      && !pickerWxss.includes('flora-top-wash')
      && !pickerWxss.includes('--flora-wash')
      && !/\.rec-card\s*\{[^}]*border:\s*1px/s.test(pickerWxss),
    '灵感挑花必须保持纯白无流雾画布、花色实色圆点与无框 .rec-card 画册卡片',
  );
  assert.doesNotMatch(
    pickerWxss,
    /\.filter-scroll\s*\{[^}]*mask-image/s,
    '灵感挑花横滑 scroll-view 禁止直接使用 mask-image，避免高分屏合成层低分位图化导致胶囊文字发糊',
  );
  assert.match(
    pickerWxss,
    /\.filter-scroll-wrap\s*\{[^}]*height:\s*44px;/s,
    '灵感挑花横滑包裹容器须保持 44px 无裁切高度',
  );
  assert.match(
    pickerWxss,
    /\.filter-scroll-wrap::before\s*\{[^}]*pointer-events:\s*none/s,
    '灵感挑花横滑左缘渐隐须由外层非滚动包裹容器的 ::before 独立渲染，根治左缘腰斩',
  );
  assert.match(
    pickerWxss,
    /\.filter-scroll-wrap::after\s*\{[^}]*pointer-events:\s*none/s,
    '灵感挑花横滑右缘渐隐须由外层非滚动包裹容器的 ::after 独立渲染',
  );
  assert.match(
    pickerWxss,
    /\.filter-chip\s*\{[^}]*border:\s*none;[^}]*border-radius:\s*0;[^}]*background:\s*transparent;[^}]*color:\s*var\(--meta\);/s,
    '灵感挑花前 3 排筛选须对齐方案 A 无框透明底纯字',
  );
  assert.match(
    pickerWxss,
    /\.filter-chip::before\s*\{[^}]*inset:\s*-9px -9px;/s,
    '灵感挑花筛选项须通过 ::before 扩展至 >= 44x44px 热区',
  );
  assert.match(
    pickerWxss,
    /\.filter-chip\.active::after\s*\{[^}]*width:\s*12px;[^}]*height:\s*1\.5px;[^}]*background-color:\s*var\(--fg\);/s,
    '灵感挑花筛选激活项须绘制 12px x 1.5px 圆角短底线',
  );
  assert.match(
    pickerWxss,
    /\.color-dot\s*\{[^}]*width:\s*8px;[^}]*height:\s*8px;/s,
    '灵感挑花花色圆点须对齐花鉴 8px 实色圆点',
  );
  assert.match(
    pickerWxss,
    /\.pref-chip\.is-on\s*\{[^}]*background-color:\s*var\(--flora-accent-iris-soft\);[^}]*color:\s*var\(--fg\);/s,
    '灵感挑花轻偏好激活态须使用柔雾淡鸢尾轻胶囊，严禁退回纯黑块',
  );
  assert.match(
    pickerWxss,
    /\.pref-pet-dot\s*\{[^}]*width:\s*5px;[^}]*height:\s*5px;/s,
    '灵感挑花猫狗友好激活态须配 5px 语义绿点',
  );
  assert.match(
    pickerWxss,
    /\.status-action::before\s*\{[^}]*inset:\s*-14px -10px;/s,
    '灵感挑花换序与重置操作钮须确保 >= 44x44px 有效触控热区',
  );
  assert.doesNotMatch(
    pickerWxss,
    /\.(?:filter-chip|pref-chip)[^{]*\{[^}]*--flora-cta-bg/s,
    '灵感挑花筛选与轻偏好禁止退回纯黑实心药丸',
  );
  assert.ok(
    pickerWxml.includes('点下方任意条件，可单独取消并立即看花')
      && pickerWxml.includes('class="filter-scroll-wrap"'),
    '灵感挑花须保留外层包裹容器并精简空态副标题防孤字掉行',
  );
  assert.doesNotMatch(
    recipeWxss,
    /\.history-scroll\s*\{[^}]*mask-image/s,
    '花束卡横滑历史栏禁止直接在 scroll-view 上使用 mask-image',
  );
  const speciesWxss = read('pkg-tiaohua/components/overlay-species-detail/index.wxss');
  assert.doesNotMatch(
    speciesWxss,
    /\.wiki-scroll[^{]*\{[^}]*mask-image/s,
    '单花详情相关花束横滑栏禁止直接在 scroll-view 上使用 mask-image',
  );

  // 挑花首页去紫下划线解耦 + 5 大独立全屏专题页 overlay-collection 排版与 Retina 防糊守卫
  const tiaohuaWxss = read('components/tab-tiaohua/index.wxss');
  assert.ok(
    tiaohuaWxml.includes('king-zone') && !tiaohuaWxml.includes('king-bar') && !tiaohuaWxml.includes('activeKing'),
    '挑花首页 5 图标必须彻底移除紫下划线与 activeKing 原地切换态',
  );
  assert.ok(
    tiaohuaWxml.includes("activeForm === 'all'")
      && tiaohuaWxml.includes('sub-form-bar')
      && tiaohuaWxml.includes('sub-form-chip')
      && !tiaohuaWxml.includes('sub-form-pill')
      && tiaohuaWxml.includes('onSelectSubForm')
      && tiaohuaWxml.includes('aria-role="button"')
      && tiaohuaWxml.includes('aria-pressed="{{activeSubForm === item.id}}"'),
    '挑花首页须接入一级推荐态显隐 5 专题条与防空桶二级无框纯字轻筛行',
  );
  assert.ok(!tiaohuaWxss.includes('24rpx'), '挑花首页样式禁止残留 24rpx，须统一使用 px');
  assert.match(tiaohuaWxss, /\.catalog-page \.form-tabs-inner\s*\{[^}]*padding:\s*4px 14px 8px 14px;/s,
    '挑花顶栏 6 枚容器须采用 14px 左右内边距保证一屏零截半字');
  assert.match(tiaohuaWxss, /\.catalog-page \.form-tab\s*\{[^}]*padding:\s*0 9px;/s,
    '挑花顶栏未激活胶囊须为 0 9px 紧凑内边距');
  assert.match(tiaohuaWxss, /\.catalog-page \.form-tab\.active\s*\{[^}]*padding:\s*0 11px;/s,
    '挑花顶栏激活胶囊须为 0 11px 内边距');
  assert.match(
    tiaohuaWxss,
    /\.catalog-page \.sub-form-bar\s*\{[^}]*padding:\s*4px 16px 8px;[^}]*background:\s*transparent;[^}]*gap:\s*20px;/s,
    '挑花二级轻筛行须限定在 .catalog-page 下，保持透明自然融合、4px 16px 8px 留白与 20px 横向呼吸间距',
  );
  assert.match(
    tiaohuaWxss,
    /\.catalog-page \.sub-form-chip\s*\{[^}]*background:\s*transparent;[^}]*border:\s*none;[^}]*border-radius:\s*0;[^}]*color:\s*var\(--meta\);/s,
    '挑花二级轻筛项须为无框透明底纯字，彻底移除胶囊底框与边框',
  );
  assert.match(
    tiaohuaWxss,
    /\.catalog-page \.sub-form-chip::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*-(?:[89]|1\d)px -(?:1\d|2\d)px;/s,
    '挑花二级轻筛项须通过 ::before 隐形扩展至 >= 44x44px 触控热区',
  );
  assert.match(
    tiaohuaWxss,
    /\.catalog-page \.sub-form-chip\.active\s*\{[^}]*color:\s*var\(--fg\);[^}]*font-weight:\s*600;[^}]*background:\s*transparent;/s,
    '挑花二级轻筛激活项须保持无框透明底与深紫墨黑文字，严禁退回黑底药丸',
  );
  assert.match(
    tiaohuaWxss,
    /\.catalog-page \.sub-form-chip\.active::after\s*\{[^}]*width:\s*12px;[^}]*height:\s*1\.5px;[^}]*background-color:\s*var\(--fg\);/s,
    '挑花二级轻筛激活项须通过 ::after 绘制 12px x 1.5px 圆角短底线',
  );
  assert.doesNotMatch(tiaohuaWxss, /\.sub-form-pill\b/, '挑花二级轻筛禁止残留旧 .sub-form-pill 类名');
  assert.doesNotMatch(tiaohuaWxss, /(?:^|\n)\s*\.sub-form-/, '挑花二级轻筛样式必须严格限定在 .catalog-page 作用域下');
  assert.doesNotMatch(
    tiaohuaWxss,
    /\.sub-form-chip[^{]*\{[^}]*(?:--flora-cta-bg|--surface-warm|#000\b|#000000\b)/si,
    '挑花二级轻筛禁止退回重黑药丸、灰底胶囊或纯黑 #000',
  );
  assert.ok(!tiaohuaWxss.includes('.king-bar'), '挑花首页样式禁止残留 .king-bar 紫下划线');
  assert.doesNotMatch(
    tiaohuaWxss,
    /(?:^|\n)\s*\.form-tab/,
    '挑花首页任何 .form-tabs-* 调整必须限定在 .catalog-page 作用域下，确保花鉴页零串味',
  );
  for (const token of [
    'title="{{channelMeta.title}}"',
    'wx:for="{{subTabs}}"',
    'scroll-x',
    'scroll-into-view="{{activeSubTabScrollId}}"',
    'scroll-with-animation="{{true}}"',
    'id="col-sub-{{item.key}}"',
    '<flora-watermark wx:if="{{!item.imageError}}" size="sm" />',
    'filter-scroll-wrap',
    'pet-trust-pill',
    'onSelectSubTab',
    'onLoadMore',
    'onOpenBouquet',
    'mode="aspectFill"',
    '联网刷新后可查看养宠友好花束',
    '已看完本专题全部',
  ]) {
    assert.ok(collectionWxml.includes(token), '专题页模板缺少 ' + token);
  }
  assert.doesNotMatch(
    collectionWxml,
    /<input\b|<textarea\b|flora-top-wash|mist-orb|mode="aspectFit"|\bAI\b|人工智能|智能顾问|花艺顾问|大模型/i,
    '专题页模板违反纯白画布、零输入、零流雾或零 AI 红线',
  );
  assert.ok(!collectionJson.includes('mist-orb'), '专题页组件禁止声明 mist-orb');
  assert.equal(
    JSON.parse(collectionJson).usingComponents?.['flora-watermark'],
    '/components/flora-watermark/index',
    '专题页组件须注册 flora-watermark 微水印',
  );
  assert.match(collectionWxss, /grid-template-columns:\s*repeat\(2/, '专题页必须采用双列画册网格');
  assert.match(collectionWxss, /\.col-media\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1;[^}]*border-radius:\s*var\(--radius-md\);/s,
    '专题页卡片封面须为 1:1 正方形与 16px 圆角 var(--radius-md)');
  assert.match(collectionWxss, /\.skel-media\s*\{[^}]*border-radius:\s*var\(--radius-md\);/s,
    '专题页骨架封面须同步 16px 圆角 var(--radius-md)');
  assert.doesNotMatch(collectionWxss, /font-size:\s*\d+(?:\.\d+)?(?:px|rpx)/,
    '专题页所有字号须统一使用 Design Tokens，禁止硬编码 px/rpx 字号');
  assert.ok(
    !collectionWxss.includes('flora-top-wash')
      && !collectionWxss.includes('--flora-wash')
      && !/\.col-card\s*\{[^}]*border:\s*1px/s.test(collectionWxss),
    '专题页必须保持纯白无流雾画布与无框 .col-card 画册卡片',
  );
  assert.doesNotMatch(
    collectionWxss,
    /\.filter-scroll\s*\{[^}]*mask-image/s,
    '专题页横滑 scroll-view 禁止直接使用 mask-image，避免高分屏文字发糊',
  );
  assert.match(
    collectionWxss,
    /\.subtab-row\s*\{[^}]*height:\s*44px;/s,
    '专题页轻筛行高度须为 44px 防热区裁切',
  );
  assert.match(
    collectionWxss,
    /\.filter-scroll-wrap\s*\{[^}]*height:\s*44px;/s,
    '专题页横滑包裹容器高度须为 44px',
  );
  assert.match(
    collectionWxss,
    /\.filter-scroll-wrap::before\s*\{[^}]*pointer-events:\s*none/s,
    '专题页横滑左缘渐隐须由外层非滚动包裹容器的 ::before 独立渲染',
  );
  assert.match(
    collectionWxss,
    /\.filter-scroll-wrap::after\s*\{[^}]*pointer-events:\s*none/s,
    '专题页横滑右缘渐隐须由外层非滚动包裹容器的 ::after 独立渲染',
  );
  assert.match(
    collectionWxss,
    /\.filter-chip\s*\{[^}]*border:\s*none;[^}]*border-radius:\s*0;[^}]*background:\s*transparent;[^}]*color:\s*var\(--meta\);/s,
    '5 大专题页轻筛条须同步方案 A 无框纯字',
  );
  assert.match(
    collectionWxss,
    /\.filter-chip\.active::after\s*\{[^}]*width:\s*12px;[^}]*height:\s*1\.5px;[^}]*background-color:\s*var\(--fg\);/s,
    '5 大专题页轻筛激活项须绘制 12px x 1.5px 圆角短底线',
  );
  assert.doesNotMatch(
    collectionWxss,
    /\.filter-chip[^{]*\{[^}]*(?:--flora-cta-bg|--surface-warm)/s,
    '5 大专题页轻筛禁止退回旧黑药丸或灰药丸',
  );
  assert.doesNotMatch(
    collectionWxss,
    /font-size:\s*\d+\.\d+px/,
    '专题页所有字号必须使用整数像素，严禁小数像素导致文字发糊',
  );

  // 花鉴纯白无影植物志 + 无框纯字轻筛行（方案 A）+ 单花详情去灰盒与剧毒去重 + 全仓组件零 WXSS 标签选择器守卫
  const huajianWxml = read('components/tab-huajian/index.wxml');
  const huajianWxss = read('components/tab-huajian/index.wxss');
  const topNavWxss = read('components/top-nav/index.wxss');
  assert.ok(
    huajianWxml.includes('搜花名、花语、颜色、养宠…')
      && huajianWxml.includes('quick-filter-wrap')
      && huajianWxml.includes('quick-chip')
      && !huajianWxml.includes('quick-pill')
      && huajianWxml.includes('quick-color-dot')
      && huajianWxml.includes('aria-pressed="{{quickFilter === item.key}}"')
      && huajianWxml.includes('aria-pressed="{{colorFamily === item.key}}"')
      && huajianWxml.includes('class="sample-img"')
      && !huajianWxml.includes('wall-count'),
    '花鉴列表须移除顶部统计行与旧药丸，使用纯白标本类选择器与无框纯字轻筛横滑条',
  );
  assert.ok(!huajianWxss.includes('24rpx'), '花鉴首页样式禁止残留 24rpx，须统一使用 px');
  assert.match(huajianWxss, /\.sample\s*\{[^}]*background-color:\s*var\(--bg\);/s,
    '花鉴单花标本必须采用纯白画布 #FFFFFF（严禁回退灰底方盒）');
  assert.match(huajianWxss, /\.wall\s*\{[^}]*padding:\s*0 16px;/s,
    '花鉴三列网格左右留白须与顶栏 16px 对齐');
  assert.doesNotMatch(huajianWxss, /\.quick-filter-scroll\s*\{[^}]*mask-image/s,
    '花鉴轻筛横滑 scroll-view 禁止直接使用 mask-image');
  assert.match(huajianWxss, /\.quick-filter-wrap::after\s*\{[^}]*pointer-events:\s*none;/s,
    '花鉴轻筛右缘柔化须由外层非滚动容器 ::after 渲染');
  assert.match(
    huajianWxss,
    /\.catalog-page \.quick-filter-bar\s*\{[^}]*height:\s*44px;[^}]*background:\s*transparent;/s,
    '花鉴轻筛栏须限定在 .catalog-page 下，保持 44px 无裁切高度与透明自然融合',
  );
  assert.match(
    huajianWxss,
    /\.catalog-page \.quick-chip\s*\{[^}]*background:\s*transparent;[^}]*border:\s*none;[^}]*border-radius:\s*0;[^}]*font-size:\s*var\(--text-sm\);[^}]*color:\s*var\(--meta\);/s,
    '花鉴轻筛项须为无框透明底纯字（方案 A），彻底移除药丸底框与边框',
  );
  assert.match(
    huajianWxss,
    /\.catalog-page \.quick-chip::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*-(?:[89]|1\d)px -(?:1\d|2\d)px;/s,
    '花鉴轻筛项须通过 ::before 隐形扩展至 >= 44x44px 触控热区',
  );
  assert.match(
    huajianWxss,
    /\.catalog-page \.quick-chip\.active\s*\{[^}]*color:\s*var\(--fg\);[^}]*font-weight:\s*600;[^}]*background:\s*transparent;/s,
    '花鉴轻筛激活项须保持无框透明底与深紫墨黑文字，严禁退回实心黑药丸',
  );
  assert.match(
    huajianWxss,
    /\.catalog-page \.quick-chip\.active::after\s*\{[^}]*width:\s*12px;[^}]*height:\s*1\.5px;[^}]*background-color:\s*var\(--fg\);/s,
    '花鉴轻筛激活项须通过 ::after 绘制 12px x 1.5px 圆角短底线',
  );
  assert.doesNotMatch(huajianWxss, /\.quick-pill\b/, '花鉴轻筛禁止残留旧 .quick-pill 药丸类名');
  assert.doesNotMatch(huajianWxss, /(?:^|\n)\s*\.quick-(?:filter|chip|divider)\b/,
    '花鉴轻筛样式须严格限定在 .catalog-page 作用域下');
  assert.doesNotMatch(
    huajianWxss,
    /\.quick-chip[^{]*\{[^}]*(?:--flora-cta-bg|--flora-disabled-bg|--surface-warm|#000\b|#000000\b)/si,
    '花鉴轻筛禁止退回实心黑药丸、重灰底胶囊或纯黑 #000',
  );
  assert.match(speciesWxss, /\.specimen-box\s*\{[^}]*width:\s*100%;[^}]*background-color:\s*var\(--bg\);/s,
    '单花详情标本展台必须为全宽纯白无界画廊舞台');
  assert.ok(
    speciesWxml.includes("petPillLabel && petTone !== 'danger'")
      && speciesWxml.includes('title="{{navTitle}}"')
      && speciesWxml.includes('wx:if="{{related.length || relatedLoading || relatedFailed}}"')
      && !speciesWxml.includes('单花图鉴百科')
      && !speciesWxml.includes('暂无关联花束')
      && !speciesWxml.includes('<flora-watermark')
      && !read('pkg-tiaohua/components/overlay-species-detail/index.json').includes('flora-watermark'),
    '单花详情须满足顶栏滚动淡入花名、剧毒单行不重复、空关联整块隐藏且保持纯白无水印',
  );
  assert.match(topNavWxss, /\.back-circle\s*\{[^}]*rgba\(11,\s*5,\s*29,\s*0\.08\)/s,
    'top-nav 返回圈描边须可见，防纯白顶栏隐形');

  // 「我的」极简私人花册 + 设置弹窗收纳重看四季开屏 + 「花艺名片/编辑资料」拆离与 Canvas 1:1 所见即所得守卫
  const wodeWxml = read('components/tab-wode/index.wxml');
  const wodeWxss = read('components/tab-wode/index.wxss');
  const wodeJson = JSON.parse(read('components/tab-wode/index.json'));
  const settingsWxml = read('pkg-wode/components/settings-sheet/index.wxml');
  const profileEditWxml = read('pkg-wode/pages/profile-edit/index.wxml');
  const namecardCanvasSrc = read('pkg-wode/utils/namecard-canvas.' + extension);
  assert.equal(wodeJson.usingComponents?.['bouquet-card'], '/components/bouquet-card/index',
    'tab-wode 必须注册并复用高定 bouquet-card');
  assert.ok(
    wodeWxml.includes('<bouquet-card')
      && wodeWxml.includes('bind:tap="onOpenBouquet"')
      && wodeWxml.includes('分享花艺名片')
      && wodeWxml.includes('profile-edit-link')
      && wodeWxml.includes('binderror="onAvatarError"')
      && wodeWxml.includes('profileAvatarFallback')
      && wodeWxml.includes('{{savedTotal}} 款')
      && !wodeWxml.includes('重看开屏动画')
      && !wodeWxml.includes('花束卡 ›'),
    'tab-wode 须复用 bouquet-card、移走底部重看开屏并完整保留头像与失效收藏计数兜底',
  );
  assert.ok(
    !wodeWxss.includes('24rpx')
      && wodeWxss.includes('bottom: -8px')
      && wodeWxss.includes('calc(100% - 16px)')
      && /\.settings-pill\s*\{[^}]*rgba\(11,\s*5,\s*29,\s*0\.08\)/s.test(wodeWxss),
    'tab-wode 须零 24rpx、修补设置圆圈可见描边并收紧滚动态 me-veil 防切字',
  );
  assert.ok(
    settingsWxml.includes('重看四季开屏') && settingsWxml.includes('bindtap="replaySplash"'),
    '设置弹窗须收纳重看四季开屏入口',
  );
  assert.ok(
    !profileEditWxml.includes('seg-wrap')
      && !profileEditWxml.includes('seg-bar')
      && !profileEditWxml.includes('flora-top-wash')
      && profileEditWxml.includes('slot="right"')
      && profileEditWxml.includes('轻点更换头像')
      && profileEditWxml.includes('disabled="{{saving || !dirty}}"')
      && profileEditWxml.includes('binderror="onAvatarError"')
      && profileEditWxml.includes('binderror="onDraftAvatarError"'),
    'profile-edit 须拆离分段槽与外层流雾、居中头像并置轻未修改保存按钮，同时完整保留头像 binderror 兜底',
  );
  assert.ok(
    !profileEditWxss.includes('dashed')
      && !profileEditWxss.includes('--flora-border-input')
      && profileEditWxss.includes('border: 1.5px solid transparent')
      && profileEditWxss.includes('width: 76px')
      && profileEditWxss.includes('.action-soft')
      && /\.seal\s*\{[^}]*rgba\(11,\s*5,\s*29,\s*0\.12\)/s.test(profileEditWxss),
    'profile-edit 须去输入硬框、撤双层虚线圆章、减重存相册按钮并居中 76px 头像',
  );
  assert.ok(
    namecardCanvasSrc.includes('arcTo(')
      && namecardCanvasSrc.includes('.clip()')
      && namecardCanvasSrc.includes('inkSecondary')
      && !namecardCanvasSrc.includes('setLineDash'),
    'namecard-canvas 须补齐三联图圆角裁切、次要灰字色并移除虚线圆章',
  );

  // 花束卡无界纯白 + 柔灰存相册 + 4 大二级页高定精修守卫（TS 源码与 Cloud 扁平 JS 包同口径验证）
  const searchWxml = read('pkg-tiaohua/components/overlay-search/index.wxml');
  const searchWxss = read('pkg-tiaohua/components/overlay-search/index.wxss');
  const searchSrc = read('pkg-tiaohua/components/overlay-search/index.' + extension);
  const recipeSrc = read('pkg-tiaohua/components/overlay-recipe-card/index.' + extension);
  assert.ok(
    searchSrc.includes('搜花束、花材、送礼…')
      && searchSrc.includes('搜花名、花语、养宠…')
      && !searchWxml.includes('<top-nav')
      && searchWxml.includes('最近搜索')
      && searchWxml.includes('onClearHistory')
      && searchWxml.includes('onLoadMoreBouquets')
      && searchWxml.includes('res-thumb--species')
      && searchWxml.includes('flora-ico-home'),
    '全局搜索须统一浮层与冷启顶栏、精简占位词、接入最近搜索与续载分页并回归单花纯白标本',
  );
  assert.match(searchWxss, /\.search-box\.search-box--inplace\s*\{[^}]*height:\s*32px;/s,
    '全局搜索紧凑顶栏必须使用双类覆写锁定 32px，与首页搜索条 1:1 同高');
  assert.match(searchWxss, /\.go-btn\.go-btn--inplace\s*\{[^}]*background-color:\s*var\(--flora-accent-iris-soft\);[^}]*color:\s*var\(--fg\);/s,
    '全局搜索顶栏搜索钮须与方案 E1 同源采用柔雾淡鸢尾轻胶囊');
  assert.match(searchWxss, /\.res-thumb\.res-thumb--species\s*\{[^}]*background-color:\s*var\(--bg\);/s,
    '全局搜索单花缩略图须回归纯白无影画布');
  assert.ok(
    pickerWxml.includes('scroll-into-view="{{activeRecipientScrollId}}"')
      && pickerWxml.includes('scroll-into-view="{{activeColorScrollId}}"')
      && pickerWxml.includes('scroll-into-view="{{activeFormScrollId}}"')
      && pickerWxml.includes('singleRelaxOptions')
      && pickerWxml.includes('onRelaxSingleFilter')
      && pickerWxml.includes('已锁定猫狗友好')
      && pickerWxml.includes('wx:if="{{canRelaxFilters}}"')
      && pickerWxml.includes('<flora-watermark'),
    '灵感挑花须接入 3 排自动定位、0 束单项松绑、锁定猫狗友好徽标、隐藏无效放宽按钮及右下微水印',
  );
  const forbiddenLegacyHex = /#(?:F1EEF5|7A7387|F6F5F8|261E33|EBF7F0|1F6B45|6E687B)\b/i;
  assert.doesNotMatch(pickerWxss, forbiddenLegacyHex, '灵感挑花样式禁止残留非规范硬编码杂色');
  assert.doesNotMatch(collectionWxss, forbiddenLegacyHex, '专题页样式禁止残留非规范硬编码杂色');
  assert.ok(
    detailWxml.includes("pet && pet.tone === 'success'")
      && detailWxml.includes("pet && pet.tone !== 'success' && pet.compactText")
      && detailWxml.includes('detail-sheet {{scrolled ? \'is-scrolled\' : \'\'}}')
      && detailWxml.includes('flora-ico-home')
      && detailWxml.includes('id="bouquetPreviewCanvas"')
      && detailWxml.includes('lazy-load="{{true}}"'),
    '花束详情须单一收敛养宠提示、滚动展平圆角、兼容冷启回首页、配料懒加载并挂离屏水印画布',
  );
  assert.match(detailWxss, /\.stem-thumb\s*\{[^}]*background-color:\s*var\(--bg\);/s,
    '花束详情所用花材单花缩略图须为纯白无影画布');
  assert.match(detailWxss, /\.detail-back-hit\s*\{[^}]*margin-left:\s*-6px;/s,
    '花束详情左上返回键须对齐全站 top-nav 零 6px 跳动');
  assert.ok(
    recipe.includes('class="action-soft"')
      && !recipe.includes('flora-cta-outline')
      && recipe.includes('wx:if="{{recipe.vaseLife}}"')
      && recipeSrc.includes('花束卡已保存')
      && !recipeSrc.includes('花束卡已存入相册'),
    '花束卡须采用柔灰存相册按钮、防截断 6 字 Toast 与花期判空',
  );
  assert.match(recipeWxss, /\.recipe-ticket\s*\{[^}]*border:\s*none;[^}]*box-shadow:\s*none;/s,
    '花束卡预览须为彻底无界纯白画报，与导出画布 1:1 视觉同构');
  assert.match(recipeWxss, /\.pic-tag\s*\{[^}]*background:\s*rgba\(11,\s*5,\s*29,\s*0\.56\);/s,
    '花束卡左下「成品参考」胶囊须柔化为半透明深色磨砂 rgba(11, 5, 29, 0.56)');
  assert.ok(
    canvas.includes("500 14px sans-serif")
      && canvas.includes("rgba(11, 5, 29, 0.56)")
      && canvas.includes("compactRecipeSizeSpec")
      && canvas.includes("fitOneLine(ctx, '灵感参考配方 · 可按当日鲜切微调'"),
    '花束卡离屏导图须同步半透磨砂「成品参考」、精简长尺寸保 cm、中粗快读并锁定页脚单行防裁底',
  );
  assert.ok(
    topNavWxml.includes("isRootPage ? '回到挑花首页' : '返回上一页'")
      && topNavWxml.includes("isRootPage ? 'back-home' : 'back-chev'"),
    'top-nav 须在冷启单页态自动切换回首页小房子图标',
  );

  // 开屏跳过按钮规范收口 + 登录页极简画册对齐版 + 双协议高定排版与无障碍收口守卫
  const splashWxss = read('components/flora-splash/index.wxss');
  assert.match(
    splashWxss,
    /\.splash-skip\s*\{[^}]*padding:\s*6px 14px;[^}]*border-radius:\s*var\(--radius-pill\);[^}]*border:\s*1px solid rgba\(11,\s*5,\s*29,\s*0\.14\);[^}]*color:\s*var\(--fg-2\);[^}]*font-size:\s*var\(--text-xs\);/s,
    'flora-splash 跳过胶囊须使用标准 px、var(--radius-pill)、var(--fg-2) 与 var(--text-xs)',
  );
  assert.doesNotMatch(splashWxss, /font-size:\s*\d+(?:\.\d+)?rpx/, 'flora-splash 禁止出现 rpx 字号');

  const loginWxml = read('pkg-wode/pages/login/index.wxml');
  const loginWxss = read('pkg-wode/pages/login/index.wxss');
  const legalWxml = read('pkg-wode/pages/legal/index.wxml');
  const legalWxss = read('pkg-wode/pages/legal/index.wxss');
  assert.ok(
    loginWxml.includes('轻点选择头像')
      && loginWxml.includes('login-skeleton')
      && loginWxml.includes('account-avatar--fallback')
      && loginWxml.includes('profileInitial')
      && !loginWxml.includes('正在读取资料')
      && !loginWxml.includes('brand-squircle')
      && !loginWxml.includes('benefits'),
    '登录页须完成极简画册对齐、骨架态升级与首字头像兜底',
  );
  assert.ok(
    !loginWxss.includes('--flora-border-input')
      && loginWxss.includes('padding: 20px 16px')
      && loginWxss.split('.login-body {').length === 2,
    '登录页须合并 .login-body、对齐 16px 左右边距并移除硬边框令牌',
  );
  assert.ok(
    legalWxml.includes('bordered="{{scrolled}}"')
      && legalWxml.includes('aria-role="tablist"')
      && legalWxml.includes('aria-role="tab"')
      && legalWxml.includes('aria-selected="{{doc === \'terms\'}}"')
      && legalWxml.includes('版本 {{policyVersion}} · 更新日期 {{updatedAt}}')
      && legalWxml.includes('class="feedback-cta"')
      && legalWxml.includes('open-type="feedback"')
      && !legalWxml.includes('flora-cta-outline'),
    '双协议页须接入滚动态顶栏、无障碍标签页语义、版本日期行与柔灰意见反馈胶囊',
  );
  assert.ok(
    legalWxss.includes('padding: 16px 16px')
      && legalWxss.split('.legal-body {').length === 2
      && /\.legal-page \.feedback-cta\s*\{[^}]*height:\s*52px;[^}]*border-radius:\s*var\(--radius-pill\);[^}]*background-color:\s*var\(--surface-warm\);/s.test(legalWxss),
    '双协议页须合并 .legal-body、对齐 16px 左右边距并采用 52px 柔灰无边框胶囊按钮',
  );

  // 推荐交互接线、合规开关、隐私政策补句、挑花下拉刷新与专题顶栏极轻换一批守卫
  const settingsWxss = read('pkg-wode/components/settings-sheet/index.wxss');
  const settingsSrc = read('pkg-wode/components/settings-sheet/index.' + extension);
  const aiBanned = /AI\s*推荐|大模型|人工智能/;
  assert.doesNotMatch(tiaohuaWxml + collectionWxml + settingsWxml + legalSrc, aiBanned, '全站文案与模板禁止出现 AI 禁词');
  for (const token of [
    'refresher-enabled="{{true}}"',
    'refresher-default-style="none"',
    'refresher-triggered="{{isRefreshing}}"',
    'refresher-threshold="{{52}}"',
    'bindrefresherrefresh="onPullRefresh"',
    'bindrefresherrestore="onPullRefreshRestore"',
    'slot="refresher"',
    '松手换一批新花',
    '正在换新花…',
  ]) {
    assert.ok(tiaohuaWxml.includes(token), 'tab-tiaohua 缺少下拉刷新标记 ' + token);
  }
  assert.ok(
    collectionWxml.includes('slot="right"')
      && collectionWxml.includes('bindtap="onShuffleBatch"')
      && collectionWxml.includes('aria-label="换一批"')
      && !collectionWxml.includes('refresher-enabled'),
    'overlay-collection 须使用 top-nav 右侧换一批微图标且严禁在 collection-scroll 启用 refresher-enabled',
  );
  assert.match(collectionWxss, /\.nav-refresh-hit\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/s,
    '专题页换一批微图标触控热区须 >= 44x44px');
  assert.ok(
    settingsWxml.includes('个性化花礼排序')
      && settingsWxml.includes('按本机浏览偏好与时令优化顺序，关闭后仅按时令打散')
      && settingsWxml.includes('bindtap="onTogglePersonalization"')
      && settingsWxml.includes('aria-role="switch"')
      && settingsWxml.includes('flora-switch')
      && settingsWxss.includes('.flora-switch')
      && settingsSrc.includes('已关闭个性化')
      && settingsSrc.includes('已开启个性化'),
    'settings-sheet 须完整接入「个性化花礼排序」合规开关行与轻提示',
  );
  assert.match(settingsWxss, /\.sheet\s*\{[^}]*padding:\s*10px 16px\b/s,
    '账号与设置浮层左右内边距须统一为 16px');
  assert.match(settingsWxss, /\.season-pills\s*\{[^}]*padding:\s*3px;[^}]*background:\s*var\(--surface-warm\);/s,
    '四季流雾分段器槽位须统一为柔灰槽 #F6F6F8 + 3px 内边距');
  assert.match(settingsWxss, /\.season-pill\.active\s*\{[^}]*background:\s*var\(--surface\);[^}]*color:\s*var\(--fg\);[^}]*font-weight:\s*600;[^}]*box-shadow:\s*var\(--flora-shadow-card\);/s,
    '四季流雾分段器选中态须统一为纯白浮雕块 + 轻投影 + 600 墨字');
  assert.ok(
    legalSrc.includes('本机浏览偏好排序与防重记录仅保存在你的设备本地，不上传服务器；你可在「账号与设置」中随时关闭「个性化花礼排序」，或通过「清除本地缓存」一键重置。'),
    '隐私政策「存储、保留与清理」段须包含个性化花礼排序本地说明句',
  );

  // 用户意见反馈页、双入口与隐私合规守卫
  const feedbackWxml = read('pkg-wode/pages/feedback/index.wxml');
  const feedbackWxss = read('pkg-wode/pages/feedback/index.wxss');
  const feedbackPageSrc = read('pkg-wode/pages/feedback/index.' + extension);
  const feedbackSvcSrc = read('pkg-wode/services/feedback.' + extension);
  const feedbackBundle = feedbackWxml + feedbackWxss + feedbackPageSrc + feedbackSvcSrc;
  assert.ok(
    feedbackWxml.includes('1 对 1 写给 Flora，不公开展示')
      && feedbackWxml.includes('联系方式（选填）')
      && feedbackWxml.includes('信已收到，谢谢你写信给 Flora')
      && feedbackWxml.includes('aria-pressed'),
    '反馈页 WXML 须完整包含 3 段式极简表单、无障碍属性与回执态文案',
  );
  assert.ok(
    settingsSrc.includes('/pkg-wode/pages/feedback/index')
      && wodeWxml.includes('有想法？写信给 Flora ›')
      && wodeWxml.includes('bindtap="onOpenFeedback"'),
    '账号与设置及「我的」底部均须接入写信给 Flora 入口',
  );
  assert.match(
    feedbackWxss,
    /\.feedback-page \.submit-bar \.flora-cta-primary\.submit-btn\[disabled\]\s*\{[^}]*background-color:\s*var\(--flora-disabled-bg\);[^}]*color:\s*var\(--flora-disabled-fg\);[^}]*opacity:\s*1;/s,
    '意见反馈页禁用态主按钮须以更高非标签权重压过 app.wxss 并重置 opacity: 1',
  );
  assert.match(
    profileEditWxss,
    /\.profile-page \.edit-stage \.actions \.flora-cta-primary\.action-main\[disabled\]\s*\{[^}]*background-color:\s*var\(--flora-disabled-bg\);[^}]*color:\s*var\(--flora-disabled-fg\);[^}]*opacity:\s*1;/s,
    '编辑资料页禁用态主按钮须限定 .edit-stage 以更高非标签权重压过 app.wxss 并重置 opacity: 1',
  );
  assert.doesNotMatch(feedbackBundle, /getPhoneNumber|getSystemInfoSync|AI\s*客服|AI\s*推荐|大模型|人工智能|留言墙|售后退款/, '反馈页与服务禁止出现违规 API 或禁词');

  // 5 大专题轻筛、搜索默认热词与小程序物理形态口径零旧词残留守卫
  const legacyDisplayTermRe = /迷你小束|韩式手捧|法式自然|瓶插桌花|精致礼器|手捧花束|抱桶花盒|瓶插花篮/;
  const catalogConstSrc = read('config/catalog-constants.' + extension);
  const collectionSvcSrc = read('pkg-tiaohua/services/collection.' + extension);
  const searchCompSrc = read('pkg-tiaohua/components/overlay-search/index.' + extension);
  const subFormTabsBlock = catalogConstSrc.match(/SUB_FORM_TABS_BY_PRIMARY(?::[^=]+)?\s*=\s*\{[\s\S]*?\n\};/);
  assert.ok(subFormTabsBlock, '应存在 SUB_FORM_TABS_BY_PRIMARY 定义');
  assert.doesNotMatch(subFormTabsBlock[0], legacyDisplayTermRe, 'SUB_FORM_TABS_BY_PRIMARY 禁止残留旧形态展示词');
  assert.ok(
    subFormTabsBlock[0].includes("'小束'") && subFormTabsBlock[0].includes("'中束'") && subFormTabsBlock[0].includes("'大束'")
      && !subFormTabsBlock[0].includes("'手捧'") && !subFormTabsBlock[0].includes("'标准'") && !subFormTabsBlock[0].includes("'巨型'"),
    'SUB_FORM_TABS_BY_PRIMARY.bouquet 须统一为 小束 / 中束 / 大束',
  );
  const primaryTabsBlock = catalogConstSrc.match(/PRIMARY_FORM_SHORT_LABEL(?::[^=]+)?\s*=\s*\{[\s\S]*?\n\};/);
  assert.ok(primaryTabsBlock, '应存在 PRIMARY_FORM_SHORT_LABEL 定义');
  assert.doesNotMatch(primaryTabsBlock[0], legacyDisplayTermRe, 'PRIMARY_FORM_TABS 禁止残留旧形态展示词');
  const colSubTabsBlock = collectionSvcSrc.match(/COLLECTION_SUB_TABS(?::[^=]+)?\s*=\s*\{[\s\S]*?\n\};/);
  assert.ok(colSubTabsBlock, '应存在 COLLECTION_SUB_TABS 定义');
  assert.doesNotMatch(colSubTabsBlock[0], legacyDisplayTermRe, '5 大专题轻筛 COLLECTION_SUB_TABS 禁止残留旧形态展示词');
  assert.ok(!collectionSvcSrc.includes('PET_GROUP') && !collectionSvcSrc.includes('dailyGroup'), '专题服务须彻底移除旧 PET_GROUP 与 dailyGroup');
  const hotQueriesMatch = searchCompSrc.match(/hotQueries:\s*\[[^\]]+\]/);
  assert.ok(hotQueriesMatch, '搜索组件应定义 hotQueries');
  assert.doesNotMatch(hotQueriesMatch[0], legacyDisplayTermRe, '搜索默认热词禁止残留旧形态展示词');
  assert.ok(hotQueriesMatch[0].includes("'花束'"), '搜索默认热词首项须为「花束」');

  // 全仓自定义组件及目标页面 WXSS 零标签选择器守卫（防回归微信小程序黄色 WXSS 警告）
  const tagSelectorRe = /(?:^|[\s,>+~])(view|text|image|button|input|textarea|scroll-view|navigator|canvas|video|icon|label|form|picker|switch|slider)\b/;
  const checkedPageWxss = new Set([
    'pkg-wode/pages/login/index.wxss',
    'pkg-wode/pages/legal/index.wxss',
    'pkg-wode/pages/feedback/index.wxss',
    'pkg-wode/pages/profile-edit/index.wxss',
  ]);
  for (const rel of fs.readdirSync(root, { recursive: true })) {
    if (!rel.endsWith('.wxss')) continue;
    const normRel = rel.replace(/\\/g, '/');
    const jsonFile = path.join(root, rel.replace(/\.wxss$/, '.json'));
    let isComponent = false;
    if (fs.existsSync(jsonFile)) {
      try { isComponent = JSON.parse(fs.readFileSync(jsonFile, 'utf8')).component === true; } catch { isComponent = false; }
    }
    if (!isComponent && !checkedPageWxss.has(normRel)) continue;
    const wxssContent = read(rel).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const block of wxssContent.split('}')) {
      const idx = block.indexOf('{');
      if (idx < 0) continue;
      const selector = block.slice(0, idx).trim();
      if (!selector || selector.startsWith('@')) continue;
      assert.doesNotMatch(selector, tagSelectorRe, `${normRel} WXSS 禁止使用标签选择器: ${selector}`);
    }
  }
}

module.exports = { checkMiniUi };
