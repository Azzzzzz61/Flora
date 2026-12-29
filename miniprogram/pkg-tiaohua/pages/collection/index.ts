import type { FloraAppOption } from '../../../app';
import { COLLECTION_CHANNELS, normalizeCollectionChannel } from '../../../config/catalog-constants';
import { FEATURES } from '../../../config/features';
import { getSeasonMeta } from '../../../config/seasons';
import type { CollectionChannelKey } from '../../../types/collection';

Page({
  shareCoverUrl: '',

  data: {
    ready: false,
    channel: 'daily' as CollectionChannelKey,
    seasonClass: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    const channel = normalizeCollectionChannel(options.channel || options.key);
    this.shareCoverUrl = '';
    this.setData({ ready: true, channel });
    this.syncSeason();
  },

  onShow() {
    this.syncSeason();
  },

  syncSeason() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.setData({ seasonClass: getSeasonMeta(season).className });
  },

  onShareCover(event: WechatMiniprogram.CustomEvent<{ imageUrl: string }>) {
    this.shareCoverUrl = event.detail?.imageUrl || '';
  },

  onShareAppMessage() {
    const meta = COLLECTION_CHANNELS.find((item) => item.key === this.data.channel) || COLLECTION_CHANNELS[0];
    return {
      ...(this.shareCoverUrl ? { imageUrl: this.shareCoverUrl } : {}),
      title: `芙洛拉 · ${meta.title}`,
      path: `/pkg-tiaohua/pages/collection/index?channel=${meta.key}`,
    };
  },
});
