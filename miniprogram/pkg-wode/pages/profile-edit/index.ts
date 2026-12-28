import { goToTab } from '../../../utils/tab-shell';
import type { FloraAppOption } from '../../../app';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getBouquetSummaries } from '../../../services/bouquet';
import {
  getCityOptions,
  getUserSession,
  listSavedBouquetPage,
  updateUserProfile,
  uploadUserAvatar,
} from '../../../services/user';
import type { UserProfile } from '../../../types/user';
import { renderNamecard, type NamecardTile } from '../../utils/namecard-canvas';

function fields(profile: UserProfile | null) {
  return {
    draftAvatarKey: profile?.avatarKey || '',
    draftNickname: profile?.nickname || '',
    draftCity: profile?.city || '',
    draftBio: profile?.bio || '',
  };
}

async function saveToAlbum(filePath: string) {
  try {
    await wx.saveImageToPhotosAlbum({ filePath });
  } catch (error) {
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
          posterPath: '',
        });
        return;
      }
      // 名片仅取最近 3 张与总数，再批量映射摘要（零全详情读取）
      const recentPage = await listSavedBouquetPage(null, 3);
      if (this.version !== version) return;
      const recentIds = recentPage.items.map((item) => item.bouquetId);
      const summaryMap = await getBouquetSummaries(recentIds);
      if (this.version !== version) return;

      const keepDraft = this.data.profile?.id === profile.id && this.data.dirty;
      const tiles: NamecardTile[] = recentIds
        .map((id) => summaryMap.get(id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b))
        .map((b) => ({
          shortName: b.shortName,
          coverUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
          exportCoverUrl: resolveMediaUrl(b.coverImageKey),
        }));
      this.setData({
        profile,
        avatarUrl: resolveMediaUrl(profile.avatarKey) || BRAND_ASSETS.icon,
        ready: true,
        loadFailed: false,
        total: recentPage.savedTotal,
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
    this.setData({ ...fields(this.data.profile), draftAvatarUrl: this.data.avatarUrl, nameError: '', focusNickname: false });
    this.setDirty(false);
  },
  onSwitchMode(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.saving && !this.data.exporting) {
      this.setData({ mode: e.currentTarget.dataset.mode, kbOpen: false, focusedField: '' });
    }
  },
  onChooseAvatar(e: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
    const key = e.detail.avatarUrl;
    if (key) this.setData({ draftAvatarKey: key, draftAvatarUrl: resolveMediaUrl(key) });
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
    const { profile, saving, draftAvatarKey, draftNickname, draftCity, draftBio } = this.data;
    if (!profile || saving) return;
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
      this.setData({ profile: updated, avatarUrl: resolveMediaUrl(updated.avatarKey) || BRAND_ASSETS.icon, mode: 'share', posterPath: '' });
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
