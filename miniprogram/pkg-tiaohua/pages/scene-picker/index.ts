import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { listBouquets } from '../../../services/bouquet';
import {
  getGreetingPool,
  getRecipientOptions,
  getSceneFormOptions,
  getVibeOptions,
  matchScenePickerBouquets,
} from '../../../services/scene-picker';
import { listSpecies } from '../../../services/species';
import type { BouquetFormFilter, BouquetItem } from '../../../types/bouquet';
import type { RecipientKey, VibeKey } from '../../../types/scene-picker';
import type { FlowerSpecies } from '../../../types/species';
import { getBouquetPetNote, type PetTone } from '../../utils/pet-safety';

interface RecommendationCardView {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly formLabel: string;
  readonly coverUrl: string;
  readonly matchReason: string;
  readonly petTone: PetTone;
  readonly petPillLabel: string;
}

Page({
  catalog: [] as BouquetItem[],
  speciesList: [] as FlowerSpecies[],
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
    try {
      const [bouquets, species] = await Promise.all([listBouquets(), listSpecies()]);
      if (this.disposed) return;
      this.catalog = bouquets;
      this.speciesList = species;
      this.setData({ ready: true });
      this.applyMatch(false);
    } catch {
      if (!this.disposed) this.setData({ loadFailed: true });
    }
  },

  applyMatch(resetGreetingIndex: boolean) {
    const { recipient, vibe, form, petSafeOnly } = this.data;
    const result = matchScenePickerBouquets(
      { recipient, vibe, form, petSafeOnly },
      this.catalog,
      this.speciesList,
      6,
    );
    const nextGreetingIndex = resetGreetingIndex ? 0 : this.data.greetingIndex % result.greetingPool.length;
    const currentGreeting = result.greetingPool[nextGreetingIndex] || '';
    const recommendations: RecommendationCardView[] = result.items.map((rec) => {
      const pet = getBouquetPetNote(rec.bouquet, this.speciesList);
      return {
        id: rec.bouquet.id,
        shortName: rec.bouquet.shortName,
        name: rec.bouquet.name,
        formLabel: rec.formLabel,
        coverUrl: resolveMediaUrl(rec.bouquet.coverImageKey),
        matchReason: rec.matchReason,
        petTone: pet.tone,
        petPillLabel: pet.pillLabel,
      };
    });
    const hasActiveFilters = Boolean(recipient || vibe || form !== 'all' || petSafeOnly);
    this.setData({
      recommendations,
      totalMatched: result.totalMatched,
      hasActiveFilters,
      greetingIndex: nextGreetingIndex,
      currentGreeting,
      copied: resetGreetingIndex ? false : this.data.copied,
    });
  },

  onSelectRecipient(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: RecipientKey }).key;
    if (!key) return;
    const next = this.data.recipient === key ? '' : key;
    this.setData({ recipient: next });
    this.applyMatch(true);
  },

  onSelectVibe(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: VibeKey }).key;
    if (!key) return;
    const next = this.data.vibe === key ? '' : key;
    this.setData({ vibe: next });
    this.applyMatch(false);
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: BouquetFormFilter }).key;
    if (!key || key === this.data.form) return;
    this.setData({ form: key });
    this.applyMatch(false);
  },

  onTogglePetSafe() {
    this.setData({ petSafeOnly: !this.data.petSafeOnly });
    this.applyMatch(false);
  },

  onRelaxFilters() {
    // 放宽条件时严格保留用户的养宠安全开关，不静默放开有毒花材
    if (this.data.petSafeOnly && (this.data.form !== 'all' || this.data.vibe !== '' || this.data.recipient !== '')) {
      this.setData({ form: 'all', vibe: '' });
      this.applyMatch(false);
      if (this.data.recommendations.length === 0) {
        this.setData({ recipient: '' });
        this.applyMatch(true);
      }
      return;
    }
    this.onResetFilters();
  },

  onResetFilters() {
    this.setData({
      recipient: '',
      vibe: '',
      form: 'all',
      petSafeOnly: false,
    });
    this.applyMatch(true);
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
