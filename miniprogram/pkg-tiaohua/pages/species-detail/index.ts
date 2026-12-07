import { resolveMediaUrl } from '../../../config/media';
import { getSpeciesById } from '../../../services/species';
import type { FlowerSpecies } from '../../../types/species';

Page({
  data: {
    species: null as FlowerSpecies | null,
    imageUrl: '',
  },

  async onLoad(options: Record<string, string | undefined>) {
    const id = options.id || 'rose';
    const species = await getSpeciesById(id);
    if (!species) {
      return;
    }
    this.setData({
      species,
      imageUrl: resolveMediaUrl(species.imageKey),
    });
  },

  onGoGuanghuaNotes() {
    const keyword = this.data.species?.name || '';
    wx.navigateTo({
      url: `/pkg-guanghua/pages/search/index?keyword=${encodeURIComponent(keyword)}`,
    });
  },
});
