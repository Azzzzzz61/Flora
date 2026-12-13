import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getRecipeCardByBouquetId, getRecipePrefOptions } from '../../../services/bouquet';
import { getUserSession, listSavedBouquets, updateSavedBouquetRecipe, removeSavedBouquet,
  restoreSavedBouquet, type RemovedSavedBouquet } from '../../../services/user';
import type { SavedBouquetRecord } from '../../../types/user';
import type { BouquetRecipeCard, RecipePrefTag } from '../../../types/bouquet';
import { formatRecipePlainText, getRecipeNotes, renderRecipeCardToTempFile } from '../../../utils/recipe-canvas';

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

// 访客只看得到默认配方。登录后逐项合并实际修改，保留原收藏中未改过的内容。
function mergeGuestEdits(saved: BouquetRecipeCard, initial: BouquetRecipeCard, draft: BouquetRecipeCard): BouquetRecipeCard {
  return {
    ...saved,
    budget: draft.budget === initial.budget ? saved.budget : draft.budget,
    pickupTime: draft.pickupTime === initial.pickupTime ? saved.pickupTime : draft.pickupTime,
    customNote: draft.customNote === initial.customNote ? saved.customNote : draft.customNote,
    greeting: draft.greeting === initial.greeting ? saved.greeting : draft.greeting,
    selectedPrefs: getRecipePrefOptions().filter(label => {
      const selected = draft.selectedPrefs.includes(label);
      return selected === initial.selectedPrefs.includes(label) ? saved.selectedPrefs.includes(label) : selected;
    }),
  };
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
    title: '转发配方卡', content: '长按配方卡即可直接转发给微信花店', showCancel: false,
    confirmText: '查看配方卡', success: () => resolve(), fail: reject,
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
    const choice = await wx.showModal({ title: '允许保存配方卡', content: '在设置中开启相册权限，即可保存这张配方卡。', confirmText: '去设置' });
    if (!choice.confirm) return;
    const settings = await wx.openSetting({});
    if (!settings.authSetting['scope.writePhotosAlbum']) return;
    await wx.saveImageToPhotosAlbum({ filePath });
  }
  wx.showToast({ title: '配方卡已存入相册', icon: 'success' });
}

