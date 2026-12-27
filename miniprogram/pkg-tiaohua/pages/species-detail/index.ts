import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById, getBouquetSummaries, listBouquetsBySpecies } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import {
  getSpeciesById,
  listCultivarSiblingsBySpeciesId,
  listSpeciesPage,
} from '../../../services/species';
import type { FlowerSpecies, SpeciesSummary, StemSpec } from '../../../types/species';
import { getNavMetrics } from '../../../utils/nav';
import { buildCultivarSwitcherItems, type CultivarSwitcherItem } from '../../utils/cultivar-group';
import { getSpeciesPetDetail, petPillLabelOf, petToneOf, resolveSpeciesPet, type PetTone } from '../../utils/pet-safety';
import { buildStoryMistStyle, type StoryMistStyle } from '../../utils/story-mist';

type Entry = FlowerSpecies | StemSpec;

function splitLatin(raw: string): { latinName: string; cultivarCn: string } {
  const idx = raw.indexOf(' · ');
  if (idx < 0) return { latinName: raw, cultivarCn: '' };
  return { latinName: raw.slice(0, idx), cultivarCn: raw.slice(idx + 3) };
}

type DetailTab = 'story' | 'care';
type BouquetTile = { id: string; name: string; shortName: string; imageUrl: string; fallbackImageUrl: string };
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
  } catch {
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
  requestSeq: 0,
  speciesMap: new Map<string, FlowerSpecies>(),
  detailCache: new Map<string, FlowerSpecies>(),
  siblings: [] as SpeciesSummary[],
  petFlashTimer: undefined as ReturnType<typeof setTimeout> | undefined,

  data: {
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
    const seq = ++this.requestSeq;
    try {
      const stemMode = options.mode === 'stem';
      if (stemMode) {
        const bouquet = await getBouquetById(options.bouquetId || '');
        if (seq !== this.requestSeq) return;
        const entries = bouquet?.stems || [];
        const selected = options.stemId
          ? entries.find((item) => item.id === options.stemId)
          : options.speciesId
            ? entries.find((item) => item.speciesId === options.speciesId)
            : entries[0];
        if (!selected) {
          this.setData({ message: '未找到这份花材图鉴' });
          return;
        }
        const baseSpeciesId = selected.speciesId || options.speciesId || '';
        const [baseSpecies, siblings, relatedMap] = await Promise.all([
          baseSpeciesId ? getSpeciesById(baseSpeciesId).catch(() => null) : Promise.resolve(null),
          baseSpeciesId ? listCultivarSiblingsBySpeciesId(baseSpeciesId).catch(() => []) : Promise.resolve([]),
          selected.relatedBouquetIds.length
            ? getBouquetSummaries(selected.relatedBouquetIds).catch(() => new Map())
            : Promise.resolve(new Map()),
        ]);
        if (seq !== this.requestSeq) return;
        if (baseSpecies) this.detailCache.set(baseSpecies.id, baseSpecies);
        this.siblings = siblings;
        const related: BouquetTile[] = selected.relatedBouquetIds
          .map((id) => relatedMap.get(id))
          .filter((b): b is NonNullable<typeof b> => Boolean(b))
          .map((b) => ({
            id: b.id,
            name: b.name,
            shortName: b.shortName,
            imageUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
            fallbackImageUrl: resolveMediaUrl(b.coverImageKey),
          }));
        this.showEntry(selected, baseSpecies, related, false);
        return;
      }

      let targetId = options.id || options.speciesId || '';
      if (!targetId) {
        const firstPage = await listSpeciesPage({}, null, 1);
        targetId = firstPage.items[0]?.id || '';
      }
      if (!targetId) {
        this.setData({ message: '未找到这份花材图鉴' });
        return;
      }
      const [detail, siblings, relatedList] = await Promise.all([
        getSpeciesById(targetId),
        listCultivarSiblingsBySpeciesId(targetId).catch(() => []),
        listBouquetsBySpecies(targetId, 30).catch(() => []),
      ]);
      if (seq !== this.requestSeq) return;
      if (!detail) {
        this.setData({ message: '未找到这份花材图鉴' });
        return;
      }
      this.detailCache.set(detail.id, detail);
      this.siblings = siblings;
      const related: BouquetTile[] = relatedList.map((b) => ({
        id: b.id,
        name: b.name,
        shortName: b.shortName,
        imageUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
        fallbackImageUrl: resolveMediaUrl(b.coverImageKey),
      }));
      this.showEntry(detail, detail, related, false);
    } catch {
      if (seq === this.requestSeq) {
        this.setData({ message: '图鉴加载失败，请返回重试' });
      }
    }
  },

  showEntry(
    entry: Entry,
    baseSpecies: FlowerSpecies | null = null,
    related: BouquetTile[] = [],
    animateScroll = false,
  ) {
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
    const foliage = flower ? flower.category === 'foliage' : Boolean(stem && stem.role === 'foliage');
    const resolvedBase = baseSpecies || (stem?.speciesId ? this.speciesMap?.get(stem.speciesId) || null : null);
    const source = flower || resolvedBase || null;
    const activeSpeciesId = flower ? flower.id : (stem?.speciesId || resolvedBase?.id || '');
    const cultivarOptions = buildCultivarSwitcherItems(this.siblings, activeSpeciesId, resolveMediaUrl);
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
    const vaseLife = formatVaseLife(entry.vaseLife, foliage);
    const careLevel = flower?.careDifficulty || stem?.careDifficulty || resolvedBase?.careDifficulty || '';
    const { latinName, cultivarCn } = splitLatin(entry.latin);
    const rawPet = resolveSpeciesPet(source, stem);
    const degradedHidePositive = isCatalogDegraded() && rawPet.safe;
    const petSafe = degradedHidePositive ? false : rawPet.safe;
    const petLabel = degradedHidePositive ? '目录待更新，安全标签暂未核验' : rawPet.label;

    const archiveGiftFor = source ? source.giftFor.map((item) => item.trim()).filter(Boolean) : [];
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
    const orbSource = entry.orb && entry.orb.length ? entry.orb : resolvedBase?.orb || null;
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
      months: source
        ? Array.from({ length: 12 }, (_, index) => ({
            month: index + 1,
            peak: source.peakMonths.includes(index + 1),
            current: currentMonth === index + 1,
          }))
        : [],
      // 单花标本主图与预览强制高清 960px JPG
      imageUrl: resolveMediaUrl(entry.imageKey),
      related,
      storyQuote: flower ? flower.meaningShort : stem ? stem.meaning : '',
      storyBody: flower ? flower.story : resolvedBase ? resolvedBase.story : '',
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
      petPillLabel: degradedHidePositive ? '待更新' : petPillLabelOf(petLabel, petSafe),
      petSafetyDetail: degradedHidePositive
        ? '目录待更新，暂时停用养宠友好结论，请联网刷新后再确认。'
        : getSpeciesPetDetail(petLabel, petSafe),
      petSafetyFlash: false,
      buyingTips: source ? source.buyingTips : [],
      rescueTips: source ? source.rescueTips : [],
      careSteps: entry.careSteps,
    });
  },

  onUnload() {
    this.requestSeq += 1;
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
    if (cultivarFadeLeft !== this.data.cultivarFadeLeft || cultivarFadeRight !== this.data.cultivarFadeRight) {
      this.setData({ cultivarFadeLeft, cultivarFadeRight });
    }
  },

  async onSelectCultivar(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    const current = this.data.species;
    if (current && !('role' in current) && current.id === id) return;
    const seq = ++this.requestSeq;
    try {
      wx.vibrateShort({ type: 'light' });
    } catch {
      // 忽略不支持轻震动的环境
    }
    this.setData({ cultivarScrollAnimated: true });
    try {
      const cached = this.detailCache.get(id);
      const [target, relatedList] = await Promise.all([
        cached ? Promise.resolve(cached) : getSpeciesById(id),
        listBouquetsBySpecies(id, 30).catch(() => []),
      ]);
      if (seq !== this.requestSeq || !target) return;
      this.detailCache.set(target.id, target);
      const related: BouquetTile[] = relatedList.map((b) => ({
        id: b.id,
        name: b.name,
        shortName: b.shortName,
        imageUrl: resolveMediaUrl(b.thumbImageKey || b.coverImageKey),
        fallbackImageUrl: resolveMediaUrl(b.coverImageKey),
      }));
      this.showEntry(target, target, related, true);
    } catch {
      // 忽略切换失败
    }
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
});
