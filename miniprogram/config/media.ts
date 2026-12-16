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
  wordmarkCn: '/assets/brand/flora-wordmark-cn.png',
  wordmarkEn: '/assets/brand/flora-wordmark-en.png',
} as const;

/** 「挑花」首页得物式无框金刚区 5 枚主题图标（透明 PNG，业务层仍经 resolveMediaUrl 解析） */
export const TIAOHUA_KING_ICONS = {
  hot: '/assets/tiaohua/king-hot.png',
  season: '/assets/tiaohua/king-season.png',
  gift: '/assets/tiaohua/king-gift.png',
  budget: '/assets/tiaohua/king-budget.png',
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

export function resolveMediaUrl(assetKey: string): string {
  if (!assetKey) {
    return '';
  }
  if (
    assetKey.startsWith('http://') ||
    assetKey.startsWith('https://') ||
    assetKey.startsWith('/assets/') ||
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
