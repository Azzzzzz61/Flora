import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById } from '../../../services/bouquet';
import { isBouquetSaved, toggleSaveBouquet } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';

interface StemCardView {
  readonly id: string;
  readonly speciesId: string;
  readonly stepIndex: string;
  readonly roleLabel: string;
  readonly name: string;
  readonly quantity: string;
  readonly vaseLife: string;
  readonly altText: string;
  readonly imageUrl: string;
}

Page({
  data: {
    bouquet: null as BouquetItem | null,
    coverUrl: '',
    explodedUrl: '',
    stems: [] as StemCardView[],
    isSaved: false,
  },

  async onLoad(options: Record<string, string | undefined>) {
    const id = options.id || 'lychee';
    const [bouquet, saved] = await Promise.all([getBouquetById(id), isBouquetSaved(id)]);
    if (!bouquet) {
      return;
    }
    this.setData({
      bouquet,
      coverUrl: resolveMediaUrl(bouquet.coverImageKey),
      explodedUrl: bouquet.explodedImageKey ? resolveMediaUrl(bouquet.explodedImageKey) : '',
      stems: bouquet.stems.map((s) => ({
        id: s.id,
        speciesId: s.speciesId || '',
        stepIndex: s.stepIndex,
        roleLabel: s.roleLabel,
        name: s.name,
        quantity: s.quantity,
        vaseLife: s.vaseLife,
        altText: s.altText,
        imageUrl: resolveMediaUrl(s.imageKey),
      })),
      isSaved: saved,
    });
  },

  async onToggleSave() {
    if (!this.data.bouquet) {
      return;
    }
    const res = await toggleSaveBouquet(this.data.bouquet.id);
    this.setData({ isSaved: res.saved });
    wx.showToast({
      title: res.saved ? '已收入「我的 · 收藏」' : '已取消收藏',
      icon: 'none',
    });
  },

  onOpenStemSpecies(e: WechatMiniprogram.BaseEvent) {
    const speciesId = (e.currentTarget.dataset as { speciesId?: string }).speciesId;
    if (!speciesId) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/species-detail/index?id=${encodeURIComponent(speciesId)}`,
    });
  },

  onOpenRecipeCard() {
    if (!this.data.bouquet) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/recipe-card/index?bouquetId=${encodeURIComponent(this.data.bouquet.id)}`,
    });
  },
});
