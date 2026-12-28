import { goToTab } from '../../../utils/tab-shell';
import { resolveMediaUrl } from '../../../config/media';
import { toCard, type BouquetCard } from '../../../components/bouquet-card/model';
import { getBouquetById, listSimilarBouquets } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { getSpeciesSummaries } from '../../../services/species';
import { isBouquetSaved, setBouquetSaved } from '../../../services/user';
import type { BouquetItem } from '../../../types/bouquet';
import { getNavMetrics } from '../../../utils/nav';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';
import { getBouquetPetNote, PET_UNVERIFIED, type PetNote } from '../../utils/pet-safety';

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

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    overlayMode: { type: Boolean, value: false },
    overlayKey: { type: String, value: '' },
    bouquetId: { type: String, value: '' },
    initialScrollTop: { type: Number, value: 0 },
    refreshTick: { type: Number, value: 0 },
    isTop: { type: Boolean, value: true },
  },

  data: {
    _saveVersion: 0,
    _loadSeq: 0,
    _similarSeq: 0,
    _favPopTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    bouquet: null as BouquetItem | null,
    coverUrl: '',
    coverError: false,
    coverRetryTick: 0,
    nameLong: false,
    pet: null as PetNote | null,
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
      const restoreTop = Math.max(0, Number(this.properties.initialScrollTop) || 0);
      if (restoreTop > 0) {
        this.setData({ scrollTarget: restoreTop, scrolled: restoreTop > 200 });
      }
      this.loadBouquet(this.properties.bouquetId || 'marigold-sculpture');
    },

    detached() {
      this.data._loadSeq += 1;
      this.data._similarSeq += 1;
      if (this.data._favPopTimer !== undefined) {
        clearTimeout(this.data._favPopTimer);
        this.data._favPopTimer = undefined;
      }
    },
  },

  pageLifetimes: {
    show() {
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
    async loadBouquet(id?: string) {
      const seq = ++this.data._loadSeq;
      try {
        const bouquetId = id || 'marigold-sculpture';
        // 阶段 1：优先拉取主花束立即上屏（安全证据未齐前先保守显示 PET_UNVERIFIED）
        const bouquet = await getBouquetById(bouquetId);
        if (seq !== this.data._loadSeq) return;
        if (!bouquet) {
          this.setData({ message: '未找到这款花束' });
          return;
        }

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

        this.setData({
          bouquet,
          // 详情大图与预览强制高清 coverImageKey JPG
          coverUrl: resolveMediaUrl(bouquet.coverImageKey),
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

        // 阶段 2：并行后补单花安全证据与相似花束推荐（各自独立就绪、互不阻塞）
        const stemsAndPetTask = (async () => {
          const refSpeciesIds = [
            ...bouquet.speciesIds,
            ...bouquet.stems.map((s) => s.speciesId || '').filter(Boolean),
          ];
          const speciesById = await getSpeciesSummaries(refSpeciesIds).catch(() => new Map());
          if (seq !== this.data._loadSeq) return;
          const speciesList = [...speciesById.values()];
          const entries = bouquet.materialType === 'artificial'
            ? []
            : bouquet.stems.length
              ? bouquet.stems
              : speciesList.filter((s) => bouquet.speciesIds.includes(s.id));
          const craftMaterials = entries.length ? [] : buildCraftMaterials(bouquet);
          const rawPet = getBouquetPetNote(bouquet, speciesList);
          const pet = isCatalogDegraded() && rawPet.tone === 'success' ? PET_UNVERIFIED : rawPet;
          this.setData({
            pet,
            stems: entries.map((stem) => {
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
            }),
            craftMaterials,
          });
        })();

        const similarTask = this.loadSimilar(bouquet.id, seq);
        await Promise.allSettled([stemsAndPetTask, similarTask]);
      } catch {
        if (seq === this.data._loadSeq) {
          this.setData({ message: '花束加载失败，请返回重试' });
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
      const top = Math.max(0, Number(e?.detail?.scrollTop) || 0);
      const scrolled = top > 200;
      if (scrolled !== this.data.scrolled) this.setData({ scrolled });
      if (this.data.overlayMode && this.data.overlayKey) {
        updateOverlayScrollTop(this.data.overlayKey, top);
        this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: top });
      }
    },

    onBack() {
      if (this.data.overlayMode) {
        this.triggerEvent('close', { key: this.data.overlayKey });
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
      if (!url || this.data.coverError) return;
      wx.previewImage({ urls: [url], current: url });
    },

    onCoverImageError() {
      this.setData({ coverError: true });
    },

    onRetryCoverImage() {
      this.setData({ coverError: false, coverRetryTick: this.data.coverRetryTick + 1 });
    },

    onStemImageError(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; index?: number };
      const idx = ds.id ? this.data.stems.findIndex((s) => s.id === ds.id) : Number(ds.index);
      const stem = this.data.stems[idx];
      if (!stem) return;
      if (!stem.fallbackUsed && stem.fallbackImageUrl && stem.fallbackImageUrl !== stem.imageUrl) {
        this.setData({
          [`stems[${idx}]`]: { ...stem, imageUrl: stem.fallbackImageUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`stems[${idx}]`]: { ...stem, imageError: true },
      });
    },

    onRetryStemImage(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.stems.findIndex((s) => s.id === id) : -1;
      const stem = this.data.stems[idx];
      if (!stem) return;
      this.setData({
        [`stems[${idx}]`]: {
          ...stem,
          imageUrl: stem.primaryImageUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (stem.retryTick || 0) + 1,
        },
      });
    },

    onOpenStemSpecies(e: WechatMiniprogram.BaseEvent) {
      const bouquet = this.data.bouquet;
      if (bouquet?.materialType === 'artificial') return;
      if (bouquet && !bouquet.stems.length) {
        const id = String((e.currentTarget.dataset as { id?: string }).id || '');
        if (id && bouquet.speciesIds.includes(id)) {
          openFloraRoute('species-detail', { id });
        }
        return;
      }
      const stem = bouquet?.stems.find((item) => item.id === e.currentTarget.dataset.id);
      if (!bouquet || !stem) return;
      openFloraRoute('species-detail', {
        mode: 'stem',
        bouquetId: bouquet.id,
        stemId: stem.id,
        ...(stem.speciesId ? { speciesId: stem.speciesId } : {}),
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
      openFloraRoute('species-detail', { id });
    },

    onOpenSimilarBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
      const id = e.detail?.id;
      if (!id || id === this.data.bouquet?.id) return;
      openFloraRoute('bouquet-detail', { id });
    },

    onOpenRecipeCard() {
      if (!this.data.bouquet) return;
      openFloraRoute('recipe-card', { bouquetId: this.data.bouquet.id });
    },
  },
});
