import { goToTab } from '../../utils/tab-shell';
import { getNavMetrics } from '../../utils/nav';

Component({
  options: {
    multipleSlots: true,
  },

  properties: {
    interceptBack: Boolean,
    title: {
      type: String,
      value: '',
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
  },

  lifetimes: {
    attached() {
      const m = getNavMetrics();
      this.setData({
        statusBarHeight: m.statusBarHeight,
        navBarHeight: m.navBarHeight,
        rightSafePadding: m.rightSafePadding,
      });
    },
  },

  methods: {
    onBackTap() {
      if (this.data.interceptBack) {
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
