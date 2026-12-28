/**
 * 微信小程序顶部胶囊与底部安全区动态计算（DESIGN.md §8）
 * 严禁写死 44px / 88px 状态栏与顶栏高度。
 */

export interface NavMetrics {
  readonly statusBarHeight: number;
  readonly navBarHeight: number;
  readonly totalHeaderHeight: number;
  readonly capsuleWidth: number;
  readonly capsuleHeight: number;
  readonly capsuleRightGap: number;
  readonly rightSafePadding: number;
  readonly safeAreaBottom: number;
  readonly windowWidth: number;
}

let cachedMetrics: NavMetrics | null = null;
let resizeListening = false;

export function invalidateNavMetricsCache(): void {
  cachedMetrics = null;
}

function ensureResizeListener(): void {
  if (resizeListening) return;
  if (typeof wx !== 'undefined' && typeof wx.onWindowResize === 'function') {
    resizeListening = true;
    wx.onWindowResize(() => {
      cachedMetrics = null;
    });
  }
}

export function getNavMetrics(): NavMetrics {
  ensureResizeListener();

  let statusBarHeight = 44;
  let windowWidth = 390;
  let safeAreaBottom = 20;
  let windowMeasured = false;

  try {
    const win = wx.getWindowInfo();
    if (win && win.windowWidth > 0) {
      statusBarHeight = win.statusBarHeight || 44;
      windowWidth = win.windowWidth;
      windowMeasured = true;
      if (win.safeArea && win.screenHeight) {
        safeAreaBottom = Math.max(0, win.screenHeight - win.safeArea.bottom);
      }
    }
  } catch {
    // 兼容极低基础库兜底
  }

  if (
    cachedMetrics &&
    cachedMetrics.windowWidth === windowWidth &&
    cachedMetrics.statusBarHeight === statusBarHeight &&
    cachedMetrics.safeAreaBottom === safeAreaBottom
  ) {
    return cachedMetrics;
  }

  let capsuleTop = statusBarHeight + 6;
  let capsuleHeight = 32;
  let capsuleWidth = 87;
  let capsuleRight = windowWidth - 10;
  let capsuleValid = false;

  try {
    const rect = wx.getMenuButtonBoundingClientRect();
    if (
      rect &&
      rect.height > 0 &&
      rect.width > 0 &&
      rect.right > 0 &&
      rect.top >= 0 &&
      rect.right <= windowWidth + 8
    ) {
      capsuleTop = rect.top;
      capsuleHeight = rect.height;
      capsuleWidth = rect.width;
      capsuleRight = rect.right;
      capsuleValid = true;
    }
  } catch {
    // 开发者工具或特殊预览环境兜底
  }

  const topGap = Math.max(4, capsuleTop - statusBarHeight);
  const navBarHeight = capsuleHeight + topGap * 2;
  const capsuleRightGap = Math.max(8, windowWidth - capsuleRight);

  const metrics: NavMetrics = {
    statusBarHeight,
    navBarHeight,
    totalHeaderHeight: statusBarHeight + navBarHeight,
    capsuleWidth,
    capsuleHeight,
    capsuleRightGap,
    rightSafePadding: capsuleWidth + capsuleRightGap + 12,
    safeAreaBottom,
    windowWidth,
  };

  if (windowMeasured && capsuleValid) {
    cachedMetrics = metrics;
  }

  return metrics;
}
