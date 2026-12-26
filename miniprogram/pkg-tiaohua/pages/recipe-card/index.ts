import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getBouquetById, getRecipeCardByBouquetId } from '../../../services/bouquet';
import { listSpecies } from '../../../services/species';
import { getUserSession, listSavedBouquets, removeSavedBouquet, restoreSavedBouquet,
  type RemovedSavedBouquet } from '../../../services/user';
import type { SavedBouquetRecord } from '../../../types/user';
import type { BouquetRecipeCard } from '../../../types/bouquet';
import { renderRecipeCardToTempFile } from '../../../utils/recipe-canvas';
import { getBouquetPetNote, PET_UNVERIFIED, type PetNote } from '../../utils/pet-safety';

type ExportAction = 'save' | 'share';
interface UndoEntry {
  saved: RemovedSavedBouquet;
  card: BouquetRecipeCard;
  displayIndex: number;
}

function savedRecipe(record: SavedBouquetRecord) {
  return getRecipeCardByBouquetId(record.bouquetId, {
    selectedPrefs: record.selectedPrefs, customNote: record.customNote, greeting: record.customGreeting,
    budget: record.budget, pickupTime: record.pickupTime,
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
    title: '转发花束卡', content: '长按花束卡即可直接转发给微信好友或花店', showCancel: false,
    confirmText: '查看花束卡', success: () => resolve(), fail: reject,
  }));
  await new Promise<void>((resolve, reject) => wx.previewImage({
    current: path, urls: [path], success: () => resolve(), fail: reject,
  }));
}

async function saveImage(filePath: string) {
  try {
    await wx.saveImageToPhotosAlbum({ filePath });
  } catch (error) {
    if (!/auth(?:orize)?[\s.:_-]*(?:deny|denied)|authorize/i.test(errorMessage(error))) throw error;
    const choice = await wx.showModal({ title: '允许保存花束卡', content: '在设置中开启相册权限，即可保存这张花束卡。', confirmText: '去设置' });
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
    coverUrl: '', fromSaved: false, ready: false, loggedIn: false,
    showGreeting: false,
    /** 养宠标签：与花束详情同一映射，预览与导出图同口径 */
    pet: null as PetNote | null,
    history: [] as Array<{ id: string; label: string }>,
    undoName: '', changing: false, exporting: false, loadError: false,
    scrolled: false,
    retryAction: '' as ExportAction | '',
  },
  requestedId: '',
  cards: [] as BouquetRecipeCard[],
  petNotes: {} as Record<string, PetNote>,
  customGreeting: '',
  undoEntry: null as UndoEntry | null,
  undoTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  closed: false,
  returningFromLogin: false,

  onLoad(options: Record<string, string | undefined>) {
    this.requestedId = options.bouquetId || '';
    if (options.greeting) {
      try { this.customGreeting = decodeURIComponent(options.greeting).slice(0, 120); }
      catch { this.customGreeting = options.greeting.slice(0, 120); }
    } else {
      this.customGreeting = '';
    }
    this.setData({ fromSaved: options.source === 'saved' });
    this.loadCards();
  },

  onShow() {
    if (this.returningFromLogin) {
      this.returningFromLogin = false;
      this.loadCards();
    }
  },

  onUnload() {
    this.closed = true;
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  async loadCards() {
    this.setData({ ready: false, loadError: false });
    try {
      const [session, saved] = await Promise.all([getUserSession(), listSavedBouquets()]);
      const id = this.requestedId || 'marigold-sculpture';
      const relevant = this.data.fromSaved ? saved : saved.filter(r => r.bouquetId === id);
      const cards = await Promise.all(relevant.map(savedRecipe));
      this.cards = cards.filter((card): card is BouquetRecipeCard => !!card);
      const current = this.cards.find(card => card.bouquetId === id)
        || (this.data.fromSaved ? this.cards[0] : await getRecipeCardByBouquetId(id));
      await this.loadPetNotes([...this.cards, current]);
      if (this.closed) return;
      this.setData({ loggedIn: session.isLoggedIn, ready: true });
      this.display(current || null, this.data.fromSaved ? '' : this.customGreeting);
    } catch {
      if (!this.closed) this.setData({ loadError: true });
    }
  },

  /** 按花束真实 petSafe 与花材明细映射养宠标签；单条读取失败时保留其他花束的警示 */
  async loadPetNotes(cards: Array<BouquetRecipeCard | null | undefined>) {
    const ids = [...new Set(cards.filter((card): card is BouquetRecipeCard => !!card).map(card => card.bouquetId))]
      .filter(id => !this.petNotes[id]);
    if (!ids.length) return;
    try {
      const [species, bouquets] = await Promise.all([
        listSpecies().catch(() => []),
        Promise.all(ids.map(id => getBouquetById(id).catch(() => null))),
      ]);
      bouquets.forEach(bouquet => {
        if (bouquet) this.petNotes[bouquet.id] = getBouquetPetNote(bouquet, species);
      });
    } catch {
      // 养宠标签读取失败不阻塞花束卡展示。
    }
  },

  display(savedCard: BouquetRecipeCard | null, previewGreeting = '') {
    const recipe = savedCard && previewGreeting && savedCard.greeting !== previewGreeting
      ? { ...savedCard, greeting: previewGreeting }
      : savedCard;
    this.setData({
      recipe, retryAction: '',
      showGreeting: !!recipe?.greeting.trim(),
      pet: recipe ? this.petNotes[recipe.bouquetId] || PET_UNVERIFIED : null,
      history: this.cards.map(card => ({ id: card.bouquetId, label: card.shortName })),
      coverUrl: recipe ? resolveMediaUrl(recipe.coverImageKey) : '',
    });
  },

  onSwitch(e: WechatMiniprogram.BaseEvent) {
    if (this.data.changing || this.data.exporting) return;
    const id = e.currentTarget.dataset.id;
    const next = this.cards.find(card => card.bouquetId === id);
    if (next) this.display(next);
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
      const index = this.cards.findIndex(item => item.bouquetId === card.bouquetId);
      if (index >= 0) this.cards.splice(index, 1);
      const displayIndex = index < 0 ? 0 : index;
      this.display(this.cards[Math.min(displayIndex, this.cards.length - 1)] || null);
      if (saved) {
        if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
        this.undoEntry = { saved, card, displayIndex };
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
      this.cards.splice(entry.displayIndex, 0, entry.card);
      this.undoEntry = null;
      this.setData({ undoName: '' });
      this.display(entry.card);
    } catch {
      wx.showToast({ title: '恢复收藏失败，请再次点撤销', icon: 'none' });
    } finally {
      if (!this.closed) this.setData({ changing: false });
    }
  },

  onBrowse() { wx.switchTab({ url: '/pages/tiaohua/index' }); },

  onSave() { return this.exportImage('save'); },
  onShare() { return this.exportImage('share'); },
  onRetry() { return this.data.retryAction ? this.exportImage(this.data.retryAction) : Promise.resolve(); },

  async exportImage(action: ExportAction) {
    const card = this.data.recipe;
    if (!card || this.data.exporting || this.data.changing) return;
    this.setData({ exporting: true, retryAction: '' });
    try {
      const canvas = await new Promise<WechatMiniprogram.Canvas>((resolve, reject) => {
        this.createSelectorQuery().select('#recipeExportCanvas').fields({ node: true }, res => {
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
