import { closeAllOverlays } from './overlay-stack';

export type TabIndex = 0 | 1 | 2;
export const SHELL_ROUTE = 'pages/tiaohua/index';

export interface TabIntent {
  tab: TabIndex;
  speciesId?: string;
  scrollTop?: boolean;
  replaySplash?: boolean;
}

// 整个意图一起领取或作废，避免旧筛选、回顶或开屏请求泄漏到下一次返回。
let pendingTabIntent: TabIntent | undefined;
export function takeTabIntent() {
  const next = pendingTabIntent;
  pendingTabIntent = undefined;
  return next;
}

export function parseTabIntent(query: Record<string, string | undefined>): TabIntent {
  const tab = query.tab === '0' ? 0 : query.tab === '2' ? 2 : 1;
  const id = query.speciesId;
  return {
    tab,
    speciesId: tab === 1 && id && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id) ? id : undefined,
    scrollTop: query.scrollTop === '1',
    replaySplash: tab === 1 && query.replaySplash === '1',
  };
}

export function goToTab(tab: TabIndex, options: Omit<TabIntent, 'tab'> = {}) {
  const intent = parseTabIntent({
    tab: String(tab), speciesId: options.speciesId,
    scrollTop: options.scrollTop ? '1' : '', replaySplash: options.replaySplash ? '1' : '',
  });
  const pages = getCurrentPages();
  const host = pages.findIndex(page => page.route === SHELL_ROUTE);
  if (host < 0) {
    closeAllOverlays();
    pendingTabIntent = undefined;
    const params = [];
    if (tab !== 1) params.push('tab=' + tab);
    if (intent.speciesId) params.push('speciesId=' + encodeURIComponent(intent.speciesId));
    if (intent.scrollTop) params.push('scrollTop=1');
    if (intent.replaySplash) params.push('replaySplash=1');
    wx.reLaunch({ url: '/' + SHELL_ROUTE + (params.length ? '?' + params.join('&') : '') });
    return;
  }
  const delta = pages.length - 1 - host;
  if (!delta) {
    closeAllOverlays();
    (pages[host] as unknown as { applyIntent(intent: TabIntent): void }).applyIntent(intent);
    return;
  }
  pendingTabIntent = intent;
  wx.navigateBack({
    delta,
    fail: () => {
      if (pendingTabIntent === intent) pendingTabIntent = undefined;
      wx.showToast({ title: '返回失败，请重试', icon: 'none' });
    },
  });
}
