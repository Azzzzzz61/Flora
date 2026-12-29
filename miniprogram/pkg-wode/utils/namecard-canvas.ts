import { BRAND_ASSETS } from '../../config/media';
import type { SeasonMeta } from '../../config/seasons';
import { resolveUserAvatarUrl } from '../../services/user';
import type { UserProfile } from '../../types/user';
import { loadCanvasImage, verifyExportedCanvasFile } from '../../utils/canvas-image';
import { CANVAS_COLORS, CANVAS_DPR } from '../../utils/canvas-tokens';

export interface NamecardTile {
  shortName: string;
  /** 列表展示缩略图（页面预览用） */
  coverUrl: string;
  /** 导出画布强制使用的高清 JPG 地址 */
  exportCoverUrl?: string;
}

type Photo = WechatMiniprogram.Image;
type Canvas = WechatMiniprogram.Canvas;
type Context = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;

const TILE_CORNER_RADIUS = 12;

function roundedRectPath(ctx: Context, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function square(ctx: Context, image: Photo, x: number, y: number, size: number, radius = 0) {
  const side = Math.min(image.width, image.height);
  ctx.save();
  if (radius > 0) {
    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.clip();
  }
  ctx.fillStyle = CANVAS_COLORS.surfaceSubtle;
  ctx.fillRect(x, y, size, size);
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, x, y, size, size);
  ctx.restore();
}

const NO_START = /^[，。、；：！？」』）》〉…—·]/;

function roundedPill(ctx: Context, x: number, y: number, w: number, h: number, r: number, color: string) {
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}

/** 将当季色与纯白按前端 tokens.wxss 同款比例 sRGB 混色（起色 34%，中色 22%），与预览清透感 1:1 一致 */
function mixWithWhite(hex: string, weight: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return CANVAS_COLORS.canvas;
  const r = Math.round(Number.parseInt(clean.slice(0, 2), 16) * weight + 255 * (1 - weight));
  const g = Math.round(Number.parseInt(clean.slice(2, 4), 16) * weight + 255 * (1 - weight));
  const b = Math.round(Number.parseInt(clean.slice(4, 6), 16) * weight + 255 * (1 - weight));
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function lines(ctx: Context, value: string, width: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const char of value) {
    if (char === '\n') {
      result.push(line);
      line = '';
      continue;
    }
    if (line && ctx.measureText(line + char).width > width) {
      const chars = Array.from(line);
      if (NO_START.test(char) && chars.length > 1) {
        const carry = chars.pop()!;
        result.push(chars.join(''));
        line = carry;
      } else {
        result.push(line);
        line = '';
      }
    }
    line += char;
  }
  if (line) result.push(line);
  return result;
}

