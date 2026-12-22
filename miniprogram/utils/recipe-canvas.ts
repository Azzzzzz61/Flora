import { BRAND_ASSETS, resolveMediaUrl } from '../config/media';
import type { BouquetRecipeCard } from '../types/bouquet';
import { CANVAS_COLORS, CANVAS_DPR } from './canvas-tokens';

/**
 * Canvas 2D 高清花束卡导出规格与绘制工具
 *
 * 设计红线对齐（DESIGN.md & tiaohua.html S07 / wode.html S02）：
 * - 纯白卡片底 #FFFFFF，中性图底 #F6F6F8（绝不刷粉）
 * - 深紫墨黑文字 #0B051D（绝不用纯黑 #000000）
 * - 眉标带官方 flora-icon.png，落款带 flora-wordmark-cn.png + flora-wordmark-en.png
 */

export const RECIPE_CANVAS_SPEC = {
  logicalWidth: 375,
  logicalHeight: 660,
  pixelRatio: CANVAS_DPR,
  colors: {
    canvas: CANVAS_COLORS.canvas,
    surfaceSubtle: CANVAS_COLORS.surfaceSubtle,
    surfaceBlush: CANVAS_COLORS.surfaceBlush,
    inkPrimary: CANVAS_COLORS.inkPrimary,
    inkSecondary: CANVAS_COLORS.inkSecondary,
    borderHairline: CANVAS_COLORS.borderHairline,
    successBg: CANVAS_COLORS.successBg,
    successFg: CANVAS_COLORS.successFg,
    warningBg: CANVAS_COLORS.warningBg,
    warningFg: CANVAS_COLORS.warningFg,
    errorBg: CANVAS_COLORS.errorBg,
    errorFg: CANVAS_COLORS.errorFg,
  },
  brandAssets: BRAND_ASSETS,
} as const;

export interface RecipeCanvasExportResult {
  readonly tempFilePath: string;
  readonly width: number;
  readonly height: number;
}

/** 花束卡养宠标签（由花束 petSafe 与花材明细映射而来，页面预览与导出图同口径） */
export interface RecipeCanvasPetTag {
  readonly tone: 'success' | 'warn' | 'danger';
  readonly short: string;
}

export interface RecipeCanvasOptions {
  readonly pet?: RecipeCanvasPetTag | null;
}

/**
 * 校验并整理用于 Canvas 2D 绘制的本地或远端图片路径清单
 */
export function getRecipeCardImageUrls(recipe: BouquetRecipeCard): {
  readonly coverUrl: string;
  readonly brandIconUrl: string;
  readonly brandIconMonoUrl: string;
  readonly wordmarkCnUrl: string;
  readonly wordmarkEnUrl: string;
} {
  return {
    coverUrl: resolveMediaUrl(recipe.coverImageKey),
    brandIconUrl: resolveMediaUrl(BRAND_ASSETS.icon),
    brandIconMonoUrl: resolveMediaUrl(BRAND_ASSETS.iconMono),
    wordmarkCnUrl: resolveMediaUrl(BRAND_ASSETS.wordmarkCn),
    wordmarkEnUrl: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
  };
}

/** 预览、文字清单和导出图片使用同一组定制信息。 */
export function getRecipeNotes(recipe: BouquetRecipeCard): string[] {
  return [
    recipe.budget.trim() && '预算：' + recipe.budget.trim(),
    recipe.pickupTime.trim() && '取花时间：' + recipe.pickupTime.trim(),
    recipe.customNote.trim() && '备注：' + recipe.customNote.trim(),
  ].filter(Boolean);
}

