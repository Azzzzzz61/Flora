import { BRAND_ASSETS, resolveMediaUrl } from '../config/media';
import type { BouquetRecipeCard } from '../types/bouquet';

/**
 * Canvas 2D 高清微信定制配方卡导出规格与绘制工具
 *
 * 设计红线对齐（DESIGN.md & tiaohua.html S07 / wode.html S02）：
 * - 纯白卡片底 #FFFFFF，中性图底 #F6F6F8（绝不刷粉）
 * - 深紫墨黑文字 #0B051D（绝不用纯黑 #000000）
 * - 眉标带官方 flora-icon.png，落款带 flora-wordmark-cn.png + flora-wordmark-en.png
 */

export const RECIPE_CANVAS_SPEC = {
  logicalWidth: 375,
  logicalHeight: 660,
  pixelRatio: 2,
  colors: {
    canvas: '#FFFFFF',
    surfaceSubtle: '#F6F6F8',
    surfaceBlush: '#FFF2F6',
    inkPrimary: '#0B051D',
    inkSecondary: '#5E5868',
    inkTertiary: '#736D7E',
    borderCard: '#E9E5EE',
    borderHairline: '#EFEBF2',
    successBg: '#E7F6EE',
    successFg: '#156B40',
    warningBg: '#FFF3DC',
    warningFg: '#875000',
  },
  brandAssets: BRAND_ASSETS,
} as const;

export interface RecipeCanvasExportResult {
  readonly tempFilePath: string;
  readonly width: number;
  readonly height: number;
}

/**
 * 校验并整理用于 Canvas 2D 绘制的本地或远端图片路径清单
 */
