import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { getFormTabs, listBouquets } from '../../services/bouquet';
import { getSeasonalSpecies } from '../../services/species';
import type { BouquetItem, BouquetFormFilter } from '../../types/bouquet';
import { toCard, type BouquetCard } from '../../components/bouquet-card/model';

interface SpotlightView {
  readonly id: string;
  readonly name: string;
  readonly imageUrl: string;
}

interface TabBarSyncTarget {
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

Page({
  catalog: [] as BouquetItem[],
  shelfReady: false,
  compactHeight: 0,
  scrollPeak: 0,
  scrollBase: 0,
  lastScrollTop: 0,
  scrollResetTick: false,
  resettingScroll: false,
  resetScrollTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  loadedSeason: '',
  data: {
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    seasonClass: '',
    compact: false,
    shelfScrollTop: 0,
    loadFailed: false,
    formTabs: getFormTabs().slice(0, 5),
    activeForm: 'all' as BouquetFormFilter,
    activeSpeciesId: '',
    activeSpeciesName: '',
    spotlightSpecies: [] as SpotlightView[],
    bouquets: [] as BouquetCard[],
  },

  async onLoad() {
    this.setData({ loadFailed: false });
    try {
      this.catalog = await listBouquets();
      this.refreshBouquets();
    } catch {
      this.setData({ loadFailed: true });
    }
  },

  onShow() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    if (meta.className !== this.data.seasonClass) {
      this.setData({ seasonClass: meta.className, spotlightSpecies: [], activeSpeciesId: '', activeSpeciesName: '' });
      this.refreshBouquets();
    }
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(0, season);
    if (this.loadedSeason !== season) this.loadSeasonalSpotlight(season);
  },

  async loadSeasonalSpotlight(season: SeasonKey) {
    const list = await getSeasonalSpecies(season).catch(() => []);
    if (this.data.seasonClass !== getSeasonMeta(season).className) return;
    if (list.length) this.loadedSeason = season;
    this.setData({
      spotlightSpecies: list.map((sp) => ({
        id: sp.id,
        name: sp.name,
        imageUrl: resolveMediaUrl(sp.imageKey),
      })),
    });
  },

  onReady() {
    this.shelfReady = true;
    this.measureShelf();
  },

  onResize() { this.measureShelf(); },

  onUnload() {
    this.clearScrollReset();
  },

  clearScrollReset() {
    this.resettingScroll = false;
    if (this.resetScrollTimer !== undefined) {
      clearTimeout(this.resetScrollTimer);
      this.resetScrollTimer = undefined;
    }
  },

  measureShelf() {
    if (!this.shelfReady) return;
    // 两个折叠区和列表的总高度不随收起动画变化，只在布局或筛选变化时测量。
    this.createSelectorQuery().selectAll('.shelf-part').boundingClientRect(rects => {
      if (Array.isArray(rects)) this.compactHeight = rects.reduce((sum, rect) => sum + rect.height, 0);
    }).exec();
  },

  // 滚动距离只记在逻辑层，跨过阈值时才更新界面。
  onShelfScroll(e: WechatMiniprogram.ScrollViewScroll) {
    const top = Math.max(0, e.detail.scrollTop);
    if (this.resettingScroll) {
      if (top <= 4) {
        this.lastScrollTop = top;
        this.clearScrollReset();
      }
      return;
    }
    this.lastScrollTop = top;
    // 直接滑到底时，列表变高会自动调小 scrollTop，不能当成用户回滑。
    const lastTop = this.compactHeight && e.detail.scrollHeight
      ? Math.max(0, e.detail.scrollHeight - this.compactHeight) : Infinity;
    if (this.data.compact) {
      this.scrollPeak = Math.min(lastTop, Math.max(top, this.scrollPeak));
      if (top === 0 || this.scrollPeak - top >= 24) {
        this.scrollBase = top;
        this.setData({ compact: false });
      }
    } else {
      this.scrollBase = Math.min(top, this.scrollBase);
      if (lastTop >= 24 && top - this.scrollBase >= 64) {
        this.scrollPeak = Math.min(top, lastTop);
        this.setData({ compact: true });
      }
    }
  },

  refreshBouquets() {
    this.scrollBase = this.scrollPeak = 0;
    const needReset = this.lastScrollTop > 4;
    this.clearScrollReset();
    if (needReset) {
      this.resettingScroll = true;
      this.scrollResetTick = !this.scrollResetTick;
      this.resetScrollTimer = setTimeout(() => {
        this.lastScrollTop = 0;
        this.clearScrollReset();
      }, 260);
    }
    const { activeForm, activeSpeciesId } = this.data;
    let visible = this.catalog;
    if (activeForm !== 'all') {
      visible = this.catalog.filter((item) => item.form === activeForm);
    } else if (activeSpeciesId) {
      visible = this.catalog.filter((item) => item.speciesIds.includes(activeSpeciesId));
    }
    const patch: Record<string, unknown> = {
      compact: false,
      bouquets: visible.map((item) => toCard(item, activeForm + activeSpeciesId)),
    };
    if (needReset) {
      patch.shelfScrollTop = this.scrollResetTick ? 0.01 : 0;
    }
    this.setData(patch, () => this.measureShelf());
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const form = (e.currentTarget.dataset as { form?: BouquetFormFilter }).form;
    if (!form || form === this.data.activeForm) {
      return;
    }
    this.setData({ activeForm: form, activeSpeciesId: '', activeSpeciesName: '' });
    this.refreshBouquets();
  },

  onTapSpotlightSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { speciesId?: string }).speciesId;
    if (!id) {
      return;
    }
    if (this.data.activeSpeciesId === id) {
      this.onClearSpeciesFilter();
      return;
    }
    const found = this.data.spotlightSpecies.find((item) => item.id === id);
    if (!found) return;
    this.setData({ activeSpeciesId: found.id, activeSpeciesName: found.name });
    this.refreshBouquets();
  },

  onClearSpeciesFilter() {
    this.setData({ activeSpeciesId: '', activeSpeciesName: '' });
    this.refreshBouquets();
  },

  onOpenActiveSpeciesWiki() {
    if (!this.data.activeSpeciesId) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/species-detail/index?id=${encodeURIComponent(this.data.activeSpeciesId)}`,
    });
  },

  onOpenSpeciesDirectory() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/species-directory/index' });
  },

  onOpenFormCategory() {
    wx.navigateTo({ url: `/pkg-tiaohua/pages/form-category/index?form=${this.data.activeForm}&openDir=1` });
  },

  onOpenAiAdvisor() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/ai-advisor/index' });
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-guanghua/pages/search/index?scope=tiaohua' });
  },

  onOpenBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    const { id } = e.detail;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}`,
    });
  },
});
