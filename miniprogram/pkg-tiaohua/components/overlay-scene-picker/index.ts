import type { FloraAppOption } from '../../../app';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { isCatalogDegraded } from '../../../services/catalog-client';
import {
  getRecipientOptions,
  getSceneFormOptions,
  getVibeOptions,
  matchScenePickerBouquetsAsync,
} from '../../services/scene-picker';
import { getSpeciesSummaries } from '../../../services/species';
import type { BouquetFormFilter } from '../../../types/bouquet';
import type { RecipientKey, VibeKey } from '../../../types/scene-picker';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';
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

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    overlayMode: {
      type: Boolean,
      value: false,
    },
    overlayKey: {
      type: String,
      value: '',
    },
    seasonClass: {
      type: String,
      value: '',
    },
    initialScrollTop: {
      type: Number,
      value: 0,
    },
    refreshTick: {
      type: Number,
      value: 0,
    },
  },

  data: {
    _requestSeq: 0,
    _disposed: false,
    activeSeasonClass: '',
    scrolled: false,
    scrollTarget: 0,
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
  },

  lifetimes: {
    attached() {
      this.syncSeason();
      const restoreTop = Math.max(0, Number(this.properties.initialScrollTop) || 0);
      if (restoreTop > 0) {
        this.setData({ scrollTarget: restoreTop, scrolled: restoreTop > 8 });
      }
      if (this.properties.overlayMode && this.properties.overlayKey) {
        this.triggerEvent('ready', { key: this.properties.overlayKey });
      }
      this.loadCatalog();
    },

    detached() {
      this.data._disposed = true;
      this.data._requestSeq += 1;
    },
  },

  pageLifetimes: {
    show() {
      this.syncSeason();
    },
  },

  observers: {
    seasonClass(nextSeasonClass: string) {
      if (nextSeasonClass && nextSeasonClass !== this.data.activeSeasonClass) {
        this.setData({ activeSeasonClass: nextSeasonClass });
      }
    },
    refreshTick() {
      this.syncSeason();
    },
  },

  methods: {
    syncSeason() {
      if (this.properties.seasonClass) {
        if (this.data.activeSeasonClass !== this.properties.seasonClass) {
          this.setData({ activeSeasonClass: this.properties.seasonClass });
        }
        return;
      }
      const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
      const cls = getSeasonMeta(season).className;
      if (cls !== this.data.activeSeasonClass) {
        this.setData({ activeSeasonClass: cls });
      }
    },

    onBack() {
      this.triggerEvent('close', { key: this.data.overlayKey });
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      const top = Math.max(0, Number(e?.detail?.scrollTop) || 0);
      const scrolled = top > 8;
      if (scrolled !== this.data.scrolled) this.setData({ scrolled });
      if (this.data.overlayMode && this.data.overlayKey) {
        updateOverlayScrollTop(this.data.overlayKey, top);
        this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: top });
      }
    },

    async loadCatalog() {
      await this.applyMatch();
    },

    async applyMatch(changes: Partial<{
      recipient: RecipientKey | ''; vibe: VibeKey | ''; form: BouquetFormFilter; petSafeOnly: boolean;
    }> = {}) {
      const seq = ++this.data._requestSeq;
      const { recipient, vibe, form, petSafeOnly } = { ...this.data, ...changes };
      const hasActiveFilters = Boolean(recipient || vibe || form !== 'all' || petSafeOnly);
      this.setData({ ...changes, hasActiveFilters, ready: false, loadFailed: false, recommendations: [], totalMatched: 0 });
      try {
        const result = await matchScenePickerBouquetsAsync({ recipient, vibe, form, petSafeOnly }, 6);
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const allSpeciesIds = [...new Set(result.items.flatMap((rec) => rec.bouquet.speciesIds))];
        const speciesMap = await getSpeciesSummaries(allSpeciesIds).catch(() => new Map());
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const speciesList = [...speciesMap.values()];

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
        });
      } catch {
        if (!this.data._disposed && seq === this.data._requestSeq) {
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
      return this.applyMatch({ recipient: next });
    },

    onSelectVibe(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: VibeKey }).key;
      if (!key) return;
      const next = this.data.vibe === key ? '' : key;
      return this.applyMatch({ vibe: next });
    },

    onSelectForm(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: BouquetFormFilter }).key;
      if (!key || key === this.data.form) return;
      return this.applyMatch({ form: key });
    },

    onTogglePetSafe() {
      if (!this.data.petSafeOnly && isCatalogDegraded()) {
        wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
        return;
      }
      return this.applyMatch({ petSafeOnly: !this.data.petSafeOnly });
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
        const pending = this.applyMatch(step);
        const seq = this.data._requestSeq;
        await pending;
        if (seq !== this.data._requestSeq || this.data._disposed || this.data.loadFailed || this.data.recommendations.length) return;
      }
      if (this.data.petSafeOnly) {
        wx.showToast({ title: '已保留养宠友好筛选，当前暂无更多可放宽条件', icon: 'none' });
      }
    },

    onResetFilters() {
      return this.applyMatch({ recipient: '', vibe: '', form: 'all', petSafeOnly: false });
    },

    onOpenDetail(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const rec = this.data.recommendations.find((item) => item.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        rec
          ? {
              coverUrl: rec.coverUrl,
              name: rec.name,
              shortName: rec.shortName,
              badgeText: rec.formLabel,
              badgeTone: 'neutral',
            }
          : undefined,
      );
    },

    onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const rec = this.data.recommendations.find((item) => item.id === id);
      openFloraRoute(
        'recipe-card',
        { bouquetId: id },
        rec ? { coverUrl: rec.coverUrl, name: rec.name, shortName: rec.shortName } : undefined,
      );
    },
  },
});
