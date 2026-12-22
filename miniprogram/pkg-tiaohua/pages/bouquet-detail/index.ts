import { resolveMediaUrl } from '../../../config/media';
import { toCard, type BouquetCard } from '../../../components/bouquet-card/model';
import { getBouquetById, listSimilarBouquets } from '../../../services/bouquet';
import { getUserSession, isBouquetSaved, toggleSaveBouquet } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';
import { listSpecies } from '../../../services/species';
import { getNavMetrics } from '../../../utils/nav';
import { getBouquetPetNote, type PetNote } from '../../utils/pet-safety';

const ROLE_LABELS: Record<string, string> = {
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
};

function cleanMaterialText(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

Page({
  advisorGreeting: '',
  data: {
    bouquet: null as BouquetItem | null,
    coverUrl: '',
    /** 15 字及以上长标题降一档字号，避免 375 屏剩一个字掉行 */
    nameLong: false,
    pet: null as PetNote | null,
    scrolled: false,
    nav: getNavMetrics(),
    stems: [] as { id: string; name: string; caption: string; imageUrl: string }[],
    /** 仅当花束无植物单花可展示（如仿真工艺花束）时，优雅回退展示纯文字工艺材质说明 */
    craftMaterials: [] as { role: string; content: string }[],
    similarBouquets: [] as BouquetCard[],
    isSaved: false,
    saving: false,
    message: '正在加载花束…',
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      this.advisorGreeting = options.greeting || '';
      const bouquetId = options.id || 'marigold-sculpture';
      const [bouquet, similar, species] = await Promise.all([
        getBouquetById(bouquetId),
        listSimilarBouquets(bouquetId, 4).catch(() => []),
        listSpecies().catch(() => []),
      ]);
      if (!bouquet) {
        this.setData({ message: '未找到这款花束' });
        return;
      }
      const speciesById = new Map(species.map((item) => [item.id, item]));
      // 优先展示单材结构；其余从关联花材进入单花详情；仿真工艺款不关联植物单花。
      const entries = bouquet.materialType === 'artificial'
        ? []
        : bouquet.stems.length
          ? bouquet.stems
          : species.filter(s => bouquet.speciesIds.includes(s.id));
      const { main, secondary, foliage } = bouquet.recipeSummary;
      const craftMaterials = entries.length
        ? []
        : [
            { role: bouquet.materialType === 'artificial' ? '材质' : '主花', content: cleanMaterialText(main) },
            { role: '配花', content: cleanMaterialText(secondary) },
            { role: '叶材', content: cleanMaterialText(foliage) },
          ].filter((item) => Boolean(item.content));
      this.setData({
        bouquet,
        coverUrl: resolveMediaUrl(bouquet.coverImageKey),
        nameLong: bouquet.name.length >= 15,
        pet: getBouquetPetNote(bouquet, species),
        similarBouquets: similar.map((item) => toCard(item, 'similar-' + bouquet.id)),
        stems: entries.map(stem => ({
          id: stem.id,
          name: stem.name,
          imageUrl: resolveMediaUrl(stem.imageKey),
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
      wx.switchTab({ url: '/pages/tiaohua/index' });
    }
  },

  async refreshSaved() {
    const bouquet = this.data.bouquet;
    if (!bouquet) return;
    const version = ++this.saveVersion;
    try {
      const session = await getUserSession();
      const saved = session.isLoggedIn && await isBouquetSaved(bouquet.id);
      if (version === this.saveVersion) this.setData({ isSaved: saved });
    } catch {
      if (version === this.saveVersion) wx.showToast({ title: '收藏状态读取失败', icon: 'none' });
    }
  },

  saveVersion: 0,

  async onToggleSave() {
    const bouquet = this.data.bouquet;
    if (!bouquet || this.data.saving) return;
    this.saveVersion++;
    this.setData({ saving: true });
    try {
      const session = await getUserSession();
      if (!session.isLoggedIn) {
        this.setData({ isSaved: false });
        await wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
        wx.showToast({ title: '登录后即可收藏花束', icon: 'none' });
        return;
      }
      const { saved } = await toggleSaveBouquet(bouquet.id);
      this.setData({ isSaved: saved });
      wx.showToast({ title: saved ? '已收入「我的 · 收藏」' : '已取消收藏', icon: 'none' });
    } catch {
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
    const stem = bouquet?.stems.find(item => item.id === e.currentTarget.dataset.id);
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
        + (this.advisorGreeting ? '&greeting=' + this.advisorGreeting : ''),
    });
  },
});
