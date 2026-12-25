/**
 * 类型安全的微信小程序本地存储封装
 */

export const STORAGE_KEYS = {
  SEASON: 'flora_season_v1',
  SESSION: 'flora_session_v1',
  SAVED_BOUQUETS: 'flora_saved_bouquets_v1',
  LIKED_POST_IDS: 'flora_liked_post_ids_v1',
  SPLASH_STATE: 'flora_splash_state_v1',
} as const;

// 需要在读取后继续写入的业务必须区分“不存在”和“读取失败”，防止用默认值覆盖原记录。
export function readStorageStrict<T>(key: string, fallback: T): T {
  const raw = wx.getStorageSync(key);
  return raw === '' || raw == null ? fallback : raw as T;
}

export function readStorage<T>(key: string, fallback: T): T {
  try {
    return readStorageStrict(key, fallback);
  } catch {
    return fallback;
  }
}

export function writeStorage<T>(key: string, value: T): boolean {
  try {
    wx.setStorageSync(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(key: string): void {
  try {
    wx.removeStorageSync(key);
  } catch {
    // noop
  }
}
