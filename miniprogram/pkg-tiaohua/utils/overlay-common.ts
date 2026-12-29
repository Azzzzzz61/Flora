import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { getSeasonMeta } from '../../config/seasons';
import { updateOverlayScrollTop } from '../../utils/overlay-stack';
import { goToTab } from '../../utils/tab-shell';
import { listBouquetPage } from '../../services/bouquet';

/** 全部 6 类浮层共用的基础属性声明 */
export const OVERLAY_BASE_PROPERTIES = {
  overlayMode: { type: Boolean, value: false },
  overlayKey: { type: String, value: '' },
  initialScrollTop: { type: Number, value: 0 },
  refreshTick: { type: Number, value: 0 },
};

/** 需感知顶层状态（isTop）的浮层基础属性声明 */
export const OVERLAY_TOP_PROPERTIES = {
  ...OVERLAY_BASE_PROPERTIES,
  isTop: { type: Boolean, value: true },
};

interface OverlayHostContext {
  readonly properties: {
    readonly overlayMode: boolean;
    readonly overlayKey: string;
  };
  readonly data: {
    readonly overlayMode?: boolean;
    readonly overlayKey?: string;
    readonly scrolled?: boolean;
  };
  setData(patch: Record<string, unknown>): void;
  triggerEvent(name: string, detail?: Record<string, unknown>): void;
}

export function notifyOverlayReady(ctx: OverlayHostContext): void {
  if (ctx.properties.overlayMode && ctx.properties.overlayKey) {
    ctx.triggerEvent('ready', { key: ctx.properties.overlayKey });
  }
}

export function triggerOverlayClose(ctx: OverlayHostContext): void {
  if (ctx.data.overlayMode) ctx.triggerEvent('close', { key: ctx.data.overlayKey });
  else if (getCurrentPages().length > 1) wx.navigateBack({ fail: () => goToTab(1) });
  else goToTab(1);
}

export async function firstShelfBouquetId(): Promise<string> {
  return (await listBouquetPage()).items[0]?.id || '';
}

export function buildInitialScrollPatch(
  rawScrollTop: unknown,
  scrolledThreshold = 8,
  includeAnimated = false,
): { top: number; patch: Record<string, unknown> } {
  const top = Math.max(0, Number(rawScrollTop) || 0);
  const patch: Record<string, unknown> = {};
  if (top > 0) {
    patch.scrollTarget = top;
    if (includeAnimated) patch.scrollAnimated = false;
    patch.scrolled = top > scrolledThreshold;
  }
  return { top, patch };
}

export function syncOverlayScroll(
  ctx: OverlayHostContext,
  e: WechatMiniprogram.ScrollViewScroll,
  scrolledThreshold = 8,
): number {
  const top = Math.max(0, Number(e?.detail?.scrollTop) || 0);
  const scrolled = top > scrolledThreshold;
  if (scrolled !== ctx.data.scrolled) ctx.setData({ scrolled });
  if (ctx.data.overlayMode && ctx.data.overlayKey) {
    updateOverlayScrollTop(ctx.data.overlayKey, top);
    ctx.triggerEvent('scrolltop', { key: ctx.data.overlayKey, scrollTop: top });
  }
  return top;
}

export function resolveCurrentSeasonKey(): SeasonKey {
  if (typeof getApp === 'function') {
    const app = getApp<FloraAppOption>();
    if (app?.globalData?.season) return app.globalData.season;
  }
  return FEATURES.DEFAULT_SEASON;
}

export function resolveOverlaySeasonClass(seasonClass?: string): string {
  return seasonClass || getSeasonMeta(resolveCurrentSeasonKey()).className;
}

export function splitLatin(raw: string): { latinName: string; cultivarCn: string } {
  const idx = raw.indexOf(' · ');
  if (idx < 0) return { latinName: raw, cultivarCn: '' };
  return { latinName: raw.slice(0, idx), cultivarCn: raw.slice(idx + 3) };
}

interface CoverImageItem {
  readonly id: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

interface MediaImageItem {
  readonly id: string;
  readonly imageUrl: string;
  readonly primaryImageUrl: string;
  readonly fallbackImageUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

export function handleCoverListError<T extends CoverImageItem>(
  ctx: { setData(patch: Record<string, unknown>): void },
  listKey: string,
  list: readonly T[],
  target: string | { id?: string; index?: number } | undefined,
): void {
  const ds = typeof target === 'string' ? { id: target } : (target || {});
  const idx = ds.id
    ? list.findIndex((item) => item.id === ds.id)
    : (ds.index !== undefined ? Number(ds.index) : -1);
  const item = list[idx];
  if (!item) return;
  if (!item.fallbackUsed && item.fallbackCoverUrl && item.fallbackCoverUrl !== item.coverUrl) {
    ctx.setData({
      [`${listKey}[${idx}]`]: { ...item, coverUrl: item.fallbackCoverUrl, fallbackUsed: true, imageError: false },
    });
    return;
  }
  ctx.setData({ [`${listKey}[${idx}]`]: { ...item, imageError: true } });
}

export function handleCoverListRetry<T extends CoverImageItem>(
  ctx: { setData(patch: Record<string, unknown>): void },
  listKey: string,
  list: readonly T[],
  id?: string,
): void {
  const idx = id ? list.findIndex((item) => item.id === id) : -1;
  const item = list[idx];
  if (!item) return;
  ctx.setData({
    [`${listKey}[${idx}]`]: {
      ...item,
      coverUrl: item.primaryCoverUrl,
      fallbackUsed: false,
      imageError: false,
      retryTick: (item.retryTick || 0) + 1,
    },
  });
}

export function handleMediaListError<T extends MediaImageItem>(
  ctx: { setData(patch: Record<string, unknown>): void },
  listKey: string,
  list: readonly T[],
  ds: { id?: string; index?: number },
): void {
  const idx = ds.id ? list.findIndex((item) => item.id === ds.id) : Number(ds.index);
  const item = list[idx];
  if (!item) return;
  if (!item.fallbackUsed && item.fallbackImageUrl && item.fallbackImageUrl !== item.imageUrl) {
    ctx.setData({
      [`${listKey}[${idx}]`]: { ...item, imageUrl: item.fallbackImageUrl, fallbackUsed: true, imageError: false },
    });
    return;
  }
  ctx.setData({ [`${listKey}[${idx}]`]: { ...item, imageError: true } });
}

export function handleMediaListRetry<T extends MediaImageItem>(
  ctx: { setData(patch: Record<string, unknown>): void },
  listKey: string,
  list: readonly T[],
  id?: string,
): void {
  const idx = id ? list.findIndex((item) => item.id === id) : -1;
  const item = list[idx];
  if (!item) return;
  ctx.setData({
    [`${listKey}[${idx}]`]: {
      ...item,
      imageUrl: item.primaryImageUrl,
      fallbackUsed: false,
      imageError: false,
      retryTick: (item.retryTick || 0) + 1,
    },
  });
}
