import { resolveMediaUrl } from '../../../config/media';
import { listBouquets } from '../../../services/bouquet';
import { listFeedPosts } from '../../../services/post';

interface BouquetResultView {
  readonly id: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverUrl: string;
}

interface PostResultView {
  readonly id: string;
  readonly title: string;
  readonly authorName: string;
  readonly likeCount: number;
  readonly coverUrl: string;
}

Page({
  data: {
    keyword: '',
    hotQueries: ['郁金香醒花', '多肉徒长', '荔枝玫瑰', '龟背竹', '抱抱桶'],
    bouquetResults: [] as BouquetResultView[],
    postResults: [] as PostResultView[],
  },

  onLoad(options: Record<string, string | undefined>) {
    const initial = options.keyword ? decodeURIComponent(options.keyword) : '';
    if (initial) {
      this.setData({ keyword: initial }, () => {
        this.runSearch();
      });
    }
  },

  onInput(e: WechatMiniprogram.Input) {
    this.setData({ keyword: e.detail.value });
  },

  onClear() {
    this.setData({ keyword: '', bouquetResults: [], postResults: [] });
  },

  onPickHot(e: WechatMiniprogram.BaseEvent) {
    const q = (e.currentTarget.dataset as { q?: string }).q;
    if (!q) {
      return;
    }
    this.setData({ keyword: q }, () => {
      this.runSearch();
    });
  },

  onSearch() {
    this.runSearch();
  },

  async runSearch() {
    const kw = this.data.keyword.trim();
    if (!kw) {
      return;
    }
    const [bouquets, posts] = await Promise.all([
      listBouquets({ keyword: kw }),
      listFeedPosts({ keyword: kw }),
    ]);
    this.setData({
      bouquetResults: bouquets.map((b) => ({
        id: b.id,
        name: b.name,
        stemsSummary: b.stemsSummary,
        coverUrl: resolveMediaUrl(b.coverImageKey),
      })),
      postResults: posts.map((p) => ({
        id: p.id,
        title: p.title,
        authorName: p.author.name,
        likeCount: p.likeCount,
        coverUrl: resolveMediaUrl(p.coverImageKey),
      })),
    });
  },

  onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}` });
  },

  onOpenPost(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-guanghua/pages/post-detail/index?id=${encodeURIComponent(id)}` });
  },
});
