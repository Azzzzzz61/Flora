import { goToTab } from '../../../utils/tab-shell';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import {
  formatBouquetFormSpec,
  getBouquetById,
  getBouquetSummaries,
  getRecipeCardByBouquetId,
} from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { getSpeciesSummaries } from '../../../services/species';
import {
  getSavedBouquetRecord,
  getUserSession,
  listSavedBouquets,
  removeSavedBouquet,
  restoreSavedBouquet,
  type RemovedSavedBouquet,
} from '../../../services/user';
import type { BouquetRecipeCard } from '../../../types/bouquet';
import type { SavedBouquetRecord } from '../../../types/user';
import { updateOverlayScrollTop, type OverlaySeed } from '../../../utils/overlay-stack';
import { queryRecipeExportCanvas, renderRecipeCardToTempFile } from '../../utils/recipe-canvas';
import { getBouquetPetNote, PET_UNVERIFIED, type PetNote } from '../../utils/pet-safety';

type ExportAction = 'save' | 'share';

interface HistoryItem {
  readonly id: string;
  readonly label: string;
  readonly record: SavedBouquetRecord;
}

interface UndoEntry {
  readonly saved: RemovedSavedBouquet;
  readonly card: BouquetRecipeCard;
  readonly historyItem: HistoryItem;
  readonly displayIndex: number;
}

function savedRecipe(record: SavedBouquetRecord) {
  return getRecipeCardByBouquetId(record.bouquetId, {
    selectedPrefs: record.selectedPrefs,
    customNote: record.customNote,
    budget: record.budget,
    pickupTime: record.pickupTime,
  });
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'errMsg' in error) return String(error.errMsg);
  return String(error);
}

async function shareImage(path: string) {
  if (typeof wx.showShareImageMenu === 'function') {
    try {
      await new Promise<void>((resolve, reject) => wx.showShareImageMenu({ path, success: () => resolve(), fail: reject }));
      return;
    } catch (error) {
      if (/cancel/i.test(errorMessage(error))) return;
    }
  }
  await new Promise<void>((resolve, reject) => wx.showModal({
    title: '转发花束卡',
    content: '长按花束卡即可直接转发给微信好友或花店',
    showCancel: false,
    confirmText: '查看花束卡',
    success: () => resolve(),
    fail: reject,
  }));
  await new Promise<void>((resolve, reject) => wx.previewImage({
    current: path,
    urls: [path],
    success: () => resolve(),
    fail: reject,
  }));
}

