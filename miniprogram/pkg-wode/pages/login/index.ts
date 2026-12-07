import { FEATURES } from '../../../config/features';
import { BRAND_ASSETS } from '../../../config/media';
import {
  getUserSession,
  loginWithWeChatOpenId,
  loginWithWeChatPhone,
  logout,
} from '../../../services/user';

Page({
  data: {
    brandAssets: BRAND_ASSETS,
    enablePhoneAuth: FEATURES.ENABLE_PHONE_AUTH,
    isLoggedIn: false,
    nickname: '林听晚',
    policyAgreed: false,
    policyError: '',
  },

  async onLoad() {
    const session = await getUserSession();
    this.setData({
      isLoggedIn: session.isLoggedIn,
      nickname: session.profile?.nickname || '林听晚',
      policyAgreed: session.policyAgreed,
    });
  },

  onNicknameInput(e: WechatMiniprogram.Input) {
    this.setData({ nickname: e.detail.value });
  },

  onTogglePolicy() {
    const next = !this.data.policyAgreed;
    this.setData({
      policyAgreed: next,
      policyError: next ? '' : this.data.policyError,
    });
  },

  async onOpenIdLogin() {
    if (!this.data.policyAgreed) {
      this.setData({ policyError: '请先勾选同意《用户协议》与《隐私政策》' });
      return;
    }
    try {
      await loginWithWeChatOpenId({
        nickname: this.data.nickname,
        avatarKey: 'guanghua/customer-received-tulip.jpg',
        policyAgreed: true,
      });
      wx.showToast({ title: '登录成功', icon: 'none' });
      wx.navigateBack({
        fail() {
          wx.switchTab({ url: '/pages/wode/index' });
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录失败，请稍后重试';
      this.setData({ policyError: msg });
    }
  },

  onPhoneButtonTap() {
    if (!this.data.policyAgreed) {
      this.setData({ policyError: '请先勾选同意《用户协议》与《隐私政策》' });
    }
  },

  async onPhoneLogin(e: WechatMiniprogram.ButtonGetPhoneNumber) {
    if (!this.data.policyAgreed) {
      this.setData({ policyError: '请先勾选同意《用户协议》与《隐私政策》' });
      return;
    }
    const phoneCode = e.detail.code || 'mock-phone-code';
    try {
      await loginWithWeChatPhone({ phoneCode, policyAgreed: true });
      wx.showToast({ title: '已授权微信手机号登录', icon: 'none' });
      wx.navigateBack({
        fail() {
          wx.switchTab({ url: '/pages/wode/index' });
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '授权失败，请重试';
      this.setData({ policyError: msg });
    }
  },

  async onLogout() {
    await logout();
    this.setData({ isLoggedIn: false, policyAgreed: false });
    wx.showToast({ title: '已退出至访客态', icon: 'none' });
  },

  onOpenLegal(e: WechatMiniprogram.BaseEvent) {
    const doc = (e.currentTarget.dataset as { doc?: string }).doc || 'terms';
    wx.navigateTo({ url: `/pkg-wode/pages/legal/index?doc=${doc}` });
  },
});
