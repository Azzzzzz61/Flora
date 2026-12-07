import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getCityOptions, getUserSession, updateUserProfile } from '../../../services/user';
import type { UserProfile } from '../../../types/user';

Page({
  data: {
    brandAssets: BRAND_ASSETS,
    mode: 'share' as 'share' | 'edit',
    profile: null as UserProfile | null,
    avatarUrl: '',
    cityOptions: getCityOptions(),
    draftNickname: '',
    draftBio: '',
    draftCity: '上海 · 静安',
    draftAvatarKey: '',
    nameError: '',
  },

  async onLoad(options: Record<string, string | undefined>) {
    const mode = options.mode === 'edit' ? 'edit' : 'share';
    const session = await getUserSession();
    const profile = session.profile;
    this.setData({
      mode,
      profile,
      avatarUrl: profile ? resolveMediaUrl(profile.avatarKey) : '',
      draftNickname: profile?.nickname || '',
      draftBio: profile?.bio || '',
      draftCity: profile?.city || '上海 · 静安',
      draftAvatarKey: profile?.avatarKey || '',
    });
  },

  onSwitchMode(e: WechatMiniprogram.BaseEvent) {
    const mode = (e.currentTarget.dataset as { mode?: 'share' | 'edit' }).mode;
    if (!mode) {
      return;
    }
    this.setData({ mode });
  },

  onNicknameInput(e: WechatMiniprogram.Input) {
    this.setData({
      draftNickname: e.detail.value,
      nameError: e.detail.value.trim() ? '' : this.data.nameError,
    });
  },

  onBioInput(e: WechatMiniprogram.Input) {
    this.setData({ draftBio: e.detail.value });
  },

  onPickCity(e: WechatMiniprogram.BaseEvent) {
    const city = (e.currentTarget.dataset as { city?: string }).city;
    if (!city) {
      return;
    }
    this.setData({ draftCity: city });
  },

  async onSaveProfile() {
    if (!this.data.draftNickname.trim()) {
      this.setData({ nameError: '昵称不能为空，请输入 1–16 个字符' });
      return;
    }
    const updated = await updateUserProfile({
      nickname: this.data.draftNickname,
      bio: this.data.draftBio,
      city: this.data.draftCity,
      avatarKey: this.data.draftAvatarKey,
    });
    this.setData({
      profile: updated,
      avatarUrl: resolveMediaUrl(updated.avatarKey),
      mode: 'share',
      nameError: '',
    });
    wx.showToast({ title: '资料已保存', icon: 'none' });
  },
});
