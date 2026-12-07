import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSpeciesFilterOptions, listSpecies } from '../../../services/species';
import type { SpeciesFilterKey } from '../../../types/species';

interface SpeciesTileView {
  readonly id: string;
  readonly name: string;
  readonly vibe: string;
  readonly imageUrl: string;
  readonly petSafe: boolean;
}

Page({
  data: {
    filters: getSpeciesFilterOptions(),
    activeFilter: 'all' as SpeciesFilterKey,
    speciesList: [] as SpeciesTileView[],
  },

  onLoad() {
    this.loadSpecies();
  },

  async loadSpecies() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const list = await listSpecies(this.data.activeFilter, season);
    this.setData({
      speciesList: list.map((sp) => ({
        id: sp.id,
        name: sp.name,
        vibe: sp.vibe,
        imageUrl: resolveMediaUrl(sp.imageKey),
        petSafe: sp.petSafe,
      })),
    });
  },

  onSelectFilter(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: SpeciesFilterKey }).key;
    if (!key || key === this.data.activeFilter) {
      return;
    }
    this.setData({ activeFilter: key }, () => {
      this.loadSpecies();
    });
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/species-detail/index?id=${encodeURIComponent(id)}`,
    });
  },
});