export function getRecipeCardImageUrls(recipe: BouquetRecipeCard): {
  readonly coverUrl: string;
  readonly explodedUrl?: string;
  readonly brandIconUrl: string;
  readonly wordmarkCnUrl: string;
  readonly wordmarkEnUrl: string;
} {
  return {
    coverUrl: resolveMediaUrl(recipe.coverImageKey),
    explodedUrl: recipe.explodedImageKey ? resolveMediaUrl(recipe.explodedImageKey) : undefined,
    brandIconUrl: resolveMediaUrl(BRAND_ASSETS.icon),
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

/**
 * 将配方卡转为可读纯文本（用于剪贴板快捷复制或极端低端机降级发送给花店）
 */
export function formatRecipePlainText(recipe: BouquetRecipeCard): string {
  const lines: string[] = [
    `【芙洛拉 Flora · 花束定制参考单】`,
    `款式：${recipe.name}（${recipe.sizeSpec}）`,
    `主花：${recipe.recipeSummary.main}`,
    `配花：${recipe.recipeSummary.secondary}`,
    `叶材：${recipe.recipeSummary.foliage}`,
    `包装：${recipe.recipeSummary.wrapping}`,
    `花期：${recipe.vaseLife}`,
  ];
  if (recipe.selectedPrefs.length > 0) {
    lines.push(`偏好：${recipe.selectedPrefs.join(' / ')}`);
  }
  lines.push(...getRecipeNotes(recipe));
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

function wrap(ctx: Context, text: string, width: number): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n').flatMap(paragraph => {
    const lines: string[] = [];
    let line = '';
    // Keep words together when possible, splitting long unbroken words by code point.
    for (const token of paragraph.match(/[a-zA-Z0-9]+|./gu) || []) {
      if (line && ctx.measureText(line + token).width > width) {
        lines.push(line);
        line = '';
      }
      for (const char of token) {
        if (line && ctx.measureText(line + char).width > width) {
          lines.push(line);
          line = '';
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

function photoBox(ctx: Context, image: Photo | null, x: number, y: number, w: number, h: number, cover: boolean) {
  ctx.save();
  box(ctx, x, y, w, h, 10, cover ? colors.surfaceSubtle : colors.canvas);
  ctx.clip();
  if (image) fitImage(ctx, image, x, y, w, h - 30);
  box(ctx, x + 8, y + h - 28, 60, 20, 10, cover ? colors.inkPrimary : colors.surfaceSubtle);
  ctx.font = '11px sans-serif';
  ctx.fillStyle = cover ? colors.canvas : colors.inkPrimary;
  ctx.fillText(cover ? '成品参考' : '花材拆解', x + 16, y + h - 24);
  ctx.restore();
  if (!cover) {
    roundedPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 10);
    ctx.strokeStyle = colors.borderHairline;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

export async function renderRecipeCardToTempFile(
  canvas: WechatMiniprogram.Canvas, recipe: BouquetRecipeCard
): Promise<RecipeCanvasExportResult> {
  const urls = getRecipeCardImageUrls(recipe);
  const [cover, exploded, icon, cn, en] = await Promise.all([
    urls.coverUrl, urls.explodedUrl, urls.brandIconUrl, urls.wordmarkCnUrl, urls.wordmarkEnUrl,
  ].map(url => loadImage(canvas, url)));
  if (!cover || (urls.explodedUrl && !exploded)) throw new Error('配方图片加载失败');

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
  paragraph('芙洛拉 · 花束定制参考单', left + 26, 17, 158, 'bold 13px sans-serif', 18);
  const sizeHeight = paragraph(recipe.sizeSpec, right, 17, inner - 190, '12px sans-serif', 16, colors.inkSecondary, 'right');
  const photoY = 17 + Math.max(20, sizeHeight) + 12;
  const photoW = exploded ? (inner - 8) / 2 : inner;
  const photoH = (exploded ? photoW : 218) + 30;
  paint.push(() => {
    photoBox(ctx, cover, left, photoY, photoW, photoH, true);
    if (exploded) photoBox(ctx, exploded, left + photoW + 8, photoY, photoW, photoH, false);
  });

  const titleY = photoY + photoH + 14;
  let y = titleY + Math.max(24, paragraph(recipe.name, left, titleY, inner - 34, 'bold 17px sans-serif', 24)) + 12;
  paint.push(() => {
    const x = right - 12;
    const cy = titleY + 12;
    const gradient = ctx.createRadialGradient(x - 5, cy - 5, 1, x, cy, 13);
    recipe.orb.forEach((color, i) => gradient.addColorStop(i / 2, color));
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, cy, 12, 0, Math.PI * 2);
    ctx.fill();
  });

  const rowsTop = y;
  const backgroundIndex = paint.length;
  y += 12;
  const summary = recipe.recipeSummary;
  for (const [label, value] of [['主花', summary.main], ['配花', summary.secondary], ['叶材', summary.foliage], ['包装', summary.wrapping]]) {
    paragraph(label, left + 12, y, 36, '13px sans-serif', 19, colors.inkSecondary);
    y += paragraph(value, left + 56, y, inner - 68, '13px sans-serif', 19) + 6;
  }
  const rowsHeight = y + 6 - rowsTop;
  paint.splice(backgroundIndex, 0, () => box(ctx, left, rowsTop, inner, rowsHeight, 10, colors.surfaceSubtle));
  y += 18;

  const tags: Array<{ text: string; bg: string; fg: string }> = [
    { text: recipe.vaseLife, bg: colors.successBg, fg: colors.successFg },
    ...recipe.selectedPrefs.map(pref => ({
      text: '✓ ' + pref, bg: pref === '养宠安全优先' ? colors.successBg : colors.surfaceSubtle,
      fg: pref === '养宠安全优先' ? colors.successFg : colors.inkPrimary,
    })),
  ];
  for (const text of getRecipeNotes(recipe)) {
    tags.push({ text, bg: colors.warningBg, fg: colors.warningFg });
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
    const h = wrap(ctx, tag.text, w - 16).length * 16 + 8;
    panel(x, y, w, h, 12, tag.bg);
    paragraph(tag.text, x + 8, y + 4, w - 16, font, 16, tag.fg);
    rowH = Math.max(rowH, h);
    x += w + 6;
  }
  y += rowH + 12;
  if (recipe.greeting.trim()) {
    const greetingTop = y;
    const greetingIndex = paint.length;
    paragraph('附手写贺卡语', left + 12, y + 10, inner - 24, 'bold 11px sans-serif', 16, colors.inkSecondary);
    y += 30 + paragraph('「' + recipe.greeting + '」', left + 12, y + 30, inner - 24, '14px serif', 21) + 10;
    const greetingHeight = y - greetingTop;
    paint.splice(greetingIndex, 0, () => box(ctx, left, greetingTop, inner, greetingHeight, 10, colors.surfaceBlush));
  }

  const height = Math.max(RECIPE_CANVAS_SPEC.logicalHeight, y + 56);
  const footer = height - 31;
  paragraph('灵感参考配方 · 可按当日鲜切微调', left, footer, inner - 122, '11px sans-serif', 16, colors.inkSecondary);
  paragraph('由', right - 116, footer, 14, '11px sans-serif', 16);
  paragraph('生成', right - 22, footer, 24, '11px sans-serif', 16);
  if (cn) paint.push(() => fitImage(ctx, cn, right - 99, footer - 1, 36, 14));
  else paragraph('芙洛拉', right - 99, footer, 38, '12px sans-serif', 16);
  if (en) paint.push(() => fitImage(ctx, en, right - 62, footer - 2, 36, 16));
  else paragraph('Flora', right - 62, footer, 36, '12px serif', 16);

  canvas.width = width * RECIPE_CANVAS_SPEC.pixelRatio;
  canvas.height = height * RECIPE_CANVAS_SPEC.pixelRatio;
  ctx.scale(RECIPE_CANVAS_SPEC.pixelRatio, RECIPE_CANVAS_SPEC.pixelRatio);
  ctx.textBaseline = 'top';
  box(ctx, 0, 0, width, height, 16, colors.canvas);
  paint.forEach(draw => draw());
  const tempFilePath = await new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas, fileType: 'png', quality: 1, destWidth: canvas.width, destHeight: canvas.height,
    success: result => resolve(result.tempFilePath), fail: reject,
  }));
  return { tempFilePath, width: canvas.width, height: canvas.height };
}
