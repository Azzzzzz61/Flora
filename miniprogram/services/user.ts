import { FEATURES } from '../config/features';
import {
  CITY_OPTIONS,
  MOCK_DEFAULT_PROFILE,
  MOCK_INITIAL_SAVED_BOUQUETS,
  MOCK_MY_LIKES,
  MOCK_MY_WORKS,
} from '../mock/user';
import type { BouquetRecipeCard } from '../types/bouquet';
import type {
  ProfileDraft,
  ProfileNoteTile,
  SavedBouquetRecord,
  UserProfile,
  UserSession,
  WeChatOpenIdLoginInput,
  WeChatPhoneLoginInput,
} from '../types/user';
import { readStorage, readStorageStrict, removeStorage, STORAGE_KEYS, writeStorage } from '../utils/storage';
import { apiRequest, FloraApiError, mockDelay } from './request';

export function getCityOptions(): readonly string[] {
  return CITY_OPTIONS;
}

// 演示版只有一个本地账号。退出时把资料和访客状态一次写完，不保留登录凭据。
type LocalSession = UserSession & { readonly lastProfile?: UserProfile };

function saveSession(session: LocalSession): void {
  if (!writeStorage(STORAGE_KEYS.SESSION, session)) {
    throw new FloraApiError(50002, '本地保存失败，请检查存储空间后重试');
  }
}

function lastMockProfile(): UserProfile {
  const stored = readStorageStrict<LocalSession | null>(STORAGE_KEYS.SESSION, null);
  return stored?.profile ?? stored?.lastProfile ?? MOCK_DEFAULT_PROFILE;
}

function getDefaultLoggedInSession(): UserSession {
  return {
    isLoggedIn: true,
    accessToken: 'mock-flora-session-token',
    profile: { ...MOCK_DEFAULT_PROFILE },
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
  };
}

export async function getUserSession(): Promise<UserSession> {
  if (!FEATURES.USE_MOCK_DATA) {
    const cached = readStorage<UserSession | null>(STORAGE_KEYS.SESSION, null);
    if (!cached?.isLoggedIn) {
      return {
        isLoggedIn: false,
        profile: null,
        policyAgreed: false,
        updatedAt: new Date().toISOString(),
      };
    }
    return apiRequest<UserSession>({ path: '/v1/me' });
  }

  const cached = readStorageStrict<LocalSession | null>(STORAGE_KEYS.SESSION, null);
  if (cached) {
    if (cached.isLoggedIn) return mockDelay(cached);
    return mockDelay({ isLoggedIn: false, profile: null, policyAgreed: false, updatedAt: cached.updatedAt });
  }
  const initial = getDefaultLoggedInSession();
  saveSession(initial);
  return mockDelay(initial);
}

/**
 * v1.0 个人主体登录（ENABLE_PHONE_AUTH = false）：微信 OpenID + 头像昵称填写
 */
export async function loginWithWeChatOpenId(input: WeChatOpenIdLoginInput): Promise<UserSession> {
  if (!input.policyAgreed) {
    throw new FloraApiError(40001, '请先勾选同意《用户协议》与《隐私政策》');
  }
  const nickname = input.nickname.trim();
  if (!nickname) {
    throw new FloraApiError(40002, '请先填写昵称（1–16 个字符）');
  }

  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<UserSession>({
      path: '/v1/auth/wechat/openid',
      method: 'POST',
      data: { nickname, avatarKey: input.avatarKey },
    });
  }

  const previous = lastMockProfile();
  const session: UserSession = {
    isLoggedIn: true,
    accessToken: `mock-openid-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: {
      ...previous,
      nickname,
      avatarKey: input.avatarKey || previous.avatarKey,
      authMode: 'openid_profile',
      maskedPhone: undefined,
    },
  };
  saveSession(session);
  return mockDelay(session);
}

/**
 * 企业/个体户主体登录（ENABLE_PHONE_AUTH = true）：微信一键绑定手机号
 */
export async function loginWithWeChatPhone(input: WeChatPhoneLoginInput): Promise<UserSession> {
  if (!FEATURES.ENABLE_PHONE_AUTH) {
    throw new FloraApiError(40302, '当前为个人主体模式，未开启微信手机号授权能力');
  }
  if (!input.policyAgreed) {
    throw new FloraApiError(40001, '请先勾选同意《用户协议》与《隐私政策》');
  }

  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<UserSession>({
      path: '/v1/auth/wechat/phone',
      method: 'POST',
      data: { phoneCode: input.phoneCode },
    });
  }

  const previous = lastMockProfile();
  const session: UserSession = {
    isLoggedIn: true,
    accessToken: `mock-phone-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: {
      ...previous,
      authMode: 'phone',
      maskedPhone: '138****6682',
    },
  };
  saveSession(session);
  return mockDelay(session);
}

export async function logout(): Promise<UserSession> {
  const guest: UserSession = {
    isLoggedIn: false,
    profile: null,
    policyAgreed: false,
    updatedAt: new Date().toISOString(),
  };
  saveSession(FEATURES.USE_MOCK_DATA ? { ...guest, lastProfile: lastMockProfile() } : guest);
  return mockDelay(guest);
}

