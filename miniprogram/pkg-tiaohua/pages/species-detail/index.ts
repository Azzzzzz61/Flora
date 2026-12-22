import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById, listBouquets } from '../../../services/bouquet';
import { listSpecies } from '../../../services/species';
import type { FlowerSpecies, StemSpec } from '../../../types/species';
import { getNavMetrics } from '../../../utils/nav';
import {
  buildCultivarSwitcherItems,
  getCultivarSiblings,
  type CultivarSwitcherItem,
} from '../../utils/cultivar-group';
import { getSpeciesPetDetail, petPillLabelOf, petToneOf, resolveSpeciesPet, type PetTone } from '../../utils/pet-safety';
import { buildStoryMistStyle, type StoryMistStyle } from '../../utils/story-mist';

type Entry = FlowerSpecies | StemSpec;

function splitLatin(raw: string): { latinName: string; cultivarCn: string } {
  const idx = raw.indexOf(' · ');
  if (idx < 0) return { latinName: raw, cultivarCn: '' };
  return { latinName: raw.slice(0, idx), cultivarCn: raw.slice(idx + 3) };
}
type DetailTab = 'story' | 'care';
type BouquetTile = { id: string; name: string; shortName: string; imageUrl: string };
interface ArchiveView {
  readonly zodiac: string;
  readonly birthMonth: string;
  readonly giftFor: readonly string[];
  readonly hasAny: boolean;
}
interface AttrView {
  readonly scent: string;
  readonly vaseLife: string;
  readonly careLevel: string;
}
interface VaseLifeView {
  readonly label: string;
  readonly value: string;
}

/** 养护期展示格式化：按绿枝/鲜切花切换标签，并去掉数值开头重复的「瓶插 / 水养」前缀 */
function formatVaseLife(raw: string, foliage: boolean): VaseLifeView {
  return {
    label: foliage ? '水养期' : '瓶插期',
    value: raw.trim().replace(/^(瓶插|水养)\s*/, ''),
  };
}

const CULTIVAR_ITEM_SIZE = 48;
const CULTIVAR_ITEM_GAP = 10;
const CULTIVAR_ITEM_STEP = CULTIVAR_ITEM_SIZE + CULTIVAR_ITEM_GAP;
const CULTIVAR_TRACK_PADDING_LEFT = 2;
const CULTIVAR_TRACK_PADDING_RIGHT = 22;
const CULTIVAR_HORIZONTAL_INSET = 32;
const CULTIVAR_FADE_THRESHOLD = 4;

function getCultivarViewportWidth(): number {
  let windowWidth = 375;
  try {
    const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : null;
    if (info && typeof info.windowWidth === 'number' && info.windowWidth > 0) {
      windowWidth = info.windowWidth;
    }
  } catch (_) {
    // 兜底默认 375px 屏宽
  }
  return Math.max(0, windowWidth - CULTIVAR_HORIZONTAL_INSET);
}

function estimateCultivarTrackWidth(count: number): number {
  if (count <= 0) return 0;
  return (
    CULTIVAR_TRACK_PADDING_LEFT +
    count * CULTIVAR_ITEM_SIZE +
    Math.max(0, count - 1) * CULTIVAR_ITEM_GAP +
    CULTIVAR_TRACK_PADDING_RIGHT
  );
}

