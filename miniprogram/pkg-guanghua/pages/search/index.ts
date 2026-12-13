import { FEATURES } from '../../../config/features';
import { listSpecies } from '../../../services/species';
import type { BouquetItem } from '../../../types/bouquet';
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

function toResult(bouquet: BouquetItem): BouquetResultView {
  return {
    id: bouquet.id, name: bouquet.name, stemsSummary: bouquet.stemsSummary,
    coverUrl: resolveMediaUrl(bouquet.coverImageKey),
  };
}

interface PostResultView {
  readonly id: string;
  readonly title: string;
  readonly authorName: string;
  readonly likeCount: number;
  readonly coverUrl: string;
}

Page({
  version: 0,
  data: {
    loading: false,
    empty: false,
    failed: false,
    focus: false,
    suggestions: [] as BouquetResultView[],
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
    let initial = options.keyword || '';
    try { initial = decodeURIComponent(initial); } catch { /* 保留未编码的搜索词 */ }
    if (initial) {
      this.setData({ keyword: initial }, () => {
        this.runSearch();
      });
    }
  },

  onUnload() { this.version++; },

  onInput(e: WechatMiniprogram.Input) {
    this.version++;
    this.setData({ keyword: e.detail.value, loading: false, empty: false, failed: false,
      bouquetResults: [], speciesResults: [], postResults: [] });
  },

  onClear() {
    this.version++;
    this.setData({ keyword: '', loading: false, empty: false, failed: false, focus: true,
      bouquetResults: [], speciesResults: [], postResults: [] });
  },

  onBlur() {
    this.setData({ focus: false });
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
    const version = ++this.version;
    this.setData({ loading: true, empty: false, failed: false, bouquetResults: [], speciesResults: [], postResults: [] });
    try {
      const [bouquets, posts, species] = await Promise.all([
        listBouquets({ keyword: kw }),
        FEATURES.ENABLE_GUANGHUA ? listFeedPosts({ keyword: kw }) : [],
        FEATURES.ENABLE_GUANGHUA ? [] : listSpecies(),
      ]);
      if (version !== this.version) return;
      const query = kw.toLowerCase();
      const speciesResults = species.filter(sp =>
        sp.name.includes(query) || query.includes(sp.name) || sp.latin.toLowerCase().includes(query) ||
        (sp.tags.includes('elder') && ['送长辈', '送妈妈', '母亲节'].includes(query))
      ).map(sp => ({
        id: sp.id, name: sp.name, latin: sp.latin, coverUrl: resolveMediaUrl(sp.imageKey),
      }));
      const empty = !bouquets.length && !speciesResults.length && !posts.length;
      const recommended = empty ? (await listBouquets()).slice(0, 3) : [];
      if (version !== this.version) return;
      this.setData({
        loading: false, empty, speciesResults,
        bouquetResults: bouquets.map(toResult),
        suggestions: recommended.map(toResult),
        postResults: posts.map(p => ({
          id: p.id, title: p.title, authorName: p.author.name,
          likeCount: p.likeCount, coverUrl: resolveMediaUrl(p.coverImageKey),
        })),
      });
    } catch {
      if (version === this.version) this.setData({ loading: false, failed: true });
    }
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
