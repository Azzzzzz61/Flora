import { CITY_OPTIONS } from '../config/catalog-constants';
import { FEATURES, getWxCloud } from '../config/features';
import { BRAND_ASSETS, isBrandAssetPath, resolveMediaUrl } from '../config/media';
import type { BouquetRecipeCard } from '../types/bouquet';
import type {
  ProfileDraft,
  SavedBouquetPage,
  SavedBouquetRecord,
  SavedPageCursor,
  UserProfile,
  UserSession,
  WeChatOpenIdLoginInput,
  WeChatPhoneLoginInput,
} from '../types/user';
import { readStorageStrict, removeStorage, STORAGE_KEYS, writeStorage } from '../utils/storage';
import { clearCatalogFileCache, hasCatalogFileCache, isCatalogDegraded } from './catalog-client';
import { MOCK_DATA } from './mock-data';
import { clearRecMemoryState, REC_IMPRESSIONS_KEY, REC_PROFILE_KEY } from './rec-bridge';
import { callFlora, ERROR_CODES, FloraApiError, mockDelay } from './request';

export function getCityOptions(): readonly string[] {
  return CITY_OPTIONS;
}

type LocalSession = UserSession & { readonly lastProfile?: UserProfile };

interface CloudUserMeResponse {
  readonly hasProfile: boolean;
  readonly policyAgreed: boolean;
  readonly profile: UserProfile | null;
  readonly rev: number;
  readonly savedTotal: number;
}

interface CloudSavedSetResponse {
  readonly saved: boolean;
  readonly rev: number;
  readonly savedTotal: number;
  readonly undoId?: string;
  readonly record?: SavedBouquetRecord | null;
}

export interface SavedMutationEntry {
  readonly version: number;
  readonly bouquetId: string;
  readonly saved: boolean;
}

const MAX_SAVED_MUTATIONS = 64;
let cloudRev: number | undefined;
let savedChangeVersion = 0;
let savedMutations: SavedMutationEntry[] = [];

function recordSavedMutation(bouquetId: string, saved: boolean): void {
  if (!bouquetId) return;
  savedChangeVersion += 1;
  savedMutations.push({ version: savedChangeVersion, bouquetId, saved });
  if (savedMutations.length > MAX_SAVED_MUTATIONS) {
    savedMutations = savedMutations.slice(savedMutations.length - MAX_SAVED_MUTATIONS);
  }
}

export function getSavedMutationState(): {
  readonly version: number;
  readonly entries: readonly SavedMutationEntry[];
} {
  return { version: savedChangeVersion, entries: savedMutations };
}

export function resetCloudUserStateForTest(): void {
  cloudRev = undefined;
  savedChangeVersion = 0;
  savedMutations = [];
}

function createGuestSession(updatedAt = new Date().toISOString()): UserSession {
  return {
    isLoggedIn: false,
    identityReady: false,
    hasProfile: false,
    profile: null,
    policyAgreed: false,
    updatedAt,
  };
}

function saveLocalSession(session: LocalSession): void {
  if (!writeStorage(STORAGE_KEYS.SESSION, session)) {
    throw new FloraApiError(ERROR_CODES.STORAGE_ERROR, '本地保存失败，请检查存储空间后重试');
  }
}

function lastLocalProfile(): UserProfile | null {
  const stored = readStorageStrict<LocalSession | null>(STORAGE_KEYS.SESSION, null);
  const raw = stored?.profile ?? stored?.lastProfile ?? null;
  return raw ? sanitizeLocalProfile(raw) : null;
}

