import { FEATURES, type SeasonKey } from './features';

/**
 * 统一媒体路径解析器
 *
 * - 品牌与底栏图标（brand / dock）常驻主包 `/assets/`，确保 0ms 无闪烁渲染与配方卡水印绘制；
 * - 业务内容图（花束、拆解图、单花标本、逛花实拍）传入相对键如 `guanghua/bouquet-lychee-rose.jpg`：
 *   - `USE_MOCK_DATA = true`：映射至本地压缩图 `/assets/mock/...`（离线可用、主包 < 2MB）；
 *   - `USE_MOCK_DATA = false`：自动映射至腾讯 COS CDN `${COS_CDN_BASE_URL}/...`。
 */
export const BRAND_ASSETS = {
  icon: '/assets/brand/flora-icon.png',
  iconMono: '/assets/brand/flora-icon-mono.png',
  wordmarkCn: '/assets/brand/flora-wordmark-cn.png',
  wordmarkEn: '/assets/brand/flora-wordmark-en.png',
} as const;

/** 「晨雾绽放」四季开屏主花透明 PNG8 资产（384×384 索引透明 PNG，常驻主包确保 0ms 零闪烁且 100% 命中微信白名单） */
export const SPLASH_BLOOM_ASSETS: Record<SeasonKey, string> = {
  spring: '/assets/brand/splash/spring-peony.png',
  summer: '/assets/brand/splash/summer-hydrangea.png',
  autumn: '/assets/brand/splash/autumn-austin-rose.png',
  winter: '/assets/brand/splash/winter-anemone.png',
};

/** 「挑花」首页得物式无框金刚区 5 枚主题图标（透明 PNG，业务层仍经 resolveMediaUrl 解析） */
export const TIAOHUA_KING_ICONS = {
  hot: '/assets/tiaohua/king-hot.png',
  season: '/assets/tiaohua/king-season.png',
  gift: '/assets/tiaohua/king-gift.png',
  daily: '/assets/tiaohua/king-daily.png',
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

/** 路径穿越特征：`..`、反斜杠、空字节以及单/混合 URL 编码点段与分隔符 */
const MEDIA_ENCODED_TRAVERSAL_PATTERN = /\.%2e|%2e%2e|%2f|%5c|%00/i;
const MEDIA_MAX_DECODE_ROUNDS = 3;

/** 循环解码最多 3 轮；遇到非法百分号编码直接判定不安全（返回 null） */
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
  if (value.includes('\0') || value.includes('\\') || value.includes('..')) return true;
  if (MEDIA_ENCODED_TRAVERSAL_PATTERN.test(value)) return true;
  return value.split(/[\\/]/).some((segment) => segment === '..' || segment === '.');
}

export function resolveMediaUrl(assetKey: string): string {
  if (!assetKey) {
    return '';
  }
  const decodedKey = decodeMediaKeyForCheck(assetKey);
  if (decodedKey === null) {
    return '';
  }
  if (hasUnsafeMediaPath(assetKey) || hasUnsafeMediaPath(decodedKey)) {
    return '';
  }
  if (
    assetKey.startsWith('http://') ||
    assetKey.startsWith('https://') ||
    assetKey.startsWith('/assets/') ||
    assetKey.startsWith('/pkg-guanghua/assets/') ||
    assetKey.startsWith('wxfile://')
  ) {
    return assetKey;
  }
  const normalized = assetKey.replace(/^\/+/, '');
  if (FEATURES.USE_MOCK_DATA) {
    return `/assets/mock/${normalized}`;
  }
  const base = FEATURES.COS_CDN_BASE_URL.replace(/\/+$/, '');
  return `${base}/${normalized}`;
}
