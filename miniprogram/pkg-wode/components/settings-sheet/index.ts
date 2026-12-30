import { confirmProfileAction } from '../../utils/profile-action';
import { FEATURES } from '../../../config/features';
import { isPersonalizationEnabled, nextRecSessionId, setPersonalizationEnabled } from '../../../services/rec-bridge';
import { requestSplashReplay } from '../../../utils/splash';

Component({
  properties: {
    visible: Boolean,
    isLoggedIn: Boolean,
    maskedPhone: String,
    seasons: {
      type: Array,
      value: [] as { key: string; shortLabel: string }[],
    },
    currentSeason: String,
    currentSeasonLabel: String,
  },
  data: {
    isLocalMode: FEATURES.USE_MOCK_DATA,
    enablePhoneAuth: FEATURES.ENABLE_PHONE_AUTH,
    personalizationEnabled: isPersonalizationEnabled(),
  },
  lifetimes: {
    attached() {
      this.setData({ personalizationEnabled: isPersonalizationEnabled() });
    },
  },
  observers: {
    visible(open: boolean) {
      if (open) {
        const enabled = isPersonalizationEnabled();
        if (enabled !== this.data.personalizationEnabled) {
          this.setData({ personalizationEnabled: enabled });
        }
      }
    },
  },
  methods: {
    noop() {},
    close() { this.triggerEvent('close'); },
    login() { this.triggerEvent('login'); },
    legal() { this.triggerEvent('legal'); },
    clearCache() { this.triggerEvent('clearcache'); },
    onTogglePersonalization() {
      const next = !this.data.personalizationEnabled;
      setPersonalizationEnabled(next);
      nextRecSessionId();
      this.setData({ personalizationEnabled: next });
      this.triggerEvent('personalizationchange', { enabled: next });
      wx.showToast({ title: next ? '已开启个性化' : '已关闭个性化', icon: 'none' });
    },
    replaySplash() {
      this.triggerEvent('close');
      requestSplashReplay();
    },
    seasonChange(e: WechatMiniprogram.BaseEvent) {
      const season = (e.currentTarget.dataset as { season?: string }).season;
      if (!season || season === this.properties.currentSeason) return;
      this.triggerEvent('seasonchange', { season });
    },
    feedback() {
      wx.showModal({
        title: '意见反馈与帮助',
        content: '请点小程序右上角「···」，进入「反馈与投诉」。图鉴纠错请注明花束或花材名称及有误之处；使用问题请附上操作步骤和页面截图。',
        showCancel: false,
        confirmText: '知道了',
      });
    },
    async confirmLogout() {
      if (await confirmProfileAction()) this.triggerEvent('logout');
    },
  },
});
