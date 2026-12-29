import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { getSeasonMeta } from '../../../config/seasons';

Page({
  data: {
    seasonClass: '',
  },

  onLoad() {
    this.syncSeason();
  },

  onShow() {
    this.syncSeason();
  },

  syncSeason() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.setData({ seasonClass: getSeasonMeta(season).className });
  },

  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    return {
      title: '芙洛拉 · 灵感挑花',
      path: '/pkg-tiaohua/pages/scene-picker/index',
    };
  },
});
