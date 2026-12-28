import { FEATURES, isValidHttpsOrigin, type SeasonKey } from './features';

/**
 * 统一媒体路径解析器（同步校验与映射）
 *
 * 严格遵循 cloudbase-arch-contract.md §5.1：
 * - 品牌与底栏图标走本地 `/assets/` 白名单；
 * - 保留 3 轮 URL 解码与点段/反斜杠/NUL/残余百分号检查；
 * - HTTPS 严格限定已配置的精确主机/端口与路径前缀，拒绝 HTTP、用户信息、任意域名、片段与未授权 query；
 * - `cloud://` 精准校验当前环境 ID、允许桶白名单与合法前缀，绝不拼接为相对路径；
 * - `wxfile://` 仅放行 SDK 返回的干净临时路径。
 */
export const BRAND_ASSETS = {
  icon: '/assets/brand/flora-icon.png',
  iconMono: '/assets/brand/flora-icon-mono.png',
  wordmarkCn: '/assets/brand/flora-wordmark-cn.png',
  wordmarkEn: '/assets/brand/flora-wordmark-en.png',
} as const;

export const SPLASH_BLOOM_ASSETS: Record<SeasonKey, string> = {
  spring: '/assets/brand/splash/spring-peony.png',
  summer: '/assets/brand/splash/summer-hydrangea.png',
  autumn: '/assets/brand/splash/autumn-austin-rose.png',
  winter: '/assets/brand/splash/winter-anemone.png',
};

export const TIAOHUA_KING_ICONS = {
  daily: '/assets/tiaohua/king-daily.png',
  festival: '/assets/tiaohua/king-festival.png',
  season: '/assets/tiaohua/king-season.png',
  cool: '/assets/tiaohua/king-cool.png',
  pet: '/assets/tiaohua/king-pet.png',
} as const;

export type TiaohuaKingKey = keyof typeof TIAOHUA_KING_ICONS;
export type DockTabKey = 'botany' | 'bloom' | 'me';

export function getDockOutlineIcon(tab: DockTabKey): string {
  return `/assets/dock/outline-${tab}.png`;
}

export function getDockHeroIcon(season: SeasonKey, tab: DockTabKey): string {
  return `/assets/dock/${season}-${tab}.png`;
}

const MEDIA_ENCODED_TRAVERSAL_PATTERN = /\.%2e|%2e%2e|%2f|%5c|%00/i;
const MEDIA_MAX_DECODE_ROUNDS = 3;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const LOCAL_BRAND_PREFIXES = ['/assets/brand/', '/assets/dock/', '/assets/tiaohua/'] as const;
const CLOUD_OBJECT_MEDIA_REGEX = /^objects\/[0-9a-f]{64}\.(?:webp|jpg)$/;
const CLOUD_OBJECT_JSON_REGEX = /^objects\/[0-9a-f]{64}\.json$/;
const CLOUD_FILE_ID_REGEX = /^cloud:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\/(.+)$/;
const ALLOWED_CLOUD_PATH_REGEX = /^(?:(?:public\/)?objects\/[0-9a-f]{64}\.(?:webp|jpg|json)|private\/avatars\/[0-9a-f]{32}\/[0-9a-f]{32}\.jpg)$/;
const WXFILE_SAFE_REGEX = /^wxfile:\/\/[a-zA-Z0-9._/-]+$/;

function decodeMediaKeyForCheck(raw: string): string | null {
  let current = raw;
  for (let round = 0; round < MEDIA_MAX_DECODE_ROUNDS; round += 1) {
    if (!/%/.test(current)) break;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) break;
    current = decoded;
  }
  if (/%/.test(current)) return null;
  return current;
}

function hasUnsafeMediaPath(value: string): boolean {
  if (!value) return false;
  if (CONTROL_CHAR_PATTERN.test(value) || value.includes('\\') || value.includes('..')) return true;
  if (MEDIA_ENCODED_TRAVERSAL_PATTERN.test(value)) return true;
  return value.split(/[\\/]/).some((segment) => segment === '..' || segment === '.');
}

function parseOriginAndPrefix(rawOrigin: string): { origin: string; prefix: string } | null {
  if (!isValidHttpsOrigin(rawOrigin)) return null;
  const clean = rawOrigin.trim().replace(/\/+$/, '');
  const match = /^(https:\/\/[a-z0-9.-]+(?::\d{1,5})?)(\/[a-z0-9._/-]*)?$/i.exec(clean);
  if (!match) return null;
  return {
    origin: match[1].toLowerCase(),
    prefix: (match[2] || '').replace(/\/+$/, ''),
  };
}

