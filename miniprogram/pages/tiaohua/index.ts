import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { TIAOHUA_KING_ICONS, resolveMediaUrl, type TiaohuaKingKey } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { toCard, type BouquetCard } from '../../components/bouquet-card/model';
import { getFormTabs, listBouquetPage } from '../../services/bouquet';
import { isCatalogDegraded } from '../../services/catalog-client';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import type { BouquetFormFilter } from '../../types/bouquet';
import { getHeaderLayout } from '../../utils/catalog-header';
import {
  buildSplashMistStyles,
  consumeReplaySplashRequest,
  consumeStartupSplashMode,
  SPLASH_DURATIONS,
  type SplashPhase,
} from '../../utils/splash';
import { getTabMist } from '../../utils/tab-mist';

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

const RESET_DURATION = 180;
const PAGE_LIMIT = 12;

Page({
  currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
  lastScrollTop: 0,
  resetTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  requestSeq: 0,
  catalogVersion: '',
  nextCursor: null as string | null,
  loadingMore: false,

  data: {
    ...getHeaderLayout(),
    ...getTabMist(),
    navSolid: false,
    seasonClass: '',
    loadFailed: false,
    catalogReady: false,
    catalogDegraded: false,
    hasMore: false,
    loadingMore: false,
    totalCount: 0,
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
    this.currentSeason = season;
    const startupMode = consumeStartupSplashMode();
    if (startupMode !== 'none') {
      this.openSplash(startupMode, season);
    }
    await this.loadFirstPage();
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
    if (seasonChanged && this.data.activeKing === 'season') {
      this.loadFirstPage();
    }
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
    this.requestSeq += 1;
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
    e: WechatMiniprogram.CustomEvent<{ phase?: SplashPhase; skipExit?: boolean; revealMs?: number; handoffMs?: number }>,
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
    this.resetTimer = setTimeout(() => {
      this.resetTimer = undefined;
      this.syncViewport();
    }, RESET_DURATION + 40);
    wx.pageScrollTo({ scrollTop: 0, duration: RESET_DURATION });
  },

  currentQuery() {
    return {
      form: this.data.activeForm,
      king: this.data.activeKing || undefined,
      season: this.currentSeason,
    };
  },

  async loadFirstPage() {
    const seq = ++this.requestSeq;
    this.nextCursor = null;
    this.loadingMore = false;
    const isInitial = !this.data.catalogReady;
    this.setData({
      loadFailed: false,
      loadingMore: false,
      ...(isInitial ? { catalogReady: false } : {}),
    });

    try {
      const page = await listBouquetPage(this.currentQuery(), null, PAGE_LIMIT);
      if (seq !== this.requestSeq) return;
      const selection = this.data.activeForm + this.data.activeKing;
      this.catalogVersion = page.version;
      this.nextCursor = page.nextCursor;
      this.setData({
        catalogReady: true,
        loadFailed: false,
        catalogDegraded: isCatalogDegraded(),
        totalCount: page.total,
        hasMore: Boolean(page.nextCursor),
        bouquets: page.items.map((item) => toCard(item, selection)),
      });
    } catch {
      if (seq !== this.requestSeq) return;
      this.setData({ loadFailed: true, loadingMore: false });
    }
  },

  async onReachBottom() {
    if (this.loadingMore || !this.nextCursor || !this.data.catalogReady) return;
    const seq = this.requestSeq;
    const expectedVersion = this.catalogVersion;
    this.loadingMore = true;
    this.setData({ loadingMore: true });

    try {
      const page = await listBouquetPage(this.currentQuery(), this.nextCursor, PAGE_LIMIT);
      if (seq !== this.requestSeq) return;
      if (expectedVersion && page.version && page.version !== expectedVersion) {
        // 严禁跨版本拼接：清空并从第一页重拉
        this.loadingMore = false;
        await this.loadFirstPage();
        return;
      }
      const selection = this.data.activeForm + this.data.activeKing;
      const existingIds = new Set(this.data.bouquets.map((b) => b.id));
      const newCards = page.items
        .filter((item) => !existingIds.has(item.id))
        .map((item) => toCard(item, selection));

      this.nextCursor = page.nextCursor;
      this.loadingMore = false;
      const startIndex = this.data.bouquets.length;
      if (newCards.length > 0) {
        const patch: Record<string, unknown> = {
          hasMore: Boolean(page.nextCursor),
          loadingMore: false,
          totalCount: page.total,
          catalogDegraded: isCatalogDegraded(),
        };
        newCards.forEach((card, offset) => {
          patch[`bouquets[${startIndex + offset}]`] = card;
        });
        // 兼容普通 setData 桩与真实微信小程序局部路径更新
        if (this.data.bouquets.length === startIndex) {
          this.setData(patch);
          if (this.data.bouquets.length === startIndex) {
            this.setData({ bouquets: [...this.data.bouquets, ...newCards] });
          }
        }
      } else {
        this.setData({ hasMore: Boolean(page.nextCursor), loadingMore: false });
      }
    } catch (error) {
      if (seq !== this.requestSeq) return;
      this.loadingMore = false;
      if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
        await this.loadFirstPage();
        return;
      }
      this.setData({ loadingMore: false });
    }
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const form = (e.currentTarget.dataset as { form?: BouquetFormFilter }).form;
    if (!form || form === this.data.activeForm) return;
    const foundTab = this.data.formTabs.find((tab) => tab.id === form);
    if (!foundTab) return;
    this.setData({
      activeForm: form,
      scrollIntoTabId: `form-tab-${form}`,
    });
    this.resetScroll();
    this.loadFirstPage();
  },

  onSelectKing(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: TiaohuaKingKey }).key;
    if (!key || !(key in TIAOHUA_KING_ICONS)) return;
    if (key === 'pet' && isCatalogDegraded()) {
      wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
      return;
    }
    const activeKing = this.data.activeKing === key ? '' : key;
    this.setData({ activeKing });
    this.resetScroll();
    this.loadFirstPage();
  },

  onResetFilters() {
    this.setData({ activeForm: 'all', activeKing: '', scrollIntoTabId: 'form-tab-all' });
    this.resetScroll();
    this.loadFirstPage();
  },

  onOpenScenePicker() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/scene-picker/index' });
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/search/index?scope=tiaohua' });
  },

  onOpenBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    const { id } = e.detail;
    if (!id) return;
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}`,
    });
  },
});
