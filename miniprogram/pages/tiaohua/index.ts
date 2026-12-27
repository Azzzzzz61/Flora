import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { TIAOHUA_KING_ICONS, resolveMediaUrl, type TiaohuaKingKey } from '../../config/media';
import { getHeaderLayout } from '../../utils/catalog-header';
import {
  buildSplashMistStyles,
  consumeReplaySplashRequest,
  consumeStartupSplashMode,
  SPLASH_DURATIONS,
  type SplashPhase,
} from '../../utils/splash';
import { getTabMist } from '../../utils/tab-mist';
import { getSeasonMeta } from '../../config/seasons';
import { getFormTabs, listBouquets, rankBouquetsForShelf } from '../../services/bouquet';
import { listSpecies } from '../../services/species';
import type { BouquetItem, BouquetFormFilter } from '../../types/bouquet';
import type { FlowerSpecies } from '../../types/species';
import { toCard, type BouquetCard } from '../../components/bouquet-card/model';

interface KingTabView {
  readonly key: TiaohuaKingKey;
  readonly label: string;
  readonly icon: string;
}

interface TabBarSyncTarget {
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
  setHidden?: (hidden: boolean, durationMs?: number) => void;
}

const KING_TABS: readonly { readonly key: TiaohuaKingKey; readonly label: string }[] = [
  { key: 'hot', label: '热门款式' },
  { key: 'season', label: '当季主花' },
  { key: 'gift', label: '送礼精选' },
  { key: 'daily', label: '日常轻束' },
  { key: 'pet', label: '养宠友好' },
];

const KING_TAB_VIEWS: readonly KingTabView[] = KING_TABS.map((tab) => ({
  ...tab,
  icon: resolveMediaUrl(TIAOHUA_KING_ICONS[tab.key]),
}));

const SEASON_MONTHS: Record<SeasonKey, readonly number[]> = {
  spring: [3, 4, 5],
  summer: [6, 7, 8],
  autumn: [9, 10, 11],
  winter: [12, 1, 2],
};

const HOT_BADGE_PATTERN = /爆款|人气|热推|热选/;
const GIFT_BADGE_PATTERN = /礼|生日|送|闺蜜/;

const RESET_DURATION = 180;

