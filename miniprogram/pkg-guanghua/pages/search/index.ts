import { FEATURES } from '../../../config/features';
import { listSpecies } from '../../../services/species';
import type { FlowerSpecies } from '../../../types/species';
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
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    title: FEATURES.ENABLE_GUANGHUA ? '搜索花植与养护' : '搜索花束与单花',
    placeholder: FEATURES.ENABLE_GUANGHUA ? '搜多肉徒长、郁金香醒花、荔枝玫瑰…' : '搜花材、荔枝玫瑰、抱抱桶、送长辈…',
    speciesResults: [] as (Pick<FlowerSpecies, 'id' | 'name' | 'latin'> & { coverUrl: string })[],
    hotQueries: FEATURES.ENABLE_GUANGHUA
      ? ['郁金香醒花', '多肉徒长', '荔枝玫瑰', '龟背竹', '抱抱桶']
      : ['荔枝玫瑰', '抱抱桶', '郁金香', '蛋糕花', '马蹄莲', '向日葵'],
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
    this.setData({ keyword: '', bouquetResults: [], speciesResults: [], postResults: [] });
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
      this.onClear();
      return;
    }
    const [bouquets, posts, species] = await Promise.all([
      listBouquets({ keyword: kw }),
      FEATURES.ENABLE_GUANGHUA ? listFeedPosts({ keyword: kw }) : [],
      FEATURES.ENABLE_GUANGHUA ? [] : listSpecies(),
    ]);
    if (this.data.keyword.trim() !== kw) return;
    const query = kw.toLowerCase();
    this.setData({
      speciesResults: species.filter(sp =>
        sp.name.includes(query) || query.includes(sp.name) || sp.latin.toLowerCase().includes(query) ||
        (sp.tags.includes('elder') && '送长辈'.includes(query))
      ).map(sp => ({
        id: sp.id, name: sp.name, latin: sp.latin, coverUrl: resolveMediaUrl(sp.imageKey),
      })),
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

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(id) });
  },

  onOpenPost(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-guanghua/pages/post-detail/index?id=${encodeURIComponent(id)}` });
  },
});
