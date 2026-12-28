import type { FloraAppOption } from '../../../app';
import {
  COLOR_FAMILY_OPTIONS,
  INSPIRATION_RECIPIENT_OPTIONS,
  SCENE_FORM_OPTIONS,
} from '../../../config/catalog-constants';
import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { getSpeciesSummaries } from '../../../services/species';
import type { BouquetFormFilter } from '../../../types/bouquet';
import type { ColorFamilyKey, RecipientKey, ScenePickerQuery } from '../../../types/scene-picker';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';
import {
  computeRelaxedSceneQuery,
  matchScenePickerBouquetsAsync,
} from '../../services/scene-picker';
import { getBouquetPetNote, PET_UNVERIFIED, type PetTone } from '../../utils/pet-safety';

const PAGE_SIZE = 12;

interface RecipientChipOption {
  readonly key: RecipientKey | '';
  readonly label: string;
}

interface ColorChipOption {
  readonly key: ColorFamilyKey | '';
  readonly label: string;
  readonly color: string;
}

interface RecommendationCardView {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly formLabel: string;
  readonly badgeText: string;
  readonly badgeTone: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
  readonly matchReason: string;
  readonly petTone: PetTone;
  readonly petPillLabel: string;
  readonly showPetBadge: boolean;
}

type FilterChanges = Partial<{
  recipient: RecipientKey | '';
  colorFamily: ColorFamilyKey | '';
  form: BouquetFormFilter;
  petSafeOnly: boolean;
  mildScentOnly: boolean;
  longLastingOnly: boolean;
  shuffleSeed: number;
}>;

const RECIPIENT_FILTER_OPTIONS: readonly RecipientChipOption[] = [
  { key: '', label: '全部' },
  ...INSPIRATION_RECIPIENT_OPTIONS,
];

