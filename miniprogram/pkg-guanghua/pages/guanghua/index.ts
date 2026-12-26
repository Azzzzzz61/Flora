import type { FloraAppOption } from '../../../app';
import { FEATURES, type SeasonKey } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getGuanghuaChannels, listFeedPosts } from '../../services/post';
import type { GuanghuaChannel, GuanghuaTopTab } from '../../../types/post';

interface FeedPostView {
  readonly id: string;
  readonly title: string;
  readonly coverUrl: string;
  readonly authorName: string;
  readonly authorAvatarUrl: string;
  readonly likeCount: number;
  readonly isVideo: boolean;
}

interface TabBarSyncTarget {
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

Page({
  data: {
    seasonClass: '',
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
    activeTopTab: 'recommend' as GuanghuaTopTab,
    activeChannel: 'all' as GuanghuaChannel,
    searchPlaceholder: getSeasonMeta(FEATURES.DEFAULT_SEASON).guanghuaSearchHint.recommend,
    channels: getGuanghuaChannels(),
    posts: [] as FeedPostView[],
  },

  onLoad() {
    this.loadPosts();
  },

  onShow() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    this.setData({
      seasonClass: meta.className,
      searchPlaceholder:
        this.data.activeTopTab === 'follow'
          ? meta.guanghuaSearchHint.follow
          : meta.guanghuaSearchHint.recommend,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(0, season);
  },

  async loadPosts() {
    const list = await listFeedPosts({
      tab: this.data.activeTopTab,
      channel: this.data.activeChannel,
    });
    this.setData({
      posts: list.map((item) => ({
        id: item.id,
        title: item.title,
        coverUrl: resolveMediaUrl(item.coverImageKey),
        authorName: item.author.name,
        authorAvatarUrl: resolveMediaUrl(item.author.avatarKey),
        likeCount: item.likeCount,
        isVideo: item.isVideo,
      })),
    });
  },

  onSwitchTopTab(e: WechatMiniprogram.BaseEvent) {
    const tab = (e.currentTarget.dataset as { tab?: GuanghuaTopTab }).tab;
    if (!tab || tab === this.data.activeTopTab) {
      return;
    }
    const app = getApp<FloraAppOption>();
    const meta = getSeasonMeta(app.globalData.season || FEATURES.DEFAULT_SEASON);
    this.setData(
      {
        activeTopTab: tab,
        searchPlaceholder:
          tab === 'follow' ? meta.guanghuaSearchHint.follow : meta.guanghuaSearchHint.recommend,
      },
      () => {
        this.loadPosts();
      }
    );
  },

  onSelectChannel(e: WechatMiniprogram.BaseEvent) {
    const channel = (e.currentTarget.dataset as { channel?: GuanghuaChannel }).channel;
    if (!channel || channel === this.data.activeChannel) {
      return;
    }
    this.setData({ activeChannel: channel }, () => {
      this.loadPosts();
    });
  },

  onResetChannel() {
    this.setData({ activeChannel: 'all' }, () => {
      this.loadPosts();
    });
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-guanghua/pages/search/index' });
  },

  onOpenCompose() {
    wx.navigateTo({ url: '/pkg-guanghua/pages/compose/index' });
  },

  onOpenPost(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-guanghua/pages/post-detail/index?id=${encodeURIComponent(id)}` });
  },
});
