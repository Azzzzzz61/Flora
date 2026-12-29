import { getWxCloud } from '../config/features';
import { BRAND_ASSETS, isAllowedCloudFileId, isBrandAssetPath, resolveMediaUrl } from '../config/media';

/**
 * 统一跨端 Canvas 2D 异步图片加载器（cloudbase-arch-contract.md §5.1）
 *
 * 强制红线：
 * 1. 严禁向 Canvas 2D 喂 WebP 或未下载的 `cloud://` / 远端 `https://` URL；
 * 2. 公有 HTTPS 走 `wx.downloadFile`（验 200），失败且存在可信 fileID 时至多 1 次 `wx.cloud.downloadFile` 备用；
 *    私有头像 `cloud://` 直接 `wx.cloud.downloadFile`；
 * 3. 取 SDK 返回的 `tempFilePath` → `wx.getImageInfo` 验真实格式与宽高 → 当前 `canvas.createImage()`
 *    先绑 `onload`/`onerror` 再赋本地 `src`（不跨 Canvas 复用 Image）；
 * 4. 并发上限 2、单次超时 8s；仅复用仍存在于本机临时目录的文件；
 * 5. `avatar` 失败自动回退品牌预设图；`cover` / `tile` 关键图失败明确报错，严禁导出白图。
 */

export type CanvasImagePurpose = 'brand' | 'cover' | 'tile' | 'avatar';

export type CanvasImageRef =
  | string
  | {
      readonly url?: string;
      readonly fileID?: string;
    };

