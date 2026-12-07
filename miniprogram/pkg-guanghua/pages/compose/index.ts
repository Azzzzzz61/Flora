import { FEATURES } from '../../../config/features';

Page({
  data: {
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
  },

  onBack() {
    wx.navigateBack({
      fail() {
        wx.switchTab({ url: '/pages/guanghua/index' });
      },
    });
  },
});
