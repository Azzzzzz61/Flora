import { FEATURES } from '../../../config/features';

Page({
  data: {
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
  },

  onLoad() {
    if (!FEATURES.ENABLE_GUANGHUA) wx.switchTab({ url: '/pages/tiaohua/index' });
  },

  onBack() {
    wx.navigateBack({
      fail() {
        wx.switchTab({ url: FEATURES.ENABLE_GUANGHUA ? '/pages/guanghua/index' : '/pages/tiaohua/index' });
      },
    });
  },
});