function cleanSummaryField(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/**
 * 将花束卡转为可读纯文本（保留导出签名，供极端低端机降级发送给花店）
 */
export function formatRecipePlainText(recipe: BouquetRecipeCard): string {
  const lines: string[] = [
    `【芙洛拉 Flora · 花束卡】`,
    `款式：${recipe.name}（${recipe.sizeSpec}）`,
  ];
  const main = cleanSummaryField(recipe.recipeSummary.main);
  const secondary = cleanSummaryField(recipe.recipeSummary.secondary);
  const foliage = cleanSummaryField(recipe.recipeSummary.foliage);
  if (main) lines.push(`主花：${main}`);
  if (secondary) lines.push(`配花：${secondary}`);
  if (foliage) lines.push(`叶材：${foliage}`);
  lines.push(`花期：${recipe.vaseLife}`);
  if (recipe.greeting.trim()) {
    lines.push(`贺卡语：「${recipe.greeting.trim()}」`);
  }
  lines.push('灵感参考配方，实际花材可交由花店按当日鲜切微调 · 由 芙洛拉 Flora 生成');
  return lines.join('\n');
}

type Context = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;
type Photo = WechatMiniprogram.Image;
const colors = RECIPE_CANVAS_SPEC.colors;

async function loadImage(canvas: WechatMiniprogram.Canvas, url?: string): Promise<Photo | null> {
  if (!url) return null;
  try {
    const path = /^https?:\/\//i.test(url)
      ? await new Promise<string>((resolve, reject) => wx.getImageInfo({
        src: url, success: info => resolve(info.path), fail: reject,
      }))
      : url;
    return await new Promise<Photo | null>((resolve) => {
      const image = canvas.createImage();
      image.onload = () => resolve(image.width && image.height ? image : null);
      image.onerror = () => resolve(null);
      image.src = path;
    });
  } catch {
    return null;
  }
}

function roundedPath(ctx: Context, x: number, y: number, w: number, h: number, radius: number) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function box(ctx: Context, x: number, y: number, w: number, h: number, r: number, color: string) {
  roundedPath(ctx, x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}

const NO_START = /^[，。、；：！？」』）》〉…—·]/;

function wrap(ctx: Context, text: string, width: number): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n').flatMap(paragraph => {
    const lines: string[] = [];
    let line = '';
    const pushLine = (nextPiece: string) => {
      const chars = Array.from(line);
      if (NO_START.test(nextPiece) && chars.length > 1) {
        const carry = chars.pop()!;
        lines.push(chars.join(''));
        line = carry;
      } else {
        lines.push(line);
        line = '';
      }
    };
    // Keep words together when possible, splitting long unbroken words by code point.
    for (const token of paragraph.match(/[a-zA-Z0-9]+|./gu) || []) {
      if (line && ctx.measureText(line + token).width > width) {
        pushLine(token);
      }
      for (const char of token) {
        if (line && ctx.measureText(line + char).width > width) {
          pushLine(char);
        }
        line += char;
      }
    }
    return [...lines, line];
  });
}

