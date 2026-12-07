import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getRecipeCardByBouquetId, getRecipePrefOptions } from '../../../services/bouquet';
import { getUserSession, listSavedBouquets, updateSavedBouquetRecipe, removeSavedBouquet,
  restoreSavedBouquet, type RemovedSavedBouquet } from '../../../services/user';
import type { BouquetRecipeCard, RecipePrefTag } from '../../../types/bouquet';
import { formatRecipePlainText, renderRecipeCardToTempFile } from '../../../utils/recipe-canvas';

type ExportAction = 'save' | 'share';
interface UndoEntry {
  saved: RemovedSavedBouquet;
  card: BouquetRecipeCard;
  displayIndex: number;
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
    history: [] as Array<{ id: string; label: string }>,
    prefChips: [] as Array<{ label: RecipePrefTag; active: boolean }>,
    undoName: '', changing: false, exporting: false, loadError: false,
    retryAction: '' as ExportAction | '',
  },
  requestedId: '',
  cards: [] as BouquetRecipeCard[],
  pendingWrite: Promise.resolve(),
  undoEntry: null as UndoEntry | null,
  undoTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  closed: false,
  returningFromLogin: false,

  onLoad(options: Record<string, string | undefined>) {
    this.pendingWrite = Promise.resolve();
    this.requestedId = options.bouquetId || '';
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
  async loadCards() {
    this.setData({ ready: false, loadError: false });
    try {
      const session = await getUserSession();
      const saved = session.isLoggedIn ? await listSavedBouquets() : [];
      const id = this.requestedId || 'lychee';
      const relevant = this.data.fromSaved ? saved : saved.filter(r => r.bouquetId === id);
      const cards = await Promise.all(relevant.map(r => getRecipeCardByBouquetId(r.bouquetId, {
        selectedPrefs: r.selectedPrefs, customNote: r.customNote, greeting: r.customGreeting,
      })));
      this.cards = cards.filter((card): card is BouquetRecipeCard => !!card);
      const current = this.cards.find(card => card.bouquetId === id)
        || (this.data.fromSaved ? this.cards[0] : await getRecipeCardByBouquetId(id));
      if (this.closed) return;
      this.setData({ loggedIn: session.isLoggedIn, ready: true });
      this.display(current || null);
    } catch {
      if (!this.closed) this.setData({ loadError: true });
    }
  },
  display(recipe: BouquetRecipeCard | null) {
    this.setData({
      recipe, retryAction: '',
      history: this.cards.map(card => ({ id: card.bouquetId, label: card.shortName })),
      coverUrl: recipe ? resolveMediaUrl(recipe.coverImageKey) : '',
      explodedUrl: resolveMediaUrl(recipe?.explodedImageKey || ''),
      prefChips: getRecipePrefOptions().map(label => ({ label, active: !!recipe?.selectedPrefs.includes(label) })),
    });
  },
  onSwitch(e: WechatMiniprogram.BaseEvent) {
    if (this.data.changing || this.data.exporting) return;
    const next = this.cards.find(card => card.bouquetId === e.currentTarget.dataset.id);
    if (next) this.display(next);
  },
  onLogin() {
    this.returningFromLogin = true;
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },
  edit(card: BouquetRecipeCard) {
    if (this.data.changing || this.data.exporting) return;
    const index = this.cards.findIndex(item => item.bouquetId === card.bouquetId);
    this.setData({
      recipe: card,
      prefChips: getRecipePrefOptions().map(label => ({ label, active: card.selectedPrefs.includes(label) })),
    });
    if (index < 0 || !this.data.loggedIn) return;
    this.cards[index] = card;
    // Serialize snapshots so a slow earlier request cannot overwrite the latest note.
    this.pendingWrite = this.pendingWrite.then(async () => {
      if (!this.cards.includes(card)) return;
      await updateSavedBouquetRecipe(card.bouquetId, card);
    }).catch(() => { wx.showToast({ title: '备注与偏好保存失败，请重新编辑', icon: 'none' }); });
  },
  onTogglePref(e: WechatMiniprogram.BaseEvent) {
    const card = this.data.recipe;
    if (!card) return;
    const label = e.currentTarget.dataset.label as RecipePrefTag;
    const selectedPrefs = getRecipePrefOptions().filter(item =>
      item === label ? !card.selectedPrefs.includes(item) : card.selectedPrefs.includes(item));
    this.edit({ ...card, selectedPrefs });
  },
  onNoteInput(e: WechatMiniprogram.Input) {
    if (this.data.recipe) this.edit({ ...this.data.recipe, customNote: e.detail.value });
  },
  async onRemove() {
    const card = this.data.recipe;
    if (!card || this.data.changing || this.data.exporting) return;
    this.setData({ changing: true });
    try {
      await this.pendingWrite;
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
    if (!entry || this.data.changing) return;
    this.setData({ changing: true });
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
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
