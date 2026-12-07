import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { getFormTabs, listBouquets } from '../../services/bouquet';
import { getSeasonalSpecies } from '../../services/species';
import type { BouquetBadgeTone, BouquetFormFilter } from '../../types/bouquet';
import type { OrbPalette } from '../../types/species';

interface SpotlightView {
  readonly id: string;
  readonly name: string;
  readonly imageUrl: string;
}

interface BouquetCardView {
  readonly id: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverUrl: string;
  readonly orb: OrbPalette;
  readonly badgeText: string;
  readonly badgeTone: BouquetBadgeTone;
}

interface TabBarSyncTarget {
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

Page({
  data: {
    brandIcon: BRAND_ASSETS.icon,
    seasonClass: '',
    formTabs: getFormTabs().slice(0, 5),
    activeForm: 'all' as BouquetFormFilter,
    activeSpeciesId: '',
    activeSpeciesName: '',
    spotlightSpecies: [] as SpotlightView[],
    bouquets: [] as BouquetCardView[],
  },

  onLoad() {
    this.loadCatalogData();
  },

  onShow() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    this.setData({ seasonClass: meta.className });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(1, season);
    this.loadSeasonalSpotlight(season);
  },

  async loadSeasonalSpotlight(season: SeasonKey) {
    const list = await getSeasonalSpecies(season);
    this.setData({
      spotlightSpecies: list.map((sp) => ({
        id: sp.id,
        name: sp.name,
        imageUrl: resolveMediaUrl(sp.imageKey),
      })),
    });
  },

  async loadCatalogData() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    await this.loadSeasonalSpotlight(season);
    await this.refreshBouquets();
  },

  async refreshBouquets() {
    const list = await listBouquets({
      form: this.data.activeForm,
      speciesId: this.data.activeForm === 'all' ? this.data.activeSpeciesId || undefined : undefined,
    });
    const visible = this.data.activeForm === 'all' && !this.data.activeSpeciesId ? list.slice(0, 10) : list;
    this.setData({
      bouquets: visible.map((b) => ({
        id: b.id,
        name: b.name,
        stemsSummary: b.stemsSummary,
        coverUrl: resolveMediaUrl(b.coverImageKey),
        orb: b.orb,
        badgeText: b.badgeText,
        badgeTone: b.badgeTone,
      })),
    });
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const form = (e.currentTarget.dataset as { form?: BouquetFormFilter }).form;
    if (!form || form === this.data.activeForm) {
      return;
    }
    this.setData(
      {
        activeForm: form,
        activeSpeciesId: '',
        activeSpeciesName: '',
      },
      () => {
        this.refreshBouquets();
      }
    );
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
    this.setData(
      {
        activeSpeciesId: id,
        activeSpeciesName: found?.name || '',
      },
      () => {
        this.refreshBouquets();
      }
    );
  },

  onClearSpeciesFilter() {
    this.setData(
      {
        activeSpeciesId: '',
        activeSpeciesName: '',
      },
      () => {
        this.refreshBouquets();
      }
    );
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
    wx.navigateTo({ url: '/pkg-tiaohua/pages/form-category/index?form=bucket' });
  },

  onOpenAiAdvisor() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/ai-advisor/index' });
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-guanghua/pages/search/index?scope=tiaohua' });
  },

  onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}`,
    });
  },
});