function fitImage(ctx: Context, image: Photo, x: number, y: number, w: number, h: number) {
  const scale = Math.min(w / image.width, h / image.height);
  const dw = image.width * scale;
  const dh = image.height * scale;
  ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/** 单行放不下时末尾加省略号，保证不折行 */
function fitOneLine(ctx: Context, text: string, width: number, font: string): string {
  ctx.font = font;
  if (ctx.measureText(text).width <= width) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
  return chars.join('') + '…';
}

function coverImage(ctx: Context, image: Photo, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / image.width, h / image.height);
  const dw = image.width * scale;
  const dh = image.height * scale;
  ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function photoBox(
  ctx: Context,
  image: Photo | null,
  x: number,
  y: number,
  w: number,
  h: number,
  wmIcon?: Photo | null,
  wmEn?: Photo | null,
) {
  ctx.save();
  box(ctx, x, y, w, h, 12, colors.surfaceSubtle);
  ctx.clip();
  if (image) {
    coverImage(ctx, image, x, y, w, h);
  }
  box(ctx, x + 8, y + h - 28, 60, 20, 10, colors.inkPrimary);
  ctx.font = '11px sans-serif';
  ctx.fillStyle = colors.canvas;
  ctx.fillText('成品参考', x + 16, y + h - 24);
  if (wmIcon || wmEn) {
    ctx.save();
    ctx.globalAlpha = 0.28;
    const enH = 14;
    const enW = wmEn ? (wmEn.width / wmEn.height) * enH : 0;
    const icoH = 18;
    const icoW = wmIcon ? (wmIcon.width / wmIcon.height) * icoH : 0;
    const gap = wmIcon && wmEn ? 4 : 0;
    const rightEdge = x + w - 10;
    const bottomEdge = y + h - 8;
    if (wmEn) {
      fitImage(ctx, wmEn, rightEdge - enW, bottomEdge - enH, enW, enH);
    }
    if (wmIcon) {
      const icoX = rightEdge - enW - gap - icoW;
      fitImage(ctx, wmIcon, icoX, bottomEdge - icoH, icoW, icoH);
    }
    ctx.restore();
  }
  ctx.restore();
}

export async function renderRecipeCardToTempFile(
  canvas: WechatMiniprogram.Canvas, recipe: BouquetRecipeCard, options: RecipeCanvasOptions = {},
): Promise<RecipeCanvasExportResult> {
  const urls = getRecipeCardImageUrls(recipe);
  const [cover, icon, iconMono, cn, en] = await Promise.all([
    urls.coverUrl, urls.brandIconUrl, urls.brandIconMonoUrl, urls.wordmarkCnUrl, urls.wordmarkEnUrl,
  ].map(url => loadImage(canvas, url)));
  if (!cover) throw new Error('花束卡图片加载失败');

  const ctx = canvas.getContext('2d');
  const width = RECIPE_CANVAS_SPEC.logicalWidth;
  const left = 16;
  const inner = width - left * 2;
  const right = width - left;
  // Measure before resizing the backing store. Paint the same measured lines afterward.
  const paint: Array<() => void> = [];
  function panel(x: number, y: number, w: number, h: number, r: number, color: string) {
    paint.push(() => box(ctx, x, y, w, h, r, color));
  }
  function paragraph(value: string, x: number, y: number, w: number, font: string,
    leading: number, color: string = colors.inkPrimary, align: 'left' | 'right' = 'left') {
    ctx.font = font;
    const lines = wrap(ctx, value, w);
    paint.push(() => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      lines.forEach((line, i) => ctx.fillText(line, x, y + i * leading));
      ctx.textAlign = 'left';
    });
    return lines.length * leading;
  }

  if (icon) paint.push(() => fitImage(ctx, icon, left, 14, 20, 20));
  // 页眉：按实测品牌字宽计算尺寸列，放不下先缩到 11px，仍不够则单行省略，绝不折行。
  const brandFont = 'bold 13px sans-serif';
  ctx.font = brandFont;
  const brandW = 26 + Math.ceil(ctx.measureText('芙洛拉 · 花束卡').width);
  paragraph('芙洛拉 · 花束卡', left + 26, 17, brandW - 24, brandFont, 18);
  const sizeW = inner - brandW - 12;
  ctx.font = '12px sans-serif';
  const sizeFont = ctx.measureText(recipe.sizeSpec).width <= sizeW ? '12px sans-serif' : '11px sans-serif';
  paragraph(fitOneLine(ctx, recipe.sizeSpec, sizeW, sizeFont), right, 17, sizeW + 1, sizeFont, 16,
    colors.inkSecondary, 'right');
  // 页眉底线（与页面预览 .ticket-top-band 1px #EFEBF2 细线对齐）
  const headerRuleY = 17 + 18 + 12;
  paint.push(() => box(ctx, left, headerRuleY, inner, 1, 0, colors.borderHairline));
  const photoY = headerRuleY + 13;
  const photoW = inner;
  const photoH = 248;
  paint.push(() => {
    photoBox(ctx, cover, left, photoY, photoW, photoH, iconMono, en);
  });

  const titleY = photoY + photoH + 14;
  let y = titleY + Math.max(24, paragraph(recipe.name, left, titleY, inner, 'bold 17px sans-serif', 24)) + 14;

  const summary = recipe.recipeSummary;
  const summaryRows = ([['主花', summary.main], ['配花', summary.secondary], ['叶材', summary.foliage]] as const)
    .map(([label, value]) => [label, cleanSummaryField(value)] as const)
    .filter(([, value]) => Boolean(value));
  if (summaryRows.length > 0) {
    const rowsTop = y;
    const backgroundIndex = paint.length;
    y += 12;
    for (const [label, value] of summaryRows) {
      paragraph(label, left + 12, y, 36, '13px sans-serif', 19, colors.inkSecondary);
      y += paragraph(value, left + 56, y, inner - 68, '13px sans-serif', 19) + 6;
    }
    const rowsHeight = y + 6 - rowsTop;
    paint.splice(backgroundIndex, 0, () => box(ctx, left, rowsTop, inner, rowsHeight, 12, colors.surfaceSubtle));
    y += 14;
  }

  const tags: Array<{ text: string; bg: string; fg: string }> = [
    { text: recipe.vaseLife, bg: colors.surfaceSubtle, fg: colors.inkSecondary },
  ];
  const pet = options.pet;
  if (pet && pet.short) {
    const tone = pet.tone === 'success'
      ? { bg: colors.successBg, fg: colors.successFg }
      : pet.tone === 'danger'
        ? { bg: colors.errorBg, fg: colors.errorFg }
        : { bg: colors.warningBg, fg: colors.warningFg };
    tags.push({ text: pet.short, ...tone });
  }
  let x = left;
  let rowH = 0;
  for (const tag of tags) {
    const font = 'bold 11px sans-serif';
    ctx.font = font;
    const w = Math.min(inner, Math.ceil(ctx.measureText(tag.text).width) + 16);
    if (x > left && x + w > right) {
      y += rowH + 6;
      x = left;
      rowH = 0;
    }
    const lines = wrap(ctx, tag.text, w - 16).length;
    const h = lines * 16 + 8;
    panel(x, y, w, h, 12, tag.bg);
    // 胶囊内文字按字面高度垂直居中（单行即 y + 6），不再偏上 2.5px。
    const textTop = y + (h - ((lines - 1) * 16 + 11)) / 2 - 0.5;
    paragraph(tag.text, x + 8, textTop, w - 16, font, 16, tag.fg);
    rowH = Math.max(rowH, h);
    x += w + 6;
  }
  y += rowH;
  if (recipe.greeting.trim()) {
    y += 14;
    const greetingTop = y;
    const greetingIndex = paint.length;
    paragraph('附手写贺卡语', left + 12, y + 10, inner - 24, 'bold 11px sans-serif', 16, colors.inkSecondary);
    y += 30 + paragraph('「' + recipe.greeting + '」', left + 12, y + 30, inner - 24, '14px "Songti SC", STSong, serif', 21) + 10;
    const greetingHeight = y - greetingTop;
    paint.splice(greetingIndex, 0, () => box(ctx, left, greetingTop, inner, greetingHeight, 12, colors.surfaceBlush));
  }

  // 落款紧跟内容：内容 → 20px → 1px 分隔线 → 14px → 落款文字 16px → 16px 底边距，不再留 109–191px 空白。
  const footerTop = y + 20;
  paint.push(() => box(ctx, left, footerTop, inner, 1, 0, colors.borderHairline));
  const footer = footerTop + 14;
  const height = footer + 16 + 16;
  // 落款从右往左按实测宽度排列，「由 · 芙洛拉 · Flora · 生成」间距统一 4px，与页面预览 gap: 4px 一致。
  const footFont = '11px sans-serif';
  ctx.font = footFont;
  const genW = Math.ceil(ctx.measureText('生成').width);
  const youW = Math.ceil(ctx.measureText('由').width);
  let footX = right - genW;
  paragraph('生成', footX, footer, genW + 1, footFont, 16, colors.inkSecondary);
  if (en) {
    const enW = (14 * en.width) / en.height;
    footX -= 4 + enW;
    const enX = footX;
    paint.push(() => ctx.drawImage(en, enX, footer - 1, enW, 14));
  } else {
    ctx.font = '12px serif';
    const enW = Math.ceil(ctx.measureText('Flora').width);
    footX -= 4 + enW;
    paragraph('Flora', footX, footer, enW + 1, '12px serif', 16);
  }
  if (cn) {
    const cnW = (12 * cn.width) / cn.height;
    footX -= 4 + cnW;
    const cnX = footX;
    paint.push(() => ctx.drawImage(cn, cnX, footer, cnW, 12));
  } else {
    ctx.font = '12px sans-serif';
    const cnW = Math.ceil(ctx.measureText('芙洛拉').width);
    footX -= 4 + cnW;
    paragraph('芙洛拉', footX, footer, cnW + 1, '12px sans-serif', 16);
  }
  footX -= 4 + youW;
  paragraph('由', footX, footer, youW + 1, footFont, 16, colors.inkSecondary);
  paragraph('灵感参考配方 · 可按当日鲜切微调', left, footer, Math.max(48, footX - left - 12), footFont, 16,
    colors.inkSecondary);

  canvas.width = width * RECIPE_CANVAS_SPEC.pixelRatio;
  canvas.height = height * RECIPE_CANVAS_SPEC.pixelRatio;
  ctx.scale(RECIPE_CANVAS_SPEC.pixelRatio, RECIPE_CANVAS_SPEC.pixelRatio);
  ctx.textBaseline = 'top';
  // 先整幅铺满纯白矩形，避免透明圆角在深色相册露出黑角。
  ctx.fillStyle = colors.canvas;
  ctx.fillRect(0, 0, width, height);
  box(ctx, 0, 0, width, height, 20, colors.canvas);
  paint.forEach(draw => draw());
  const tempFilePath = await new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas, fileType: 'png', quality: 1, destWidth: canvas.width, destHeight: canvas.height,
    success: result => resolve(result.tempFilePath), fail: reject,
  }));
  return { tempFilePath, width: canvas.width, height: canvas.height };
}
