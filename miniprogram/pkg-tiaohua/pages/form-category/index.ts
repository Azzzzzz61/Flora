import { resolveMediaUrl } from '../../../config/media';
import { getFormTabs, listBouquets } from '../../../services/bouquet';
import type { BouquetBadgeTone, BouquetFormFilter } from '../../../types/bouquet';
import type { OrbPalette } from '../../../types/species';

interface FormCardView {
  readonly id: string;
  readonly name: string;
  readonly coverUrl: string;
  readonly orb: OrbPalette;
  readonly badgeText: string;
  readonly badgeTone: BouquetBadgeTone;
}

Page({
  data: {
    formTabs: getFormTabs(),
    activeForm: 'bucket' as BouquetFormFilter,
    bouquets: [] as FormCardView[],
  },

  onLoad(options: Record<string, string | undefined>) {
    const initialForm = (options.form as BouquetFormFilter) || 'bucket';
    this.setData({ activeForm: initialForm }, () => {
      this.loadList();
    });
  },

  async loadList() {
    const list = await listBouquets({ form: this.data.activeForm });
    this.setData({
      bouquets: list.map((b) => ({
        id: b.id,
        name: b.name,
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
    this.setData({ activeForm: form }, () => {
      this.loadList();
    });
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
