import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import type { SeasonMeta } from '../../config/seasons';
import type { UserProfile } from '../../types/user';

export interface NamecardTile {
  shortName: string;
  coverUrl: string;
}

type Photo = WechatMiniprogram.Image;
type Canvas = WechatMiniprogram.Canvas;
type Context = WechatMiniprogram.CanvasRenderingContext.CanvasRenderingContext2D;

async function load(canvas: Canvas, url: string): Promise<Photo> {
  const src = /^https?:/.test(url) ? (await wx.getImageInfo({ src: url })).path : url;
  return new Promise((resolve, reject) => {
    const image = canvas.createImage();
    image.onload = () => image.width && image.height ? resolve(image) : reject(new Error('图片尺寸无效'));
    image.onerror = () => reject(new Error('名片图片读取失败，请重试'));
    image.src = src;
  });
}

function square(ctx: Context, image: Photo, x: number, y: number, size: number) {
  const side = Math.min(image.width, image.height);
  ctx.save();
  ctx.fillStyle = '#F6F6F8';
  ctx.fillRect(x, y, size, size);
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, x, y, size, size);
  ctx.restore();
}

function lines(ctx: Context, value: string, width: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const char of value) {
    if (char === '\n' || (line && ctx.measureText(line + char).width > width)) {
      result.push(line);
      line = '';
    }
    if (char !== '\n') line += char;
  }
  if (line) result.push(line);
  return result;
}

export async function renderNamecard(canvas: Canvas, profile: UserProfile, tiles: NamecardTile[],
  total: number, season: SeasonMeta): Promise<string> {
  const [icon, cn, en, avatar, ...photos] = await Promise.all([
    BRAND_ASSETS.icon, BRAND_ASSETS.wordmarkCn, BRAND_ASSETS.wordmarkEn,
    resolveMediaUrl(profile.avatarKey) || BRAND_ASSETS.icon, ...tiles.map(tile => tile.coverUrl),
  ].map(url => load(canvas, url)));

  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 19px sans-serif';
  const names = lines(ctx, profile.nickname, 237);
  ctx.font = '14px sans-serif';
  const bio = lines(ctx, profile.bio, 327);
  const city = profile.city && profile.city !== '不展示' ? profile.city : '';
  const bioY = Math.max(148, 76 + names.length * 25 + (city ? 24 : 0) + 12);
  const gridY = bioY + bio.length * 21 + 24;
  const footerY = gridY + (tiles.length ? 150 : 54);
  const height = footerY + 86;
  canvas.width = 375 * 2;
  canvas.height = height * 2;
  ctx.scale(2, 2);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 375, height);
  const wash = ctx.createLinearGradient(0, 0, 100, gridY);
  wash.addColorStop(0, season.washStart);
  wash.addColorStop(0.48, season.washMid);
  wash.addColorStop(1, season.washEnd);
  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 375, gridY);
  ctx.restore();

  let brandX = 24;
  for (const [image, h] of [[icon, 28], [cn, 16], [en, 19]] as const) {
    const w = h * image.width / image.height;
    ctx.drawImage(image, brandX, 35 - h / 2, w, h);
    brandX += w + 8;
  }
  ctx.save();
  ctx.beginPath();
  ctx.arc(55, 103, 31, 0, Math.PI * 2);
  ctx.clip();
  square(ctx, avatar, 24, 72, 62);
  ctx.restore();
  ctx.fillStyle = '#0B051D';
  ctx.font = 'bold 19px sans-serif';
  names.forEach((name, i) => ctx.fillText(name, 102, 76 + i * 25));
  ctx.font = '14px sans-serif';
  if (city) ctx.fillText(city, 102, 80 + names.length * 25);
  ctx.fillStyle = '#5E5868';
  bio.forEach((line, i) => ctx.fillText(line, 24, bioY + i * 21));
  ctx.font = '13px sans-serif';
  tiles.forEach((tile, i) => {
    const x = 24 + i * 112;
    square(ctx, photos[i], x, gridY, 102);
    const parts = lines(ctx, tile.shortName, 102);
    const label = parts.length > 1 ? lines(ctx, tile.shortName, 87)[0] + '…' : tile.shortName;
    ctx.fillStyle = '#0B051D';
    ctx.fillText(label, x, gridY + 111);
  });
  if (!tiles.length) {
    ctx.fillStyle = '#5E5868';
    ctx.fillText('去挑花收藏你喜欢的花束', 24, gridY);
  }
  ctx.fillStyle = '#EFEBF2';
  ctx.fillRect(24, footerY, 327, 1);
  ctx.fillStyle = '#0B051D';
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText('在微信打开 芙洛拉 Flora', 24, footerY + 18);
  ctx.font = '13px sans-serif';
  ctx.fillText('已收藏 ' + total + ' 款花束配方', 24, footerY + 43);
  ctx.strokeStyle = '#736D7E';
  ctx.setLineDash([3, 3]);
  for (const r of [24, 20]) {
    ctx.beginPath();
    ctx.arc(327, footerY + 38, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.drawImage(icon, 314, footerY + 25, 26, 26);
  return new Promise((resolve, reject) => wx.canvasToTempFilePath({
    canvas, fileType: 'png', destWidth: canvas.width, destHeight: canvas.height,
    success: result => resolve(result.tempFilePath), fail: reject,
  }));
}
