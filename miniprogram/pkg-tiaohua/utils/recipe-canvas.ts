import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { formatBouquetFormSpec } from '../../services/bouquet';
import { isCatalogDegraded } from '../../services/catalog-client';
import type { BouquetRecipeCard } from '../../types/bouquet';
import { loadCanvasImage, verifyExportedCanvasFile } from '../../utils/canvas-image';
import { CANVAS_COLORS, CANVAS_DPR } from '../../utils/canvas-tokens';

/**
 * Canvas 2D 高清花束卡导出规格与绘制工具
 *
 * 设计红线对齐（DESIGN.md & cloudbase-arch-contract.md §5.1）：
 * - 纯白卡片底 #FFFFFF，中性图底 #F6F6F8（绝不刷粉）
 * - 深紫墨黑文字 #0B051D（绝不用纯黑 #000000）
 * - 全部图片统一经 loadCanvasImage(canvas, ref, purpose) 下载、验格式并解码，关键封面失败明确报错禁出白图
 */

export const RECIPE_CANVAS_SPEC = {
  logicalWidth: 375,
  pixelRatio: CANVAS_DPR,
  colors: {
    canvas: CANVAS_COLORS.canvas,
    surfaceSubtle: CANVAS_COLORS.surfaceSubtle,
    inkPrimary: CANVAS_COLORS.inkPrimary,
    inkSecondary: CANVAS_COLORS.inkSecondary,
    borderHairline: CANVAS_COLORS.borderHairline,
    successBg: CANVAS_COLORS.successBg,
    successFg: CANVAS_COLORS.successFg,
    warningBg: CANVAS_COLORS.warningBg,
    warningFg: CANVAS_COLORS.warningFg,
    errorBg: CANVAS_COLORS.errorBg,
    errorFg: CANVAS_COLORS.errorFg,
    picTagBg: 'rgba(11, 5, 29, 0.56)',
  },
  brandAssets: BRAND_ASSETS,
} as const;

export interface RecipeCanvasExportResult {
  readonly tempFilePath: string;
  readonly width: number;
  readonly height: number;
}

export interface RecipeCanvasPetTag {
  readonly tone: 'success' | 'warn' | 'danger';
  readonly short: string;
}

export interface RecipeCanvasOptions {
  readonly pet?: RecipeCanvasPetTag | null;
}

export function queryRecipeExportCanvas(
  scope: Pick<WechatMiniprogram.Component.TrivialInstance, 'createSelectorQuery'>,
  selector = '#recipeExportCanvas',
): Promise<WechatMiniprogram.Canvas> {
  return new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
    const query = typeof wx.createSelectorQuery === 'function'
      ? wx.createSelectorQuery().in(scope as WechatMiniprogram.Component.TrivialInstance)
      : scope.createSelectorQuery();
    query.select(selector).fields({ node: true }, (res) => {
      if (res?.node) resolve(res.node);
      else reject(new Error('无法获取导出画布'));
    }).exec();
  });
}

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

