import type { FloraAppOption } from '../../../app';
import { COLLECTION_CHANNELS, normalizeCollectionChannel } from '../../../config/catalog-constants';
import { FEATURES } from '../../../config/features';
import { getSeasonMeta } from '../../../config/seasons';
import type { CollectionChannelKey } from '../../../types/collection';

Page({
  data: {
    ready: false,
    channel: 'daily' as CollectionChannelKey,
    seasonClass: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    const channel = normalizeCollectionChannel(options.channel);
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

  onShareAppMessage() {
    const meta = COLLECTION_CHANNELS.find((item) => item.key === this.data.channel) || COLLECTION_CHANNELS[0];
    return {
      title: `芙洛拉 · ${meta.title}`,
      path: `/pkg-tiaohua/pages/collection/index?channel=${meta.key}`,
    };
  },
});