const MAX_CONCURRENT_DOWNLOADS = 2;
const DOWNLOAD_TIMEOUT_MS = 8000;
const ALLOWED_IMAGE_TYPES = new Set(['jpeg', 'jpg', 'png']);
const WEBP_EXT_PATTERN = /\.webp(?:$|[?#])/i;

let activeDownloads = 0;
const waitQueue: Array<() => void> = [];
const localTempCache = new Map<string, string>();

export function resetCanvasImageCacheForTest(): void {
  localTempCache.clear();
  activeDownloads = 0;
  waitQueue.length = 0;
}

function acquireSlot(): Promise<void> {
  if (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloads += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeDownloads += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeDownloads = Math.max(0, activeDownloads - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function isLocalTempFileAlive(filePath: string): boolean {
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

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    }, ms);
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function downloadHttpsToTemp(url: string): Promise<string> {
  if (typeof wx === 'undefined' || typeof wx.downloadFile !== 'function') {
    return Promise.reject(new Error('当前环境不支持文件下载'));
  }
  return withTimeout(
    new Promise<string>((resolve, reject) => {
      wx.downloadFile({
        url,
        timeout: DOWNLOAD_TIMEOUT_MS,
        success(res) {
          if (res.statusCode === 200 && res.tempFilePath) {
            resolve(res.tempFilePath);
            return;
          }
          reject(new Error(`图片下载失败(${res.statusCode})`));
        },
        fail() {
          reject(new Error('图片下载失败，请检查网络'));
        },
      });
    }),
    DOWNLOAD_TIMEOUT_MS + 200,
    '图片下载超时，请重试',
  );
}

function downloadCloudFileToTemp(fileID: string): Promise<string> {
  if (!isAllowedCloudFileId(fileID)) {
    return Promise.reject(new Error('云文件标识不合法'));
  }
  const cloud = getWxCloud();
  if (!cloud || typeof cloud.downloadFile !== 'function') {
    return Promise.reject(new Error('云下载通道不可用'));
  }
  return withTimeout(
    new Promise<string>((resolve, reject) => {
      cloud.downloadFile({
        fileID,
        success(res) {
          if (res?.tempFilePath) {
            resolve(res.tempFilePath);
            return;
          }
          reject(new Error('云图片下载结果无效'));
        },
        fail() {
          reject(new Error('云图片下载失败，请重试'));
        },
      });
    }),
    DOWNLOAD_TIMEOUT_MS + 200,
    '云图片下载超时，请重试',
  );
}

async function verifyLocalImageFile(localPath: string, allowPng: boolean): Promise<void> {
  if (WEBP_EXT_PATTERN.test(localPath)) {
    throw new Error('Canvas 2D 禁止加载 WebP 图片');
  }
  if (typeof wx === 'undefined' || typeof wx.getImageInfo !== 'function') {
    throw new Error('无法校验图片格式');
  }
  const info = await withTimeout(
    new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) => {
      wx.getImageInfo({
        src: localPath,
        success: resolve,
        fail: () => reject(new Error('图片格式校验失败，请重试')),
      });
    }),
    DOWNLOAD_TIMEOUT_MS,
    '图片校验超时，请重试',
  );
  if (!info || !info.width || !info.height) {
    throw new Error('图片尺寸无效');
  }
  const fmt = typeof info.type === 'string' ? info.type.toLowerCase() : '';
  if (!fmt) throw new Error('无法校验图片格式');
  if (fmt === 'webp' || !ALLOWED_IMAGE_TYPES.has(fmt)) {
    throw new Error(`不支持的导出图片格式: ${fmt}`);
  }
  if (!allowPng && fmt !== 'jpeg' && fmt !== 'jpg') {
    throw new Error(`关键照片必须为 JPG 格式: ${fmt}`);
  }
}

function decodeIntoCanvas(canvas: WechatMiniprogram.Canvas, localSrc: string): Promise<WechatMiniprogram.Image> {
  if (/^(?:https?:|cloud:)\/\//i.test(localSrc)) {
    return Promise.reject(new Error('禁止向 Canvas 2D 直接传入远端或 cloud:// 地址'));
  }
  if (WEBP_EXT_PATTERN.test(localSrc)) {
    return Promise.reject(new Error('Canvas 2D 禁止解码 WebP 图片'));
  }
  return withTimeout(
    new Promise<WechatMiniprogram.Image>((resolve, reject) => {
      const image = canvas.createImage();
      // 严格先绑定事件回调再赋 src，防同步触发漏接
      image.onload = () => {
        if (image.width > 0 && image.height > 0) {
          resolve(image);
        } else {
          reject(new Error('图片解码尺寸无效'));
        }
      };
      image.onerror = () => reject(new Error('图片解码失败，请重试'));
      image.src = localSrc;
    }),
    DOWNLOAD_TIMEOUT_MS,
    '图片解码超时，请重试',
  );
}

async function resolveToLocalPath(ref: CanvasImageRef, purpose: CanvasImagePurpose): Promise<string> {
  const rawUrl = typeof ref === 'string' ? ref : (ref?.url || '');
  const rawFileId = typeof ref === 'string'
    ? (ref.startsWith('cloud://') ? ref : '')
    : (ref?.fileID || '');

  if (WEBP_EXT_PATTERN.test(rawUrl) || WEBP_EXT_PATTERN.test(rawFileId)) {
    throw new Error('导出画布仅支持 JPG/PNG，已拒绝 WebP');
  }

  const resolvedUrl = rawUrl ? resolveMediaUrl(rawUrl) : '';
  const safeFileId = rawFileId && isAllowedCloudFileId(rawFileId) ? rawFileId : '';

  // 1. 本地白名单资产或本机临时路径
  if (resolvedUrl && (isBrandAssetPath(resolvedUrl) || resolvedUrl.startsWith('/assets/mock/') || resolvedUrl.startsWith('wxfile://'))) {
    if (WEBP_EXT_PATTERN.test(resolvedUrl)) {
      throw new Error('本地 WebP 禁止用于 Canvas 2D');
    }
    if (!isBrandAssetPath(resolvedUrl)) await verifyLocalImageFile(resolvedUrl, purpose === 'avatar');
    return resolvedUrl;
  }

  // 2. 远端 HTTPS 或 cloud:// 下载（并发上限 2、复用存活临时文件、至多 1 次备用）
  const cacheKey = resolvedUrl || safeFileId;
  if (!cacheKey) {
    throw new Error('图片地址无效或未授权');
  }
  const cached = localTempCache.get(cacheKey);
  if (cached && isLocalTempFileAlive(cached)) {
    return cached;
  }
  if (cached) {
    localTempCache.delete(cacheKey);
  }

  await acquireSlot();
  try {
    let tempFilePath = '';
    if (resolvedUrl.startsWith('https://')) {
      try {
        tempFilePath = await downloadHttpsToTemp(resolvedUrl);
      } catch (httpsErr) {
        if (safeFileId) {
          tempFilePath = await downloadCloudFileToTemp(safeFileId);
        } else {
          throw httpsErr;
        }
      }
    } else if (resolvedUrl.startsWith('cloud://') || safeFileId) {
      tempFilePath = await downloadCloudFileToTemp(resolvedUrl.startsWith('cloud://') ? resolvedUrl : safeFileId);
    } else {
      throw new Error('不支持的图片来源');
    }

    const allowPng = purpose === 'brand' || purpose === 'avatar';
    await verifyLocalImageFile(tempFilePath, allowPng);
    localTempCache.set(cacheKey, tempFilePath);
    return tempFilePath;
  } finally {
    releaseSlot();
  }
}

export async function prefetchCanvasImage(
  ref: CanvasImageRef,
  purpose: CanvasImagePurpose = 'cover',
): Promise<string> {
  return resolveToLocalPath(ref, purpose);
}

export async function loadCanvasImage(
  canvas: WechatMiniprogram.Canvas,
  ref: CanvasImageRef,
  purpose: CanvasImagePurpose,
): Promise<WechatMiniprogram.Image> {
  try {
    const localPath = await resolveToLocalPath(ref, purpose);
    return await decodeIntoCanvas(canvas, localPath);
  } catch (error) {
    if (purpose === 'avatar') {
      return decodeIntoCanvas(canvas, BRAND_ASSETS.icon);
    }
    throw error instanceof Error ? error : new Error('图片加载失败，请重试');
  }
}

export async function verifyExportedCanvasFile(tempFilePath: string): Promise<void> {
  if (!tempFilePath) {
    throw new Error('导出文件生成失败，请重试');
  }
  if (typeof wx === 'undefined' || typeof wx.getImageInfo !== 'function') {
    throw new Error('无法校验图片格式');
  }
  const info = await new Promise<WechatMiniprogram.GetImageInfoSuccessCallbackResult>((resolve, reject) => {
    wx.getImageInfo({
      src: tempFilePath,
      success: resolve,
      fail: () => reject(new Error('导出图片校验失败，请重试')),
    });
  });
  if (!info?.type || !ALLOWED_IMAGE_TYPES.has(info.type.toLowerCase()) || !info.width || !info.height) {
    throw new Error('导出图片尺寸异常，请重试');
  }
}