export async function renderNamecard(
  canvas: Canvas,
  profile: UserProfile,
  tiles: NamecardTile[],
  total: number,
  season: SeasonMeta,
): Promise<string> {
  // 品牌 PNG、头像（失败回退预设）、名片精选 JPG（失败报错终止，禁出白图）
  const avatarRef = resolveUserAvatarUrl(profile.avatarKey);
  const [icon, cn, en, avatar, ...photos] = await Promise.all([
    loadCanvasImage(canvas, BRAND_ASSETS.icon, 'brand'),
    loadCanvasImage(canvas, BRAND_ASSETS.wordmarkCn, 'brand'),
    loadCanvasImage(canvas, BRAND_ASSETS.wordmarkEn, 'brand'),
    loadCanvasImage(canvas, avatarRef, 'avatar'),
    ...tiles.map((tile) => loadCanvasImage(canvas, tile.exportCoverUrl || tile.coverUrl, 'tile')),
  ]);

  const ctx = canvas.getContext('2d');
  const metaX = 96;
  const metaW = 351 - metaX;
  const avatarSize = 58;
  const avatarTop = 74;
  ctx.font = 'bold 18px sans-serif';
  const names = lines(ctx, profile.nickname, metaW);
  const city = profile.city && profile.city !== '不展示' ? profile.city : '';
  ctx.font = '12px sans-serif';
  const cityW = city ? Math.ceil(ctx.measureText(city).width) + 16 : 0;
  ctx.font = 'bold 18px sans-serif';
  const firstLineW = names.length === 1 ? Math.ceil(ctx.measureText(names[0]).width) : Infinity;
  const cityInline = Boolean(city && names.length === 1 && metaX + firstLineW + 8 + cityW <= 351);
  const nameTop = avatarTop + 2;
  const afterNameY = nameTop + names.length * 24 + (city && !cityInline ? 26 : 0);
  ctx.font = '13px sans-serif';
  const bio = profile.bio ? lines(ctx, profile.bio, metaW) : [];
  const bioY = afterNameY + 5;
  const metaBottom = bio.length ? bioY + bio.length * 20 : afterNameY;
  const mistBottom = Math.max(avatarTop + avatarSize, metaBottom) + 20;
  const gridY = mistBottom + 8;
  const footerY = gridY + (tiles.length ? 142 : 52);
  const height = footerY + 84;

  canvas.width = 375 * CANVAS_DPR;
  canvas.height = height * CANVAS_DPR;
  ctx.scale(CANVAS_DPR, CANVAS_DPR);
  ctx.textBaseline = 'top';
  ctx.fillStyle = CANVAS_COLORS.canvas;
  ctx.fillRect(0, 0, 375, height);

  // 清透单层四季流雾（对齐前端 165deg 与 --flora-wash-start-tint / --flora-wash-mid-tint，零偏黄绿）
  const washStartTint = mixWithWhite(season.washStart, 0.34);
  const washMidTint = mixWithWhite(season.washMid, 0.22);
  const wash = ctx.createLinearGradient(0, 0, Math.round(mistBottom * 0.268), mistBottom);
  wash.addColorStop(0, washStartTint);
  wash.addColorStop(0.52, washMidTint);
  wash.addColorStop(1, season.washEnd || CANVAS_COLORS.canvas);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 375, mistBottom);

  let brandX = 24;
  for (const [image, h] of [[icon, 24], [cn, 14], [en, 16]] as const) {
    const w = (h * image.width) / image.height;
    ctx.drawImage(image, brandX, 34 - h / 2, w, h);
    brandX += w + 7;
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(24 + avatarSize / 2, avatarTop + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
  ctx.clip();
  square(ctx, avatar, 24, avatarTop, avatarSize);
  ctx.restore();

  ctx.fillStyle = CANVAS_COLORS.inkPrimary;
  ctx.font = 'bold 18px sans-serif';
  names.forEach((name, i) => ctx.fillText(name, metaX, nameTop + i * 24));
  if (city) {
    const pillX = cityInline ? metaX + firstLineW + 8 : metaX;
    const pillY = cityInline ? nameTop + 1 : nameTop + names.length * 24 + 2;
    roundedPill(ctx, pillX, pillY, cityW, 20, 10, CANVAS_COLORS.canvas);
    ctx.fillStyle = CANVAS_COLORS.inkSecondary;
    ctx.font = '12px sans-serif';
    ctx.fillText(city, pillX + 8, pillY + 4);
  }
  if (bio.length) {
    ctx.font = '13px sans-serif';
    ctx.fillStyle = CANVAS_COLORS.inkSecondary;
    bio.forEach((line, i) => ctx.fillText(line, metaX, bioY + i * 20));
  }

  ctx.font = '12px sans-serif';
  tiles.forEach((tile, i) => {
    const x = 24 + i * 112;
    square(ctx, photos[i], x, gridY, 102, TILE_CORNER_RADIUS);
    const parts = lines(ctx, tile.shortName, 102);
    const label = parts.length > 1 ? lines(ctx, tile.shortName, 87)[0] + '…' : tile.shortName;
    ctx.fillStyle = CANVAS_COLORS.inkPrimary;
    ctx.fillText(label, x, gridY + 110);
  });
  if (!tiles.length) {
    ctx.fillStyle = CANVAS_COLORS.inkSecondary;
    ctx.fillText('去挑花收藏你喜欢的花束', 24, gridY);
  }

  ctx.fillStyle = CANVAS_COLORS.borderHairline;
  ctx.fillRect(24, footerY, 327, 1);
  ctx.fillStyle = CANVAS_COLORS.inkPrimary;
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText('在微信打开 芙洛拉 Flora', 24, footerY + 18);
  ctx.fillStyle = CANVAS_COLORS.inkSecondary;
  ctx.font = '13px sans-serif';
  ctx.fillText('已收藏 ' + total + ' 款花束配方', 24, footerY + 43);

  // 极简实线细环 + 品牌小标落款（与页面预览 1:1 对齐，零虚线双圆）
  ctx.save();
  ctx.strokeStyle = 'rgba(11, 5, 29, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(329, footerY + 38, 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.drawImage(icon, 317, footerY + 26, 24, 24);
  ctx.restore();

  const tempFilePath = await new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas,
    fileType: 'png',
    destWidth: canvas.width,
    destHeight: canvas.height,
    success: (result) => resolve(result.tempFilePath),
    fail: reject,
  }));
  await verifyExportedCanvasFile(tempFilePath);
  return tempFilePath;
}
