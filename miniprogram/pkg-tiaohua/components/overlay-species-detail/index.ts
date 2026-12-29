import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById, getBouquetSummaries, listBouquetsBySpecies } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import {
  getSpeciesById,
  listCultivarSiblingsBySpeciesId,
  listSpeciesPage,
} from '../../../services/species';
import type { FlowerSpecies, SpeciesSummary, StemSpec } from '../../../types/species';
import { openFloraRoute, type OverlaySeed } from '../../../utils/overlay-stack';
import { buildCultivarSwitcherItems, type CultivarSwitcherItem } from '../../utils/cultivar-group';
import {
  buildInitialScrollPatch,
  handleMediaListError,
  handleMediaListRetry,
  notifyOverlayReady,
  OVERLAY_TOP_PROPERTIES,
  splitLatin,
  syncOverlayScroll,
  triggerOverlayClose,
} from '../../utils/overlay-common';
import { getSpeciesPetDetail, petPillLabelOf, petToneOf, resolveSpeciesPet, type PetTone } from '../../utils/pet-safety';
import { buildStoryMistStyle, type StoryMistStyle } from '../../utils/story-mist';

type Entry = FlowerSpecies | StemSpec;

type DetailTab = 'story' | 'care';
type BouquetTile = {
  id: string;
  name: string;
  shortName: string;
  imageUrl: string;
  primaryImageUrl: string;
  fallbackImageUrl: string;
  detailKey?: string;
  fallbackUsed?: boolean;
  imageError?: boolean;
  retryTick?: number;
};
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
const NAV_TITLE_REVEAL_SCROLL_TOP = 270;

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

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    ...OVERLAY_TOP_PROPERTIES,
    speciesId: { type: String, value: '' },
    mode: { type: String, value: '' },
    bouquetId: { type: String, value: '' },
    stemId: { type: String, value: '' },
    seed: { type: Object, value: {} as OverlaySeed },
  },

  data: {
    _requestSeq: 0,
    _relatedSeq: 0,
    _relatedQuery: null as { readonly mode: 'species'; readonly speciesId: string } | { readonly mode: 'ids'; readonly ids: readonly string[] } | null,
    _speciesMap: null as Map<string, FlowerSpecies> | null,
    _detailCache: null as Map<string, FlowerSpecies> | null,
    _siblings: [] as SpeciesSummary[],
    _petFlashTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    species: null as Entry | null,
    seedCoverUrl: '',
    seedName: '',
    seedMeaningShort: '',
    hdImageReady: false,
    activeTab: 'story' as DetailTab,
    scrolled: false,
    showNavTitle: false,
    navTitle: '',
    scrollTarget: 0,
    scrollIntoViewId: '',
    scrollAnimated: false,
    imageUrl: '',
    specimenError: false,
    specimenRetryTick: 0,
    cultivarOptions: [] as CultivarSwitcherItem[],
    cultivarScrollable: false,
    cultivarScrollLeft: 0,
    cultivarScrollAnimated: false,
    cultivarFadeLeft: false,
    cultivarFadeRight: false,
    related: [] as BouquetTile[],
    relatedLoading: false,
    relatedFailed: false,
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

  lifetimes: {
    attached() {
      this.data._speciesMap = new Map<string, FlowerSpecies>();
      this.data._detailCache = new Map<string, FlowerSpecies>();
      const seed = (this.properties.seed || {}) as OverlaySeed;
      const { top, patch: initPatch } = buildInitialScrollPatch(this.properties.initialScrollTop, 8);
      if (top > NAV_TITLE_REVEAL_SCROLL_TOP) initPatch.showNavTitle = true;
      if (seed.coverUrl || seed.name || seed.shortName || seed.meaningShort || seed.subtitle) {
        const seedName = seed.name || seed.shortName || '';
        initPatch.seedCoverUrl = seed.coverUrl || '';
        initPatch.seedName = seedName;
        initPatch.navTitle = seedName;
        initPatch.seedMeaningShort = seed.meaningShort || seed.subtitle || '';
        if (seed.meaningShort) initPatch.storyQuote = seed.meaningShort;
      }
      if (Object.keys(initPatch).length) this.setData(initPatch);
      notifyOverlayReady(this);
      this.loadSpecies({
        id: this.properties.speciesId,
        speciesId: this.properties.speciesId,
        mode: this.properties.mode,
        bouquetId: this.properties.bouquetId,
        stemId: this.properties.stemId,
      });
    },

    detached() {
      this.data._requestSeq += 1;
      this.data._relatedSeq += 1;
      if (this.data._petFlashTimer !== undefined) {
        clearTimeout(this.data._petFlashTimer);
        this.data._petFlashTimer = undefined;
      }
    },
  },

  methods: {
    ensureMaps() {
      if (!this.data._speciesMap) this.data._speciesMap = new Map<string, FlowerSpecies>();
      if (!this.data._detailCache) this.data._detailCache = new Map<string, FlowerSpecies>();
    },

    async loadSpecies(options: Record<string, string | undefined> = {}) {
      this.ensureMaps();
      const seq = ++this.data._requestSeq;
      try {
        const stemMode = options.mode === 'stem';
        if (stemMode) {
          const bouquet = await getBouquetById(options.bouquetId || '');
          if (seq !== this.data._requestSeq) return;
          const entries = bouquet?.stems || [];
          const selected = options.stemId
            ? entries.find((item) => item.id === options.stemId)
            : options.speciesId
              ? entries.find((item) => item.speciesId === options.speciesId)
              : entries[0];
          if (!selected) {
            this.setData({ message: '未找到这份花材图鉴', seedCoverUrl: '', seedName: '', seedMeaningShort: '' });
            return;
          }
          const baseSpeciesId = selected.speciesId || options.speciesId || '';
          this.data._siblings = [];
          this.data._relatedQuery = { mode: 'ids', ids: selected.relatedBouquetIds };
          // 阶段 1：先渲染主图与保守档案（baseSpecies 安全证据未到前绝不提前展示猫狗友好）
          this.showEntry(selected, null, [], false, Boolean(baseSpeciesId));

          // 阶段 2：并行后补 baseSpecies 安全证据、同属切换器与关联花束
          const baseTask = (async () => {
            const [baseSpecies, siblings] = await Promise.all([
              baseSpeciesId ? getSpeciesById(baseSpeciesId).catch(() => null) : Promise.resolve(null),
              baseSpeciesId ? listCultivarSiblingsBySpeciesId(baseSpeciesId).catch(() => []) : Promise.resolve([]),
            ]);
            if (seq !== this.data._requestSeq) return;
            if (baseSpecies) this.data._detailCache?.set(baseSpecies.id, baseSpecies);
            this.data._siblings = siblings;
            this.showEntry(selected, baseSpecies, this.data.related, false, false);
          })();
          const relatedTask = this.loadRelatedBouquets(this.data._relatedQuery, seq);
          await Promise.allSettled([baseTask, relatedTask]);
          return;
        }

        let targetId = options.id || options.speciesId || '';
        if (!targetId) {
          const firstPage = await listSpeciesPage({}, null, 1);
          targetId = firstPage.items[0]?.id || '';
        }
        if (!targetId) {
          this.setData({ message: '未找到这份花材图鉴', seedCoverUrl: '', seedName: '', seedMeaningShort: '' });
          return;
        }
        // 阶段 1：核心单花档案优先上屏
        const detail = await getSpeciesById(targetId);
        if (seq !== this.data._requestSeq) return;
        if (!detail) {
          this.setData({ message: '未找到这份花材图鉴', seedCoverUrl: '', seedName: '', seedMeaningShort: '' });
          return;
        }
        this.data._detailCache?.set(detail.id, detail);
        this.data._siblings = [];
        this.data._relatedQuery = { mode: 'species', speciesId: targetId };
        this.showEntry(detail, detail, [], false, false);

        // 阶段 2：异步并行后补同属品种切换器与关联花束
        const siblingsTask = (async () => {
          const siblings = await listCultivarSiblingsBySpeciesId(targetId).catch(() => []);
          if (seq !== this.data._requestSeq) return;
          this.data._siblings = siblings;
          this.applyCultivarSwitcher(detail.id, false);
        })();
        const relatedTask = this.loadRelatedBouquets(this.data._relatedQuery, seq);
        await Promise.allSettled([siblingsTask, relatedTask]);
      } catch {
        if (seq === this.data._requestSeq) {
          this.setData({ message: '图鉴加载失败，请返回重试', seedCoverUrl: '', seedName: '', seedMeaningShort: '' });
        }
      }
    },

    applyCultivarSwitcher(activeSpeciesId: string, animateScroll: boolean) {
      const cultivarOptions = buildCultivarSwitcherItems(this.data._siblings, activeSpeciesId, resolveMediaUrl);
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
      this.setData({
        cultivarOptions,
        cultivarScrollable,
        cultivarScrollLeft,
        cultivarScrollAnimated: animateScroll,
        cultivarFadeLeft,
        cultivarFadeRight,
      });
    },

    async loadRelatedBouquets(
      query: { readonly mode: 'species'; readonly speciesId: string } | { readonly mode: 'ids'; readonly ids: readonly string[] },
      reqSeq?: number,
    ) {
      const expectedReqSeq = reqSeq ?? this.data._requestSeq;
      const relSeq = ++this.data._relatedSeq;
      this.setData({ relatedLoading: true, relatedFailed: false });
      try {
        let related: BouquetTile[] = [];
        if (query.mode === 'ids') {
          if (query.ids.length > 0) {
            const relatedMap = await getBouquetSummaries(query.ids);
            related = query.ids
              .map((id) => relatedMap.get(id))
              .filter((b): b is NonNullable<typeof b> => Boolean(b))
              .map((b) => {
                const primaryImageUrl = resolveMediaUrl(b.thumbImageKey || b.coverImageKey);
                return {
                  id: b.id,
                  name: b.name,
                  shortName: b.shortName,
                  imageUrl: primaryImageUrl,
                  primaryImageUrl,
                  fallbackImageUrl: resolveMediaUrl(b.coverImageKey),
                  detailKey: b.detailKey || '',
                };
              });
          }
        } else {
          const relatedList = await listBouquetsBySpecies(query.speciesId, 30);
          related = relatedList.map((b) => {
            const primaryImageUrl = resolveMediaUrl(b.thumbImageKey || b.coverImageKey);
            return {
              id: b.id,
              name: b.name,
              shortName: b.shortName,
              imageUrl: primaryImageUrl,
              primaryImageUrl,
              fallbackImageUrl: resolveMediaUrl(b.coverImageKey),
              detailKey: b.detailKey || '',
            };
          });
        }
        if (expectedReqSeq !== this.data._requestSeq || relSeq !== this.data._relatedSeq) return;
        this.setData({ related, relatedLoading: false, relatedFailed: false });
      } catch {
        if (expectedReqSeq !== this.data._requestSeq || relSeq !== this.data._relatedSeq) return;
        this.setData({ relatedLoading: false, relatedFailed: true });
      }
    },

    onRetryRelated() {
      if (!this.data._relatedQuery) return Promise.resolve();
      return this.loadRelatedBouquets(this.data._relatedQuery, this.data._requestSeq);
    },

    showEntry(
      entry: Entry,
      baseSpecies: FlowerSpecies | null = null,
      related: BouquetTile[] = [],
      animateScroll = false,
      conservativePending = false,
    ) {
      if (this.data._petFlashTimer !== undefined) {
        clearTimeout(this.data._petFlashTimer);
        this.data._petFlashTimer = undefined;
      }
      let flower: FlowerSpecies | null = null;
      let stem: StemSpec | null = null;
      if ('role' in entry) {
        stem = entry;
      } else {
        flower = entry;
      }
      const foliage = flower ? flower.category === 'foliage' : Boolean(stem && stem.role === 'foliage');
      const resolvedBase = baseSpecies || (stem?.speciesId ? this.data._speciesMap?.get(stem.speciesId) || null : null);
      const source = flower || resolvedBase || null;
      const activeSpeciesId = flower ? flower.id : (stem?.speciesId || resolvedBase?.id || '');
      const cultivarOptions = buildCultivarSwitcherItems(this.data._siblings, activeSpeciesId, resolveMediaUrl);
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
      const hidePositive = (isCatalogDegraded() || conservativePending) && rawPet.safe;
      const petSafe = hidePositive ? false : rawPet.safe;
      const petLabel = conservativePending && rawPet.safe
        ? '安全信息核验中，暂按猫狗慎用显示'
        : isCatalogDegraded() && rawPet.safe
          ? '目录待更新，安全标签暂未核验'
          : rawPet.label;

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
      const hdImageUrl = resolveMediaUrl(entry.imageKey);
      const isInitialForSeed = Boolean(this.data.seedCoverUrl && (!this.data.species || this.data.species.id === entry.id));
      const sameAsSeed = isInitialForSeed && hdImageUrl === this.data.seedCoverUrl;
      this.setData({
        species: entry,
        navTitle: entry.name || '',
        expanded: false,
        foliage,
        specimenError: false,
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
        // 单花标本主图与预览强制高清 960px JPG；不同源时静默叠层替换，零解码闪烁
        imageUrl: hdImageUrl,
        ...(isInitialForSeed ? {} : { seedCoverUrl: '' }),
        hdImageReady: !isInitialForSeed || sameAsSeed,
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
        petPillLabel: hidePositive ? (conservativePending ? '核验中' : '待更新') : petPillLabelOf(petLabel, petSafe),
        petSafetyDetail: conservativePending && rawPet.safe
          ? '正在核验完整植物安全档案，核验前按猫狗慎用保守提示。'
          : isCatalogDegraded() && rawPet.safe
            ? '目录待更新，暂时停用养宠友好结论，请联网刷新后再确认。'
            : getSpeciesPetDetail(petLabel, petSafe),
        petSafetyFlash: false,
        buyingTips: source ? source.buyingTips : [],
        rescueTips: source ? source.rescueTips : [],
        careSteps: entry.careSteps,
      });
    },

    onBack() {
      triggerOverlayClose(this);
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      const top = syncOverlayScroll(this, e, 8);
      const showNavTitle = top > NAV_TITLE_REVEAL_SCROLL_TOP;
      if (showNavTitle !== this.data.showNavTitle) this.setData({ showNavTitle });
    },

    onJumpToPetSafety() {
      const scrollAndHighlight = () => {
        if (this.data._petFlashTimer !== undefined) clearTimeout(this.data._petFlashTimer);
        this.setData({ scrollIntoViewId: '', scrollAnimated: true, petSafetyFlash: true }, () => {
          this.setData({ scrollIntoViewId: 'pet-safety-anchor' });
        });
        this.data._petFlashTimer = setTimeout(() => {
          this.data._petFlashTimer = undefined;
          this.setData({ petSafetyFlash: false, scrollIntoViewId: '' });
        }, 900);
      };
      if (this.data.activeTab !== 'care') {
        this.setData({ activeTab: 'care' }, scrollAndHighlight);
      } else {
        scrollAndHighlight();
      }
    },

    onPreviewSpecimen() {
      const url = this.data.imageUrl || this.data.seedCoverUrl;
      if (!url || this.data.specimenError) return;
      wx.previewImage({ urls: [url], current: url });
    },

    onSpecimenImageLoad() {
      if (!this.data.hdImageReady || this.data.seedCoverUrl) {
        this.setData({ hdImageReady: true, seedCoverUrl: '' });
      }
    },

    onSpecimenImageError() {
      this.setData({ specimenError: true });
    },

    onRetrySpecimenImage() {
      this.setData({ specimenError: false, specimenRetryTick: this.data.specimenRetryTick + 1 });
    },

    onRelatedImageError(e: WechatMiniprogram.BaseEvent) {
      handleMediaListError(this, 'related', this.data.related, e.currentTarget.dataset as { id?: string; index?: number });
    },

    onRetryRelatedImage(e: WechatMiniprogram.BaseEvent) {
      handleMediaListRetry(this, 'related', this.data.related, (e.currentTarget.dataset as { id?: string }).id);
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
      this.ensureMaps();
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const current = this.data.species;
      if (current && !('role' in current) && current.id === id) return;
      const seq = ++this.data._requestSeq;
      try {
        wx.vibrateShort({ type: 'light' });
      } catch {
        // 忽略不支持轻震动的环境
      }
      this.setData({ cultivarScrollAnimated: true });
      try {
        const cached = this.data._detailCache?.get(id);
        const target = cached || (await getSpeciesById(id));
        if (seq !== this.data._requestSeq || !target) return;
        this.data._detailCache?.set(target.id, target);
        this.data._relatedQuery = { mode: 'species', speciesId: target.id };
        this.showEntry(target, target, [], true, false);
        await this.loadRelatedBouquets(this.data._relatedQuery, seq);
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
      const id = String((e.currentTarget.dataset as { id?: string }).id || '');
      if (!id) return;
      const tile = this.data.related.find((r) => r.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        tile
          ? {
              coverUrl: tile.imageUrl,
              hdCoverUrl: tile.fallbackImageUrl,
              detailKey: tile.detailKey,
              name: tile.name,
              shortName: tile.shortName,
            }
          : undefined,
      );
    },

    onSeeAll() {
      this.setData({ expanded: !this.data.expanded });
    },
  },
});
