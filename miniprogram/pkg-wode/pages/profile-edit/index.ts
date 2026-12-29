import { goToTab } from '../../../utils/tab-shell';
import type { FloraAppOption } from '../../../app';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getBouquetSummaries } from '../../../services/bouquet';
import {
  getCityOptions,
  getUserSession,
  listSavedBouquetPage,
  resolveUserAvatarUrl,
  updateUserProfile,
  uploadUserAvatar,
} from '../../../services/user';
import type { SavedPageCursor, UserProfile } from '../../../types/user';
import { renderNamecard, type NamecardTile } from '../../utils/namecard-canvas';

const NAMECARD_TILE_LIMIT = 3;
const MAX_NAMECARD_EXTRA_PAGES = 5;

function getProfileInitial(nickname?: string | null): string {
  const first = Array.from((nickname || '').trim())[0];
  return first ? first.toUpperCase() : 'F';
}

function fields(profile: UserProfile | null) {
  return {
    draftAvatarKey: profile?.avatarKey || '',
    draftNickname: profile?.nickname || '',
    draftCity: profile?.city || '',
    draftBio: profile?.bio || '',
  };
}

function isPrivacyDenied(error: unknown): boolean {
  const errno = error && typeof error === 'object' && 'errno' in error
    ? (error as { errno?: unknown }).errno
    : undefined;
  const errMsg = error && typeof error === 'object' && 'errMsg' in error
    ? String((error as { errMsg?: unknown }).errMsg)
    : String(error);
  return errno === 104 || /privacy/i.test(errMsg);
}

async function saveToAlbum(filePath: string) {
  try {
    await wx.saveImageToPhotosAlbum({ filePath });
  } catch (error) {
    if (isPrivacyDenied(error)) {
      wx.showToast({ title: '需同意隐私指引后才能保存图片', icon: 'none' });
      return;
    }
    const settings = await wx.getSetting({});
    if (settings.authSetting['scope.writePhotosAlbum'] !== false) throw error;
    const choice = await wx.showModal({
      title: '允许保存名片',
      content: '请在设置中开启保存到相册权限。',
      confirmText: '去设置',
    });
    if (!choice.confirm) return;
    const result = await wx.openSetting({});
    if (!result.authSetting['scope.writePhotosAlbum']) return;
    await wx.saveImageToPhotosAlbum({ filePath });
  }
  wx.showToast({ title: '名片已存入相册', icon: 'success' });
}

async function sharePoster(path: string) {
  if (typeof wx.showShareImageMenu === 'function') {
    try {
      await wx.showShareImageMenu({ path });
      return;
    } catch (error) {
      if (/cancel/i.test((error as WechatMiniprogram.GeneralCallbackResult).errMsg)) return;
    }
  }
  await wx.showModal({ title: '转发花艺名片', content: '打开大图后，长按名片发送给微信好友。', showCancel: false });
  await wx.previewImage({ current: path, urls: [path] });
}