Page({
  allSpecies: [] as FlowerSpecies[],
  speciesMap: new Map<string, FlowerSpecies>(),
  bouquets: [] as (BouquetTile & { speciesIds: readonly string[] })[],
  petFlashTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  data: {
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    species: null as Entry | null,
    activeTab: 'story' as DetailTab,
    scrolled: false,
    imageUrl: '',
    cultivarOptions: [] as CultivarSwitcherItem[],
    cultivarScrollable: false,
    cultivarScrollLeft: 0,
    cultivarScrollAnimated: false,
    cultivarFadeLeft: false,
    cultivarFadeRight: false,
    related: [] as BouquetTile[],
    foliage: false,
    months: [] as { month: number; peak: boolean; current: boolean }[],
    expanded: false,
    message: '正在加载图鉴…',
    storyQuote: '',
    storyBody: '',
    storyMist: buildStoryMistStyle(null) as StoryMistStyle,
    archive: null as ArchiveView | null,
    attrs: { scent: '', vaseLife: '', careLevel: '' } as AttrView,
    vaseLifeLabel: '',
    vaseLifeValue: '',
    showAttrStrip: false,
    seasonLabel: '',
    latinName: '',
    cultivarCn: '',
    petSafe: false,
    petLabel: '',
    petTone: 'warn' as PetTone,
    petPillLabel: '',
    petSafetyDetail: '',
    petSafetyFlash: false,
    buyingTips: [] as readonly string[],
    rescueTips: [] as readonly string[],
    careSteps: [] as readonly string[],
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      const stemMode = options.mode === 'stem';
      const [speciesList, bouquets, bouquet] = await Promise.all([
        listSpecies(),
        listBouquets(),
        stemMode ? getBouquetById(options.bouquetId || '') : Promise.resolve(null),
      ]);
      this.allSpecies = [...speciesList];
      this.speciesMap = new Map(speciesList.map((sp) => [sp.id, sp]));
      this.bouquets = bouquets.map((b) => ({
        id: b.id, name: b.name, shortName: b.shortName, speciesIds: b.speciesIds,
        imageUrl: resolveMediaUrl(b.coverImageKey),
      }));
      const entries: readonly Entry[] = stemMode ? bouquet?.stems || [] : speciesList;
      const id = stemMode ? options.stemId : options.id || options.speciesId;
      const selected = id ? entries.find((item) => item.id === id)
        : stemMode && options.speciesId
          ? entries.find((item) => 'speciesId' in item && item.speciesId === options.speciesId)
          : entries[0];
      if (!selected) {
        this.setData({ message: '未找到这份花材图鉴' });
        return;
      }
      this.showEntry(selected, false);
    } catch {
      this.setData({ message: '图鉴加载失败，请返回重试' });
    }
  },

  showEntry(entry: Entry, animateScroll = false) {
    if (this.petFlashTimer !== undefined) {
      clearTimeout(this.petFlashTimer);
      this.petFlashTimer = undefined;
    }
    let flower: FlowerSpecies | null = null;
    let stem: StemSpec | null = null;
    if ('role' in entry) {
      stem = entry;
    } else {
      flower = entry;
    }
    const isStem = Boolean(stem);
    const foliage = flower ? flower.category === 'foliage' : Boolean(stem && stem.role === 'foliage');
    const baseSpecies = stem?.speciesId ? this.speciesMap.get(stem.speciesId) : undefined;
    const source = flower || baseSpecies || null;
    const siblingTargetId = flower ? flower.id : (stem?.speciesId || baseSpecies?.id || '');
    const activeSpeciesId = siblingTargetId;
    const speciesPool = this.allSpecies.length ? this.allSpecies : Array.from(this.speciesMap.values());
    const siblings = getCultivarSiblings(speciesPool, siblingTargetId);
    const cultivarOptions = buildCultivarSwitcherItems(siblings, activeSpeciesId, resolveMediaUrl);
    const cultivarScrollable = cultivarOptions.length > 5;
    let cultivarScrollLeft = 0;
    let cultivarFadeLeft = false;
    let cultivarFadeRight = false;
    if (cultivarScrollable) {
      const viewportWidth = getCultivarViewportWidth();
      const maxScroll = Math.max(0, estimateCultivarTrackWidth(cultivarOptions.length) - viewportWidth);
      const activeIndex = Math.max(0, cultivarOptions.findIndex((item) => item.active));
      const itemCenter = CULTIVAR_TRACK_PADDING_LEFT + activeIndex * CULTIVAR_ITEM_STEP + CULTIVAR_ITEM_SIZE / 2;
      cultivarScrollLeft = Math.max(0, Math.min(maxScroll, Math.round(itemCenter - viewportWidth / 2)));
      cultivarFadeLeft = cultivarScrollLeft > CULTIVAR_FADE_THRESHOLD;
      cultivarFadeRight = cultivarScrollLeft < maxScroll - CULTIVAR_FADE_THRESHOLD;
    }
    const currentMonth = new Date().getMonth() + 1;
    const related = this.bouquets.filter((b) => isStem
      ? Boolean(stem && stem.relatedBouquetIds.includes(b.id))
      : Boolean(flower && b.speciesIds.includes(flower.id)));
    const vaseLife = formatVaseLife(entry.vaseLife, foliage);
    const careLevel = flower?.careDifficulty || stem?.careDifficulty || baseSpecies?.careDifficulty || '';
    const { latinName, cultivarCn } = splitLatin(entry.latin);
    const { label: petLabel, safe: petSafe } = resolveSpeciesPet(source, stem);
    const archiveGiftFor = source
      ? source.giftFor.map((item) => item.trim()).filter(Boolean)
      : [];
    const archiveZodiac = source?.zodiac?.trim() || '';
    const archiveBirthMonth = source?.birthMonth?.trim() || '';
    const archive: ArchiveView | null = source
      ? {
          zodiac: archiveZodiac,
          birthMonth: archiveBirthMonth,
          giftFor: archiveGiftFor,
          hasAny: Boolean(archiveGiftFor.length || archiveZodiac || archiveBirthMonth),
        }
      : null;
    const orbSource = entry.orb && entry.orb.length ? entry.orb : baseSpecies?.orb || null;
    this.setData({
      species: entry,
      expanded: false,
      foliage,
      cultivarOptions,
      cultivarScrollable,
      cultivarScrollLeft,
      cultivarScrollAnimated: animateScroll,
      cultivarFadeLeft,
      cultivarFadeRight,
      months: source ? Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        peak: source.peakMonths.includes(index + 1),
        current: currentMonth === index + 1,
      })) : [],
      imageUrl: resolveMediaUrl(entry.imageKey),
      related,
      storyQuote: flower ? flower.meaningShort : stem ? stem.meaning : '',
      storyBody: flower ? flower.story : baseSpecies ? baseSpecies.story : '',
      storyMist: buildStoryMistStyle(orbSource),
      archive,
      attrs: {
        scent: entry.scent,
        vaseLife: vaseLife.value,
        careLevel,
      },
      vaseLifeLabel: vaseLife.label,
      vaseLifeValue: vaseLife.value,
      showAttrStrip: Boolean(entry.scent || vaseLife.value || careLevel),
      seasonLabel: entry.season,
      latinName,
      cultivarCn,
      petSafe,
      petLabel,
      petTone: petToneOf(petLabel, petSafe),
      petPillLabel: petPillLabelOf(petLabel, petSafe),
      petSafetyDetail: getSpeciesPetDetail(petLabel, petSafe),
      petSafetyFlash: false,
      buyingTips: source ? source.buyingTips : [],
      rescueTips: source ? source.rescueTips : [],
      careSteps: entry.careSteps,
    });
  },

  onUnload() {
    if (this.petFlashTimer !== undefined) {
      clearTimeout(this.petFlashTimer);
      this.petFlashTimer = undefined;
    }
  },

  onPageScroll(e: WechatMiniprogram.Page.IPageScrollOption) {
    const scrolled = e.scrollTop > 8;
    if (scrolled !== this.data.scrolled) this.setData({ scrolled });
  },

  onJumpToPetSafety() {
    const scrollAndHighlight = () => {
      if (this.petFlashTimer !== undefined) clearTimeout(this.petFlashTimer);
      this.setData({ petSafetyFlash: true });
      wx.pageScrollTo({
        selector: '#pet-safety-anchor',
        offsetTop: -getNavMetrics().totalHeaderHeight - 8,
        duration: 260,
      });
      this.petFlashTimer = setTimeout(() => {
        this.petFlashTimer = undefined;
        this.setData({ petSafetyFlash: false });
      }, 900);
    };
    if (this.data.activeTab !== 'care') {
      this.setData({ activeTab: 'care' }, scrollAndHighlight);
    } else {
      scrollAndHighlight();
    }
  },

  onPreviewSpecimen() {
    const url = this.data.imageUrl;
    if (!url) return;
    wx.previewImage({ urls: [url], current: url });
  },

  onCultivarScroll(e: WechatMiniprogram.ScrollViewScroll) {
    if (!this.data.cultivarScrollable) return;
    const detail = e.detail as { scrollLeft?: number; scrollWidth?: number } | undefined;
    const scrollLeft = typeof detail?.scrollLeft === 'number' ? detail.scrollLeft : 0;
    const scrollWidth = typeof detail?.scrollWidth === 'number' && detail.scrollWidth > 0
      ? detail.scrollWidth
      : estimateCultivarTrackWidth(this.data.cultivarOptions.length);
    const maxScroll = Math.max(0, scrollWidth - getCultivarViewportWidth());
    const cultivarFadeLeft = scrollLeft > CULTIVAR_FADE_THRESHOLD;
    const cultivarFadeRight = scrollLeft < maxScroll - CULTIVAR_FADE_THRESHOLD;
    if (
      cultivarFadeLeft !== this.data.cultivarFadeLeft ||
      cultivarFadeRight !== this.data.cultivarFadeRight
    ) {
      this.setData({ cultivarFadeLeft, cultivarFadeRight });
    }
  },

  onSelectCultivar(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    const current = this.data.species;
    if (current && !('role' in current) && current.id === id) return;
    const target = this.speciesMap.get(id);
    if (!target) return;
    try {
      wx.vibrateShort({ type: 'light' });
    } catch (_) {
      // 忽略不支持轻震动的环境
    }
    this.setData({ cultivarScrollAnimated: true });
    this.showEntry(target, true);
  },

  onSwitchTab(e: WechatMiniprogram.BaseEvent) {
    const tab = (e.currentTarget.dataset as { tab?: DetailTab }).tab;
    if (!tab || tab === this.data.activeTab) return;
    this.setData({ activeTab: tab });
  },

  onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/bouquet-detail/index?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },

  onSeeAll() {
    this.setData({ expanded: !this.data.expanded });
  },

  onGoGuanghuaNotes() {
    if (!this.data.species) return;
    wx.navigateTo({
      url: '/pkg-guanghua/pages/search/index?keyword=' + encodeURIComponent(this.data.species.name),
    });
  },
});
