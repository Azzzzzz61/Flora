import { FEATURES } from '../config/features';
import {
  CITY_OPTIONS,
  MOCK_DEFAULT_PROFILE,
  MOCK_INITIAL_SAVED_BOUQUETS,
  MOCK_MY_LIKES,
  MOCK_MY_WORKS,
} from '../mock/user';
import type { RecipePrefTag } from '../types/bouquet';
import type {
  ProfileDraft,
  ProfileNoteTile,
  SavedBouquetRecord,
  UserProfile,
  UserSession,
  WeChatOpenIdLoginInput,
  WeChatPhoneLoginInput,
} from '../types/user';
import { readStorage, removeStorage, STORAGE_KEYS, writeStorage } from '../utils/storage';
import { apiRequest, FloraApiError, mockDelay } from './request';

export function getCityOptions(): readonly string[] {
  return CITY_OPTIONS;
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

  const cached = readStorage<UserSession | null>(STORAGE_KEYS.SESSION, null);
  if (cached) {
    return mockDelay(cached);
  }
  const initial = getDefaultLoggedInSession();
  writeStorage(STORAGE_KEYS.SESSION, initial);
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

  const session: UserSession = {
    isLoggedIn: true,
    accessToken: `mock-openid-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: {
      ...MOCK_DEFAULT_PROFILE,
      nickname,
      avatarKey: input.avatarKey || MOCK_DEFAULT_PROFILE.avatarKey,
      authMode: 'openid_profile',
      maskedPhone: undefined,
    },
  };
  writeStorage(STORAGE_KEYS.SESSION, session);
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

  const session: UserSession = {
    isLoggedIn: true,
    accessToken: `mock-phone-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: {
      ...MOCK_DEFAULT_PROFILE,
      authMode: 'phone',
      maskedPhone: '138****6682',
    },
  };
  writeStorage(STORAGE_KEYS.SESSION, session);
  return mockDelay(session);
}

export async function logout(): Promise<UserSession> {
  const guest: UserSession = {
    isLoggedIn: false,
    profile: null,
    policyAgreed: false,
    updatedAt: new Date().toISOString(),
  };
  writeStorage(STORAGE_KEYS.SESSION, guest);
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
  const base = current.profile || MOCK_DEFAULT_PROFILE;
  const updated: UserProfile = {
    ...base,
    nickname,
    avatarKey: draft.avatarKey || base.avatarKey,
    city: draft.city,
    bio: draft.bio.trim().slice(0, 36),
  };
  writeStorage<UserSession>(STORAGE_KEYS.SESSION, {
    ...current,
    isLoggedIn: true,
    profile: updated,
    updatedAt: new Date().toISOString(),
  });
  return mockDelay(updated);
}

function readSavedBouquetsStore(): SavedBouquetRecord[] {
  const cached = readStorage<SavedBouquetRecord[] | null>(STORAGE_KEYS.SAVED_BOUQUETS, null);
  if (cached) {
    return cached;
  }
  const initial = MOCK_INITIAL_SAVED_BOUQUETS.map((item) => ({
    ...item,
    selectedPrefs: [...item.selectedPrefs],
  }));
  writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, initial);
  return initial;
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
    writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list);
    return mockDelay({ saved: false });
  }
  list.unshift({
    bouquetId,
    savedAt: new Date().toISOString(),
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '',
  });
  writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list);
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
    writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list);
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
  writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list);
}

export async function updateSavedBouquetRecipe(
  bouquetId: string,
  patch: {
    readonly selectedPrefs: readonly RecipePrefTag[];
    readonly customNote: string;
  }
): Promise<SavedBouquetRecord> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<SavedBouquetRecord>({
      path: `/v1/me/saved-bouquets/${encodeURIComponent(bouquetId)}`,
      method: 'PUT',
      data: {
        selectedPrefs: patch.selectedPrefs,
        customNote: patch.customNote,
      },
    });
  }

  const list = readSavedBouquetsStore();
  const idx = list.findIndex((item) => item.bouquetId === bouquetId);
  if (idx < 0) throw new FloraApiError(40401, '这款花束已取消收藏');
  const record: SavedBouquetRecord = {
    ...list[idx],
    selectedPrefs: [...patch.selectedPrefs],
    customNote: patch.customNote,
  };
  list[idx] = record;
  writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list);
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

export async function clearLocalCache(): Promise<void> {
  removeStorage(STORAGE_KEYS.LIKED_POST_IDS);
  return mockDelay(undefined);
}
