import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById } from '../../../services/bouquet';
import { getUserSession, isBouquetSaved, toggleSaveBouquet } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';
import { listSpecies } from '../../../services/species';

Page({
  advisorGreeting: '',
  data: {
    bouquet: null as BouquetItem | null,
    gallery: [] as string[],
    current: 0,
    materials: [] as { role: string; content: string }[],
    stems: [] as { id: string; name: string; caption: string; imageUrl: string }[],
    isSaved: false,
    saving: false,
    message: '正在加载花束…',
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      this.advisorGreeting = options.greeting || '';
      const bouquet = await getBouquetById(options.id || 'lychee');
      if (!bouquet) {
        this.setData({ message: '未找到这款花束' });
        return;
      }
      const gallery = [resolveMediaUrl(bouquet.coverImageKey)];
      if (bouquet.explodedImageKey) gallery.push(resolveMediaUrl(bouquet.explodedImageKey));
      const { main, secondary, foliage, wrapping } = bouquet.recipeSummary;
      this.setData({
        bouquet,
        materials: [
          { role: '主花', content: main }, { role: '配花', content: secondary },
          { role: '叶材', content: foliage }, { role: '包装', content: wrapping },
        ],
        gallery,
      });
      this.refreshSaved();
      // 仅有专属单材资料的款式展示拆解细节，其余从关联花材进入百科。
      const entries = bouquet.stems.length
        ? bouquet.stems
        : (await listSpecies().catch(() => [])).filter(s => bouquet.speciesIds.includes(s.id));
      this.setData({
        stems: entries.map(stem => ({
          id: stem.id, name: stem.name, imageUrl: resolveMediaUrl(stem.imageKey),
          caption: 'roleLabel' in stem ? stem.roleLabel + ' · ' + stem.quantity : stem.vibe,
        })),
      });
    } catch {
      this.setData({ message: '花束加载失败，请返回重试' });
    }
  },

  onShow() {
    if (this.data.bouquet) this.refreshSaved();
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

  onSlide(e: WechatMiniprogram.SwiperChange) {
    this.setData({ current: e.detail.current });
  },

  onSelectSlide(e: WechatMiniprogram.BaseEvent) {
    this.setData({ current: Number(e.currentTarget.dataset.index) });
  },

  onPreview(e: WechatMiniprogram.BaseEvent) {
    wx.previewImage({ urls: this.data.gallery, current: e.currentTarget.dataset.url });
  },

  onOpenStemSpecies(e: WechatMiniprogram.BaseEvent) {
    const bouquet = this.data.bouquet;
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

  onOpenRecipeCard() {
    if (!this.data.bouquet) return;
    wx.navigateTo({
      url: '/pkg-tiaohua/pages/recipe-card/index?bouquetId=' + encodeURIComponent(this.data.bouquet.id)
        + (this.advisorGreeting ? '&greeting=' + this.advisorGreeting : ''),
    });
  },
});
