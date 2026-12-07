import { BRAND_ASSETS, resolveMediaUrl } from '../../../config/media';
import { getRecipeCardByBouquetId, getRecipePrefOptions } from '../../../services/bouquet';
import { listSavedBouquets, updateSavedBouquetRecipe } from '../../../services/user';
import type { BouquetRecipeCard, RecipePrefTag } from '../../../types/bouquet';
import { formatRecipePlainText } from '../../../utils/recipe-canvas';

interface PrefChipView {
  readonly label: RecipePrefTag;
  readonly active: boolean;
}

Page({
  data: {
    brandAssets: BRAND_ASSETS,
    recipe: null as BouquetRecipeCard | null,
    coverUrl: '',
    explodedUrl: '',
    selectedPrefs: ['允许当日同色系微调'] as RecipePrefTag[],
    prefChips: [] as PrefChipView[],
    customNote: '',
    fromSaved: false,
  },

  async onLoad(options: Record<string, string | undefined>) {
    const bouquetId = options.bouquetId || 'lychee';
    const fromSaved = options.source === 'saved';
    const savedList = await listSavedBouquets();
    const savedRecord = savedList.find((r) => r.bouquetId === bouquetId);

    const recipe = await getRecipeCardByBouquetId(bouquetId, {
      selectedPrefs: savedRecord?.selectedPrefs,
      customNote: savedRecord?.customNote,
      greeting: savedRecord?.customGreeting,
    });
    if (!recipe) {
      return;
    }

    const selectedPrefs = [...recipe.selectedPrefs];
    this.setData({
      recipe,
      coverUrl: resolveMediaUrl(recipe.coverImageKey),
      explodedUrl: recipe.explodedImageKey ? resolveMediaUrl(recipe.explodedImageKey) : '',
      selectedPrefs,
      prefChips: this.buildPrefChips(selectedPrefs),
      customNote: recipe.customNote,
      fromSaved,
    });
  },

  buildPrefChips(selected: readonly RecipePrefTag[]): PrefChipView[] {
    return getRecipePrefOptions().map((label) => ({
      label,
      active: selected.includes(label),
    }));
  },

  async persistIfSaved() {
    if (!this.data.fromSaved || !this.data.recipe) {
      return;
    }
    await updateSavedBouquetRecipe(this.data.recipe.bouquetId, {
      selectedPrefs: this.data.selectedPrefs,
      customNote: this.data.customNote,
    });
  },

  onTogglePref(e: WechatMiniprogram.BaseEvent) {
    const label = (e.currentTarget.dataset as { label?: RecipePrefTag }).label;
    if (!label) {
      return;
    }
    const next = [...this.data.selectedPrefs];
    const idx = next.indexOf(label);
    if (idx >= 0) {
      next.splice(idx, 1);
    } else {
      next.push(label);
    }
    this.setData(
      {
        selectedPrefs: next,
        prefChips: this.buildPrefChips(next),
      },
      () => {
        this.persistIfSaved();
      }
    );
  },

  onNoteInput(e: WechatMiniprogram.Input) {
    this.setData({ customNote: e.detail.value }, () => {
      this.persistIfSaved();
    });
  },

  onCopyRecipeText() {
    if (!this.data.recipe) {
      return;
    }
    const text = formatRecipePlainText({
      ...this.data.recipe,
      selectedPrefs: this.data.selectedPrefs,
      customNote: this.data.customNote,
    });
    wx.setClipboardData({
      data: text,
      success() {
        wx.showToast({ title: '配方清单已复制，可贴给花店', icon: 'none' });
      },
    });
  },

  onShareToFlorist() {
    wx.showToast({
      title: 'Canvas 2D 高清出图将在 M1-04 接入，已先为你备好清单',
      icon: 'none',
    });
    this.onCopyRecipeText();
  },
});