function isLocalFileAccessible(filePath: string): boolean {
  const fs = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function'
    ? wx.getFileSystemManager()
    : null;
  if (!fs || typeof fs.accessSync !== 'function') return true;
  try {
    fs.accessSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isActiveMockMediaKey(relPath: string): boolean {
  if (!FEATURES.USE_MOCK_DATA || !relPath) return false;
  for (const item of MOCK_DATA.bouquets) {
    if (item.coverImageKey?.replace(/^\/+/, '') === relPath) return true;
    if (item.thumbImageKey?.replace(/^\/+/, '') === relPath) return true;
  }
  for (const item of MOCK_DATA.species) {
    if (item.imageKey?.replace(/^\/+/, '') === relPath) return true;
    if (item.thumbImageKey?.replace(/^\/+/, '') === relPath) return true;
  }
  return false;
}

/**
 * 清理旧缓存中已废弃的本地 Mock 路径（如历史已下线目录）或已失效的本机文件路径，
 * 从源头避免渲染层请求不存在的图片触发红错；合法预设、云端与现存本机头像原样保留。
 */
export function sanitizeUserAvatarKey(rawKey?: string | null): string {
  if (!rawKey || typeof rawKey !== 'string') return '';
  const key = rawKey.trim();
  if (!key) return '';
  const resolved = resolveMediaUrl(key);
  if (!resolved) return '';
  if (isBrandAssetPath(resolved)) return key;
  if (resolved.startsWith('wxfile://')) {
    if (!FEATURES.USE_MOCK_DATA) return '';
    return isLocalFileAccessible(resolved) ? key : '';
  }
  if (resolved.startsWith('/assets/mock/')) {
    if (!FEATURES.USE_MOCK_DATA) return '';
    const rel = resolved.slice('/assets/mock/'.length);
    return isActiveMockMediaKey(rel) ? key : '';
  }
  return key;
}

export function resolveUserAvatarUrl(rawKey?: string | null): string {
  const safeKey = sanitizeUserAvatarKey(rawKey);
  return (safeKey ? resolveMediaUrl(safeKey) : '') || resolveMediaUrl(BRAND_ASSETS.icon);
}

function sanitizeLocalProfile(profile: UserProfile): UserProfile {
  const safeAvatarKey = sanitizeUserAvatarKey(profile.avatarKey);
  if (safeAvatarKey === profile.avatarKey) return profile;
  return { ...profile, avatarKey: safeAvatarKey };
}

function assertCloudWritable(): void {
  if (isCatalogDegraded()) {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '目录待更新，暂不可执行云端写入，请刷新后重试');
  }
}

async function ensureCloudRev(): Promise<number> {
  if (cloudRev !== undefined) return cloudRev;
  const me = await callFlora<CloudUserMeResponse>('flora-user', 'user.me', {}, { dedupeKey: 'user.me' });
  cloudRev = me.rev;
  return me.rev;
}

export async function getUserSession(): Promise<UserSession> {
  if (!FEATURES.USE_MOCK_DATA) {
    // 云模式去除 cached.isLoggedIn 短路，静默获取可信微信身份对应的云端资料与版本（零强登弹窗）
    const me = await callFlora<CloudUserMeResponse>('flora-user', 'user.me', {}, { dedupeKey: 'user.me' });
    cloudRev = me.rev;
    const safeProfile = me.hasProfile && me.profile ? sanitizeLocalProfile(me.profile) : null;
    return {
      isLoggedIn: Boolean(safeProfile),
      identityReady: true,
      hasProfile: Boolean(safeProfile),
      rev: me.rev,
      savedTotal: me.savedTotal,
      profile: safeProfile,
      policyAgreed: Boolean(me.policyAgreed),
      updatedAt: new Date().toISOString(),
    };
  }

  const cached = readStorageStrict<LocalSession | null>(STORAGE_KEYS.SESSION, null);
  if (cached && cached.isLoggedIn && cached.profile) {
    return mockDelay({
      isLoggedIn: true,
      identityReady: true,
      hasProfile: true,
      accessToken: cached.accessToken,
      profile: sanitizeLocalProfile(cached.profile),
      policyAgreed: cached.policyAgreed,
      updatedAt: cached.updatedAt,
    });
  }
  return mockDelay(createGuestSession(cached?.updatedAt));
}

function detectMimeTypeFromPath(filePath: string) {
  const ext = /\.([a-z]+)$/i.exec(filePath.split(/[?#]/, 1)[0])?.[1].toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return '';
}

async function avatarMimeType(path: string) {
  const mime = detectMimeTypeFromPath(path) || await new Promise<string>(resolve => {
    wx.getImageInfo({
      src: path,
      success: info => resolve(detectMimeTypeFromPath('.' + info.type)),
      fail: () => resolve(''),
    });
  });
  if (mime !== 'image/jpeg' && mime !== 'image/png') {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '请选择 JPEG 或 PNG 头像');
  }
  return mime;
}

function readLocalFileBytes(filePath: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const fs = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function'
      ? wx.getFileSystemManager()
      : null;
    if (fs && typeof fs.getFileInfo === 'function') {
      fs.getFileInfo({
        filePath,
        success: (res) => resolve(res.size),
        fail: () => reject(new FloraApiError(ERROR_CODES.BAD_REQUEST, '无法读取头像文件大小')),
      });
      return;
    }
    resolve(4096);
  });
}

/**
 * 统一头像持久化：
 * - Mock 模式：存至本机 `wx.getFileSystemManager().saveFile`；
 * - Cloud 模式：走 `user.avatar.prepare` → `wx.cloud.uploadFile` → `user.avatar.finish`，绝不持久化 `wxfile://`。
 */
export async function uploadUserAvatar(tempFilePath: string): Promise<string> {
  if (!tempFilePath) return '';
  if (!/^(?:wxfile:\/\/|http:\/\/tmp\/)/.test(tempFilePath)) {
    return tempFilePath;
  }

  if (!FEATURES.USE_MOCK_DATA) assertCloudWritable();
  const mimeType = await avatarMimeType(tempFilePath);
  if (FEATURES.USE_MOCK_DATA) {
    return new Promise<string>((resolve, reject) => {
      wx.getFileSystemManager().saveFile({
        tempFilePath,
        success: (file) => resolve(file.savedFilePath),
        fail: () => reject(new Error('头像保存失败，请重新选择头像')),
      });
    });
  }

  const bytes = await readLocalFileBytes(tempFilePath);
  const prep = await callFlora<{
    readonly ticketId: string;
    readonly uploadTarget: string;
    readonly maxBytes: number;
  }>('flora-user', 'user.avatar.prepare', { mimeType, bytes });

  const cloud = getWxCloud();
  if (!cloud || typeof cloud.uploadFile !== 'function') {
    throw new FloraApiError(ERROR_CODES.SERVICE_UNAVAILABLE, '云端头像上传通道不可用');
  }
  const cloudPath = prep.uploadTarget.replace(/^cloud:\/\/[^/]+\//, '');
  if (!/^private-staging\/avatars-staging\/[a-f0-9]{32}\/[0-9a-f-]{36}\.(?:jpg|png)$/.test(cloudPath)) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '头像上传目标路径不合法');
  }
  await new Promise<void>((resolve, reject) => {
    cloud.uploadFile({
      cloudPath,
      filePath: tempFilePath,
      success: () => resolve(),
      fail: () => reject(new FloraApiError(ERROR_CODES.NETWORK_ERROR, '头像上传失败，请重试')),
    });
  });

  const finished = await callFlora<{ readonly avatarKey: string; readonly frozen: boolean }>(
    'flora-user',
    'user.avatar.finish',
    { ticketId: prep.ticketId },
  );
  return finished.avatarKey;
}

