import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { listBouquets } from '../../../services/bouquet';
import { getSpeciesFilterOptions, listSpecies } from '../../../services/species';
import type { FlowerSpecies, SpeciesFilterKey } from '../../../types/species';

interface SpeciesTileView {
  readonly id: string;
  readonly name: string;
  readonly vibe: string;
  readonly imageUrl: string;
  readonly count: number;
  readonly petSafe: boolean;
}

Page({
  data: {
    total: 0,
    ready: false,
    message: '正在加载花材…',
    filters: getSpeciesFilterOptions(),
    activeFilter: 'all' as SpeciesFilterKey,
    speciesList: [] as SpeciesTileView[],
  },

  counts: {} as Record<string, number>,

  async onLoad() {
    try {
      const [all, bouquets] = await Promise.all([listSpecies(), listBouquets()]);
      for (const bouquet of bouquets) {
        for (const id of new Set(bouquet.speciesIds)) {
          this.counts[id] = (this.counts[id] || 0) + 1;
        }
      }
      this.setData({ total: all.length, ready: true, speciesList: this.tiles(all), message: '' });
    } catch {
      this.setData({ message: '花材加载失败，请返回重试' });
    }
  },

  tiles(list: FlowerSpecies[]): SpeciesTileView[] {
    return list.map(sp => ({
      id: sp.id, name: sp.name, vibe: sp.vibe, petSafe: sp.petSafe,
      imageUrl: resolveMediaUrl(sp.imageKey), count: this.counts[sp.id] || 0,
    }));
  },

  selection: 0,

  async onSelectFilter(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: SpeciesFilterKey }).key;
    if (!key || !this.data.ready) return;
    const version = ++this.selection;
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    try {
      const list = await listSpecies(key, season);
      if (version === this.selection) this.setData({ activeFilter: key, speciesList: this.tiles(list) });
    } catch {
      if (version === this.selection) wx.showToast({ title: '筛选失败，请重试', icon: 'none' });
    }
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/species-detail/index?mode=species&id=${encodeURIComponent(id)}`,
    });
  },
});
