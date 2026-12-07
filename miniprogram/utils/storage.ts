/**
 * 类型安全的微信小程序本地存储封装
 */

export const STORAGE_KEYS = {
  SEASON: 'flora_season_v1',
  SESSION: 'flora_session_v1',
  SAVED_BOUQUETS: 'flora_saved_bouquets_v1',
  LIKED_POST_IDS: 'flora_liked_post_ids_v1',
} as const;

export function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = wx.getStorageSync(key);
    if (raw === '' || raw === undefined || raw === null) {
      return fallback;
    }
    return raw as T;
  } catch {
    return fallback;
  }
}

export function writeStorage<T>(key: string, value: T): void {
  try {
    wx.setStorageSync(key, value);
  } catch {
    // 静默兜底，防止超出本地存储配额阻断主流程
  }
}

export function removeStorage(key: string): void {
  try {
    wx.removeStorageSync(key);
  } catch {
    // noop
  }
}