function cleanSummaryField(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function resolveRecipeSizeSpec(recipe: BouquetRecipeCard): string {
  return recipe.form
    ? formatBouquetFormSpec(recipe)
    : recipe.sizeSpec;
}

export function compactRecipeSizeSpec(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  const parts = text.split(/\s*[·•｜|]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3 && /(?:cm|厘米|\d)/i.test(parts[parts.length - 1])) {
    return `${parts[0]} · ${parts[parts.length - 1]}`;
  }
  return text;
}

export function formatRecipePlainText(recipe: BouquetRecipeCard): string {
  const lines: string[] = [
    `【芙洛拉 Flora · 花束卡】`,
    `款式：${recipe.name}（${resolveRecipeSizeSpec(recipe)}）`,
  ];
  const main = cleanSummaryField(recipe.recipeSummary.main);
  const secondary = cleanSummaryField(recipe.recipeSummary.secondary);
  const foliage = cleanSummaryField(recipe.recipeSummary.foliage);
  const vaseLife = cleanSummaryField(recipe.vaseLife);
  if (main) lines.push(`${recipe.materialType === 'artificial' ? '材质' : '主花'}：${main}`);
  if (secondary) lines.push(`配花：${secondary}`);
  if (foliage) lines.push(`叶材：${foliage}`);
  if (vaseLife) lines.push(`花期：${vaseLife}`);
  lines.push('灵感参考配方，实际花材可交由花店按当日鲜切微调 · 由 芙洛拉 Flora 生成');
  return lines.join('\n');
}

type Context = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;
type Photo = WechatMiniprogram.Image;
const colors = RECIPE_CANVAS_SPEC.colors;

async function loadOptionalBrand(canvas: WechatMiniprogram.Canvas, url: string): Promise<Photo | null> {
  if (!url) return null;
  try {
    return await loadCanvasImage(canvas, url, 'brand');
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
  return text.replace(/\r\n?/g, '\n').split('\n').flatMap((paragraph) => {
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

function fitOneLine(ctx: Context, text: string, width: number, font: string): string {
  ctx.font = font;
  if (ctx.measureText(text).width <= width) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
  return chars.join('') + '…';
}

function fitSizeSpecOneLine(ctx: Context, text: string, width: number, font: string): string {
  ctx.font = font;
  if (ctx.measureText(text).width <= width) return text;
  const parts = text.split(' · ');
  if (parts.length >= 2) {
    const tail = ' · ' + parts[parts.length - 1];
    const tailW = ctx.measureText(tail).width;
    if (tailW < width - 20) {
      return fitOneLine(ctx, parts[0], width - tailW, font) + tail;
    }
  }
  return fitOneLine(ctx, text, width, font);
}

function photoBox(
  ctx: Context,
  image: Photo,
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
  fitImage(ctx, image, x, y, w, h);
  box(ctx, x + 8, y + h - 28, 60, 20, 10, colors.picTagBg);
  ctx.font = '11px sans-serif';
  ctx.fillStyle = colors.canvas;
  ctx.fillText('成品参考', x + 16, y + h - 25);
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
    const groupH = Math.max(icoH, enH);
    const centerY = bottomEdge - groupH / 2;
    if (wmEn) fitImage(ctx, wmEn, rightEdge - enW, centerY - enH / 2 + 1, enW, enH);
    if (wmIcon) fitImage(ctx, wmIcon, rightEdge - enW - gap - icoW, centerY - icoH / 2, icoW, icoH);
    ctx.restore();
  }
  ctx.restore();
}

export async function renderRecipeCardToTempFile(
  canvas: WechatMiniprogram.Canvas,
  recipe: BouquetRecipeCard,
  options: RecipeCanvasOptions = {},
): Promise<RecipeCanvasExportResult> {
  const urls = getRecipeCardImageUrls(recipe);
  // 关键封面图强制 JPG + downloadFile/getImageInfo 校验，失败直接终止（严禁导出白图）
  const [cover, icon, iconMono, cn, en] = await Promise.all([
    loadCanvasImage(canvas, urls.coverUrl, 'cover'),
    loadOptionalBrand(canvas, urls.brandIconUrl),
    loadOptionalBrand(canvas, urls.brandIconMonoUrl),
    loadOptionalBrand(canvas, urls.wordmarkCnUrl),
    loadOptionalBrand(canvas, urls.wordmarkEnUrl),
  ]);

  const ctx = canvas.getContext('2d');
  const width = RECIPE_CANVAS_SPEC.logicalWidth;
  const left = 16;
  const inner = width - left * 2;
  const right = width - left;
  const paint: Array<() => void> = [];

  function panel(x: number, y: number, w: number, h: number, r: number, color: string) {
    paint.push(() => box(ctx, x, y, w, h, r, color));
  }
  function paragraph(
    value: string,
    x: number,
    y: number,
    w: number,
    font: string,
    leading: number,
    color: string = colors.inkPrimary,
    align: 'left' | 'right' = 'left',
  ) {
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
  const brandFont = 'bold 13px sans-serif';
  ctx.font = brandFont;
  const brandW = 26 + Math.ceil(ctx.measureText('芙洛拉 · 花束卡').width);
  paragraph('芙洛拉 · 花束卡', left + 26, 17, brandW - 24, brandFont, 18);
  const sizeW = inner - brandW - 12;
  const sizeSpecText = compactRecipeSizeSpec(resolveRecipeSizeSpec(recipe));
  ctx.font = '12px sans-serif';
  const sizeFont = ctx.measureText(sizeSpecText).width <= sizeW ? '12px sans-serif' : '11px sans-serif';
  paragraph(fitSizeSpecOneLine(ctx, sizeSpecText, sizeW, sizeFont), right, 17, sizeW + 1, sizeFont, 16, colors.inkSecondary, 'right');

  const headerRuleY = 17 + 18 + 12;
  paint.push(() => box(ctx, left, headerRuleY, inner, 1, 0, colors.borderHairline));
  const photoY = headerRuleY + 13;
  const photoW = inner;
  const photoH = photoW;
  paint.push(() => {
    photoBox(ctx, cover, left, photoY, photoW, photoH, iconMono, en);
  });

  const titleY = photoY + photoH + 14;
  let y = titleY + Math.max(24, paragraph(recipe.name, left, titleY, inner, 'bold 17px sans-serif', 24)) + 14;

  const summary = recipe.recipeSummary;
  const mainLabel = recipe.materialType === 'artificial' ? '材质' : '主花';
  const summaryRows = ([[mainLabel, summary.main], ['配花', summary.secondary], ['叶材', summary.foliage]] as const)
    .map(([label, value]) => [label, cleanSummaryField(value)] as const)
    .filter(([, value]) => Boolean(value));
  if (summaryRows.length > 0) {
    const rowsTop = y;
    const backgroundIndex = paint.length;
    y += 12;
    for (const [label, value] of summaryRows) {
      paragraph(label, left + 12, y, 36, '13px sans-serif', 20, colors.inkSecondary);
      y += paragraph(value, left + 56, y, inner - 68, '500 14px sans-serif', 20) + 6;
    }
    const rowsHeight = y + 6 - rowsTop;
    paint.splice(backgroundIndex, 0, () => box(ctx, left, rowsTop, inner, rowsHeight, 12, colors.surfaceSubtle));
    y += 14;
  }

  const tags: Array<{ text: string; bg: string; fg: string }> = [];
  const vaseLife = cleanSummaryField(recipe.vaseLife);
  if (vaseLife) {
    tags.push({ text: vaseLife, bg: colors.surfaceSubtle, fg: colors.inkSecondary });
  }
  // 降级待更新态自动停用正向养宠安全导出标签
  const pet = options.pet && !(isCatalogDegraded() && options.pet.tone === 'success')
    ? options.pet
    : null;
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
    const textTop = y + (h - ((lines - 1) * 16 + 11)) / 2 - 0.5;
    paragraph(tag.text, x + 8, textTop, w - 16, font, 16, tag.fg);
    rowH = Math.max(rowH, h);
    x += w + 6;
  }

  const footerTop = y + rowH + 14;
  paint.push(() => box(ctx, left, footerTop, inner, 1, 0, colors.borderHairline));
  const footer = footerTop + 10;
  const height = footer + 16 + 16;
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
    paint.push(() => ctx.drawImage(en, enX, footer - 1.5, enW, 14));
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
    paint.push(() => ctx.drawImage(cn, cnX, footer - 0.5, cnW, 12));
  } else {
    ctx.font = '12px sans-serif';
    const cnW = Math.ceil(ctx.measureText('芙洛拉').width);
    footX -= 4 + cnW;
    paragraph('芙洛拉', footX, footer, cnW + 1, '12px sans-serif', 16);
  }
  footX -= 4 + youW;
  paragraph('由', footX, footer, youW + 1, footFont, 16, colors.inkSecondary);
  const noteMaxW = Math.max(48, footX - left - 12);
  const footerNote = fitOneLine(ctx, '灵感参考配方 · 可按当日鲜切微调', noteMaxW, footFont);
  paragraph(footerNote, left, footer, noteMaxW + 1, footFont, 16, colors.inkSecondary);

  canvas.width = width * RECIPE_CANVAS_SPEC.pixelRatio;
  canvas.height = height * RECIPE_CANVAS_SPEC.pixelRatio;
  ctx.scale(RECIPE_CANVAS_SPEC.pixelRatio, RECIPE_CANVAS_SPEC.pixelRatio);
  ctx.textBaseline = 'top';
  ctx.fillStyle = colors.canvas;
  ctx.fillRect(0, 0, width, height);
  box(ctx, 0, 0, width, height, 20, colors.canvas);
  paint.forEach((draw) => draw());
  const tempFilePath = await new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas,
    fileType: 'png',
    quality: 1,
    destWidth: canvas.width,
    destHeight: canvas.height,
    success: (result) => resolve(result.tempFilePath),
    fail: reject,
  }));
  await verifyExportedCanvasFile(tempFilePath);
  return { tempFilePath, width: canvas.width, height: canvas.height };
}