export async function updateUserProfile(draft: ProfileDraft): Promise<UserProfile> {
  const nickname = draft.nickname.trim();
  if (!nickname || nickname.length > 16) {
    throw new FloraApiError(40002, '昵称不能为空，且需在 1–16 个字符以内');
  }

  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<UserProfile>({
      path: '/v1/me',
      method: 'PUT',
      data: {
        nickname,
        avatarKey: draft.avatarKey,
        city: draft.city,
        bio: draft.bio.trim().slice(0, 36),
      },
    });
  }

  const current = await getUserSession();
  if (!current.isLoggedIn || !current.profile) throw new FloraApiError(40101, '请先登录');
  const base = current.profile;
  const updated: UserProfile = {
    ...base,
    nickname,
    avatarKey: draft.avatarKey || base.avatarKey,
    city: draft.city,
    bio: draft.bio.trim().slice(0, 36),
  };
  saveSession({
    ...current,
    isLoggedIn: true,
    profile: updated,
    updatedAt: new Date().toISOString(),
  });
  return mockDelay(updated);
}

function readSavedBouquetsStore(): SavedBouquetRecord[] {
  const cached = readStorageStrict<SavedBouquetRecord[] | null>(STORAGE_KEYS.SAVED_BOUQUETS, null);
  if (cached) {
    return cached;
  }
  const initial = MOCK_INITIAL_SAVED_BOUQUETS.map((item) => ({
    ...item,
    selectedPrefs: [...item.selectedPrefs],
  }));
  saveBouquetsStore(initial);
  return initial;
}

function saveBouquetsStore(list: SavedBouquetRecord[]): void {
  if (!writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list)) throw new FloraApiError(50002, '本地存储失败');
}

export async function listSavedBouquets(): Promise<SavedBouquetRecord[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<SavedBouquetRecord[]>({ path: '/v1/me/saved-bouquets' });
  }
  return mockDelay(readSavedBouquetsStore());
}

export async function isBouquetSaved(bouquetId: string): Promise<boolean> {
  const list = await listSavedBouquets();
  return list.some((item) => item.bouquetId === bouquetId);
}

export async function toggleSaveBouquet(bouquetId: string): Promise<{ readonly saved: boolean }> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<{ readonly saved: boolean }>({
      path: `/v1/me/saved-bouquets/${encodeURIComponent(bouquetId)}`,
      method: 'PUT',
    });
  }

  const list = readSavedBouquetsStore();
  const idx = list.findIndex((item) => item.bouquetId === bouquetId);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveBouquetsStore(list);
    return mockDelay({ saved: false });
  }
  list.unshift({
    bouquetId,
    savedAt: new Date().toISOString(),
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '',
  });
  saveBouquetsStore(list);
  return mockDelay({ saved: true });
}

export interface RemovedSavedBouquet {
  readonly record: SavedBouquetRecord;
  readonly index: number;
}

export async function removeSavedBouquet(bouquetId: string): Promise<RemovedSavedBouquet | null> {
  const list = FEATURES.USE_MOCK_DATA ? readSavedBouquetsStore() : await listSavedBouquets();
  const index = list.findIndex(item => item.bouquetId === bouquetId);
  if (index < 0) return null;
  const [record] = list.splice(index, 1);
  if (FEATURES.USE_MOCK_DATA) {
    saveBouquetsStore(list);
  } else {
    await apiRequest({ path: `/v1/me/saved-bouquets/${encodeURIComponent(bouquetId)}`, method: 'DELETE' });
  }
  return { record, index };
}

export async function restoreSavedBouquet({ record, index }: RemovedSavedBouquet): Promise<void> {
  if (!FEATURES.USE_MOCK_DATA) {
    await apiRequest({
      path: `/v1/me/saved-bouquets/${encodeURIComponent(record.bouquetId)}`,
      method: 'PUT', data: { ...record, index },
    });
    return;
  }
  const list = readSavedBouquetsStore().filter(item => item.bouquetId !== record.bouquetId);
  list.splice(index, 0, record);
  saveBouquetsStore(list);
}

/** 编辑已有收藏和主动“收藏并保存”共用一次写入，不用反转收藏状态。 */
export async function updateSavedBouquetRecipe(
  card: BouquetRecipeCard,
  addIfMissing = false
): Promise<SavedBouquetRecord> {
  const { bouquetId, selectedPrefs, customNote, budget, pickupTime, greeting } = card;
  const patch = { selectedPrefs: [...selectedPrefs], customNote, budget, pickupTime, customGreeting: greeting };
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<SavedBouquetRecord>({
      path: '/v1/me/saved-bouquets/' + encodeURIComponent(bouquetId),
      method: 'PUT', data: patch,
    });
  }

  const list = readSavedBouquetsStore();
  const idx = list.findIndex(item => item.bouquetId === bouquetId);
  if (idx < 0 && !addIfMissing) throw new FloraApiError(40401, '这款花束已取消收藏');
  const record = { bouquetId, savedAt: list[idx]?.savedAt ?? new Date().toISOString(), ...patch };
  if (idx < 0) list.unshift(record);
  else list[idx] = record;
  saveBouquetsStore(list);
  return mockDelay(record);
}

export async function listMyWorks(): Promise<ProfileNoteTile[]> {
  if (!FEATURES.ENABLE_UGC_POSTING) {
    return mockDelay([]);
  }
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<ProfileNoteTile[]>({ path: '/v1/me/works' });
  }
  return mockDelay([...MOCK_MY_WORKS]);
}

export async function listMyLikes(): Promise<ProfileNoteTile[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<ProfileNoteTile[]>({ path: '/v1/me/likes' });
  }
  return mockDelay([...MOCK_MY_LIKES]);
}

export async function clearLocalCache(): Promise<boolean> {
  if (!FEATURES.ENABLE_GUANGHUA) return false;
  const key = STORAGE_KEYS.LIKED_POST_IDS;
  if (!readStorage<string[]>(key, []).length) return false;
  removeStorage(key);
  if (readStorage<string[]>(key, []).length) throw new Error('缓存清理失败');
  return true;
}