function matchesConfiguredHttpsUrl(url: string, allowedOrigins: readonly string[], allowJson: boolean): boolean {
  if (!url.startsWith('https://')) return false;
  if (url.includes('?') || url.includes('#') || url.includes('@')) return false;
  const match = /^(https:\/\/[a-z0-9.-]+(?::\d{1,5})?)(\/[^\s]+)$/i.exec(url);
  if (!match) return false;
  const reqOrigin = match[1].toLowerCase();
  const reqPath = match[2];

  for (const rawBase of allowedOrigins) {
    const parsed = parseOriginAndPrefix(rawBase);
    if (!parsed || parsed.origin !== reqOrigin) continue;
    let relPath = reqPath;
    if (parsed.prefix) {
      if (!reqPath.startsWith(`${parsed.prefix}/`)) continue;
      relPath = reqPath.slice(parsed.prefix.length);
    }
    const trimmed = relPath.replace(/^\/+/, '');
    if (CLOUD_OBJECT_MEDIA_REGEX.test(trimmed)) return true;
    if (allowJson && (CLOUD_OBJECT_JSON_REGEX.test(trimmed) || `/${trimmed}` === FEATURES.CLOUDBASE_BOOTSTRAP_PATH)) {
      return true;
    }
  }
  return false;
}

export function isBrandAssetPath(assetKey: string): boolean {
  if (!assetKey || hasUnsafeMediaPath(assetKey)) return false;
  return LOCAL_BRAND_PREFIXES.some((prefix) => assetKey.startsWith(prefix));
}

export function isAllowedCloudFileId(ref: string): boolean {
  if (!ref || typeof ref !== 'string') return false;
  const decoded = decodeMediaKeyForCheck(ref);
  if (decoded === null || hasUnsafeMediaPath(ref) || hasUnsafeMediaPath(decoded)) return false;
  if (ref.includes('?') || ref.includes('#') || ref.includes('@')) return false;
  const match = CLOUD_FILE_ID_REGEX.exec(ref);
  if (!match) return false;
  const [, fidEnv, fidBucket, relPath] = match;
  const expectedEnv = FEATURES.CLOUDBASE_ENV_ID.trim();
  if (!expectedEnv || fidEnv !== expectedEnv) return false;
  if (!FEATURES.CLOUDBASE_ALLOWED_BUCKETS.includes(fidBucket)) return false;
  return ALLOWED_CLOUD_PATH_REGEX.test(relPath);
}

/**
 * 解析公开静态目录对象（.json / bootstrap）HTTPS 地址
 */
export function resolveCatalogObjectUrl(objectKey: string): string {
  if (!objectKey || typeof objectKey !== 'string') return '';
  const decoded = decodeMediaKeyForCheck(objectKey);
  if (decoded === null || hasUnsafeMediaPath(objectKey) || hasUnsafeMediaPath(decoded)) return '';
  if (objectKey.startsWith('http://') || objectKey.startsWith('cloud://')) return '';
  if (objectKey.startsWith('https://')) {
    return matchesConfiguredHttpsUrl(objectKey, [FEATURES.CLOUDBASE_MANIFEST_ORIGIN], true) ? objectKey : '';
  }
  const base = FEATURES.CLOUDBASE_MANIFEST_ORIGIN.trim().replace(/\/+$/, '');
  if (!isValidHttpsOrigin(base)) return '';
  const normalized = objectKey.replace(/^\/+/, '');
  const bootstrapRel = FEATURES.CLOUDBASE_BOOTSTRAP_PATH.replace(/^\/+/, '');
  if (!CLOUD_OBJECT_JSON_REGEX.test(normalized) && normalized !== bootstrapRel) return '';
  return `${base}/${normalized}`;
}

export function resolveMediaUrl(assetKey: string): string {
  if (!assetKey || typeof assetKey !== 'string') {
    return '';
  }
  const decodedKey = decodeMediaKeyForCheck(assetKey);
  if (decodedKey === null) {
    return '';
  }
  if (hasUnsafeMediaPath(assetKey) || hasUnsafeMediaPath(decodedKey)) {
    return '';
  }
  if (assetKey.startsWith('http://')) {
    return '';
  }
  if (isBrandAssetPath(assetKey)) {
    return assetKey;
  }
  if (assetKey.startsWith('/assets/mock/')) {
    return FEATURES.USE_MOCK_DATA ? assetKey : '';
  }
  if (assetKey.startsWith('/assets/')) {
    return '';
  }
  if (assetKey.startsWith('wxfile://')) {
    return WXFILE_SAFE_REGEX.test(assetKey) ? assetKey : '';
  }
  if (assetKey.startsWith('cloud://')) {
    return isAllowedCloudFileId(assetKey) ? assetKey : '';
  }
  if (assetKey.startsWith('https://')) {
    return matchesConfiguredHttpsUrl(assetKey, [FEATURES.CLOUDBASE_MEDIA_ORIGIN], false) ? assetKey : '';
  }
  if (assetKey.includes(':') || assetKey.includes('?') || assetKey.includes('#') || assetKey.includes('@')) {
    return '';
  }
  const normalized = assetKey.replace(/^\/+/, '');
  if (!normalized) return '';
  if (FEATURES.USE_MOCK_DATA) {
    return `/assets/mock/${normalized}`;
  }
  if (!CLOUD_OBJECT_MEDIA_REGEX.test(normalized)) {
    return '';
  }
  const base = FEATURES.CLOUDBASE_MEDIA_ORIGIN.trim().replace(/\/+$/, '');
  if (!isValidHttpsOrigin(base)) {
    return '';
  }
  return `${base}/${normalized}`;
}
