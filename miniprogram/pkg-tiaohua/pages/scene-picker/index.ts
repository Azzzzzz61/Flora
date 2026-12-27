import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { isCatalogDegraded } from '../../../services/catalog-client';
import {
  getGreetingPool,
  getRecipientOptions,
  getSceneFormOptions,
  getVibeOptions,
  matchScenePickerBouquetsAsync,
} from '../../../services/scene-picker';
import { getSpeciesSummaries } from '../../../services/species';
import type { BouquetFormFilter } from '../../../types/bouquet';
import type { RecipientKey, VibeKey } from '../../../types/scene-picker';
import { getBouquetPetNote, PET_UNVERIFIED, type PetTone } from '../../utils/pet-safety';

interface RecommendationCardView {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly formLabel: string;
  readonly coverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly matchReason: string;
  readonly petTone: PetTone;
  readonly petPillLabel: string;
}

Page({
  requestSeq: 0,
  disposed: false,
  copyTimer: undefined as ReturnType<typeof setTimeout> | undefined,

  data: {
    seasonClass: '',
    scrolled: false,
    ready: false,
    loadFailed: false,
    recipientOptions: getRecipientOptions(),
    vibeOptions: getVibeOptions(),
    formOptions: getSceneFormOptions(),
    recipient: '' as RecipientKey | '',
    vibe: '' as VibeKey | '',
    form: 'all' as BouquetFormFilter,
    petSafeOnly: false,
    hasActiveFilters: false,
    recommendations: [] as RecommendationCardView[],
    totalMatched: 0,
    greetingIndex: 0,
    currentGreeting: getGreetingPool('')[0] || '',
    copied: false,
  },

  onLoad() {
    this.syncSeason();
    this.loadCatalog();
  },

  onShow() {
    this.syncSeason();
  },

  onUnload() {
    this.disposed = true;
    this.requestSeq += 1;
    if (this.copyTimer !== undefined) {
      clearTimeout(this.copyTimer);
      this.copyTimer = undefined;
    }
  },

  syncSeason() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.setData({ seasonClass: getSeasonMeta(season).className });
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  async loadCatalog() {
    this.setData({ loadFailed: false });
    await this.applyMatch(false);
  },

  async applyMatch(resetGreetingIndex: boolean) {
    const seq = ++this.requestSeq;
    const { recipient, vibe, form, petSafeOnly } = this.data;
    try {
      const result = await matchScenePickerBouquetsAsync({ recipient, vibe, form, petSafeOnly }, 6);
      if (this.disposed || seq !== this.requestSeq) return;
      const allSpeciesIds = [...new Set(result.items.flatMap((rec) => rec.bouquet.speciesIds))];
      const speciesMap = await getSpeciesSummaries(allSpeciesIds).catch(() => new Map());
      if (this.disposed || seq !== this.requestSeq) return;
      const speciesList = [...speciesMap.values()];

      const nextGreetingIndex = resetGreetingIndex ? 0 : this.data.greetingIndex % Math.max(1, result.greetingPool.length);
      const currentGreeting = result.greetingPool[nextGreetingIndex] || '';
      const degraded = isCatalogDegraded();
      const recommendations: RecommendationCardView[] = result.items.map((rec) => {
        const b = rec.bouquet;
        const stems = 'stems' in b && Array.isArray(b.stems) ? b.stems : [];
        const rawPet = getBouquetPetNote(
          { petSafe: b.petSafe, speciesIds: b.speciesIds, stems, materialType: b.materialType },
          speciesList,
        );
        const pet = degraded && rawPet.tone === 'success' ? PET_UNVERIFIED : rawPet;
        return {
          id: b.id,
          shortName: b.shortName,
          name: b.name,
          formLabel: rec.formLabel,
          coverUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
          fallbackCoverUrl: resolveMediaUrl(b.coverImageKey),
          matchReason: rec.matchReason,
          petTone: pet.tone,
          petPillLabel: pet.pillLabel,
        };
      });
      const hasActiveFilters = Boolean(recipient || vibe || form !== 'all' || petSafeOnly);
      this.setData({
        ready: true,
        loadFailed: false,
        recommendations,
        totalMatched: result.totalMatched,
        hasActiveFilters,
        greetingIndex: nextGreetingIndex,
        currentGreeting,
        copied: resetGreetingIndex ? false : this.data.copied,
      });
    } catch {
      if (!this.disposed && seq === this.requestSeq) {
        this.setData({ loadFailed: true });
      }
    }
  },

  onRecImageError(e: WechatMiniprogram.BaseEvent) {
    const idx = Number((e.currentTarget.dataset as { index?: number }).index);
    const card = this.data.recommendations[idx];
    if (!card || card.fallbackUsed || !card.fallbackCoverUrl || card.fallbackCoverUrl === card.coverUrl) return;
    const next = [...this.data.recommendations];
    next[idx] = { ...card, coverUrl: card.fallbackCoverUrl, fallbackUsed: true };
    this.setData({ recommendations: next });
  },

  onSelectRecipient(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: RecipientKey }).key;
    if (!key) return;
    const next = this.data.recipient === key ? '' : key;
    this.setData({ recipient: next });
    return this.applyMatch(true);
  },

  onSelectVibe(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: VibeKey }).key;
    if (!key) return;
    const next = this.data.vibe === key ? '' : key;
    this.setData({ vibe: next });
    return this.applyMatch(false);
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: BouquetFormFilter }).key;
    if (!key || key === this.data.form) return;
    this.setData({ form: key });
    return this.applyMatch(false);
  },

  onTogglePetSafe() {
    if (!this.data.petSafeOnly && isCatalogDegraded()) {
      wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
      return;
    }
    this.setData({ petSafeOnly: !this.data.petSafeOnly });
    return this.applyMatch(false);
  },

  async onRelaxFilters() {
    if (this.data.petSafeOnly && (this.data.form !== 'all' || this.data.vibe !== '' || this.data.recipient !== '')) {
      this.setData({ form: 'all', vibe: '' });
      await this.applyMatch(false);
      if (this.data.recommendations.length === 0) {
        this.setData({ recipient: '' });
        await this.applyMatch(true);
      }
      return;
    }
    await this.onResetFilters();
  },

  onResetFilters() {
    this.setData({
      recipient: '',
      vibe: '',
      form: 'all',
      petSafeOnly: false,
    });
    return this.applyMatch(true);
  },

  onNextGreeting() {
    const pool = getGreetingPool(this.data.recipient);
    if (!pool.length) return;
    const nextIndex = (this.data.greetingIndex + 1) % pool.length;
    this.setData({
      greetingIndex: nextIndex,
      currentGreeting: pool[nextIndex],
      copied: false,
    });
  },

  onCopyGreeting() {
    const text = this.data.currentGreeting;
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => {
        if (this.disposed) return;
        if (this.copyTimer !== undefined) clearTimeout(this.copyTimer);
        this.setData({ copied: true });
        this.copyTimer = setTimeout(() => {
          this.copyTimer = undefined;
          if (!this.disposed) this.setData({ copied: false });
        }, 2400);
      },
      fail: () => wx.showToast({ title: '复制未完成，请再点一次', icon: 'none' }),
    });
  },

  onOpenDetail(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    const greeting = this.data.currentGreeting
      ? '&greeting=' + encodeURIComponent(this.data.currentGreeting)
      : '';
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}${greeting}`,
    });
  },

  onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    const greeting = this.data.currentGreeting
      ? '&greeting=' + encodeURIComponent(this.data.currentGreeting)
      : '';
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/recipe-card/index?bouquetId=${encodeURIComponent(id)}${greeting}`,
    });
  },
});
