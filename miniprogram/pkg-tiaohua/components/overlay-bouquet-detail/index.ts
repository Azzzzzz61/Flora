import { goToTab } from '../../../utils/tab-shell';
import { resolveMediaUrl } from '../../../config/media';
import { toCard, type BouquetCard } from '../../../components/bouquet-card/model';
import { formatBouquetFormSpec, getBouquetById, listSimilarBouquets } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { getSpeciesSummaries } from '../../../services/species';
import { isBouquetSaved, setBouquetSaved } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';
import type { FlowerSpecies, SpeciesSummary, StemSpec } from '../../../types/species';
import { getNavMetrics } from '../../../utils/nav';
import { openFloraRoute, type OverlaySeed } from '../../../utils/overlay-stack';
import { emitBouquetRecSignal } from '../../utils/rec-signal';
import {
  buildInitialScrollPatch,
  firstShelfBouquetId,
  handleMediaListError,
  handleMediaListRetry,
  notifyOverlayReady,
  OVERLAY_TOP_PROPERTIES,
  syncOverlayScroll,
  triggerOverlayClose,
} from '../../utils/overlay-common';
import { getBouquetPetNote, PET_UNVERIFIED, type PetNote } from '../../utils/pet-safety';
import {
  getCachedWatermarkedPreview,
  prefetchBouquetHeroImage,
  renderWatermarkedBouquetPreview,
} from '../../utils/watermark-canvas';

const ROLE_LABELS: Record<string, string> = {
  main: '主花',
  secondary: '配花',
  foliage: '叶材',
};

