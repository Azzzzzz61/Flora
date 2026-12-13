import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getUserSession, loginWithWeChatOpenId, loginWithWeChatPhone, logout } from '../../../services/user';
import type { UserProfile, UserSession } from '../../../types/user';

const agreementError = '请先勾选同意《用户协议》与《隐私政策》';

Page({
  data: {
    brandAssets: BRAND_ASSETS, seasonClass: '', enablePhoneAuth: FEATURES.ENABLE_PHONE_AUTH,
    enableGuanghua: FEATURES.ENABLE_GUANGHUA, profile: null as UserProfile | null, avatarUrl: '',
    ready: false, loadFailed: false, busy: false, navSolid: false, nickname: '', selectedAvatar: '', previewUrl: BRAND_ASSETS.icon as string,
    policyAgreed: false, policyError: '', nicknameError: '', focusNickname: false,
  },
  onLoad() { this.refresh(); },
  onShow() {
    this.setData({ seasonClass: getSeasonMeta(getApp<FloraAppOption>().globalData.season).className });
  },
  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const navSolid = e.scrollTop > 12;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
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
    this.setData({ profile, avatarUrl: resolveMediaUrl(profile?.avatarKey || '') || BRAND_ASSETS.icon,
      ready: true, loadFailed: false, policyAgreed: false, policyError: '', nicknameError: '',
      nickname: '', selectedAvatar: '', previewUrl: BRAND_ASSETS.icon, focusNickname: false });
  },
  onChooseAvatar(e: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
    const url = e.detail.avatarUrl;
    if (url) this.setData({ selectedAvatar: url, previewUrl: resolveMediaUrl(url) });
  },
  onNicknameInput(e: WechatMiniprogram.Input) {
    this.setData({ nickname: e.detail.value, nicknameError: e.detail.value.trim() ? '' : this.data.nicknameError });
  },
  onBlurNickname() { this.setData({ focusNickname: false }); },
  onTogglePolicy() {
    if (this.data.busy) return;
    const agreed = !this.data.policyAgreed;
    this.setData({ policyAgreed: agreed, policyError: '' });
  },
  agreed() {
    if (!this.data.policyAgreed) this.setData({ policyError: agreementError });
    return this.data.policyAgreed;
  },
  async onOpenIdLogin() {
    if (this.data.busy || FEATURES.ENABLE_PHONE_AUTH || !this.agreed()) return;
    const nickname = this.data.nickname.trim();
    if (!nickname) {
      this.setData({ nicknameError: '请先填写昵称（1–16 个字符）', focusNickname: true });
      return;
    }
    await this.login(async () => {
      const tempFilePath = this.data.selectedAvatar;
      const avatarKey = tempFilePath && /^(?:wxfile:\/\/|http:\/\/tmp\/)/.test(tempFilePath)
        ? await new Promise<string>((resolve, reject) => wx.getFileSystemManager().saveFile({
          tempFilePath,
          success: file => resolve(file.savedFilePath),
          fail: () => reject(new Error('头像保存失败，请重新选择头像')),
        }))
        : tempFilePath;
      return loginWithWeChatOpenId({ nickname, avatarKey, policyAgreed: this.data.policyAgreed });
    });
  },
  onPhoneButtonTap() { this.agreed(); },
  async onPhoneLogin(e: WechatMiniprogram.ButtonGetPhoneNumber) {
    if (this.data.busy || !FEATURES.ENABLE_PHONE_AUTH || !this.agreed()) return;
    if (!e.detail.code || e.detail.errMsg !== 'getPhoneNumber:ok') {
      this.setData({ policyError: '未取得授权，你仍可继续浏览图鉴。' });
      return;
    }
    await this.login(() => loginWithWeChatPhone({ phoneCode: e.detail.code, policyAgreed: this.data.policyAgreed }));
  },
  async login(start: () => Promise<UserSession>) {
    this.setData({ busy: true, policyError: '' });
    try {
      this.showSession(await start());
      wx.showToast({ title: '登录成功', icon: 'success' });
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/wode/index' }) });
    } catch (error) {
      this.setData({ policyError: error instanceof Error ? error.message : '登录失败，请稍后重试' });
    } finally { this.setData({ busy: false }); }
  },
  async onLogout() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      this.showSession(await logout());
      wx.showToast({ title: '已退出登录', icon: 'none' });
    } catch {
      wx.showToast({ title: '退出失败，请重试', icon: 'none' });
    } finally { this.setData({ busy: false }); }
  },
});
