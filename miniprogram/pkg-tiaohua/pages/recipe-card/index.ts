import { goToTab } from '../../../utils/tab-shell';
import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getBouquetById, getBouquetSummaries, getRecipeCardByBouquetId } from '../../../services/bouquet';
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
import { renderRecipeCardToTempFile } from '../../utils/recipe-canvas';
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
    greeting: record.customGreeting,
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

Page({
  data: {
    brandAssets: {
      icon: resolveMediaUrl(BRAND_ASSETS.icon),
      wordmarkCn: resolveMediaUrl(BRAND_ASSETS.wordmarkCn),
      wordmarkEn: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    },
    recipe: null as BouquetRecipeCard | null,
    coverUrl: '',
    coverError: false,
    coverRetryTick: 0,
    fromSaved: false,
    ready: false,
    loggedIn: false,
    showGreeting: false,
    pet: null as PetNote | null,
    history: [] as Array<{ id: string; label: string }>,
    undoName: '',
    changing: false,
    exporting: false,
    loadError: false,
    switchFailedId: '',
    scrolled: false,
    retryAction: '' as ExportAction | '',
  },
  requestedId: '',
  historyItems: [] as HistoryItem[],
  cardCache: new Map<string, BouquetRecipeCard>(),
  petNotes: {} as Record<string, PetNote>,
  customGreeting: '',
  undoEntry: null as UndoEntry | null,
  undoTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  closed: false,
  returningFromLogin: false,
  switchSeq: 0,

  async onLoad(options: Record<string, string | undefined>) {
    this.requestedId = options.bouquetId || '';
    if (options.greeting) {
      try { this.customGreeting = decodeURIComponent(options.greeting).slice(0, 120); }
      catch { this.customGreeting = options.greeting.slice(0, 120); }
    } else {
      this.customGreeting = '';
    }
    this.setData({ fromSaved: options.source === 'saved' });
    await this.loadCards();
  },

  onShow() {
    if (this.returningFromLogin) {
      this.returningFromLogin = false;
      this.loadCards();
    }
  },

  onUnload() {
    this.closed = true;
    this.switchSeq += 1;
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  async ensureCardLoaded(bouquetId: string, record?: SavedBouquetRecord): Promise<BouquetRecipeCard | null> {
    const cached = this.cardCache.get(bouquetId);
    if (cached) return cached;
    const loaded = record ? await savedRecipe(record) : await getRecipeCardByBouquetId(bouquetId);
    if (loaded) {
      this.cardCache.set(bouquetId, loaded);
    }
    return loaded;
  },

  async loadCards() {
    this.setData({ ready: false, loadError: false, switchFailedId: '' });
    this.cardCache.clear();
    try {
      const id = this.requestedId || 'marigold-sculpture';
      if (!this.data.fromSaved) {
        // 普通预览秒开：仅按需拉取当前单款花束与单条已存偏好，绝不遍历最多 500 条收藏列表
        this.historyItems = [];
        const [savedRecord, bouquet] = await Promise.all([
          getSavedBouquetRecord(id).catch(() => null),
          getBouquetById(id),
        ]);
        if (this.closed) return;
        const current = bouquet
          ? await this.ensureCardLoaded(id, savedRecord || undefined)
          : null;
        if (current) {
          await this.loadPetNoteForBouquet(current.bouquetId, bouquet || undefined);
        }
        if (this.closed) return;
        this.setData({ ready: true });
        this.display(current || null, this.customGreeting);
        return;
      }

      const [session, saved] = await Promise.all([getUserSession(), listSavedBouquets()]);
      if (this.closed) return;

      // 仅批量取摘要构建顶部切换条，按需加载当前花束详情（绝不 Promise.all 逐条拉全详情）
      const summaryMap = saved.length
        ? await getBouquetSummaries(saved.map((r) => r.bouquetId))
        : new Map();

      this.historyItems = saved
        .map((record) => {
          const sum = summaryMap.get(record.bouquetId);
          return sum ? { id: sum.id, label: sum.shortName, record } : null;
        })
        .filter((x): x is HistoryItem => Boolean(x));

      const targetHistory = this.historyItems.find((item) => item.id === id) || this.historyItems[0];
      const current = targetHistory
        ? await this.ensureCardLoaded(targetHistory.id, targetHistory.record)
        : null;

      if (current) {
        await this.loadPetNoteForBouquet(current.bouquetId);
      }
      if (this.closed) return;
      this.setData({ loggedIn: session.isLoggedIn, ready: true });
      this.display(current || null, '');
    } catch {
      if (!this.closed) this.setData({ loadError: true });
    }
  },

  async loadPetNoteForBouquet(bouquetId: string, loadedBouquet?: Awaited<ReturnType<typeof getBouquetById>>) {
    if (!bouquetId || this.petNotes[bouquetId]) return;
    try {
      const bouquet = loadedBouquet || (await getBouquetById(bouquetId));
      if (!bouquet) return;
      const refSpeciesIds = [
        ...bouquet.speciesIds,
        ...bouquet.stems.map((s) => s.speciesId || '').filter(Boolean),
      ];
      const spMap = await getSpeciesSummaries(refSpeciesIds).catch(() => new Map());
      const rawNote = getBouquetPetNote(bouquet, [...spMap.values()]);
      this.petNotes[bouquet.id] = isCatalogDegraded() && rawNote.tone === 'success' ? PET_UNVERIFIED : rawNote;
    } catch {
      // 养宠标签读取失败不阻塞花束卡展示
    }
  },

  display(savedCard: BouquetRecipeCard | null, previewGreeting = '') {
    const recipe = savedCard && previewGreeting && savedCard.greeting !== previewGreeting
      ? { ...savedCard, greeting: previewGreeting }
      : savedCard;
    this.setData({
      recipe,
      retryAction: '',
      switchFailedId: '',
      coverError: false,
      showGreeting: Boolean(recipe?.greeting.trim()),
      pet: recipe ? this.petNotes[recipe.bouquetId] || PET_UNVERIFIED : null,
      history: this.historyItems.map((item) => ({ id: item.id, label: item.label })),
      // 花束卡展示与导出强制使用高清 coverImageKey JPG
      coverUrl: recipe ? resolveMediaUrl(recipe.coverImageKey) : '',
    });
  },

  async switchToSavedId(id: string) {
    if (!id || this.data.changing || this.data.exporting) return;
    const target = this.historyItems.find((item) => item.id === id);
    if (!target) return;
    const seq = ++this.switchSeq;
    this.setData({ switchFailedId: '' });
    try {
      const cached = this.cardCache.get(target.id);
      if (cached) {
        await this.loadPetNoteForBouquet(cached.bouquetId);
        if (!this.closed && seq === this.switchSeq) this.display(cached);
        return;
      }
      const loaded = await this.ensureCardLoaded(target.id, target.record);
      if (!loaded) throw new Error('花束配方读取失败');
      await this.loadPetNoteForBouquet(loaded.bouquetId);
      if (!this.closed && seq === this.switchSeq) this.display(loaded);
    } catch {
      // 切换失败保留当前花束卡，允许原位重试
      if (!this.closed && seq === this.switchSeq) {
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

  onCoverImageError() {
    this.setData({ coverError: true });
  },

  onRetryCoverImage() {
    this.setData({ coverError: false, coverRetryTick: this.data.coverRetryTick + 1 });
  },

  onLogin() {
    this.returningFromLogin = true;
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },

  async onRemove() {
    const card = this.data.recipe;
    if (!card || this.data.changing || this.data.exporting) return;
    this.setData({ changing: true });
    try {
      const saved = await removeSavedBouquet(card.bouquetId);
      if (this.closed) return;
      const index = this.historyItems.findIndex((item) => item.id === card.bouquetId);
      const removedHistory = index >= 0 ? this.historyItems.splice(index, 1)[0] : null;
      const displayIndex = index < 0 ? 0 : index;
      const nextHistory = this.historyItems[Math.min(displayIndex, this.historyItems.length - 1)] || null;
      const nextCard = nextHistory ? await this.ensureCardLoaded(nextHistory.id, nextHistory.record) : null;
      if (nextCard) await this.loadPetNoteForBouquet(nextCard.bouquetId);
      if (this.closed) return;
      this.display(nextCard);
      if (saved && removedHistory) {
        if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
        this.undoEntry = { saved, card, historyItem: removedHistory, displayIndex };
        this.setData({ undoName: card.shortName });
        this.undoTimer = setTimeout(() => {
          this.undoEntry = null;
          this.undoTimer = undefined;
          this.setData({ undoName: '' });
        }, 3800);
      }
    } catch {
      wx.showToast({ title: '取消收藏失败，请重试', icon: 'none' });
    } finally {
      if (!this.closed) this.setData({ changing: false });
    }
  },

  async onUndo() {
    const entry = this.undoEntry;
    if (!entry || this.data.changing || this.data.exporting) return;
    this.setData({ changing: true });
    if (this.undoTimer !== undefined) {
      clearTimeout(this.undoTimer);
      this.undoTimer = undefined;
    }
    try {
      await restoreSavedBouquet(entry.saved);
      if (this.closed) return;
      this.historyItems.splice(entry.displayIndex, 0, entry.historyItem);
      this.cardCache.set(entry.card.bouquetId, entry.card);
      this.undoEntry = null;
      this.setData({ undoName: '' });
      this.display(entry.card);
    } catch {
      wx.showToast({ title: '恢复收藏失败，请再次点撤销', icon: 'none' });
    } finally {
      if (!this.closed) this.setData({ changing: false });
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
      const canvas = await new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
        this.createSelectorQuery().select('#recipeExportCanvas').fields({ node: true }, (res) => {
          if (res?.node) resolve(res.node);
          else reject(new Error('无法获取导出画布'));
        }).exec();
      });
      const { tempFilePath } = await renderRecipeCardToTempFile(canvas, card, { pet: this.data.pet });
      if (this.closed) return;
      if (action === 'save') await saveImage(tempFilePath);
      else await shareImage(tempFilePath);
    } catch (error) {
      if (!this.closed && !/cancel/i.test(errorMessage(error))) this.setData({ retryAction: action });
    } finally {
      if (!this.closed) this.setData({ exporting: false });
    }
  },
});