export async function loginWithWeChatOpenId(input: WeChatOpenIdLoginInput): Promise<UserSession> {
  if (!input.policyAgreed) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '请先勾选同意《用户协议》与《隐私政策》');
  }
  const nickname = input.nickname.trim();
  if (!nickname || nickname.length > 16) {
    throw new FloraApiError(40002, '请先填写昵称（1–16 个字符）');
  }

  if (!FEATURES.USE_MOCK_DATA) {
    assertCloudWritable();
    const expectedRev = await ensureCloudRev();
    const res = await callFlora<{
      readonly rev: number;
      readonly profile: UserProfile;
      readonly policyAgreed: boolean;
      readonly savedTotal?: number;
    }>(
      'flora-user',
      'user.profile.put',
      {
        nickname,
        avatarKey: input.avatarKey || '',
        city: '',
        bio: '',
        policyAgreed: true,
        policyVersion: 'v1.0',
      },
      { isMutation: true, expectedRev },
    );
    cloudRev = res.rev;
    return {
      isLoggedIn: true,
      identityReady: true,
      hasProfile: true,
      rev: res.rev,
      savedTotal: res.savedTotal,
      profile: res.profile,
      policyAgreed: true,
      updatedAt: new Date().toISOString(),
    };
  }

  const previous = lastLocalProfile() || MOCK_DATA.createEmptyLocalProfile();
  const session: UserSession = {
    isLoggedIn: true,
    identityReady: true,
    hasProfile: true,
    accessToken: `local-profile-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: {
      ...previous,
      nickname,
      avatarKey: sanitizeUserAvatarKey(input.avatarKey) || previous.avatarKey,
      authMode: 'openid_profile',
      maskedPhone: undefined,
    },
  };
  saveLocalSession(session);
  return mockDelay(session);
}

export async function loginWithWeChatPhone(input: WeChatPhoneLoginInput): Promise<UserSession> {
  if (!FEATURES.ENABLE_PHONE_AUTH) {
    throw new FloraApiError(40302, '当前为个人主体模式，未开启微信手机号授权能力');
  }
  if (!input.policyAgreed) {
    throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '请先勾选同意《用户协议》与《隐私政策》');
  }
  if (!FEATURES.USE_MOCK_DATA) {
    throw new FloraApiError(ERROR_CODES.FORBIDDEN, '当前个人主体版本未开放手机号绑定');
  }
  const previous = lastLocalProfile() || MOCK_DATA.createEmptyLocalProfile();
  const session: UserSession = {
    isLoggedIn: true,
    identityReady: true,
    hasProfile: true,
    accessToken: `local-phone-${Date.now()}`,
    policyAgreed: true,
    updatedAt: new Date().toISOString(),
    profile: { ...previous, authMode: 'phone', maskedPhone: '138****6682' },
  };
  saveLocalSession(session);
  return mockDelay(session);
}

/** 主动清除云端名片资料与头像（绝不删除云收藏） */
export async function clearUserProfile(): Promise<UserSession> {
  if (!FEATURES.USE_MOCK_DATA) {
    assertCloudWritable();
    const expectedRev = await ensureCloudRev();
    const res = await callFlora<{ readonly rev: number; readonly savedTotal?: number }>(
      'flora-user',
      'user.profile.clear',
      {},
      { isMutation: true, expectedRev },
    );
    cloudRev = res.rev;
    removeStorage(STORAGE_KEYS.SESSION);
    return {
      isLoggedIn: false,
      identityReady: true,
      hasProfile: false,
      rev: res.rev,
      savedTotal: res.savedTotal,
      profile: null,
      policyAgreed: false,
      updatedAt: new Date().toISOString(),
    };
  }
  return logout();
}

export async function logout(): Promise<UserSession> {
  if (!FEATURES.USE_MOCK_DATA) {
    return clearUserProfile();
  }
  const guest = createGuestSession();
  const prev = lastLocalProfile();
  saveLocalSession(prev ? { ...guest, lastProfile: prev } : guest);
  return mockDelay(guest);
}

export async function updateUserProfile(draft: ProfileDraft): Promise<UserProfile> {
  const nickname = draft.nickname.trim();
  if (!nickname || nickname.length > 16) {
    throw new FloraApiError(40002, '昵称不能为空，且需在 1–16 个字符以内');
  }

  if (!FEATURES.USE_MOCK_DATA) {
    assertCloudWritable();
    const expectedRev = await ensureCloudRev();
    const res = await callFlora<{ readonly rev: number; readonly profile: UserProfile }>(
      'flora-user',
      'user.profile.put',
      {
        nickname,
        avatarKey: draft.avatarKey || '',
        city: draft.city || '',
        bio: draft.bio.trim().slice(0, 36),
      },
      { isMutation: true, expectedRev },
    );
    cloudRev = res.rev;
    return res.profile;
  }

  const current = await getUserSession();
  if (!current.isLoggedIn || !current.profile) throw new FloraApiError(ERROR_CODES.UNAUTHORIZED, '请先设置个人资料');
  const base = current.profile;
  const updated: UserProfile = {
    ...base,
    nickname,
    avatarKey: sanitizeUserAvatarKey(draft.avatarKey) || base.avatarKey,
    city: draft.city,
    bio: draft.bio.trim().slice(0, 36),
  };
  saveLocalSession({
    ...current,
    isLoggedIn: true,
    hasProfile: true,
    profile: updated,
    updatedAt: new Date().toISOString(),
  });
  return mockDelay(updated);
}

function readSavedBouquetsStore(): SavedBouquetRecord[] {
  const cached = readStorageStrict<SavedBouquetRecord[] | null>(STORAGE_KEYS.SAVED_BOUQUETS, null);
  return Array.isArray(cached) ? cached : [];
}

function saveBouquetsStore(list: SavedBouquetRecord[]): void {
  if (!writeStorage(STORAGE_KEYS.SAVED_BOUQUETS, list)) {
    throw new FloraApiError(ERROR_CODES.STORAGE_ERROR, '本地存储失败');
  }
}

/** 分页查询用户收藏记录（Cloud 一次取页再批量映射摘要，绝不逐条查全详情） */
export async function listSavedBouquetPage(
  cursor: SavedPageCursor | null = null,
  limit = 20,
): Promise<SavedBouquetPage> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  if (FEATURES.USE_MOCK_DATA) {
    const all = readSavedBouquetsStore();
    let start = 0;
    if (cursor) {
      const targetId = cursor.startsWith('mock_cur:') ? cursor.slice('mock_cur:'.length) : cursor;
      const idx = all.findIndex((item) => item.bouquetId === targetId);
      start = idx >= 0 ? idx + 1 : all.length;
    }
    const items = all.slice(start, start + safeLimit);
    const last = items[items.length - 1];
    const nextCursor = start + items.length < all.length && last
      ? `mock_cur:${last.bouquetId}`
      : null;
    return mockDelay({ rev: 0, savedTotal: all.length, items, nextCursor });
  }

  const input: Record<string, unknown> = { limit: safeLimit };
  if (cursor) input.cursor = cursor;
  const page = await callFlora<SavedBouquetPage>('flora-user', 'user.saved.page', input);
  cloudRev = page.rev;
  return page;
}

export async function listSavedBouquets(): Promise<SavedBouquetRecord[]> {
  if (FEATURES.USE_MOCK_DATA) {
    return mockDelay(readSavedBouquetsStore());
  }
  const collected: SavedBouquetRecord[] = [];
  let cursor: SavedPageCursor | null = null;
  for (let guard = 0; guard < 10; guard += 1) {
    const page = await listSavedBouquetPage(cursor, 50);
    collected.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return collected;
}

export async function getSavedBouquetRecord(bouquetId: string): Promise<SavedBouquetRecord | null> {
  if (!bouquetId) return null;
  if (FEATURES.USE_MOCK_DATA) {
    const found = readSavedBouquetsStore().find((item) => item.bouquetId === bouquetId) || null;
    return mockDelay(found);
  }
  const res = await callFlora<{ readonly saved: boolean; readonly record?: SavedBouquetRecord | null }>(
    'flora-user',
    'user.saved.get',
    { bouquetId },
    { dedupeKey: `saved.get:${bouquetId}` },
  );
  return res.saved && res.record ? res.record : null;
}

export async function isBouquetSaved(bouquetId: string): Promise<boolean> {
  if (!bouquetId) return false;
  if (FEATURES.USE_MOCK_DATA) {
    const list = await listSavedBouquets();
    return list.some((item) => item.bouquetId === bouquetId);
  }
  const res = await callFlora<{ readonly saved: boolean }>(
    'flora-user',
    'user.saved.get',
    { bouquetId },
    { dedupeKey: `saved.get:${bouquetId}` },
  );
  return Boolean(res.saved);
}

/** 确定性写入目标收藏状态（带 mutationId + expectedRev，绝不使用裸 toggle） */
export async function setBouquetSaved(
  bouquetId: string,
  saved: boolean,
  opts: { readonly mutationId?: string; readonly expectedRev?: number } = {},
): Promise<{ readonly saved: boolean; readonly rev?: number; readonly savedTotal?: number; readonly undoId?: string }> {
  if (FEATURES.USE_MOCK_DATA) {
    const list = readSavedBouquetsStore();
    const idx = list.findIndex((item) => item.bouquetId === bouquetId);
    if (saved) {
      if (idx < 0) {
        list.unshift({
          bouquetId,
          savedAt: new Date().toISOString(),
          selectedPrefs: ['允许当日同色系微调'],
          customNote: '',
        });
        saveBouquetsStore(list);
        recordSavedMutation(bouquetId, true);
      }
      return mockDelay({ saved: true, savedTotal: list.length });
    }
    if (idx >= 0) {
      list.splice(idx, 1);
      saveBouquetsStore(list);
      recordSavedMutation(bouquetId, false);
    }
    return mockDelay({ saved: false, savedTotal: list.length });
  }

  assertCloudWritable();
  const expectedRev = opts.expectedRev !== undefined ? opts.expectedRev : await ensureCloudRev();
  const res = await callFlora<CloudSavedSetResponse>(
    'flora-user',
    'user.saved.set',
    { bouquetId, saved },
    { isMutation: true, mutationId: opts.mutationId, expectedRev },
  );
  cloudRev = res.rev;
  recordSavedMutation(bouquetId, res.saved);
  return {
    saved: res.saved,
    rev: res.rev,
    savedTotal: res.savedTotal,
    undoId: res.undoId,
  };
}

export async function toggleSaveBouquet(
  bouquetId: string,
  currentSaved?: boolean,
): Promise<{ readonly saved: boolean }> {
  if (FEATURES.USE_MOCK_DATA) {
    const list = readSavedBouquetsStore();
    const exists = list.some((item) => item.bouquetId === bouquetId);
    const next = typeof currentSaved === 'boolean' ? !currentSaved : !exists;
    const res = await setBouquetSaved(bouquetId, next);
    return { saved: res.saved };
  }
  const targetSaved = typeof currentSaved === 'boolean'
    ? !currentSaved
    : !(await isBouquetSaved(bouquetId));
  const res = await setBouquetSaved(bouquetId, targetSaved);
  return { saved: res.saved };
}

export interface RemovedSavedBouquet {
  readonly record: SavedBouquetRecord;
  readonly index: number;
  readonly undoId?: string;
}

export async function removeSavedBouquet(bouquetId: string): Promise<RemovedSavedBouquet | null> {
  if (FEATURES.USE_MOCK_DATA) {
    const list = readSavedBouquetsStore();
    const index = list.findIndex((item) => item.bouquetId === bouquetId);
    if (index < 0) return null;
    const [record] = list.splice(index, 1);
    saveBouquetsStore(list);
    recordSavedMutation(bouquetId, false);
    return { record, index };
  }

  assertCloudWritable();
  const getRes = await callFlora<{ readonly saved: boolean; readonly record: SavedBouquetRecord | null }>(
    'flora-user',
    'user.saved.get',
    { bouquetId },
  );
  if (!getRes.saved || !getRes.record) return null;
  const setRes = await setBouquetSaved(bouquetId, false);
  return {
    record: getRes.record,
    index: 0,
    undoId: setRes.undoId,
  };
}

export async function restoreSavedBouquet(removed: RemovedSavedBouquet): Promise<void> {
  if (!FEATURES.USE_MOCK_DATA) {
    assertCloudWritable();
    if (!removed.undoId) {
      throw new FloraApiError(ERROR_CODES.BAD_REQUEST, '撤销票据已失效，请重新收藏');
    }
    const expectedRev = await ensureCloudRev();
    const res = await callFlora<{ readonly rev: number }>(
      'flora-user',
      'user.saved.restore',
      { undoId: removed.undoId },
      { isMutation: true, expectedRev },
    );
    cloudRev = res.rev;
    recordSavedMutation(removed.record.bouquetId, true);
    return;
  }
  const { record, index } = removed;
  const list = readSavedBouquetsStore().filter((item) => item.bouquetId !== record.bouquetId);
  list.splice(index, 0, record);
  saveBouquetsStore(list);
  recordSavedMutation(record.bouquetId, true);
}

/** 编辑已有收藏和主动“收藏并保存”共用一次写入，不用反转收藏状态。 */
export async function updateSavedBouquetRecipe(
  card: BouquetRecipeCard,
  addIfMissing = false,
): Promise<SavedBouquetRecord> {
  const { bouquetId, selectedPrefs, customNote, budget, pickupTime } = card;
  const patch = {
    selectedPrefs: [...selectedPrefs],
    customNote,
    budget,
    pickupTime,
  };

  if (!FEATURES.USE_MOCK_DATA) {
    assertCloudWritable();
    const expectedRev = await ensureCloudRev();
    const res = await callFlora<{ readonly rev: number; readonly record: SavedBouquetRecord }>(
      'flora-user',
      'user.recipe.put',
      { bouquetId, ...patch, addIfMissing },
      { isMutation: true, expectedRev },
    );
    cloudRev = res.rev;
    if (addIfMissing) recordSavedMutation(bouquetId, true);
    return res.record;
  }

  const list = readSavedBouquetsStore();
  const idx = list.findIndex((item) => item.bouquetId === bouquetId);
  if (idx < 0 && !addIfMissing) throw new FloraApiError(ERROR_CODES.NOT_FOUND, '这款花束已取消收藏');
  const record = { bouquetId, savedAt: list[idx]?.savedAt ?? new Date().toISOString(), ...patch };
  if (idx < 0) {
    list.unshift(record);
    recordSavedMutation(bouquetId, true);
  } else {
    list[idx] = record;
  }
  saveBouquetsStore(list);
  return mockDelay(record);
}

export async function clearLocalCache(): Promise<boolean> {
  const keys = wx.getStorageInfoSync().keys.filter(key => key.startsWith('flora_cat_')
    || key === STORAGE_KEYS.SEARCH_HISTORY || key === STORAGE_KEYS.LIKED_POST_IDS
    || key === REC_PROFILE_KEY || key === REC_IMPRESSIONS_KEY
    || key === 'flora_feedback_draft_v1');
  const hadFileCache = await hasCatalogFileCache().catch(() => false);
  clearRecMemoryState();
  if (!keys.length && !hadFileCache) return false;
  for (const key of keys) removeStorage(key);
  const remaining = new Set(wx.getStorageInfoSync().keys);
  if (keys.some(key => remaining.has(key))) throw new Error('缓存清理失败');
  await clearCatalogFileCache().catch(() => undefined);
  return true;
}
