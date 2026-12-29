import { goToTab } from '../../../utils/tab-shell';
import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getUserSession, loginWithWeChatOpenId, logout, resolveUserAvatarUrl, uploadUserAvatar } from '../../../services/user';
import type { UserProfile, UserSession } from '../../../types/user';
import { confirmProfileAction } from '../../utils/profile-action';

const agreementError = '请先勾选同意《用户协议》与《隐私政策》';

Page({
  onReturnToMe() { goToTab(2); },
  data: {
    brandAssets: BRAND_ASSETS,
    seasonClass: '',
    isLocalMode: FEATURES.USE_MOCK_DATA,
    profile: null as UserProfile | null,
    avatarUrl: '',
    ready: false,
    loadFailed: false,
    busy: false,
    scrolled: false,
    nickname: '',
    selectedAvatar: '',
    previewUrl: '',
    policyAgreed: false,
    policyError: '',
    nicknameError: '',
    focusNickname: false,
    nickFocused: false,
  },
  onLoad() {
    this.setData({ isLocalMode: FEATURES.USE_MOCK_DATA });
    this.refresh();
  },
  onShow() {
    this.setData({
      isLocalMode: FEATURES.USE_MOCK_DATA,
      seasonClass: getSeasonMeta(getApp<FloraAppOption>().globalData.season).className,
    });
  },
  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },
  async refresh() {
    try {
      this.showSession(await getUserSession());
    } catch {
      this.setData({ loadFailed: true });
    }
  },
  showSession(session: UserSession) {
    const profile = session.isLoggedIn ? session.profile : null;
    this.setData({
      profile,
      avatarUrl: resolveUserAvatarUrl(profile?.avatarKey),
      ready: true,
      loadFailed: false,
      policyAgreed: false,
      policyError: '',
      nicknameError: '',
      nickname: '',
      selectedAvatar: '',
      previewUrl: '',
      focusNickname: false,
    });
  },
  onAvatarError() {
    if (this.data.avatarUrl && this.data.avatarUrl !== BRAND_ASSETS.icon) {
      this.setData({ avatarUrl: BRAND_ASSETS.icon });
    }
  },
  onPreviewAvatarError() {
    if (this.data.previewUrl) {
      this.setData({ previewUrl: '' });
    }
  },
  onChooseAvatar(e: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
    const url = e.detail.avatarUrl;
    if (url) this.setData({ selectedAvatar: url, previewUrl: resolveMediaUrl(url) });
  },
  onNicknameInput(e: WechatMiniprogram.Input) {
    this.setData({ nickname: e.detail.value, nicknameError: e.detail.value.trim() ? '' : this.data.nicknameError });
  },
  onFocusNickname() { this.setData({ nickFocused: true }); },
  onBlurNickname() { this.setData({ focusNickname: false, nickFocused: false }); },
  onTogglePolicy() {
    if (this.data.busy) return;
    const agreed = !this.data.policyAgreed;
    this.setData({ policyAgreed: agreed, policyError: '' });
  },
  async onOpenIdLogin() {
    if (this.data.busy) return;
    if (!this.data.policyAgreed) {
      this.setData({ policyError: agreementError });
      return;
    }
    const nickname = this.data.nickname.trim();
    if (!nickname) {
      this.setData({ nicknameError: '请先填写昵称（1–16 个字符）', focusNickname: true });
      return;
    }
    this.setData({ busy: true, policyError: '' });
    try {
      const tempFilePath = this.data.selectedAvatar;
      const avatarKey = tempFilePath ? await uploadUserAvatar(tempFilePath) : '';
      this.showSession(await loginWithWeChatOpenId({ nickname, avatarKey, policyAgreed: this.data.policyAgreed }));
      wx.showToast({ title: FEATURES.USE_MOCK_DATA ? '花艺名片已保存' : '名片资料已保存', icon: 'success' });
      wx.navigateBack({ fail: () => goToTab(2) });
    } catch (error) {
      this.setData({ policyError: error instanceof Error ? error.message : '保存失败，请稍后重试' });
    } finally {
      this.setData({ busy: false });
    }
  },
  async onLogout() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (!this.data.isLocalMode && !(await confirmProfileAction())) return;
      this.showSession(await logout());
      wx.showToast({ title: FEATURES.USE_MOCK_DATA ? '已退出资料状态' : '已清除个人资料', icon: 'none' });
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