Page({
  catalog: [] as BouquetItem[],
  speciesMap: new Map<string, FlowerSpecies>(),
  currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
  lastScrollTop: 0,
  resetTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  data: {
    ...getHeaderLayout(),
    ...getTabMist(),
    navSolid: false,
    seasonClass: '',
    loadFailed: false,
    catalogReady: false,
    formTabs: getFormTabs(),
    kingTabs: KING_TAB_VIEWS,
    scrollIntoTabId: '',
    activeForm: 'all' as BouquetFormFilter,
    activeKing: '' as TiaohuaKingKey | '',
    bouquets: [] as BouquetCard[],
    splashVisible: false,
    splashPhase: 'idle' as SplashPhase,
    splashMode: 'full' as 'full' | 'short',
    splashSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    splashKey: 0,
    splashSkipExit: false,
    splashRevealMs: SPLASH_DURATIONS.fullReveal as number,
    splashHandoffMs: SPLASH_DURATIONS.fullHandoff as number,
    splashMist: buildSplashMistStyles(FEATURES.DEFAULT_SEASON),
  },

  async onLoad() {
    const app = getApp<FloraAppOption>();
    const season = app?.globalData?.season || FEATURES.DEFAULT_SEASON;
    const startupMode = consumeStartupSplashMode();
    if (startupMode !== 'none') {
      this.openSplash(startupMode, season);
    }
    this.setData({ loadFailed: false, catalogReady: false });
    try {
      const [catalog, species] = await Promise.all([listBouquets(), listSpecies()]);
      this.catalog = catalog;
      this.speciesMap = new Map(species.map((sp) => [sp.id, sp]));
      this.setData({ catalogReady: true });
      this.refreshBouquets();
    } catch {
      this.setData({ loadFailed: true });
    }
  },

  onShow() {
    const replayRequested = consumeReplaySplashRequest();
    if (replayRequested) {
      this.cancelReset();
      if (this.data.navSolid || this.lastScrollTop > 0) {
        this.lastScrollTop = 0;
        this.setData({ navSolid: false });
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      }
    } else {
      this.syncViewport();
    }
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    const seasonChanged = season !== this.currentSeason;
    this.currentSeason = season;
    this.setData({
      ...getTabMist(this.data.mistAlternate),
      seasonClass: meta.className,
    });
    if (seasonChanged) this.refreshBouquets();
    if (replayRequested) {
      this.openSplash('full', season);
    } else if (!this.data.splashVisible && this.data.splashPhase !== 'idle') {
      this.setData({ splashPhase: 'idle', splashSkipExit: false });
    }
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(1, season);
    tabBar?.setHidden?.(this.data.splashPhase === 'enter' || this.data.splashPhase === 'exiting');
  },

  onHide() {
    this.closeSplash();
  },

  onResize() {
    this.setData(getHeaderLayout());
  },

  onPageScroll({ scrollTop }: WechatMiniprogram.Page.IPageScrollOption) {
    // 回顶动画的中间帧不能重新打开遮罩。
    if (this.resetTimer !== undefined && scrollTop > 0) return;
    this.cancelReset();
    this.lastScrollTop = scrollTop;
    const navSolid = scrollTop > 10;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
  },

  syncViewport() {
    const previous = this.lastScrollTop;
    this.createSelectorQuery().selectViewport().scrollOffset((res) => {
      if (res && typeof res.scrollTop === 'number' && this.lastScrollTop === previous) {
        this.onPageScroll({ scrollTop: res.scrollTop });
      }
    }).exec();
  },

  cancelReset() {
    if (this.resetTimer === undefined) return;
    clearTimeout(this.resetTimer);
    this.resetTimer = undefined;
  },

  onUnload() {
    this.cancelReset();
    this.closeSplash();
  },

  setTabBarHidden(hidden: boolean, durationMs?: number) {
    (this.getTabBar?.() as TabBarSyncTarget | undefined)?.setHidden?.(hidden, durationMs);
  },

  openSplash(mode: 'full' | 'short', season: SeasonKey) {
    this.setTabBarHidden(true);
    const s = mode === 'short';
    this.setData({
      splashVisible: true,
      splashPhase: 'enter',
      splashMode: mode,
      splashSeason: season,
      splashKey: this.data.splashKey + 1,
      splashSkipExit: false,
      splashRevealMs: s ? SPLASH_DURATIONS.shortReveal : SPLASH_DURATIONS.fullReveal,
      splashHandoffMs: s ? SPLASH_DURATIONS.shortHandoff : SPLASH_DURATIONS.fullHandoff,
      splashMist: buildSplashMistStyles(season),
    });
  },

  onSplashPhaseChange(
    e: WechatMiniprogram.CustomEvent<{ phase?: SplashPhase; skipExit?: boolean; revealMs?: number; handoffMs?: number }>
  ) {
    if (!this.data.splashVisible) return;
    const d = e?.detail;
    if (d?.phase === 'exiting') {
      this.setData({ splashPhase: 'exiting', splashSkipExit: Boolean(d.skipExit) });
    } else if (d?.phase === 'reveal') {
      const ms = d.revealMs && d.revealMs > 0 ? d.revealMs : SPLASH_DURATIONS.fullReveal;
      this.setData({ splashPhase: 'reveal', splashRevealMs: ms });
      this.setTabBarHidden(false, ms);
    } else if (d?.phase === 'handoff') {
      const ms = d.handoffMs && d.handoffMs > 0 ? d.handoffMs : SPLASH_DURATIONS.fullHandoff;
      this.setData({ splashPhase: 'handoff', splashHandoffMs: ms });
    }
  },

  closeSplash() {
    if (this.data.splashVisible || this.data.splashPhase !== 'idle' || this.data.splashSkipExit) {
      this.setData({ splashVisible: false, splashPhase: 'idle', splashSkipExit: false });
    }
    this.setTabBarHidden(false);
  },

  onSplashFinish() {
    this.closeSplash();
  },

  resetScroll() {
    const shouldScroll = this.lastScrollTop > 0;
    this.lastScrollTop = 0;
    if (this.data.navSolid) this.setData({ navSolid: false });
    if (!shouldScroll) return;
    // 列表变短时可能没有最后一帧滚动通知，按实际位置校正。
    this.resetTimer = setTimeout(() => {
      this.resetTimer = undefined;
      this.syncViewport();
    }, RESET_DURATION + 40);
    wx.pageScrollTo({ scrollTop: 0, duration: RESET_DURATION });
  },

  matchesKing(item: BouquetItem, king: TiaohuaKingKey): boolean {
    if (king === 'hot') {
      return HOT_BADGE_PATTERN.test(item.badgeText);
    }
    if (king === 'season') {
      const months = SEASON_MONTHS[this.currentSeason];
      return item.speciesIds.some((id) => {
        const species = this.speciesMap.get(id);
        return !!species && species.peakMonths.some((month) => months.includes(month));
      });
    }
    if (king === 'gift') {
      return item.subFilters.includes('gift') || GIFT_BADGE_PATTERN.test(item.badgeText);
    }
    if (king === 'daily') {
      return item.dailyLight === true;
    }
    return item.petSafe;
  },

  refreshBouquets() {
    const { activeForm, activeKing } = this.data;
    let visible = this.catalog;
    if (activeForm !== 'all') {
      visible = visible.filter((item) => item.form === activeForm);
    }
    if (activeKing) {
      visible = visible.filter((item) => this.matchesKing(item, activeKing));
    }
    const ranked = rankBouquetsForShelf(visible, {
      strictClusterCap: activeForm === 'all' && !activeKing,
    });
    this.setData({
      bouquets: ranked.map((item) => toCard(item, activeForm + activeKing)),
    });
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const form = (e.currentTarget.dataset as { form?: BouquetFormFilter }).form;
    if (!form || form === this.data.activeForm) {
      return;
    }
    const foundTab = this.data.formTabs.find((tab) => tab.id === form);
    if (!foundTab) return;
    this.setData({
      activeForm: form,
      scrollIntoTabId: `form-tab-${form}`,
    });
    this.resetScroll();
    this.refreshBouquets();
  },

  onSelectKing(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: TiaohuaKingKey }).key;
    if (!key || !(key in TIAOHUA_KING_ICONS)) {
      return;
    }
    const activeKing = this.data.activeKing === key ? '' : key;
    this.setData({ activeKing });
    this.resetScroll();
    this.refreshBouquets();
  },

  onResetFilters() {
    this.setData({ activeForm: 'all', activeKing: '', scrollIntoTabId: 'form-tab-all' });
    this.resetScroll();
    this.refreshBouquets();
  },

  onOpenScenePicker() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/scene-picker/index' });
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/search/index?scope=tiaohua' });
  },

  onOpenBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    const { id } = e.detail;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}`,
    });
  },
});
