import { BRAND_ASSETS } from '../../config/media';
import { loadCanvasImage, prefetchCanvasImage, verifyExportedCanvasFile } from '../../utils/canvas-image';
import { CANVAS_COLORS } from '../../utils/canvas-tokens';

/**
 * 分包离屏 2D Canvas 1:1 Flora 花束大图水印合成引擎（0 KB 主包增量）
 *
 * 严格遵循首页花束卡右下角极轻高定微标规范：
 * - 资源：flora-icon-mono.png（128×128）+ flora-wordmark-en.png（368×150）
 * - 比例：按输出宽 W 计算 scale = W / 375，透明度 0.28，图标与字标垂直居中且字标中心下移 +1*scale
 * - 版权红线：任何加载、绘制或导出异常一律抛错，严禁返回无水印裸图 URL
 */

const MAX_OUTPUT_EDGE = 1200;
const MAX_PREVIEW_LRU = 8;
const WATERMARK_ALPHA = 0.28;
const WORDMARK_ASPECT_RATIO = 368 / 150;

const watermarkedPreviewLru = new Map<string, string>();

function isTempFileAlive(filePath: string): boolean {
  if (!filePath) return false;
  try {
    const fs = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function'
      ? wx.getFileSystemManager()
      : null;
    if (fs && typeof fs.accessSync === 'function') {
      fs.accessSync(filePath);
    }
    return true;
  } catch {
    return false;
  }
}

export function getCachedWatermarkedPreview(sourceUrl: string): string {
  if (!sourceUrl) return '';
  const hit = watermarkedPreviewLru.get(sourceUrl);
  if (!hit) return '';
  if (!isTempFileAlive(hit)) {
    watermarkedPreviewLru.delete(sourceUrl);
    return '';
  }
  watermarkedPreviewLru.delete(sourceUrl);
  watermarkedPreviewLru.set(sourceUrl, hit);
  return hit;
}

function rememberWatermarkedPreview(sourceUrl: string, tempFilePath: string): void {
  if (watermarkedPreviewLru.has(sourceUrl)) {
    watermarkedPreviewLru.delete(sourceUrl);
  }
  watermarkedPreviewLru.set(sourceUrl, tempFilePath);
  while (watermarkedPreviewLru.size > MAX_PREVIEW_LRU) {
    const oldest = watermarkedPreviewLru.keys().next().value;
    if (oldest !== undefined) watermarkedPreviewLru.delete(oldest);
    else break;
  }
}

export function clearWatermarkedPreviewCache(): void {
  watermarkedPreviewLru.clear();
}

/**
 * 静默预热花束高清原图至 canvas-image 共享本地缓存（不占用 2D Canvas 上下文），
 * 与花束卡导出共享同一份本地临时文件，避免重复下载。
 */
export async function prefetchBouquetHeroImage(sourceUrl: string): Promise<void> {
  if (!sourceUrl) return;
  if (getCachedWatermarkedPreview(sourceUrl)) return;
  await prefetchCanvasImage(sourceUrl, 'cover');
}

function queryWatermarkCanvas(
  scope: Pick<WechatMiniprogram.Component.TrivialInstance, 'createSelectorQuery'>,
  selector: string,
): Promise<WechatMiniprogram.Canvas> {
  return new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
    const query = typeof wx !== 'undefined' && typeof wx.createSelectorQuery === 'function'
      ? wx.createSelectorQuery().in(scope as WechatMiniprogram.Component.TrivialInstance)
      : scope.createSelectorQuery();
    query.select(selector).fields({ node: true }, (res) => {
      if (res?.node) resolve(res.node);
      else reject(new Error('无法获取水印画布'));
    }).exec();
  });
}

export async function renderWatermarkedBouquetPreview(
  scope: Pick<WechatMiniprogram.Component.TrivialInstance, 'createSelectorQuery'>,
  selector: string,
  sourceUrl: string,
): Promise<string> {
  if (!sourceUrl) {
    throw new Error('花束高清图地址无效');
  }
  const cached = getCachedWatermarkedPreview(sourceUrl);
  if (cached) return cached;

  const canvas = await queryWatermarkCanvas(scope, selector);
  const [photo, wmIcon, wmEn] = await Promise.all([
    loadCanvasImage(canvas, sourceUrl, 'cover'),
    loadCanvasImage(canvas, BRAND_ASSETS.iconMono, 'brand'),
    loadCanvasImage(canvas, BRAND_ASSETS.wordmarkEn, 'brand'),
  ]);

  const srcW = photo.width;
  const srcH = photo.height;
  if (!srcW || !srcH) {
    throw new Error('花束图片尺寸无效');
  }
  const ratio = Math.min(1, MAX_OUTPUT_EDGE / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * ratio));
  const height = Math.max(1, Math.round(srcH * ratio));

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化水印画布上下文');
  }

  ctx.fillStyle = CANVAS_COLORS.surfaceSubtle;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(photo, 0, 0, width, height);

  const scale = width / 375;
  const iconSize = Math.round(18 * scale);
  const gap = Math.round(4 * scale);
  const wordH = Math.round(14 * scale);
  const wordW = Math.round(wordH * WORDMARK_ASPECT_RATIO);
  const padRight = Math.round(12 * scale);
  const padBottom = Math.round(10 * scale);
  const groupH = Math.max(iconSize, wordH);
  const groupCenterY = height - padBottom - groupH / 2;
  const wordX = width - padRight - wordW;
  const wordY = Math.round(groupCenterY - wordH / 2 + Math.round(1 * scale));
  const iconX = wordX - gap - iconSize;
  const iconY = Math.round(groupCenterY - iconSize / 2);

  ctx.save();
  ctx.globalAlpha = WATERMARK_ALPHA;
  ctx.drawImage(wmIcon, iconX, iconY, iconSize, iconSize);
  ctx.drawImage(wmEn, wordX, wordY, wordW, wordH);
  ctx.restore();

  const tempFilePath = await new Promise<string>((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas,
      fileType: 'jpg',
      quality: 0.92,
      destWidth: width,
      destHeight: height,
      success: (res) => {
        if (res?.tempFilePath) resolve(res.tempFilePath);
        else reject(new Error('水印大图生成为空'));
      },
      fail: (err) => reject(err instanceof Error ? err : new Error('水印大图导出失败')),
    });
  });

  await verifyExportedCanvasFile(tempFilePath);
  rememberWatermarkedPreview(sourceUrl, tempFilePath);
  return tempFilePath;
}
