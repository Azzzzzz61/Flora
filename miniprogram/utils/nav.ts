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

export function getNavMetrics(): NavMetrics {
  let statusBarHeight = 44;
  let windowWidth = 390;
  let safeAreaBottom = 20;

  try {
    const win = wx.getWindowInfo();
    statusBarHeight = win.statusBarHeight || 44;
    windowWidth = win.windowWidth || 390;
    if (win.safeArea && win.screenHeight) {
      safeAreaBottom = Math.max(0, win.screenHeight - win.safeArea.bottom);
    }
  } catch {
    // 兼容极低基础库兜底
  }

  if (
    cachedMetrics &&
    cachedMetrics.windowWidth === windowWidth &&
    cachedMetrics.statusBarHeight === statusBarHeight
  ) {
    return cachedMetrics;
  }

  let capsuleTop = statusBarHeight + 6;
  let capsuleHeight = 32;
  let capsuleWidth = 87;
  let capsuleRight = windowWidth - 10;

  try {
    const rect = wx.getMenuButtonBoundingClientRect();
    if (rect && rect.height > 0) {
      capsuleTop = rect.top;
      capsuleHeight = rect.height;
      capsuleWidth = rect.width;
      capsuleRight = rect.right;
    }
  } catch {
    // 开发者工具或特殊预览环境兜底
  }

  const topGap = Math.max(4, capsuleTop - statusBarHeight);
  const navBarHeight = capsuleHeight + topGap * 2;
  const capsuleRightGap = Math.max(8, windowWidth - capsuleRight);

  cachedMetrics = {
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

  return cachedMetrics;
}
