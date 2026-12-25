import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta, SEASON_CONFIG, SEASON_ORDER } from '../../config/seasons';
import { formatStemsBrief } from '../../components/bouquet-card/model';
import { getBouquetById } from '../../services/bouquet';
import {
  clearLocalCache,
  logout,
  getUserSession,
  listMyLikes,
  listMyWorks,
  listSavedBouquets,
} from '../../services/user';
import { getNavMetrics } from '../../utils/nav';
import { requestSplashReplay } from '../../utils/splash';
import { getTabMist } from '../../utils/tab-mist';
import type { UserProfile } from '../../types/user';

type MeTabKey = 'saved' | 'works' | 'likes';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly coverUrl: string;
}

interface NoteTileView {
  readonly postId: string;
  readonly title: string;
  readonly coverUrl: string;
  readonly likeCount: number;
}

interface TabBarSyncTarget {
  setCovered?: (covered: boolean) => void;
  setHidden?: (hidden: boolean) => void;
  syncState?: (selectedIndex: number, season?: SeasonKey) => void;
}

Page({
  refreshVersion: 0,
  clearingCache: false,

  data: {
    ...getTabMist(),
    nav: getNavMetrics(),
    navSolid: false,
    currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    currentSeasonLabel: '',
    seasonClass: '',
    seasons: SEASON_ORDER.map((k) => ({
      key: k,
      shortLabel: SEASON_CONFIG[k].shortLabel,
    })),
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    enableUgcPosting: FEATURES.ENABLE_UGC_POSTING,
    isLoggedIn: false,
    ready: false,
    loadFailed: false,
    settingsOpen: false,
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    profile: null as UserProfile | null,
    profileAvatarUrl: '',
    activeTab: 'saved' as MeTabKey,
    savedCards: [] as SavedBouquetCardView[],
    works: [] as NoteTileView[],
    likes: [] as NoteTileView[],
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
      currentSeason: season,
      currentSeasonLabel: meta.label,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(FEATURES.ENABLE_GUANGHUA ? 3 : 2, season);
    tabBar?.setHidden?.(false);
    this.refresh();
  },

  onHide() {
    this.refreshVersion++;
    this.onCloseSettings();
  },

  async refresh() {
    const version = ++this.refreshVersion;
    this.setData({ loadFailed: false });
    try {
      await this.loadProfileData(version);
    } catch {
      if (version === this.refreshVersion) this.setData({ ready: false, loadFailed: true });
    }
  },

  showGuest() {
    this.setData({
      ready: true, isLoggedIn: false, profile: null, profileAvatarUrl: '',
      activeTab: 'saved', savedCards: [], works: [], likes: [],
    });
  },

  async loadProfileData(version: number) {
    const session = await getUserSession();
    if (version !== this.refreshVersion) return;
    if (!session.isLoggedIn) {
      this.showGuest();
      return;
    }
    const [savedRecords, worksList, likesList] = await Promise.all([
      listSavedBouquets(),
      FEATURES.ENABLE_GUANGHUA ? listMyWorks() : [],
      FEATURES.ENABLE_GUANGHUA ? listMyLikes() : [],
    ]);

    const resolvedSaved = await Promise.all(
      savedRecords.map(async (rec) => {
        const bouquet = await getBouquetById(rec.bouquetId);
        if (!bouquet) {
          return null;
        }
        return {
          bouquetId: bouquet.id,
          shortName: bouquet.shortName,
          name: bouquet.name,
          stemsBrief: formatStemsBrief(bouquet.stemsSummary),
          coverUrl: resolveMediaUrl(bouquet.coverImageKey),
        };
      })
    );

    const savedCards = resolvedSaved.filter((x): x is SavedBouquetCardView => Boolean(x));

    if (version !== this.refreshVersion) return;
    this.setData({
      ready: true,
      isLoggedIn: session.isLoggedIn,
      profile: session.profile,
      profileAvatarUrl: session.profile ? resolveMediaUrl(session.profile.avatarKey) : '',
      savedCards,
      works: worksList.map((w) => ({
        postId: w.postId,
        title: w.title,
        coverUrl: resolveMediaUrl(w.coverImageKey),
        likeCount: w.likeCount,
      })),
      likes: likesList.map((l) => ({
        postId: l.postId,
        title: l.title,
        coverUrl: resolveMediaUrl(l.coverImageKey),
        likeCount: l.likeCount,
      })),
    });
  },

  onSwitchSeason(e: WechatMiniprogram.BaseEvent) {
    const detail = (e as WechatMiniprogram.BaseEvent & { detail?: { season?: SeasonKey } }).detail;
    const dataset = e.currentTarget?.dataset as { season?: SeasonKey } | undefined;
    const season = dataset?.season || detail?.season;
    if (!season || season === this.data.currentSeason) {
      return;
    }
    const app = getApp<FloraAppOption>();
    app.setSeason(season);
    const meta = getSeasonMeta(season);
    this.setData({
      currentSeason: season,
      currentSeasonLabel: meta.label,
      seasonClass: meta.className,
    });
    const tabBar = this.getTabBar?.() as TabBarSyncTarget | undefined;
    tabBar?.syncState?.(FEATURES.ENABLE_GUANGHUA ? 3 : 2, season);
    wx.showToast({ title: `已切换：${meta.label}`, icon: 'none' });
  },

  onSelectTab(e: WechatMiniprogram.BaseEvent) {
    const tab = (e.currentTarget.dataset as { tab?: MeTabKey }).tab;
    if (!tab || tab === this.data.activeTab) {
      return;
    }
    this.setData({ activeTab: tab });
  },

  onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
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
      this.refreshVersion++;
      this.onCloseSettings();
      this.showGuest();
      wx.showToast({ title: '已退出登录', icon: 'none' });
    } catch {
      wx.showToast({ title: '退出失败，请重试', icon: 'none' });
    }
  },

  onCompose() {
    if (FEATURES.ENABLE_GUANGHUA && FEATURES.ENABLE_UGC_POSTING) {
      wx.navigateTo({ url: '/pkg-guanghua/pages/compose/index' });
    }
  },

  onOpenPost(e: WechatMiniprogram.BaseEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id;
    if (!id) {
      return;
    }
    wx.navigateTo({ url: `/pkg-guanghua/pages/post-detail/index?id=${encodeURIComponent(id)}` });
  },

  onGoTiaohua() {
    wx.switchTab({ url: '/pages/tiaohua/index' });
  },

  onGoGuanghua() {
    wx.switchTab({ url: '/pages/guanghua/index' });
  },

  onReplaySplash() {
    requestSplashReplay();
    wx.switchTab({ url: '/pages/tiaohua/index' });
  },
});
