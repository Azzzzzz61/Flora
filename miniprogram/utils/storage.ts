/**
 * 类型安全的微信小程序本地存储封装
 *
 * 严格分区：
 * - 公开目录快照缓存使用独立前缀 `flora_cat_`；
 * - 私有会话与本地收藏使用 `flora_session_v1` / `flora_saved_bouquets_v1`。
 */

export const STORAGE_KEYS = {
  SEASON: 'flora_season_v1',
  SESSION: 'flora_session_v1',
  SAVED_BOUQUETS: 'flora_saved_bouquets_v1',
  LIKED_POST_IDS: 'flora_liked_post_ids_v1',
  SPLASH_STATE: 'flora_splash_state_v1',
  SEARCH_HISTORY: 'flora_search_history_v1',
  CATALOG_POINTER_PREFIX: 'flora_cat_ptr_',
  CATALOG_OBJECT_PREFIX: 'flora_cat_obj_',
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
