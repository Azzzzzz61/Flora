import { resolveMediaUrl } from '../../../config/media';
import { listBouquetPage } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { listSpeciesPage } from '../../../services/species';
import type { BouquetSummary } from '../../../types/bouquet';
import type { SpeciesSummary } from '../../../types/species';

interface BouquetResultView {
  readonly id: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
}

function toResult(bouquet: BouquetSummary): BouquetResultView {
  return {
    id: bouquet.id,
    name: bouquet.name,
    stemsSummary: bouquet.stemsSummary,
    coverUrl: resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey),
    fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
  };
}

interface SpeciesResultView extends Pick<SpeciesSummary, 'id' | 'name' | 'latin'> {
  readonly latinName: string;
  readonly cultivarCn: string;
  readonly coverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
}

function splitLatin(raw: string): { latinName: string; cultivarCn: string } {
  const idx = raw.indexOf(' · ');
  if (idx < 0) return { latinName: raw, cultivarCn: '' };
  return { latinName: raw.slice(0, idx), cultivarCn: raw.slice(idx + 3) };
}

Page({
  version: 0,
  data: {
    loading: false,
    empty: false,
    failed: false,
    focus: false,
    scrolled: false,
    searched: false,
    suggestions: [] as BouquetResultView[],
    keyword: '',
    title: '搜索花束与花材',
    placeholder: '搜花材、荔枝玫瑰、抱抱桶、送长辈…',
    speciesResults: [] as SpeciesResultView[],
    hotQueries: ['荔枝玫瑰', '抱抱桶', '郁金香', '马醉木', '水养绿枝', '猫狗友好', '养宠安全', '吊钟'],
    bouquetResults: [] as BouquetResultView[],
  },

  onLoad(options: Record<string, string | undefined>) {
    let initial = options.keyword || '';
    try { initial = decodeURIComponent(initial); } catch { /* 保留未编码搜索词 */ }
    if (initial) {
      this.setData({ keyword: initial });
      this.runSearch(initial);
    } else {
      this.setData({ focus: true });
    }
  },

  onUnload() {
    this.version += 1;
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  onInput(e: WechatMiniprogram.Input) {
    this.version += 1;
    this.setData({
      keyword: e.detail.value,
      searched: false,
      loading: false,
      empty: false,
      failed: false,
      bouquetResults: [],
      speciesResults: [],
    });
  },

  onClear() {
    this.version += 1;
    this.setData({
      keyword: '',
      searched: false,
      loading: false,
      empty: false,
      failed: false,
      focus: true,
      bouquetResults: [],
      speciesResults: [],
    });
  },

  onBlur() {
    this.setData({ focus: false });
  },

  onPickHot(e: WechatMiniprogram.BaseEvent) {
    const q = (e.currentTarget.dataset as { q?: string }).q;
    if (!q) return;
    this.setData({ keyword: q });
    this.runSearch(q);
  },

  onSearch() {
    this.runSearch();
  },

  async runSearch(overrideKeyword?: string) {
    const kw = (overrideKeyword ?? this.data.keyword).trim();
    if (!kw) {
      this.onClear();
      return;
    }
    if (/养宠|猫|狗|宠物/.test(kw) && isCatalogDegraded()) {
      wx.showToast({ title: '目录待更新，暂时停用养宠安全搜索', icon: 'none' });
      return;
    }
    const version = ++this.version;
    this.setData({
      loading: true,
      searched: true,
      empty: false,
      failed: false,
      bouquetResults: [],
      speciesResults: [],
    });
    try {
      const [bouquetPage, speciesPage] = await Promise.all([
        listBouquetPage({ keyword: kw }, null, 30),
        listSpeciesPage({ keyword: kw }, null, 30),
      ]);
      if (version !== this.version) return;

      const bouquets = bouquetPage.items;
      const speciesResults: SpeciesResultView[] = speciesPage.items.map((sp) => ({
        id: sp.id,
        name: sp.name,
        latin: sp.latin,
        ...splitLatin(sp.latin),
        coverUrl: resolveMediaUrl(sp.thumbImageKey || sp.imageKey),
        fallbackCoverUrl: resolveMediaUrl(sp.imageKey),
      }));
      const empty = !bouquets.length && !speciesResults.length;
      const recommended = empty ? (await listBouquetPage({}, null, 3)).items : [];
      if (version !== this.version) return;
      this.setData({
        loading: false,
        empty,
        speciesResults,
        bouquetResults: bouquets.map(toResult),
        suggestions: recommended.map(toResult),
      });
    } catch {
      if (version === this.version) this.setData({ loading: false, failed: true });
    }
  },

  onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    wx.navigateTo({ url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}` });
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(id) });
  },
});
