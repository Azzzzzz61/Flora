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
} from '../../services/scene-picker';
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
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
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
    await this.applyMatch(false);
  },

  async applyMatch(resetGreetingIndex: boolean, changes: Partial<{
    recipient: RecipientKey | ''; vibe: VibeKey | ''; form: BouquetFormFilter; petSafeOnly: boolean;
  }> = {}) {
    const seq = ++this.requestSeq;
    const { recipient, vibe, form, petSafeOnly } = { ...this.data, ...changes };
    const hasActiveFilters = Boolean(recipient || vibe || form !== 'all' || petSafeOnly);
    this.setData({ ...changes, hasActiveFilters, ready: false, loadFailed: false, recommendations: [], totalMatched: 0 });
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
        const primaryCoverUrl = resolveMediaUrl(b.thumbImageKey || b.coverImageKey);
        return {
          id: b.id,
          shortName: b.shortName,
          name: b.name,
          formLabel: rec.formLabel,
          coverUrl: primaryCoverUrl,
          primaryCoverUrl,
          fallbackCoverUrl: resolveMediaUrl(b.coverImageKey),
          matchReason: rec.matchReason,
          petTone: pet.tone,
          petPillLabel: pet.pillLabel,
        };
      });
      this.setData({
        ready: true,
        loadFailed: false,
        recommendations,
        totalMatched: result.totalMatched,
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
    const ds = e.currentTarget.dataset as { id?: string; index?: number };
    const idx = ds.id
      ? this.data.recommendations.findIndex((item) => item.id === ds.id)
      : Number(ds.index);
    const card = this.data.recommendations[idx];
    if (!card) return;
    if (!card.fallbackUsed && card.fallbackCoverUrl && card.fallbackCoverUrl !== card.coverUrl) {
      this.setData({
        [`recommendations[${idx}]`]: { ...card, coverUrl: card.fallbackCoverUrl, fallbackUsed: true, imageError: false },
      });
      return;
    }
    this.setData({
      [`recommendations[${idx}]`]: { ...card, imageError: true },
    });
  },

  onRetryRecImage(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    const idx = id ? this.data.recommendations.findIndex((item) => item.id === id) : -1;
    const card = this.data.recommendations[idx];
    if (!card) return;
    this.setData({
      [`recommendations[${idx}]`]: {
        ...card,
        coverUrl: card.primaryCoverUrl,
        fallbackUsed: false,
        imageError: false,
        retryTick: (card.retryTick || 0) + 1,
      },
    });
  },

  onSelectRecipient(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: RecipientKey }).key;
    if (!key) return;
    const next = this.data.recipient === key ? '' : key;
    return this.applyMatch(true, { recipient: next });
  },

  onSelectVibe(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: VibeKey }).key;
    if (!key) return;
    const next = this.data.vibe === key ? '' : key;
    return this.applyMatch(false, { vibe: next });
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: BouquetFormFilter }).key;
    if (!key || key === this.data.form) return;
    return this.applyMatch(false, { form: key });
  },

  onTogglePetSafe() {
    if (!this.data.petSafeOnly && isCatalogDegraded()) {
      wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
      return;
    }
    return this.applyMatch(false, { petSafeOnly: !this.data.petSafeOnly });
  },

  async onRelaxFilters() {
    // 每一步都检验请求归属，用户中途换选或退出即停止后续放宽。
    const steps = [
      this.data.form !== 'all' && { form: 'all' as const },
      this.data.vibe && { vibe: '' as const },
      this.data.recipient && { recipient: '' as const },
    ];
    for (const step of steps) {
      if (!step) continue;
      const pending = this.applyMatch('recipient' in step, step);
      const seq = this.requestSeq;
      await pending;
      if (seq !== this.requestSeq || this.disposed || this.data.loadFailed || this.data.recommendations.length) return;
    }
    if (this.data.petSafeOnly) {
      wx.showToast({ title: '已保留养宠友好筛选，当前暂无更多可放宽条件', icon: 'none' });
    }
  },

  onResetFilters() {
    return this.applyMatch(true, { recipient: '', vibe: '', form: 'all', petSafeOnly: false });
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