Page({
  onGoTiaohua() { goToTab(1); },
  version: 0,
  data: {
    brandAssets: BRAND_ASSETS,
    seasonClass: '',
    mode: 'share' as 'share' | 'edit',
    ready: false,
    loadFailed: false,
    profile: null as UserProfile | null,
    tiles: [] as NamecardTile[],
    total: 0,
    avatarUrl: '',
    draftAvatarUrl: '',
    avatarFallback: false,
    draftAvatarFallback: false,
    profileInitial: 'F',
    cityOptions: getCityOptions(),
    ...fields(null),
    dirty: false,
    nameError: '',
    focusNickname: false,
    saving: false,
    exporting: false,
    posterPath: '',
    navSolid: false,
    kbOpen: false,
    focusedField: '' as '' | 'nickname' | 'bio',
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ mode: options.mode === 'edit' ? 'edit' : 'share' });
  },
  onShow() {
    const seasonClass = getSeasonMeta(getApp<FloraAppOption>().globalData.season).className;
    this.setData({ seasonClass });
    this.refresh();
  },
  onUnload() { this.version += 1; },
  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const navSolid = e.scrollTop > 12;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
  },

  async refresh() {
    const version = ++this.version;
    try {
      const { isLoggedIn, profile } = await getUserSession();
      if (this.version !== version) return;
      if (!isLoggedIn || !profile) {
        this.setDirty(false);
        this.setData({
          profile: null,
          ready: true,
          loadFailed: false,
          tiles: [],
          total: 0,
          ...fields(null),
          avatarUrl: '',
          draftAvatarUrl: '',
          avatarFallback: false,
          draftAvatarFallback: false,
          profileInitial: 'F',
          posterPath: '',
        });
        return;
      }
      // 名片仅取最近 3 张与总数，再批量映射摘要（零全详情读取）
      const recentPage = await listSavedBouquetPage(null, NAMECARD_TILE_LIMIT);
      if (this.version !== version) return;
      const recentIds = recentPage.items.map((item) => item.bouquetId);
      const summaryMap = await getBouquetSummaries(recentIds);
      if (this.version !== version) return;

      const keepDraft = this.data.profile?.id === profile.id && this.data.dirty;
      const tiles: NamecardTile[] = [];
      let unresolvedCount = 0;
      for (const id of recentIds) {
        const b = summaryMap.get(id);
        if (!b) {
          unresolvedCount += 1;
          continue;
        }
        tiles.push({
          shortName: b.shortName,
          coverUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
          exportCoverUrl: resolveMediaUrl(b.coverImageKey),
        });
      }

      let rawTotal = recentPage.savedTotal;
      let nextCursor: SavedPageCursor | null = recentPage.nextCursor;
      let validCount = tiles.length;
      // 仅当前 3 条命中失效旧 ID 且存在后续页时补拉，避免名片展示「已收藏 N 款」却为空态
      for (
        let guard = 0;
        guard < MAX_NAMECARD_EXTRA_PAGES && unresolvedCount > 0 && tiles.length < NAMECARD_TILE_LIMIT && nextCursor;
        guard += 1
      ) {
        const extraPage = await listSavedBouquetPage(nextCursor, 20);
        if (this.version !== version) return;
        const extraIds = extraPage.items.map((item) => item.bouquetId);
        const extraMap = await getBouquetSummaries(extraIds);
        if (this.version !== version) return;
        for (const id of extraIds) {
          const b = extraMap.get(id);
          if (!b) {
            unresolvedCount += 1;
            continue;
          }
          validCount += 1;
          if (tiles.length < NAMECARD_TILE_LIMIT) {
            tiles.push({
              shortName: b.shortName,
              coverUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
              exportCoverUrl: resolveMediaUrl(b.coverImageKey),
            });
          }
        }
        rawTotal = extraPage.savedTotal;
        nextCursor = extraPage.nextCursor;
      }

      const effectiveTotal = nextCursor
        ? Math.max(validCount, rawTotal - unresolvedCount)
        : validCount;

      this.setData({
        profile,
        avatarUrl: resolveUserAvatarUrl(profile.avatarKey),
        avatarFallback: false,
        profileInitial: getProfileInitial(profile.nickname),
        ready: true,
        loadFailed: false,
        total: effectiveTotal,
        tiles,
        posterPath: '',
      });
      if (!keepDraft) this.restore();
    } catch {
      if (this.version === version) this.setData({ ready: true, loadFailed: true });
    }
  },
  setDirty(dirty: boolean) {
    if (dirty === this.data.dirty) return;
    this.setData({ dirty });
    if (dirty) wx.enableAlertBeforeUnload?.({ message: '资料尚未保存，确定离开吗？' });
    else wx.disableAlertBeforeUnload?.({});
  },
  checkDraft() {
    const { profile, draftAvatarKey, draftNickname, draftBio, draftCity } = this.data;
    this.setDirty(
      Boolean(
        profile &&
          (profile.avatarKey !== draftAvatarKey ||
            profile.nickname !== draftNickname ||
            profile.bio !== draftBio ||
            profile.city !== draftCity),
      ),
    );
  },
  restore() {
    this.setData({
      ...fields(this.data.profile),
      draftAvatarUrl: this.data.avatarUrl,
      draftAvatarFallback: false,
      nameError: '',
      focusNickname: false,
    });
    this.setDirty(false);
  },
  onAvatarError() {
    if (this.data.avatarUrl && this.data.avatarUrl !== BRAND_ASSETS.icon) {
      this.setData({ avatarUrl: BRAND_ASSETS.icon, avatarFallback: false });
      return;
    }
    if (!this.data.avatarFallback) {
      this.setData({ avatarFallback: true });
    }
  },
  onDraftAvatarError() {
    if (this.data.draftAvatarUrl && this.data.draftAvatarUrl !== BRAND_ASSETS.icon) {
      this.setData({ draftAvatarUrl: BRAND_ASSETS.icon, draftAvatarFallback: false });
      return;
    }
    if (!this.data.draftAvatarFallback) {
      this.setData({ draftAvatarFallback: true });
    }
  },
  onSwitchMode(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.saving && !this.data.exporting) {
      this.setData({ mode: e.currentTarget.dataset.mode, kbOpen: false, focusedField: '' });
    }
  },
  onChooseAvatar(e: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
    const key = e.detail.avatarUrl;
    if (key) {
      this.setData({
        draftAvatarKey: key,
        draftAvatarUrl: resolveMediaUrl(key) || BRAND_ASSETS.icon,
        draftAvatarFallback: false,
      });
    }
    this.checkDraft();
  },
  onNicknameInput(e: WechatMiniprogram.Input) {
    this.setData({ draftNickname: e.detail.value, nameError: e.detail.value.trim() ? '' : this.data.nameError });
    this.checkDraft();
  },
  onFieldFocus(e: WechatMiniprogram.BaseEvent) {
    const name = (e.currentTarget.dataset as { field?: 'nickname' | 'bio' }).field || '';
    this.setData({ kbOpen: true, focusedField: name });
  },
  onBlurNickname() { this.setData({ focusNickname: false, kbOpen: false, focusedField: '' }); },
  onBlurBio() { this.setData({ kbOpen: false, focusedField: '' }); },
  onBioInput(e: WechatMiniprogram.Input) {
    this.setData({ draftBio: e.detail.value });
    this.checkDraft();
  },
  onPickCity(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.saving) this.setData({ draftCity: e.currentTarget.dataset.city });
    this.checkDraft();
  },
  async onSaveProfile() {
    const { profile, saving, dirty, draftAvatarKey, draftNickname, draftCity, draftBio } = this.data;
    if (!profile || saving || !dirty) return;
    if (!draftNickname.trim()) {
      this.setData({ nameError: '昵称不能为空，请输入 1–16 个字符', focusNickname: true });
      return;
    }
    this.setData({ saving: true });
    try {
      const avatarKey = draftAvatarKey !== profile.avatarKey && /^(?:wxfile:\/\/|http:\/\/tmp\/)/.test(draftAvatarKey)
        ? await uploadUserAvatar(draftAvatarKey)
        : draftAvatarKey;
      const updated = await updateUserProfile({
        avatarKey,
        nickname: draftNickname.trim(),
        city: draftCity,
        bio: draftBio,
      });
      this.version += 1;
      this.setData({
        profile: updated,
        avatarUrl: resolveUserAvatarUrl(updated.avatarKey),
        avatarFallback: false,
        profileInitial: getProfileInitial(updated.nickname),
        mode: 'share',
        posterPath: '',
      });
      this.restore();
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch {
      wx.showToast({ title: '保存失败，草稿已保留', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },
  async makePoster(profile: UserProfile) {
    const { tiles, total } = this.data;
    const season = getSeasonMeta(getApp<FloraAppOption>().globalData.season);
    const canvas = await new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
      this.createSelectorQuery().select('#namecardCanvas').fields({ node: true }, (result) => {
        if (result?.node) resolve(result.node);
        else reject(new Error('名片画布暂不可用'));
      }).exec();
    });
    return renderNamecard(canvas, profile, tiles, total, season);
  },
  async exportCard(e: WechatMiniprogram.BaseEvent) {
    const { profile, exporting } = this.data;
    if (!profile || exporting) return;
    this.setData({ exporting: true });
    try {
      const path = this.data.posterPath || (await this.makePoster(profile));
      this.setData({ posterPath: path });
      if (e.currentTarget.dataset.action === 'save') await saveToAlbum(path);
      else await sharePoster(path);
    } catch {
      wx.showToast({ title: '名片导出失败，请重试', icon: 'none' });
    } finally {
      this.setData({ exporting: false });
    }
  },
  onShareAppMessage() {
    const { profile, posterPath, mode, exporting } = this.data;
    const entry = { title: '芙洛拉 Flora', path: '/pages/tiaohua/index', imageUrl: BRAND_ASSETS.icon };
    if (!profile || mode !== 'share') return entry;
    const card = { ...entry, title: profile.nickname + '的花艺名片', imageUrl: posterPath || this.data.avatarUrl };
    if (posterPath || exporting) return card;
    this.setData({ exporting: true });
    const promise = this.makePoster(profile).then((imageUrl: string) => ({ ...card, imageUrl }))
      .catch(() => card).finally(() => this.setData({ exporting: false }));
    return { ...card, promise };
  },
});
