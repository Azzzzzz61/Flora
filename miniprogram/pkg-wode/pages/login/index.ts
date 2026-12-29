import { goToTab } from '../../../utils/tab-shell';
import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { BRAND_ASSETS, isBrandAssetPath, resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { ERROR_CODES, FloraApiError } from '../../../services/request';
import {
  getUserSession,
  loginWithWeChatOpenId,
  logout,
  sanitizeUserAvatarKey,
  uploadUserAvatar,
} from '../../../services/user';
import type { UserProfile, UserSession } from '../../../types/user';
import { confirmProfileAction } from '../../utils/profile-action';

const agreementError = '请先勾选同意《用户协议》与《隐私政策》';
const RAW_SDK_ERR_RE = /:fail\b|\berr(?:Code|Msg|no)\b|TypeError|ReferenceError|SyntaxError|ENOTFOUND|ETIMEDOUT|\bcloud\.|\bwx\./i;

function getProfileInitial(nickname?: string | null): string {
  const first = Array.from((nickname || '').trim())[0];
  return first ? first.toUpperCase() : 'F';
}

function resolveSignedInAvatar(avatarKey?: string | null): { avatarUrl: string; avatarFallback: boolean } {
  const safeKey = sanitizeUserAvatarKey(avatarKey);
  const resolved = safeKey ? resolveMediaUrl(safeKey) : '';
  if (!resolved || isBrandAssetPath(resolved)) {
    return { avatarUrl: '', avatarFallback: true };
  }
  return { avatarUrl: resolved, avatarFallback: false };
}

function formatLoginError(error: unknown): string {
  if (error instanceof FloraApiError) {
    const msg = error.message.trim();
    if (msg && /[\u4e00-\u9fa5]/.test(msg) && !RAW_SDK_ERR_RE.test(msg)) {
      return msg;
    }
    switch (error.code) {
      case ERROR_CODES.NETWORK_ERROR:
        return '网络连接不稳定，请稍后重试';
      case ERROR_CODES.SERVICE_UNAVAILABLE:
        return '服务暂忙，请稍后重试';
      case ERROR_CODES.RATE_LIMITED:
        return '操作过于频繁，请稍后再试';
      case ERROR_CODES.STORAGE_ERROR:
        return '本地存储空间不足，请清理后重试';
      case ERROR_CODES.CONFIG_UNVERIFIED:
        return '云服务暂未就绪，请稍后重试';
      case ERROR_CODES.BAD_REQUEST:
        return '请检查昵称与头像格式后重试';
      default:
        return '保存失败，请稍后重试';
    }
  }
  if (error instanceof Error) {
    const msg = error.message.trim();
    if (msg && /[\u4e00-\u9fa5]/.test(msg) && !RAW_SDK_ERR_RE.test(msg)) {
      return msg;
    }
  }
  return '保存失败，请稍后重试';
}

Page({
  _confirmingLogout: false,
  onReturnToMe() { goToTab(2); },
  data: {
    brandAssets: BRAND_ASSETS,
    seasonClass: '',
    isLocalMode: FEATURES.USE_MOCK_DATA,
    profile: null as UserProfile | null,
    avatarUrl: '',
    avatarFallback: true,
    profileInitial: 'F',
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
    const avatarState = resolveSignedInAvatar(profile?.avatarKey);
    this.setData({
      profile,
      avatarUrl: avatarState.avatarUrl,
      avatarFallback: avatarState.avatarFallback,
      profileInitial: getProfileInitial(profile?.nickname),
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
    if (!this.data.avatarFallback || this.data.avatarUrl) {
      this.setData({ avatarUrl: '', avatarFallback: true });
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
      this.setData({ policyError: formatLoginError(error) });
    } finally {
      this.setData({ busy: false });
    }
  },
  async onLogout() {
    if (this.data.busy || this._confirmingLogout) return;
    if (!this.data.isLocalMode) {
      this._confirmingLogout = true;
      let confirmed = false;
      try {
        confirmed = await confirmProfileAction();
      } finally {
        this._confirmingLogout = false;
      }
      if (!confirmed) return;
    }
    this.setData({ busy: true });
    try {
      this.showSession(await logout());
      wx.showToast({ title: FEATURES.USE_MOCK_DATA ? '已退出资料状态' : '已清除个人资料', icon: 'none' });
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