interface StemCardView {
  readonly id: string;
  readonly name: string;
  readonly caption: string;
  readonly imageUrl: string;
  readonly primaryImageUrl: string;
  readonly fallbackImageUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

function cleanMaterialText(value?: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function buildCraftMaterials(bouquet: BouquetItem): { role: string; content: string }[] {
  const { main, secondary, foliage } = bouquet.recipeSummary;
  return [
    { role: bouquet.materialType === 'artificial' ? '材质' : '主花', content: cleanMaterialText(main) },
    { role: '配花', content: cleanMaterialText(secondary) },
    { role: '叶材', content: cleanMaterialText(foliage) },
  ].filter((item) => Boolean(item.content));
}

function slimBouquetForView(bouquet: BouquetItem): BouquetItem {
  if (!bouquet.stems.length) return bouquet;
  return {
    ...bouquet,
    stems: bouquet.stems.map((stem) => (
      stem.relatedBouquetIds.length ? { ...stem, relatedBouquetIds: [] } : stem
    )),
  };
}

function stemsViewEqual(a: readonly StemCardView[], b: readonly StemCardView[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id
      || x.name !== y.name
      || x.caption !== y.caption
      || x.imageUrl !== y.imageUrl
      || x.primaryImageUrl !== y.primaryImageUrl
      || x.fallbackImageUrl !== y.fallbackImageUrl
    ) {
      return false;
    }
  }
  return true;
}

const SEED_CLEAR_DELAY_MS = 220;
const SIMILAR_DEFER_FALLBACK_MS = 1200;
const HERO_PREFETCH_DELAY_MS = 600;

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    ...OVERLAY_TOP_PROPERTIES,
    bouquetId: { type: String, value: '' },
    seed: { type: Object, value: {} as OverlaySeed },
  },

  data: {
    _saveVersion: 0,
    _loadSeq: 0,
    _similarSeq: 0,
    _fullStems: [] as readonly StemSpec[],
    _pendingSimilarBouquetId: '',
    _pendingSimilarSeq: 0,
    _previewBusy: false,
    _openedAt: 0,
    _deepInteracted: false,
    _dwellReported: false,
    _speciesMap: null as ReadonlyMap<string, SpeciesSummary | FlowerSpecies> | null,
    _favPopTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    _seedClearTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    _similarDeferTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    _prefetchTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    bouquet: null as BouquetItem | null,
    displaySizeSpec: '',
    seedCoverUrl: '',
    seedName: '',
    seedBadgeText: '',
    seedBadgeTone: 'soft',
    hdCoverReady: false,
    coverUrl: '',
    coverError: false,
    coverRetryTick: 0,
    nameLong: false,
    pet: null as PetNote | null,
    isRootPage: false,
    scrolled: false,
    scrollTarget: 0,
    nav: getNavMetrics(),
    stems: [] as StemCardView[],
    craftMaterials: [] as { role: string; content: string }[],
    similarBouquets: [] as BouquetCard[],
    similarLoading: false,
    similarFailed: false,
    isSaved: false,
    favPop: false,
    saving: false,
    message: '正在加载花束…',
  },

  lifetimes: {
    attached() {
      this.data._openedAt = Date.now();
      this.data._deepInteracted = false;
      this.data._dwellReported = false;
      this.data._speciesMap = null;
      const seed = (this.properties.seed || {}) as OverlaySeed;
      const { patch: initPatch } = buildInitialScrollPatch(this.properties.initialScrollTop, 200);
      if (seed.coverUrl || seed.hdCoverUrl || seed.name || seed.shortName || seed.badgeText) {
        const seedName = seed.name || seed.shortName || '';
        const seedCoverUrl = seed.coverUrl || '';
        const seedHdUrl = seed.hdCoverUrl || '';
        initPatch.seedCoverUrl = seedCoverUrl;
        initPatch.seedName = seedName;
        initPatch.seedBadgeText = seed.badgeText || '';
        initPatch.seedBadgeTone = seed.badgeTone || 'soft';
        initPatch.nameLong = seedName.length >= 15;
        if (seedHdUrl) {
          initPatch.coverUrl = seedHdUrl;
          initPatch.hdCoverReady = Boolean(seedCoverUrl && seedHdUrl === seedCoverUrl);
        }
      }
      if (Object.keys(initPatch).length) this.setData(initPatch);
      this.syncRootState();
      notifyOverlayReady(this);
      this.loadBouquet(this.properties.bouquetId, seed.detailKey);
    },

    detached() {
      this.reportDwellOnce();
      this.data._loadSeq += 1;
      this.data._similarSeq += 1;
      this.clearAsyncTimers();
    },
  },

  pageLifetimes: {
    show() {
      this.syncRootState();
      if (this.data.bouquet) this.refreshSaved();
    },
    resize() {
      this.setData({ nav: getNavMetrics() });
    },
  },

  observers: {
    refreshTick() {
      if (this.data.bouquet) this.refreshSaved();
    },
    isTop(top: boolean) {
      if (top && this.data.bouquet) this.refreshSaved();
    },
  },

  methods: {
    syncRootState() {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const isRootPage = !this.properties.overlayMode && pages.length === 1;
      if (isRootPage !== this.data.isRootPage) {
        this.setData({ isRootPage });
      }
    },

    reportDwellOnce() {
      if (this.data._dwellReported) return;
      const bouquet = this.data.bouquet;
      if (!bouquet) return;
      this.data._dwellReported = true;
      const dwellMs = Math.max(0, Date.now() - (this.data._openedAt || Date.now()));
      const deep = this.data._deepInteracted;
      const type = dwellMs < 2500 && !deep ? 'bounce' : (dwellMs >= 8000 || deep ? 'detail_deep' : 'detail_click');
      emitBouquetRecSignal(type, bouquet, { dwellMs, speciesMap: this.data._speciesMap || undefined });
    },

    clearAsyncTimers() {
      if (this.data._favPopTimer !== undefined) {
        clearTimeout(this.data._favPopTimer);
        this.data._favPopTimer = undefined;
      }
      if (this.data._seedClearTimer !== undefined) {
        clearTimeout(this.data._seedClearTimer);
        this.data._seedClearTimer = undefined;
      }
      if (this.data._similarDeferTimer !== undefined) {
        clearTimeout(this.data._similarDeferTimer);
        this.data._similarDeferTimer = undefined;
      }
      if (this.data._prefetchTimer !== undefined) {
        clearTimeout(this.data._prefetchTimer);
        this.data._prefetchTimer = undefined;
      }
      this.data._pendingSimilarBouquetId = '';
      this.data._pendingSimilarSeq = 0;
    },

    flushDeferredSimilar(expectedLoadSeq?: number) {
      if (this.data._similarDeferTimer !== undefined) {
        clearTimeout(this.data._similarDeferTimer);
        this.data._similarDeferTimer = undefined;
      }
      const pendingId = this.data._pendingSimilarBouquetId;
      const pendingSeq = this.data._pendingSimilarSeq;
      if (!pendingId) return;
      const targetSeq = expectedLoadSeq ?? this.data._loadSeq;
      if (targetSeq !== this.data._loadSeq || pendingSeq !== targetSeq) return;
      this.data._pendingSimilarBouquetId = '';
      this.data._pendingSimilarSeq = 0;
      void this.loadSimilar(pendingId, targetSeq);
    },

    scheduleHeroPrefetch(url: string, seq: number) {
      if (!url) return;
      if (this.data._prefetchTimer !== undefined) {
        clearTimeout(this.data._prefetchTimer);
        this.data._prefetchTimer = undefined;
      }
      this.data._prefetchTimer = setTimeout(() => {
        this.data._prefetchTimer = undefined;
        if (seq !== this.data._loadSeq || this.data.coverError) return;
        prefetchBouquetHeroImage(url).catch(() => undefined);
      }, HERO_PREFETCH_DELAY_MS);
    },

    async loadBouquet(id?: string, detailKey?: string) {
      const seq = ++this.data._loadSeq;
      this.clearAsyncTimers();
      this.data._openedAt = Date.now();
      this.data._deepInteracted = false;
      this.data._dwellReported = false;
      this.data._speciesMap = null;
      try {
        const bouquetId = id || await firstShelfBouquetId();
        const resolvedDetailKey = detailKey || ((this.properties.seed as OverlaySeed | undefined)?.detailKey || '');
        // 阶段 1：优先走已知 detailKey 直取单束详情（跳过 1.40 MB 索引）立即上屏
        const bouquet = bouquetId
          ? await getBouquetById(bouquetId, resolvedDetailKey ? { detailKey: resolvedDetailKey } : undefined)
          : null;
        if (seq !== this.data._loadSeq) return;
        if (!bouquet) {
          this.data._fullStems = [];
          this.setData({ message: '未找到这款花束', seedCoverUrl: '', seedName: '', seedBadgeText: '' });
          return;
        }

        this.data._fullStems = bouquet.stems;
        const initialStems: StemCardView[] = bouquet.materialType === 'artificial'
          ? []
          : bouquet.stems.map((stem) => {
              const primaryImageUrl = resolveMediaUrl(stem.thumbImageKey || stem.imageKey);
              return {
                id: stem.id,
                name: stem.name,
                imageUrl: primaryImageUrl,
                primaryImageUrl,
                fallbackImageUrl: resolveMediaUrl(stem.imageKey),
                caption: stem.roleLabel.trim() || ROLE_LABELS[stem.role] || '',
              };
            });
        const initialCraft = initialStems.length || (bouquet.materialType !== 'artificial' && bouquet.speciesIds.length)
          ? []
          : buildCraftMaterials(bouquet);

        const hdCoverUrl = resolveMediaUrl(bouquet.coverImageKey);
        const thumbCoverUrl = resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey);
        const alreadyLoadedSameHd = Boolean(
          hdCoverUrl && this.data.coverUrl === hdCoverUrl && this.data.hdCoverReady,
        );
        // 独立分享页 / 无 seed 场景优先用 29 KB WebP 缩略图垫底，避免灰框空等高清主图
        let nextSeedCoverUrl = this.data.seedCoverUrl;
        if (!alreadyLoadedSameHd && !nextSeedCoverUrl && thumbCoverUrl && thumbCoverUrl !== hdCoverUrl) {
          nextSeedCoverUrl = thumbCoverUrl;
        }
        const sameAsSeed = Boolean(nextSeedCoverUrl && hdCoverUrl === nextSeedCoverUrl);
        const nextHdReady = alreadyLoadedSameHd || !nextSeedCoverUrl || sameAsSeed;
        const displaySizeSpec = formatBouquetFormSpec(bouquet.form, bouquet.wrappingStyle, bouquet.sizeSpec);
        this.setData({
          bouquet: slimBouquetForView(bouquet),
          displaySizeSpec,
          seedCoverUrl: nextSeedCoverUrl,
          // 详情大图与预览强制高清 coverImageKey JPG；若与缓存 seed 不同源则静默叠层加载，零闪灰
          coverUrl: hdCoverUrl,
          hdCoverReady: nextHdReady,
          coverError: false,
          nameLong: bouquet.name.length >= 15,
          pet: PET_UNVERIFIED,
          stems: initialStems,
          craftMaterials: initialCraft,
          similarBouquets: [],
          similarLoading: true,
          similarFailed: false,
        });

        this.refreshSaved();

        // 阶段 2：补齐单花安全证据（未变更 stem 展示字段时跳过重复 setData）
        const stemsAndPetTask = (async () => {
          const refSpeciesIds = [
            ...bouquet.speciesIds,
            ...bouquet.stems.map((s) => s.speciesId || '').filter(Boolean),
          ];
          const speciesById = await getSpeciesSummaries(refSpeciesIds).catch(() => new Map());
          if (seq !== this.data._loadSeq) return;
          this.data._speciesMap = speciesById;
          const speciesList = [...speciesById.values()];
          const entries = bouquet.materialType === 'artificial'
            ? []
            : bouquet.stems.length
              ? bouquet.stems
              : speciesList.filter((s) => bouquet.speciesIds.includes(s.id));
          const craftMaterials = entries.length ? [] : buildCraftMaterials(bouquet);
          const rawPet = getBouquetPetNote(bouquet, speciesList);
          const pet = isCatalogDegraded() && rawPet.tone === 'success' ? PET_UNVERIFIED : rawPet;
          const nextStems: StemCardView[] = entries.map((stem) => {
            const primaryImageUrl = resolveMediaUrl(stem.thumbImageKey || stem.imageKey);
            return {
              id: stem.id,
              name: stem.name,
              imageUrl: primaryImageUrl,
              primaryImageUrl,
              fallbackImageUrl: resolveMediaUrl(stem.imageKey),
              caption: 'roleLabel' in stem
                ? (stem.roleLabel.trim() || ROLE_LABELS[stem.role] || speciesById.get(stem.speciesId || '')?.vibe || '')
                : stem.vibe,
            };
          });
          const patch: Record<string, unknown> = { pet };
          if (!stemsViewEqual(this.data.stems, nextStems)) {
            patch.stems = nextStems;
          }
          if (
            craftMaterials.length !== this.data.craftMaterials.length
            || craftMaterials.some((c, i) => (
              c.role !== this.data.craftMaterials[i]?.role || c.content !== this.data.craftMaterials[i]?.content
            ))
          ) {
            patch.craftMaterials = craftMaterials;
          }
          this.setData(patch);
        })();

        // 带宽错峰：远端 HTTPS 高清主图尚未就绪时推迟相似花束（392 KB 索引 + 4 图）至主图 load 或 1200ms 兜底
        const shouldDeferSimilar = /^https:\/\//i.test(hdCoverUrl) && !nextHdReady;
        if (shouldDeferSimilar) {
          this.data._pendingSimilarBouquetId = bouquet.id;
          this.data._pendingSimilarSeq = seq;
          this.data._similarDeferTimer = setTimeout(() => {
            this.flushDeferredSimilar(seq);
          }, SIMILAR_DEFER_FALLBACK_MS);
          await Promise.allSettled([stemsAndPetTask]);
        } else {
          const similarTask = this.loadSimilar(bouquet.id, seq);
          await Promise.allSettled([stemsAndPetTask, similarTask]);
        }
      } catch {
        if (seq === this.data._loadSeq) {
          this.setData({ message: '花束加载失败，请返回重试', seedCoverUrl: '', seedName: '', seedBadgeText: '' });
        }
      }
    },

    async loadSimilar(bouquetId: string, loadSeq?: number) {
      const expectedLoadSeq = loadSeq ?? this.data._loadSeq;
      const simSeq = ++this.data._similarSeq;
      this.setData({ similarLoading: true, similarFailed: false });
      try {
        const similar = await listSimilarBouquets(bouquetId, 4);
        if (expectedLoadSeq !== this.data._loadSeq || simSeq !== this.data._similarSeq) return;
        this.setData({
          similarBouquets: similar.map((item) => toCard(item)),
          similarLoading: false,
          similarFailed: false,
        });
      } catch {
        if (expectedLoadSeq !== this.data._loadSeq || simSeq !== this.data._similarSeq) return;
        this.setData({ similarLoading: false, similarFailed: true });
      }
    },

    onRetrySimilar() {
      const id = this.data.bouquet?.id;
      if (id) return this.loadSimilar(id, this.data._loadSeq);
      return Promise.resolve();
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      syncOverlayScroll(this, e, 200);
    },

    onBack() {
      this.reportDwellOnce();
      if (this.data.overlayMode) {
        triggerOverlayClose(this);
        return;
      }
      if (getCurrentPages().length > 1) {
        wx.navigateBack();
      } else {
        goToTab(1);
      }
    },

    async refreshSaved() {
      const bouquet = this.data.bouquet;
      if (!bouquet) return;
      const version = ++this.data._saveVersion;
      try {
        const saved = await isBouquetSaved(bouquet.id);
        if (version === this.data._saveVersion) this.setData({ isSaved: saved });
      } catch {
        if (version === this.data._saveVersion) wx.showToast({ title: '收藏状态读取失败', icon: 'none' });
      }
    },

    async onToggleSave() {
      const bouquet = this.data.bouquet;
      if (!bouquet || this.data.saving) return;
      try {
        wx.vibrateShort({ type: 'light' });
      } catch {
        // 忽略不支持轻触感反馈的环境
      }
      const previous = this.data.isSaved;
      const targetSaved = !previous;
      this.data._saveVersion += 1;
      if (this.data._favPopTimer !== undefined) clearTimeout(this.data._favPopTimer);
      this.setData({ saving: true, isSaved: targetSaved, favPop: true });
      this.data._favPopTimer = setTimeout(() => {
        this.data._favPopTimer = undefined;
        this.setData({ favPop: false });
      }, 200);
      try {
        const { saved } = await setBouquetSaved(bouquet.id, targetSaved);
        this.setData({ isSaved: saved });
        emitBouquetRecSignal(saved ? 'favorite' : 'unfavorite', bouquet, {
          speciesMap: this.data._speciesMap || undefined,
        });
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
      return this.onTapHeroImage();
    },

    async onTapHeroImage() {
      const sourceUrl = this.data.coverUrl;
      if (!sourceUrl || this.data.coverError || this.data._previewBusy) return;
      this.data._deepInteracted = true;
      const cachedPath = getCachedWatermarkedPreview(sourceUrl);
      if (cachedPath) {
        wx.previewImage({ urls: [cachedPath], current: cachedPath });
        return;
      }
      this.data._previewBusy = true;
      const seq = this.data._loadSeq;
      let loadingShown = false;
      try {
        if (typeof wx.showLoading === 'function') {
          wx.showLoading({ title: '加载高清图…', mask: true });
          loadingShown = true;
        }
        const watermarkedPath = await renderWatermarkedBouquetPreview(
          this,
          '#bouquetPreviewCanvas',
          sourceUrl,
        );
        if (loadingShown && typeof wx.hideLoading === 'function') {
          wx.hideLoading();
          loadingShown = false;
        }
        if (seq !== this.data._loadSeq) return;
        wx.previewImage({ urls: [watermarkedPath], current: watermarkedPath });
      } catch {
        if (loadingShown && typeof wx.hideLoading === 'function') {
          wx.hideLoading();
          loadingShown = false;
        }
        // 严守版权红线：任何合成异常绝不回退无水印裸图 URL
        wx.showToast({ title: '大图准备失败，请轻点重试', icon: 'none' });
      } finally {
        this.data._previewBusy = false;
      }
    },

    onCoverImageLoad() {
      const seq = this.data._loadSeq;
      if (!this.data.hdCoverReady) {
        this.setData({ hdCoverReady: true });
      }
      if (this.data.seedCoverUrl) {
        if (this.data._seedClearTimer !== undefined) {
          clearTimeout(this.data._seedClearTimer);
        }
        this.data._seedClearTimer = setTimeout(() => {
          this.data._seedClearTimer = undefined;
          if (seq === this.data._loadSeq && this.data.seedCoverUrl) {
            this.setData({ seedCoverUrl: '' });
          }
        }, SEED_CLEAR_DELAY_MS);
      }
      this.flushDeferredSimilar(seq);
      if (this.data.coverUrl) {
        this.scheduleHeroPrefetch(this.data.coverUrl, seq);
      }
    },

    onCoverImageError() {
      this.setData({ coverError: true });
      this.flushDeferredSimilar(this.data._loadSeq);
    },

    onRetryCoverImage() {
      this.setData({ coverError: false, coverRetryTick: this.data.coverRetryTick + 1 });
    },

    onStemImageError(e: WechatMiniprogram.BaseEvent) {
      handleMediaListError(this, 'stems', this.data.stems, e.currentTarget.dataset as { id?: string; index?: number });
    },

    onRetryStemImage(e: WechatMiniprogram.BaseEvent) {
      handleMediaListRetry(this, 'stems', this.data.stems, (e.currentTarget.dataset as { id?: string }).id);
    },

    onOpenStemSpecies(e: WechatMiniprogram.BaseEvent) {
      const bouquet = this.data.bouquet;
      if (bouquet?.materialType === 'artificial') return;
      this.data._deepInteracted = true;
      const targetId = String((e.currentTarget.dataset as { id?: string }).id || '');
      const stemView = this.data.stems.find((s) => s.id === targetId);
      const seed: OverlaySeed | undefined = stemView
        ? { coverUrl: stemView.imageUrl, name: stemView.name, subtitle: stemView.caption }
        : undefined;
      if (bouquet && !bouquet.stems.length) {
        if (targetId && bouquet.speciesIds.includes(targetId)) {
          openFloraRoute('species-detail', { id: targetId }, seed);
        }
        return;
      }
      const fullStems = this.data._fullStems.length ? this.data._fullStems : (bouquet?.stems || []);
      const stem = fullStems.find((item) => item.id === targetId);
      if (!bouquet || !stem) return;
      openFloraRoute(
        'species-detail',
        {
          mode: 'stem',
          bouquetId: bouquet.id,
          stemId: stem.id,
          ...(stem.speciesId ? { speciesId: stem.speciesId } : {}),
        },
        seed,
      );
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
      openFloraRoute('species-detail', { id });
    },

    onOpenSimilarBouquet(e: WechatMiniprogram.CustomEvent<{ id: string; seed?: OverlaySeed }>) {
      const id = e.detail?.id;
      if (!id || id === this.data.bouquet?.id) return;
      let seed = e.detail?.seed;
      if (!seed) {
        const card = this.data.similarBouquets.find((b) => b.id === id);
        if (card) {
          seed = {
            coverUrl: card.coverUrl,
            hdCoverUrl: card.fallbackCoverUrl,
            detailKey: card.detailKey,
            name: card.name,
            shortName: card.shortName,
            badgeText: card.badgeText,
            badgeTone: card.badgeTone,
            subtitle: card.stemsBrief,
          };
        }
      }
      openFloraRoute('bouquet-detail', { id }, seed);
    },

    onOpenRecipeCard() {
      const bouquet = this.data.bouquet;
      if (!bouquet) return;
      openFloraRoute('recipe-card', { bouquetId: bouquet.id }, {
        coverUrl: this.data.coverUrl || this.data.seedCoverUrl,
        name: bouquet.name,
        shortName: bouquet.shortName,
        subtitle: this.data.displaySizeSpec || formatBouquetFormSpec(bouquet.form, bouquet.wrappingStyle, bouquet.sizeSpec),
      });
    },
  },
});