const COLOR_FILTER_OPTIONS: readonly ColorChipOption[] = [
  { key: '', label: '全部', color: '' },
  ...COLOR_FAMILY_OPTIONS,
];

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
    _loadingMore: false,
    _offset: 0,
    _scrollTop: 0,
    activeSeasonClass: '',
    scrolled: false,
    scrollTarget: 0,
    scrollAnimated: false,
    ready: false,
    loadFailed: false,
    loadingMore: false,
    loadMoreFailed: false,
    hasMore: false,
    catalogDegraded: false,
    listAnimTick: 0,
    recipientOptions: RECIPIENT_FILTER_OPTIONS,
    colorOptions: COLOR_FILTER_OPTIONS,
    formOptions: SCENE_FORM_OPTIONS,
    recipient: '' as RecipientKey | '',
    colorFamily: '' as ColorFamilyKey | '',
    form: 'all' as BouquetFormFilter,
    petSafeOnly: false,
    mildScentOnly: false,
    longLastingOnly: false,
    shuffleSeed: 0,
    hasActiveFilters: false,
    canRelaxFilters: false,
    recommendations: [] as RecommendationCardView[],
    totalMatched: 0,
  },

  lifetimes: {
    attached() {
      this.syncSeason();
      const restoreTop = Math.max(0, Number(this.properties.initialScrollTop) || 0);
      this.data._scrollTop = restoreTop;
      const initPatch: Record<string, unknown> = {
        catalogDegraded: isCatalogDegraded(),
      };
      if (restoreTop > 0) {
        initPatch.scrollTarget = restoreTop;
        initPatch.scrollAnimated = false;
        initPatch.scrolled = restoreTop > 8;
      }
      this.setData(initPatch);
      if (this.properties.overlayMode && this.properties.overlayKey) {
        this.triggerEvent('ready', { key: this.properties.overlayKey });
      }
      this.loadCatalog();
    },

    detached() {
      this.data._disposed = true;
      this.data._requestSeq += 1;
      this.data._loadingMore = false;
    },
  },

  pageLifetimes: {
    show() {
      this.syncSeason();
      const degraded = isCatalogDegraded();
      if (degraded !== this.data.catalogDegraded) {
        this.setData({ catalogDegraded: degraded });
      }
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
      this.data._scrollTop = top;
      const scrolled = top > 8;
      if (scrolled !== this.data.scrolled) this.setData({ scrolled });
      if (this.data.overlayMode && this.data.overlayKey) {
        updateOverlayScrollTop(this.data.overlayKey, top);
        this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: top });
      }
    },

    buildQuery(
      state: {
        recipient: RecipientKey | '';
        colorFamily: ColorFamilyKey | '';
        form: BouquetFormFilter;
        petSafeOnly: boolean;
        mildScentOnly: boolean;
        longLastingOnly: boolean;
        shuffleSeed: number;
      },
      offset: number,
    ): ScenePickerQuery {
      return {
        recipient: state.recipient,
        colorFamily: state.colorFamily,
        form: state.form,
        petSafeOnly: state.petSafeOnly,
        mildScentOnly: state.mildScentOnly,
        longLastingOnly: state.longLastingOnly,
        shuffleSeed: state.shuffleSeed,
        offset,
        limit: PAGE_SIZE,
      };
    },

    async mapRecommendations(
      items: readonly Awaited<ReturnType<typeof matchScenePickerBouquetsAsync>>['items'][number][],
      seq: number,
    ): Promise<RecommendationCardView[] | null> {
      const allSpeciesIds = [...new Set(items.flatMap((rec) => rec.bouquet.speciesIds))];
      const speciesMap = allSpeciesIds.length
        ? await getSpeciesSummaries(allSpeciesIds).catch(() => new Map())
        : new Map();
      if (this.data._disposed || seq !== this.data._requestSeq) return null;
      const speciesList = [...speciesMap.values()];
      const degraded = isCatalogDegraded();

      return items.map((rec) => {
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
          badgeText: b.badgeText || rec.formLabel,
          badgeTone: b.badgeTone || 'neutral',
          coverUrl: primaryCoverUrl,
          primaryCoverUrl,
          fallbackCoverUrl: resolveMediaUrl(b.coverImageKey),
          matchReason: rec.matchReason,
          petTone: pet.tone,
          petPillLabel: pet.pillLabel,
          showPetBadge: !degraded && pet.tone === 'success',
        };
      });
    },

    scrollToResultsTop() {
      if (this.data._scrollTop > 0) {
        this.data._scrollTop = 0;
        const nextTarget = this.data.scrollTarget === 0 ? 0.1 : 0;
        this.setData({ scrollAnimated: true, scrollTarget: nextTarget, scrolled: false });
        if (this.data.overlayMode && this.data.overlayKey) {
          updateOverlayScrollTop(this.data.overlayKey, 0);
          this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: 0 });
        }
      }
    },

    async loadCatalog() {
      await this.applyMatch();
    },

    async applyMatch(changes: FilterChanges = {}) {
      const seq = ++this.data._requestSeq;
      this.data._loadingMore = false;
      this.data._offset = 0;

      const hasShuffleChange = Object.prototype.hasOwnProperty.call(changes, 'shuffleSeed');
      const merged = {
        recipient: changes.recipient !== undefined ? changes.recipient : this.data.recipient,
        colorFamily: changes.colorFamily !== undefined ? changes.colorFamily : this.data.colorFamily,
        form: changes.form !== undefined ? changes.form : this.data.form,
        petSafeOnly: changes.petSafeOnly !== undefined ? changes.petSafeOnly : this.data.petSafeOnly,
        mildScentOnly: changes.mildScentOnly !== undefined ? changes.mildScentOnly : this.data.mildScentOnly,
        longLastingOnly: changes.longLastingOnly !== undefined ? changes.longLastingOnly : this.data.longLastingOnly,
        shuffleSeed: hasShuffleChange ? (changes.shuffleSeed || 0) : (Object.keys(changes).length > 0 ? 0 : this.data.shuffleSeed),
      };

      const hasActiveFilters = Boolean(
        merged.recipient
        || merged.colorFamily
        || merged.form !== 'all'
        || merged.petSafeOnly
        || merged.mildScentOnly
        || merged.longLastingOnly,
      );
      const canRelaxFilters = Boolean(
        merged.form !== 'all'
        || merged.longLastingOnly
        || merged.mildScentOnly
        || merged.colorFamily
        || merged.recipient,
      );

      this.scrollToResultsTop();
      this.setData({
        ...merged,
        hasActiveFilters,
        canRelaxFilters,
        catalogDegraded: isCatalogDegraded(),
        ready: false,
        loadFailed: false,
        loadingMore: false,
        loadMoreFailed: false,
        hasMore: false,
        recommendations: [],
        totalMatched: 0,
      });

      try {
        const query = this.buildQuery(merged, 0);
        const result = await matchScenePickerBouquetsAsync(query, PAGE_SIZE);
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const recommendations = await this.mapRecommendations(result.items, seq);
        if (!recommendations) return;

        this.data._offset = result.offset + result.items.length;
        this.setData({
          ready: true,
          loadFailed: false,
          catalogDegraded: isCatalogDegraded(),
          recommendations,
          totalMatched: result.totalMatched,
          hasMore: result.hasMore,
          listAnimTick: this.data.listAnimTick + 1,
        });
      } catch {
        if (!this.data._disposed && seq === this.data._requestSeq) {
          this.setData({ loadFailed: true, catalogDegraded: isCatalogDegraded() });
        }
      }
    },

    async onLoadMore() {
      if (!this.data.ready || this.data.loadFailed || !this.data.hasMore || this.data._loadingMore) return;
      const seq = this.data._requestSeq;
      const offset = this.data._offset || this.data.recommendations.length;
      this.data._loadingMore = true;
      this.setData({ loadingMore: true, loadMoreFailed: false });
      try {
        const query = this.buildQuery(this.data, offset);
        const result = await matchScenePickerBouquetsAsync(query, PAGE_SIZE);
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const batch = await this.mapRecommendations(result.items, seq);
        if (!batch) return;

        const seen = new Set(this.data.recommendations.map((item) => item.id));
        const appended = batch.filter((item) => !seen.has(item.id));
        const recommendations = [...this.data.recommendations, ...appended];
        this.data._offset = result.offset + result.items.length;
        this.data._loadingMore = false;
        this.setData({
          recommendations,
          totalMatched: result.totalMatched,
          hasMore: result.hasMore,
          loadingMore: false,
          loadMoreFailed: false,
        });
      } catch {
        if (!this.data._disposed && seq === this.data._requestSeq) {
          this.data._loadingMore = false;
          this.setData({ loadingMore: false, loadMoreFailed: true });
        }
      }
    },

    onRetryLoadMore() {
      return this.onLoadMore();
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
      const raw = (e.currentTarget.dataset as { key?: RecipientKey | '' }).key;
      if (raw === undefined) return;
      const key = raw === 'mom' ? 'elder' : raw;
      const next: RecipientKey | '' = key === '' ? '' : (this.data.recipient === key ? '' : key);
      if (next === this.data.recipient) return;
      return this.applyMatch({ recipient: next });
    },

    onSelectColor(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: ColorFamilyKey | '' }).key;
      if (key === undefined) return;
      const next: ColorFamilyKey | '' = key === '' ? '' : (this.data.colorFamily === key ? '' : key);
      if (next === this.data.colorFamily) return;
      return this.applyMatch({ colorFamily: next });
    },

    onSelectForm(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: BouquetFormFilter }).key;
      if (!key) return;
      const next: BouquetFormFilter = key === 'all' ? 'all' : (this.data.form === key ? 'all' : key);
      if (next === this.data.form) return;
      return this.applyMatch({ form: next });
    },

    onTogglePetSafe() {
      const degraded = isCatalogDegraded();
      if (!this.data.petSafeOnly && degraded) {
        this.setData({ catalogDegraded: true });
        wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
        return;
      }
      return this.applyMatch({ petSafeOnly: !this.data.petSafeOnly });
    },

    onToggleMildScent() {
      return this.applyMatch({ mildScentOnly: !this.data.mildScentOnly });
    },

    onToggleLongLasting() {
      return this.applyMatch({ longLastingOnly: !this.data.longLastingOnly });
    },

    onShuffle() {
      if (!this.data.ready || this.data.totalMatched <= 6) return;
      if (typeof wx !== 'undefined' && typeof wx.vibrateShort === 'function') {
        wx.vibrateShort({ type: 'light' });
      }
      return this.applyMatch({ shuffleSeed: this.data.shuffleSeed + 1 });
    },

    async onRelaxFilters() {
      // 逐级放宽必须经单一权威函数 computeRelaxedSceneQuery，严锁 petSafeOnly 永不关闭
      for (let guard = 0; guard < 8; guard += 1) {
        const current = this.buildQuery(this.data, 0);
        const relaxed = computeRelaxedSceneQuery(current, 0);
        if (relaxed === current) break;
        const pending = this.applyMatch({
          recipient: relaxed.recipient,
          colorFamily: relaxed.colorFamily || '',
          form: relaxed.form,
          mildScentOnly: Boolean(relaxed.mildScentOnly),
          longLastingOnly: Boolean(relaxed.longLastingOnly),
          shuffleSeed: 0,
        });
        const seq = this.data._requestSeq;
        await pending;
        if (
          seq !== this.data._requestSeq
          || this.data._disposed
          || this.data.loadFailed
          || this.data.recommendations.length > 0
        ) {
          return;
        }
      }
      if (this.data.petSafeOnly) {
        wx.showToast({ title: '已保留养宠友好筛选，当前暂无更多可放宽条件', icon: 'none' });
      }
    },

    onResetFilters() {
      return this.applyMatch({
        recipient: '',
        colorFamily: '',
        form: 'all',
        petSafeOnly: false,
        mildScentOnly: false,
        longLastingOnly: false,
        shuffleSeed: 0,
      });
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
              badgeText: rec.badgeText,
              badgeTone: rec.badgeTone,
            }
          : undefined,
      );
    },
  },
});