Page({
  data: {
    brandAssets: {
      icon: resolveMediaUrl(BRAND_ASSETS.icon),
      wordmarkCn: resolveMediaUrl(BRAND_ASSETS.wordmarkCn),
      wordmarkEn: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    },
    recipe: null as BouquetRecipeCard | null,
    coverUrl: '', explodedUrl: '', fromSaved: false, ready: false, loggedIn: false,
    unsaved: false, saved: false, writeFailed: false, suggested: false,
    notes: [] as string[], showGreeting: false,
    history: [] as Array<{ id: string; label: string }>,
    prefChips: [] as Array<{ label: RecipePrefTag; active: boolean }>,
    undoName: '', changing: false, exporting: false, loadError: false,
    retryAction: '' as ExportAction | '',
  },
  requestedId: '',
  cards: [] as BouquetRecipeCard[],
  pendingWrite: undefined as Promise<void> | undefined,
  advisorGreeting: '',
  original: null as BouquetRecipeCard | null,
  leaving: false,
  saveOnReturn: false,
  mergeOnSave: false,
  retryAutoSave: null as BouquetRecipeCard | null,
  undoEntry: null as UndoEntry | null,
  undoTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  closed: false,
  returningFromLogin: false,

  onLoad(options: Record<string, string | undefined>) {
    this.pendingWrite = Promise.resolve();
    this.requestedId = options.bouquetId || '';
    if (options.greeting) {
      try { this.advisorGreeting = decodeURIComponent(options.greeting).slice(0, 120); }
      catch { this.advisorGreeting = ''; }
    }
    this.setData({ fromSaved: options.source === 'saved' });
    this.loadCards();
  },
  onShow() {
    if (this.returningFromLogin) {
      this.returningFromLogin = false;
      if (this.saveOnReturn) {
        this.saveOnReturn = false;
        this.resumeSave();
      } else {
        this.loadCards();
      }
    }
  },
  onUnload() {
    this.closed = true;
    if (this.data.unsaved) wx.disableAlertBeforeUnload?.({});
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
  },
  async loadCards() {
    this.setData({ ready: false, loadError: false });
    try {
      const session = await getUserSession();
      const saved = session.isLoggedIn ? await listSavedBouquets() : [];
      const id = this.requestedId || 'lychee';
      const relevant = this.data.fromSaved ? saved : saved.filter(r => r.bouquetId === id);
      const cards = await Promise.all(relevant.map(savedRecipe));
      this.cards = cards.filter((card): card is BouquetRecipeCard => !!card);
      const current = this.cards.find(card => card.bouquetId === id)
        || (this.data.fromSaved ? this.cards[0] : await getRecipeCardByBouquetId(id));
      if (this.closed) return;
      this.setData({ loggedIn: session.isLoggedIn, ready: true });
      this.display(current || null, this.data.fromSaved ? '' : this.advisorGreeting);
    } catch {
      if (!this.closed) this.setData({ loadError: true });
    }
  },
  display(savedCard: BouquetRecipeCard | null, previewGreeting = '') {
    const suggested = !!savedCard && !!previewGreeting && savedCard.greeting !== previewGreeting;
    const recipe = suggested && savedCard ? { ...savedCard, greeting: previewGreeting } : savedCard;
    this.original = recipe;
    this.retryAutoSave = null;
    this.setData({
      recipe, retryAction: '', suggested, writeFailed: false,
      saved: !!recipe && this.cards.some(item => item.bouquetId === recipe.bouquetId),
      notes: recipe ? getRecipeNotes(recipe) : [], showGreeting: !!recipe?.greeting.trim(),
      history: this.cards.map(card => ({ id: card.bouquetId, label: card.shortName })),
      coverUrl: recipe ? resolveMediaUrl(recipe.coverImageKey) : '',
      explodedUrl: resolveMediaUrl(recipe?.explodedImageKey || ''),
      prefChips: getRecipePrefOptions().map(label => ({ label, active: !!recipe?.selectedPrefs.includes(label) })),
    });
  },
  async onSwitch(e: WechatMiniprogram.BaseEvent) {
    if (this.data.changing || this.data.exporting) return;
    const id = e.currentTarget.dataset.id;
    await this.pendingWrite;
    if (this.closed || this.data.unsaved || this.data.changing || this.data.exporting) return;
    const next = this.cards.find(card => card.bouquetId === id);
    if (next) this.display(next);
  },
  onLogin() {
    this.returningFromLogin = true;
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },
  markUnsaved(unsaved: boolean) {
    if (this.data.unsaved === unsaved) return;
    this.setData({ unsaved });
    if (unsaved) wx.enableAlertBeforeUnload?.({ message: '配方尚未保存。若想保留，请先返回配方页保存。' });
    else wx.disableAlertBeforeUnload?.({});
  },
  edit(card: BouquetRecipeCard) {
    if (this.data.changing || this.data.exporting) return;
    const index = this.cards.findIndex(item => item.bouquetId === card.bouquetId);
    const suggested = this.data.suggested && this.data.recipe?.greeting === card.greeting;
    this.setData({
      recipe: card, notes: getRecipeNotes(card), showGreeting: !!card.greeting.trim(), suggested,
      prefChips: getRecipePrefOptions().map(label => ({ label, active: card.selectedPrefs.includes(label) })),
    });
    if (index < 0 || !this.data.loggedIn) {
      const base = this.original;
      this.markUnsaved(!base || card.budget !== base.budget || card.pickupTime !== base.pickupTime ||
        card.greeting !== base.greeting || card.customNote !== base.customNote ||
        card.selectedPrefs.join() !== base.selectedPrefs.join());
      return;
    }
    // 从顾问打开已有收藏时，调整预算等字段不应替换之前的贺卡。
    const toSave = suggested ? { ...card, greeting: this.cards[index].greeting } : card;
    this.retryAutoSave = null;
    this.cards[index] = toSave;
    // 同款只写入最新一次编辑，不让前一次慢请求覆盖新值。
    this.pendingWrite = (this.pendingWrite || Promise.resolve()).then(async () => {
      if (!this.cards.includes(toSave)) return;
      try {
        await updateSavedBouquetRecipe(toSave);
        if (!this.closed && this.cards[index] === toSave && this.data.recipe?.bouquetId === card.bouquetId) {
          this.setData({ writeFailed: false });
          this.markUnsaved(false);
        }
      } catch {
        if (this.closed || this.cards[index] !== toSave) return;
        this.retryAutoSave = toSave;
        this.setData({ writeFailed: true });
        this.markUnsaved(true);
        wx.showToast({ title: '未能保存，请重试', icon: 'none' });
      }
    });
  },
  async resumeSave() {
    try {
      const session = await getUserSession();
      if (this.closed || !session.isLoggedIn) return;
      this.mergeOnSave = true;
      this.setData({ loggedIn: true });
      await this.saveDraft();
    } catch {
      wx.showToast({ title: '登录状态读取失败，请重试', icon: 'none' });
    }
  },
  async saveDraft(): Promise<boolean> {
    const card = this.data.recipe;
    if (!card || this.data.changing || this.data.exporting) return false;
    if (!this.data.loggedIn) {
      this.saveOnReturn = true;
      this.onLogin();
      return false;
    }
    this.setData({ changing: true });
    try {
      await this.pendingWrite;
      // 重试自动保存时重放失败的内容。屏幕上预览的 AI 贺卡需单独确认才会写入。
      let toSave = this.retryAutoSave ?? card;
      if (this.mergeOnSave && this.original) {
        const record = (await listSavedBouquets()).find(item => item.bouquetId === card.bouquetId);
        if (record) {
          const saved = await savedRecipe(record);
          if (!saved) throw new Error('未能读取原配方');
          toSave = mergeGuestEdits(saved, this.original, card);
        }
      }
      if (this.closed) return false;
      await updateSavedBouquetRecipe(toSave, !this.data.saved);
      if (this.closed) return false;
      this.mergeOnSave = false;
      if (!this.data.saved) this.cards.push(toSave);
      else this.cards = this.cards.map(item => item.bouquetId === card.bouquetId ? toSave : item);
      this.markUnsaved(false);
      this.display(toSave, this.data.suggested ? card.greeting : '');
      wx.showToast({ title: '配方已保存至收藏', icon: 'success' });
      return true;
    } catch {
      this.setData({ writeFailed: true });
      this.markUnsaved(true);
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      return false;
    } finally {
      if (!this.closed) this.setData({ changing: false });
    }
  },
  async onBack() {
    if (this.leaving || this.data.changing || this.data.exporting) return;
    this.leaving = true;
    try {
      await this.pendingWrite;
      if (this.data.unsaved) {
        const choice = await wx.showModal({
          title: '要保留这次修改吗？',
          content: '保存后，可以在「我的」里找到这张配方卡。',
          confirmText: this.data.loggedIn ? '保存' : '登录保存', cancelText: '不保存',
        });
        if (choice.confirm && !(await this.saveDraft())) return;
        if (!choice.confirm && !choice.cancel) return;
        this.markUnsaved(false);
      }
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/tiaohua/index' }) });
    } finally {
      this.leaving = false;
    }
  },
  onTogglePref(e: WechatMiniprogram.BaseEvent) {
    const card = this.data.recipe;
    if (!card) return;
    const label = e.currentTarget.dataset.label as RecipePrefTag;
    const selectedPrefs = getRecipePrefOptions().filter(item =>
      item === label ? !card.selectedPrefs.includes(item) : card.selectedPrefs.includes(item));
    this.edit({ ...card, selectedPrefs });
  },
  onFieldInput(e: WechatMiniprogram.Input) {
    const field = e.currentTarget.dataset.field;
    if (this.data.recipe && ['budget', 'pickupTime', 'customNote', 'greeting'].includes(field)) {
      this.edit({ ...this.data.recipe, [field]: e.detail.value });
    }
  },
  clearGreeting() {
    if (this.data.recipe) this.edit({ ...this.data.recipe, greeting: '' });
  },
  async onRemove() {
    const card = this.data.recipe;
    if (!card || this.data.changing || this.data.exporting) return;
    this.setData({ changing: true });
    try {
      await this.pendingWrite;
      if (this.data.writeFailed) return;
      const saved = await removeSavedBouquet(card.bouquetId);
      if (this.closed) return;
      const index = this.cards.findIndex(item => item.bouquetId === card.bouquetId);
      this.cards.splice(index, 1);
      this.display(this.cards[Math.min(index, this.cards.length - 1)] || null);
      if (saved) {
        if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
        this.undoEntry = { saved, card, displayIndex: index };
        this.setData({ undoName: card.shortName });
        this.undoTimer = setTimeout(() => {
          this.undoEntry = null;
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
    if (!entry || this.data.changing || this.data.exporting || this.data.unsaved) return;
    this.setData({ changing: true });
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
    try {
      await this.pendingWrite;
      if (this.closed || this.data.writeFailed) return;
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
  onCopyRecipeText() {
    if (this.data.recipe) wx.setClipboardData({ data: formatRecipePlainText(this.data.recipe) });
  },
  onSave() { this.exportImage('save'); },
  onShare() { this.exportImage('share'); },
  onRetry() { if (this.data.retryAction) this.exportImage(this.data.retryAction); },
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
      const { tempFilePath } = await renderRecipeCardToTempFile(canvas, card);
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
