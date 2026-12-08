import { FEATURES } from '../../config/features';

Component({
  properties: {
    visible: Boolean,
    isLoggedIn: Boolean,
    maskedPhone: String,
    cacheSize: { type: String, value: '12.4 MB' },
  },
  data: { enablePhoneAuth: FEATURES.ENABLE_PHONE_AUTH },
  methods: {
    noop() {},
    close() { this.triggerEvent('close'); },
    login() { this.triggerEvent('login'); },
    legal() { this.triggerEvent('legal'); },
    clearCache() { this.triggerEvent('clearcache'); },
    feedback() {
      wx.showModal({
        title: '意见反馈与帮助',
        content: '请点小程序右上角「···」，进入「反馈与投诉」。图鉴纠错请注明花束或花材名称及有误之处；使用问题请附上操作步骤和页面截图。',
        showCancel: false,
        confirmText: '知道了',
      });
    },
    confirmLogout() {
      wx.showModal({
        title: '退出登录？',
        content: '退出后仍可浏览花束图鉴。再次登录即可查看收藏与配方备注。',
        confirmText: '退出登录',
        success: ({ confirm }) => {
          if (confirm) this.triggerEvent('logout');
        },
      });
    },
  },
});
