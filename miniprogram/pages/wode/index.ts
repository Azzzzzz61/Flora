import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta, SEASON_CONFIG, SEASON_ORDER } from '../../config/seasons';
import { formatStemsBrief } from '../../components/bouquet-card/model';
import { getBouquetSummaries } from '../../services/bouquet';
import {
  clearLocalCache,
  getUserSession,
  listSavedBouquetPage,
  logout,
} from '../../services/user';
import type { SavedPageCursor, UserProfile } from '../../types/user';
import { getNavMetrics } from '../../utils/nav';
import { requestSplashReplay } from '../../utils/splash';
import { getTabMist } from '../../utils/tab-mist';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly coverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
}

interface TabBarSyncTarget {
  setCovered?: (covered: boolean) => void;
  setHidden?: (hidden: boolean) => void;
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

const SAVED_PAGE_LIMIT = 20;

Page({
  refreshVersion: 0,
  clearingCache: false,
  savedNextCursor: null as SavedPageCursor | null,
  loadingMoreSaved: false,

  data: {
    ...getTabMist(),
    nav: getNavMetrics(),
    navSolid: false,
    isLocalMode: FEATURES.USE_MOCK_DATA,
    currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    currentSeasonLabel: '',
    seasonClass: '',
    seasons: SEASON_ORDER.map((k) => ({
      key: k,
      shortLabel: SEASON_CONFIG[k].shortLabel,
    })),
    isLoggedIn: false,
    ready: false,
    loadFailed: false,
    settingsOpen: false,
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    profile: null as UserProfile | null,
    profileAvatarUrl: '',
    savedTotal: 0,
    savedHasMore: false,
    savedCards: [] as SavedBouquetCardView[],
  },

  onResize() {
    this.setData({ nav: getNavMetrics() });
  },

  onPageScroll({ scrollTop }: WechatMiniprogram.Page.IPageScrollOption) {
    const navSolid = scrollTop > 10;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
  },

  onShow() {
    const app = getApp<FloraAppOption>();
    const season = app.globalData.season || FEATURES.DEFAULT_SEASON;
    const meta = getSeasonMeta(season);
    this.setData({
      ...getTabMist(this.data.mistAlternate),
      isLocalMode: FEATURES.USE_MOCK_DATA,
      currentSeason: season,
      currentSeasonLabel: meta.label,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(2, season);
    tabBar?.setHidden?.(false);
    this.refresh();
  },

  onHide() {
    this.refreshVersion += 1;
    this.onCloseSettings();
  },

  async refresh() {
    const version = ++this.refreshVersion;
    this.savedNextCursor = null;
    this.loadingMoreSaved = false;
    this.setData({ loadFailed: false });
    try {
      await this.loadProfileData(version);
    } catch {
      if (version === this.refreshVersion) this.setData({ ready: false, loadFailed: true });
    }
  },

  async mapRecordsToCards(bouquetIds: readonly string[]): Promise<SavedBouquetCardView[]> {
    if (!bouquetIds.length) return [];
    const summaryMap = await getBouquetSummaries(bouquetIds);
    const cards: SavedBouquetCardView[] = [];
    for (const id of bouquetIds) {
      const bouquet = summaryMap.get(id);
      if (!bouquet) continue;
      cards.push({
        bouquetId: bouquet.id,
        shortName: bouquet.shortName,
        name: bouquet.name,
        stemsBrief: formatStemsBrief(bouquet.stemsSummary),
        coverUrl: resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey),
        fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
      });
    }
    return cards;
  },

  async loadProfileData(version: number) {
    const [session, savedPage] = await Promise.all([
      getUserSession(),
      listSavedBouquetPage(null, SAVED_PAGE_LIMIT),
    ]);
    if (version !== this.refreshVersion) return;

    const savedCards = await this.mapRecordsToCards(savedPage.items.map((rec) => rec.bouquetId));
    if (version !== this.refreshVersion) return;

    this.savedNextCursor = savedPage.nextCursor;
    this.setData({
      ready: true,
      isLoggedIn: session.isLoggedIn,
      profile: session.isLoggedIn ? session.profile : null,
      profileAvatarUrl: session.isLoggedIn && session.profile
        ? (resolveMediaUrl(session.profile.avatarKey) || resolveMediaUrl(BRAND_ASSETS.icon))
        : '',
      savedTotal: savedPage.savedTotal,
      savedHasMore: Boolean(savedPage.nextCursor),
      savedCards,
    });
  },

  async onReachBottom() {
    if (this.loadingMoreSaved || !this.savedNextCursor || !this.data.ready) return;
    const version = this.refreshVersion;
    this.loadingMoreSaved = true;
    try {
      const nextPage = await listSavedBouquetPage(this.savedNextCursor, SAVED_PAGE_LIMIT);
      if (version !== this.refreshVersion) return;
      const moreCards = await this.mapRecordsToCards(nextPage.items.map((r) => r.bouquetId));
      if (version !== this.refreshVersion) return;
      const existing = new Set(this.data.savedCards.map((c) => c.bouquetId));
      const deduped = moreCards.filter((c) => !existing.has(c.bouquetId));
      this.savedNextCursor = nextPage.nextCursor;
      this.setData({
        savedTotal: nextPage.savedTotal,
        savedHasMore: Boolean(nextPage.nextCursor),
        savedCards: deduped.length ? [...this.data.savedCards, ...deduped] : this.data.savedCards,
      });
    } catch {
      // 触底加载失败不清空已有收藏列表
    } finally {
      this.loadingMoreSaved = false;
    }
  },

  onSavedImageError(e: WechatMiniprogram.BaseEvent) {
    const idx = Number((e.currentTarget.dataset as { index?: number }).index);
    const card = this.data.savedCards[idx];
    if (!card || card.fallbackUsed || !card.fallbackCoverUrl || card.fallbackCoverUrl === card.coverUrl) return;
    const next = [...this.data.savedCards];
    next[idx] = { ...card, coverUrl: card.fallbackCoverUrl, fallbackUsed: true };
    this.setData({ savedCards: next });
  },

  onSwitchSeason(e: WechatMiniprogram.BaseEvent) {
    const detail = (e as WechatMiniprogram.BaseEvent & { detail?: { season?: SeasonKey } }).detail;
    const dataset = e.currentTarget?.dataset as { season?: SeasonKey } | undefined;
    const season = dataset?.season || detail?.season;
    if (!season || season === this.data.currentSeason) return;
    const app = getApp<FloraAppOption>();
    app.setSeason(season);
    const meta = getSeasonMeta(season);
    this.setData({
      currentSeason: season,
      currentSeasonLabel: meta.label,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(2, season);
    wx.showToast({ title: `已切换：${meta.label}`, icon: 'none' });
  },

  onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) return;
    wx.navigateTo({
      url: `/pkg-tiaohua/pages/recipe-card/index?source=saved&bouquetId=${encodeURIComponent(id)}`,
    });
  },

  onOpenProfileEdit(e: WechatMiniprogram.BaseEvent) {
    const mode = (e.currentTarget.dataset as { mode?: string }).mode || 'share';
    wx.navigateTo({ url: `/pkg-wode/pages/profile-edit/index?mode=${mode}` });
  },

  onOpenLogin() {
    this.onCloseSettings();
    wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
  },

  setSettingsOpen(open: boolean) {
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.setCovered?.(open);
    this.setData({ settingsOpen: open });
  },

  onOpenSettings() {
    if (this.data.ready) this.setSettingsOpen(true);
  },

  onCloseSettings() {
    if (this.data.settingsOpen) this.setSettingsOpen(false);
  },

  onOpenLegal() {
    this.onCloseSettings();
    wx.navigateTo({ url: '/pkg-wode/pages/legal/index?doc=terms' });
  },

  async onClearCache() {
    if (this.clearingCache) return;
    this.clearingCache = true;
    try {
      const removed = await clearLocalCache();
      wx.showToast({ title: removed ? '本地缓存已清除' : '当前暂无可清理缓存', icon: 'none' });
    } catch {
      wx.showToast({ title: '清理失败，请重试', icon: 'none' });
    } finally {
      this.clearingCache = false;
    }
  },

  async onLogout() {
    try {
      await logout();
      this.refreshVersion += 1;
      this.onCloseSettings();
      this.setData({ isLoggedIn: false, profile: null, profileAvatarUrl: '' });
      wx.showToast({ title: '已退出资料状态', icon: 'none' });
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' });
    }
  },

  onGoTiaohua() {
    wx.switchTab({ url: '/pages/tiaohua/index' });
  },

  onReplaySplash() {
    requestSplashReplay();
    wx.switchTab({ url: '/pages/tiaohua/index' });
  },
});
