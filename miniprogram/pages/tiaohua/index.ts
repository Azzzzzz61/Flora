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
  data: {
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    seasonClass: '',
    formTabs: getFormTabs().slice(0, 5),
    activeForm: 'all' as BouquetFormFilter,
    activeSpeciesId: '',
    activeSpeciesName: '',
    spotlightSpecies: [] as SpotlightView[],
    bouquets: [] as BouquetCard[],
  },

  async onLoad() {
    this.catalog = await listBouquets();
    this.refreshBouquets();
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
    tabBar?.syncState?.(1, season);
    this.loadSeasonalSpotlight(season);
  },

  async loadSeasonalSpotlight(season: SeasonKey) {
    const list = await getSeasonalSpecies(season);
    if (this.data.seasonClass !== getSeasonMeta(season).className) return;
    this.setData({
      spotlightSpecies: list.map((sp) => ({
        id: sp.id,
        name: sp.name,
        imageUrl: resolveMediaUrl(sp.imageKey),
      })),
    });
  },

  refreshBouquets() {
    const { activeForm, activeSpeciesId } = this.data;
    let visible = this.catalog.slice(0, 10);
    if (activeForm !== 'all') {
      visible = this.catalog.filter((item) => item.form === activeForm);
    } else if (activeSpeciesId) {
      visible = this.catalog.filter((item) => item.speciesIds.includes(activeSpeciesId));
    }
    this.setData({ bouquets: visible.map((item) => toCard(item, activeForm + activeSpeciesId)) });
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