async function saveImage(filePath: string) {
  try {
    await wx.saveImageToPhotosAlbum({ filePath });
  } catch (error) {
    if (!/auth(?:orize)?[\s.:_-]*(?:deny|denied)|authorize/i.test(errorMessage(error))) throw error;
    const choice = await wx.showModal({
      title: '允许保存花束卡',
      content: '在设置中开启相册权限，即可保存这张花束卡。',
      confirmText: '去设置',
    });
    if (!choice.confirm) return;
    const settings = await wx.openSetting({});
    if (!settings.authSetting['scope.writePhotosAlbum']) return;
    await wx.saveImageToPhotosAlbum({ filePath });
  }
  wx.showToast({ title: '花束卡已存入相册', icon: 'success' });
}

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    overlayMode: { type: Boolean, value: false },
    overlayKey: { type: String, value: '' },
    bouquetId: { type: String, value: '' },
    source: { type: String, value: '' },
    seed: { type: Object, value: {} as OverlaySeed },
    initialScrollTop: { type: Number, value: 0 },
    refreshTick: { type: Number, value: 0 },
    isTop: { type: Boolean, value: true },
  },

  data: {
    _requestedId: '',
    _historyItems: [] as HistoryItem[],
    _cardCache: null as Map<string, BouquetRecipeCard> | null,
    _petNotes: {} as Record<string, PetNote>,
    _undoEntry: null as UndoEntry | null,
    _undoTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    _closed: false,
    _returningFromLogin: false,
    _switchSeq: 0,
    brandAssets: {
      icon: resolveMediaUrl(BRAND_ASSETS.icon),
      wordmarkCn: resolveMediaUrl(BRAND_ASSETS.wordmarkCn),
      wordmarkEn: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    },
    recipe: null as BouquetRecipeCard | null,
    displaySizeSpec: '',
    seedCoverUrl: '',
    seedName: '',
    seedSizeSpec: '',
    hdCoverReady: false,
    coverUrl: '',
    coverError: false,
    coverRetryTick: 0,
    fromSaved: false,
    ready: false,
    loggedIn: false,
    pet: null as PetNote | null,
    history: [] as Array<{ id: string; label: string }>,
    undoName: '',
    changing: false,
    exporting: false,
    loadError: false,
    switchFailedId: '',
    scrolled: false,
    scrollTarget: 0,
    retryAction: '' as ExportAction | '',
  },

  lifetimes: {
    attached() {
      this.data._cardCache = new Map<string, BouquetRecipeCard>();
      this.data._petNotes = {};
      const seed = (this.properties.seed || {}) as OverlaySeed;
      const restoreTop = Math.max(0, Number(this.properties.initialScrollTop) || 0);
      const initPatch: Record<string, unknown> = {};
      if (restoreTop > 0) {
        initPatch.scrollTarget = restoreTop;
        initPatch.scrolled = restoreTop > 8;
      }
      if (seed.coverUrl || seed.name || seed.shortName || seed.subtitle) {
        initPatch.seedCoverUrl = seed.coverUrl || '';
        initPatch.seedName = seed.name || seed.shortName || '';
        initPatch.seedSizeSpec = seed.subtitle || '';
      }
      if (Object.keys(initPatch).length) this.setData(initPatch);
      if (this.properties.overlayMode && this.properties.overlayKey) {
        this.triggerEvent('ready', { key: this.properties.overlayKey });
      }
      this.initRecipe({
        bouquetId: this.properties.bouquetId,
        source: this.properties.source,
      });
    },

    detached() {
      this.data._closed = true;
      this.data._switchSeq += 1;
      if (this.data._undoTimer !== undefined) {
        clearTimeout(this.data._undoTimer);
        this.data._undoTimer = undefined;
      }
    },
  },

  pageLifetimes: {
    show() {
      if (this.data._returningFromLogin) {
        this.data._returningFromLogin = false;
        this.loadCards();
      }
    },
  },

  observers: {
    refreshTick() {
      if (this.data._returningFromLogin) {
        this.data._returningFromLogin = false;
        this.loadCards();
      }
    },
  },

  methods: {
    ensureCache() {
      if (!this.data._cardCache) this.data._cardCache = new Map<string, BouquetRecipeCard>();
      if (!this.data._petNotes) this.data._petNotes = {};
    },

    async initRecipe(options: Record<string, string | undefined> = {}) {
      this.ensureCache();
      this.data._requestedId = options.bouquetId || '';
      this.setData({ fromSaved: options.source === 'saved' });
      await this.loadCards();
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

    async ensureCardLoaded(bouquetId: string, record?: SavedBouquetRecord): Promise<BouquetRecipeCard | null> {
      this.ensureCache();
      const cached = this.data._cardCache?.get(bouquetId);
      if (cached) return cached;
      const loaded = record ? await savedRecipe(record) : await getRecipeCardByBouquetId(bouquetId);
      if (loaded) {
        this.data._cardCache?.set(bouquetId, loaded);
      }
      return loaded;
    },

    async loadCards() {
      this.ensureCache();
      this.setData({ ready: false, loadError: false, switchFailedId: '' });
      this.data._cardCache?.clear();
      try {
        const id = this.data._requestedId || 'marigold-sculpture';
        if (!this.data.fromSaved) {
          // 普通预览秒开：仅按需拉取当前单款花束与单条已存偏好，绝不遍历最多 500 条收藏列表
          this.data._historyItems = [];
          const [savedRecord, bouquet] = await Promise.all([
            getSavedBouquetRecord(id).catch(() => null),
            getBouquetById(id),
          ]);
          if (this.data._closed) return;
          const current = bouquet
            ? await this.ensureCardLoaded(id, savedRecord || undefined)
            : null;
          if (current) {
            await this.loadPetNoteForBouquet(current.bouquetId, bouquet || undefined);
          }
          if (this.data._closed) return;
          this.setData({ ready: true });
          this.display(current || null);
          return;
        }

        // 拆分 fromSaved 的 4 轮串行 await：当前花束卡与顶部收藏切换条完全并行，当前卡优先上屏，绝不阻塞入场
        let fastDisplayedId = '';
        const fastCurrentTask = (async () => {
          if (!this.data._requestedId) return;
          const [savedRecord, bouquet] = await Promise.all([
            getSavedBouquetRecord(id).catch(() => null),
            getBouquetById(id).catch(() => null),
          ]);
          if (this.data._closed || !savedRecord || !bouquet) return;
          const current = await this.ensureCardLoaded(id, savedRecord);
          if (this.data._closed || !current) return;
          await this.loadPetNoteForBouquet(current.bouquetId, bouquet);
          if (this.data._closed) return;
          fastDisplayedId = current.bouquetId;
          this.setData({ ready: true });
          this.display(current);
        })();

        const historyTask = (async () => {
          const [session, saved] = await Promise.all([getUserSession(), listSavedBouquets()]);
          if (this.data._closed) return;
          // 仅批量取摘要构建顶部切换条，按需加载当前花束详情（绝不 Promise.all 逐条拉全详情）
          const summaryMap = saved.length
            ? await getBouquetSummaries(saved.map((r) => r.bouquetId))
            : new Map();
          if (this.data._closed) return;

          this.data._historyItems = saved
            .map((record) => {
              const sum = summaryMap.get(record.bouquetId);
              return sum ? { id: sum.id, label: sum.shortName, record } : null;
            })
            .filter((x): x is HistoryItem => Boolean(x));

          await fastCurrentTask;
          if (this.data._closed) return;

          const historyList = this.data._historyItems.map((item) => ({ id: item.id, label: item.label }));
          if (fastDisplayedId && this.data._historyItems.some((item) => item.id === fastDisplayedId)) {
            this.setData({ loggedIn: session.isLoggedIn, history: historyList, ready: true });
            return;
          }

          const targetHistory = this.data._historyItems.find((item) => item.id === id) || this.data._historyItems[0];
          const current = targetHistory
            ? await this.ensureCardLoaded(targetHistory.id, targetHistory.record)
            : null;
          if (current) {
            await this.loadPetNoteForBouquet(current.bouquetId);
          }
          if (this.data._closed) return;
          this.setData({ loggedIn: session.isLoggedIn, ready: true });
          this.display(current || null);
        })();

        await Promise.all([fastCurrentTask, historyTask]);
      } catch {
        if (!this.data._closed) this.setData({ loadError: true });
      }
    },

    async loadPetNoteForBouquet(bouquetId: string, loadedBouquet?: Awaited<ReturnType<typeof getBouquetById>>) {
      this.ensureCache();
      if (!bouquetId || this.data._petNotes[bouquetId]) return;
      try {
        const bouquet = loadedBouquet || (await getBouquetById(bouquetId));
        if (!bouquet) return;
        const refSpeciesIds = [
          ...bouquet.speciesIds,
          ...bouquet.stems.map((s) => s.speciesId || '').filter(Boolean),
        ];
        const spMap = await getSpeciesSummaries(refSpeciesIds).catch(() => new Map());
        const rawNote = getBouquetPetNote(bouquet, [...spMap.values()]);
        this.data._petNotes[bouquet.id] = isCatalogDegraded() && rawNote.tone === 'success' ? PET_UNVERIFIED : rawNote;
      } catch {
        // 养宠标签读取失败不阻塞花束卡展示
      }
    },

    display(recipe: BouquetRecipeCard | null) {
      const hdCoverUrl = recipe ? resolveMediaUrl(recipe.coverImageKey) : '';
      const isInitialForSeed = Boolean(
        recipe &&
        this.data.seedCoverUrl &&
        (!this.data.recipe || this.data.recipe.bouquetId === recipe.bouquetId),
      );
      const sameAsSeed = isInitialForSeed && hdCoverUrl === this.data.seedCoverUrl;
      const displaySizeSpec = recipe
        ? (recipe.form ? formatBouquetFormSpec(recipe.form, recipe.wrappingStyle, recipe.sizeSpec) : recipe.sizeSpec)
        : '';
      this.setData({
        recipe,
        displaySizeSpec,
        retryAction: '',
        switchFailedId: '',
        coverError: false,
        pet: recipe ? this.data._petNotes[recipe.bouquetId] || PET_UNVERIFIED : null,
        history: this.data._historyItems.map((item) => ({ id: item.id, label: item.label })),
        // 花束卡展示与导出强制使用高清 coverImageKey JPG；若与缓存 seed 不同源则静默叠层替换
        coverUrl: hdCoverUrl,
        ...(isInitialForSeed ? {} : { seedCoverUrl: '' }),
        hdCoverReady: !isInitialForSeed || sameAsSeed || !hdCoverUrl,
      });
    },

    async switchToSavedId(id: string) {
      this.ensureCache();
      if (!id || this.data.changing || this.data.exporting) return;
      const target = this.data._historyItems.find((item) => item.id === id);
      if (!target) return;
      const seq = ++this.data._switchSeq;
      this.setData({ switchFailedId: '' });
      try {
        const cached = this.data._cardCache?.get(target.id);
        if (cached) {
          await this.loadPetNoteForBouquet(cached.bouquetId);
          if (!this.data._closed && seq === this.data._switchSeq) this.display(cached);
          return;
        }
        const loaded = await this.ensureCardLoaded(target.id, target.record);
        if (!loaded) throw new Error('花束配方读取失败');
        await this.loadPetNoteForBouquet(loaded.bouquetId);
        if (!this.data._closed && seq === this.data._switchSeq) this.display(loaded);
      } catch {
        // 切换失败保留当前花束卡，允许原位重试
        if (!this.data._closed && seq === this.data._switchSeq) {
          this.setData({ switchFailedId: id });
        }
      }
    },

    onSwitch(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id || '';
      return this.switchToSavedId(id);
    },

    onRetrySwitch() {
      if (!this.data.switchFailedId) return Promise.resolve();
      return this.switchToSavedId(this.data.switchFailedId);
    },

    onCoverImageLoad() {
      if (!this.data.hdCoverReady || this.data.seedCoverUrl) {
        this.setData({ hdCoverReady: true, seedCoverUrl: '' });
      }
    },

    onCoverImageError() {
      this.setData({ coverError: true });
    },

    onRetryCoverImage() {
      this.setData({ coverError: false, coverRetryTick: this.data.coverRetryTick + 1 });
    },

    onLogin() {
      this.data._returningFromLogin = true;
      wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
    },

    async onRemove() {
      const card = this.data.recipe;
      if (!card || this.data.changing || this.data.exporting) return;
      this.setData({ changing: true });
      try {
        const saved = await removeSavedBouquet(card.bouquetId);
        if (this.data._closed) return;
        const index = this.data._historyItems.findIndex((item) => item.id === card.bouquetId);
        const removedHistory = index >= 0 ? this.data._historyItems.splice(index, 1)[0] : null;
        const displayIndex = index < 0 ? 0 : index;
        const nextHistory = this.data._historyItems[Math.min(displayIndex, this.data._historyItems.length - 1)] || null;
        const nextCard = nextHistory ? await this.ensureCardLoaded(nextHistory.id, nextHistory.record) : null;
        if (nextCard) await this.loadPetNoteForBouquet(nextCard.bouquetId);
        if (this.data._closed) return;
        this.display(nextCard);
        if (saved && removedHistory) {
          if (this.data._undoTimer !== undefined) clearTimeout(this.data._undoTimer);
          this.data._undoEntry = { saved, card, historyItem: removedHistory, displayIndex };
          this.setData({ undoName: card.shortName });
          this.data._undoTimer = setTimeout(() => {
            this.data._undoEntry = null;
            this.data._undoTimer = undefined;
            this.setData({ undoName: '' });
          }, 3800);
        }
      } catch {
        wx.showToast({ title: '取消收藏失败，请重试', icon: 'none' });
      } finally {
        if (!this.data._closed) this.setData({ changing: false });
      }
    },

    async onUndo() {
      const entry = this.data._undoEntry;
      if (!entry || this.data.changing || this.data.exporting) return;
      this.setData({ changing: true });
      if (this.data._undoTimer !== undefined) {
        clearTimeout(this.data._undoTimer);
        this.data._undoTimer = undefined;
      }
      try {
        await restoreSavedBouquet(entry.saved);
        if (this.data._closed) return;
        this.data._historyItems.splice(entry.displayIndex, 0, entry.historyItem);
        this.data._cardCache?.set(entry.card.bouquetId, entry.card);
        this.data._undoEntry = null;
        this.setData({ undoName: '' });
        this.display(entry.card);
      } catch {
        wx.showToast({ title: '恢复收藏失败，请再次点撤销', icon: 'none' });
      } finally {
        if (!this.data._closed) this.setData({ changing: false });
      }
    },

    onBrowse() {
      goToTab(1);
    },

    onSave() {
      return this.exportImage('save');
    },
    onShare() {
      return this.exportImage('share');
    },
    onRetry() {
      return this.data.retryAction ? this.exportImage(this.data.retryAction) : Promise.resolve();
    },

    async exportImage(action: ExportAction) {
      const card = this.data.recipe;
      if (!card || this.data.exporting || this.data.changing) return;
      this.setData({ exporting: true, retryAction: '' });
      try {
        const canvas = await queryRecipeExportCanvas(this);
        const { tempFilePath } = await renderRecipeCardToTempFile(canvas, card, { pet: this.data.pet });
        if (this.data._closed) return;
        if (action === 'save') await saveImage(tempFilePath);
        else await shareImage(tempFilePath);
      } catch (error) {
        if (!this.data._closed && !/cancel/i.test(errorMessage(error))) this.setData({ retryAction: action });
      } finally {
        if (!this.data._closed) this.setData({ exporting: false });
      }
    },
  },
});
