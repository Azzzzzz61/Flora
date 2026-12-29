import { goToTab } from '../../utils/tab-shell';
import { getNavMetrics } from '../../utils/nav';

Component({
  options: {
    multipleSlots: true,
  },

  properties: {
    interceptBack: Boolean,
    overlayMode: Boolean,
    inlineLayout: Boolean,
    title: {
      type: String,
      value: '',
    },
    titleHidden: {
      type: Boolean,
      value: false,
    },
    showBack: {
      type: Boolean,
      value: false,
    },
    bordered: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    statusBarHeight: 44,
    navBarHeight: 44,
    rightSafePadding: 110,
    isRootPage: false,
  },

  lifetimes: {
    attached() {
      this.syncMetrics();
      this.syncRootState();
    },
    ready() {
      this.syncMetrics();
      this.syncRootState();
    },
  },

  pageLifetimes: {
    show() {
      this.syncRootState();
    },
    resize() {
      this.syncMetrics();
    },
  },

  observers: {
    overlayMode() {
      this.syncRootState();
    },
  },

  methods: {
    syncRootState() {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const isRootPage = !this.data.overlayMode && pages.length === 1;
      if (isRootPage !== this.data.isRootPage) {
        this.setData({ isRootPage });
      }
    },

    syncMetrics() {
      const m = getNavMetrics();
      if (
        m.statusBarHeight !== this.data.statusBarHeight ||
        m.navBarHeight !== this.data.navBarHeight ||
        m.rightSafePadding !== this.data.rightSafePadding
      ) {
        this.setData({
          statusBarHeight: m.statusBarHeight,
          navBarHeight: m.navBarHeight,
          rightSafePadding: m.rightSafePadding,
        });
      }
    },

    onBackTap() {
      if (this.data.overlayMode || this.data.interceptBack) {
        this.triggerEvent('back');
        return;
      }
      const pages = getCurrentPages();
      if (pages.length > 1) {
        wx.navigateBack();
      } else {
        goToTab(1);
      }
    },
  },
});
