import { goToTab } from '../../../utils/tab-shell';
import { resolveMediaUrl } from '../../../config/media';
import { toCard, type BouquetCard } from '../../../components/bouquet-card/model';
import { getBouquetById, listSimilarBouquets } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { getSpeciesSummaries } from '../../../services/species';
import { isBouquetSaved, setBouquetSaved } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';
import { getNavMetrics } from '../../../utils/nav';
import { getBouquetPetNote, PET_UNVERIFIED, type PetNote } from '../../utils/pet-safety';

const ROLE_LABELS: Record<string, string> = {
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
};

function cleanMaterialText(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

Page({
  customGreeting: '',
  saveVersion: 0,
  data: {
    bouquet: null as BouquetItem | null,
    coverUrl: '',
    nameLong: false,
    pet: null as PetNote | null,
    scrolled: false,
    nav: getNavMetrics(),
    stems: [] as { id: string; name: string; caption: string; imageUrl: string; fallbackImageUrl: string; fallbackUsed?: boolean }[],
    craftMaterials: [] as { role: string; content: string }[],
    similarBouquets: [] as BouquetCard[],
    isSaved: false,
    saving: false,
    message: '正在加载花束…',
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      if (options.greeting) {
        try { this.customGreeting = decodeURIComponent(options.greeting).slice(0, 120); }
        catch { this.customGreeting = options.greeting.slice(0, 120); }
      } else {
        this.customGreeting = '';
      }
      const bouquetId = options.id || 'marigold-sculpture';
      const [bouquet, similar] = await Promise.all([
        getBouquetById(bouquetId),
        listSimilarBouquets(bouquetId, 4).catch(() => []),
      ]);
      if (!bouquet) {
        this.setData({ message: '未找到这款花束' });
        return;
      }
      const refSpeciesIds = [
        ...bouquet.speciesIds,
        ...bouquet.stems.map((s) => s.speciesId || '').filter(Boolean),
      ];
      const speciesById = await getSpeciesSummaries(refSpeciesIds).catch(() => new Map());
      const speciesList = [...speciesById.values()];
      const entries = bouquet.materialType === 'artificial'
        ? []
        : bouquet.stems.length
          ? bouquet.stems
          : speciesList.filter((s) => bouquet.speciesIds.includes(s.id));
      const { main, secondary, foliage } = bouquet.recipeSummary;
      const craftMaterials = entries.length
        ? []
        : [
            { role: bouquet.materialType === 'artificial' ? '材质' : '主花', content: cleanMaterialText(main) },
            { role: '配花', content: cleanMaterialText(secondary) },
            { role: '叶材', content: cleanMaterialText(foliage) },
          ].filter((item) => Boolean(item.content));

      const rawPet = getBouquetPetNote(bouquet, speciesList);
      const pet = isCatalogDegraded() && rawPet.tone === 'success' ? PET_UNVERIFIED : rawPet;

      this.setData({
        bouquet,
        // 详情大图与预览强制高清 coverImageKey JPG
        coverUrl: resolveMediaUrl(bouquet.coverImageKey),
        nameLong: bouquet.name.length >= 15,
        pet,
        similarBouquets: similar.map((item) => toCard(item, 'similar-' + bouquet.id)),
        stems: entries.map((stem) => ({
          id: stem.id,
          name: stem.name,
          imageUrl: resolveMediaUrl(stem.thumbImageKey || stem.imageKey),
          fallbackImageUrl: resolveMediaUrl(stem.imageKey),
          caption: 'roleLabel' in stem
            ? (stem.roleLabel.trim() || ROLE_LABELS[stem.role] || speciesById.get(stem.speciesId || '')?.vibe || '')
            : stem.vibe,
        })),
        craftMaterials,
      });
      this.refreshSaved();
    } catch {
      this.setData({ message: '花束加载失败，请返回重试' });
    }
  },

  onShow() {
    if (this.data.bouquet) this.refreshSaved();
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 200;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  onBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      goToTab(1);
    }
  },

  async refreshSaved() {
    const bouquet = this.data.bouquet;
    if (!bouquet) return;
    const version = ++this.saveVersion;
    try {
      const saved = await isBouquetSaved(bouquet.id);
      if (version === this.saveVersion) this.setData({ isSaved: saved });
    } catch {
      if (version === this.saveVersion) wx.showToast({ title: '收藏状态读取失败', icon: 'none' });
    }
  },

  async onToggleSave() {
    const bouquet = this.data.bouquet;
    if (!bouquet || this.data.saving) return;
    const previous = this.data.isSaved;
    const targetSaved = !previous;
    this.saveVersion += 1;
    this.setData({ saving: true, isSaved: targetSaved });
    try {
      const { saved } = await setBouquetSaved(bouquet.id, targetSaved);
      this.setData({ isSaved: saved });
      wx.showToast({ title: saved ? '已收入「我的 · 收藏」' : '已取消收藏', icon: 'none' });
    } catch {
      // 失败回滚 UI 状态
      this.setData({ isSaved: previous });
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  onPreview() {
    const url = this.data.coverUrl;
    if (!url) return;
    wx.previewImage({ urls: [url], current: url });
  },

  onOpenStemSpecies(e: WechatMiniprogram.BaseEvent) {
    const bouquet = this.data.bouquet;
    if (bouquet?.materialType === 'artificial') return;
    if (bouquet && !bouquet.stems.length) {
      const id = e.currentTarget.dataset.id;
      if (bouquet.speciesIds.includes(id)) {
        wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(id) });
      }
      return;
    }
    const stem = bouquet?.stems.find((item) => item.id === e.currentTarget.dataset.id);
    if (!bouquet || !stem) return;
    const species = stem.speciesId ? '&speciesId=' + encodeURIComponent(stem.speciesId) : '';
    wx.navigateTo({
      url: '/pkg-tiaohua/pages/species-detail/index?mode=stem&bouquetId=' + encodeURIComponent(bouquet.id)
        + '&stemId=' + encodeURIComponent(stem.id) + species,
    });
  },

  onTapPetPill() {
    const pet = this.data.pet;
    if (!pet) return;
    if (pet.speciesId) {
      this.onOpenPetSpecies();
      return;
    }
    wx.showToast({
      title: pet.compactText || pet.text,
      icon: 'none',
      duration: 2200,
    });
  },

  onOpenPetSpecies() {
    const id = this.data.pet?.speciesId;
    if (!id) return;
    wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(id) });
  },

  onOpenSimilarBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    const id = e.detail?.id;
    if (!id || id === this.data.bouquet?.id) return;
    const url = `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}`;
    if (getCurrentPages().length >= 8) {
      wx.redirectTo({ url });
    } else {
      wx.navigateTo({ url });
    }
  },

  onOpenRecipeCard() {
    if (!this.data.bouquet) return;
    wx.navigateTo({
      url: '/pkg-tiaohua/pages/recipe-card/index?bouquetId=' + encodeURIComponent(this.data.bouquet.id)
        + (this.customGreeting ? '&greeting=' + encodeURIComponent(this.customGreeting) : ''),
    });
  },
});
