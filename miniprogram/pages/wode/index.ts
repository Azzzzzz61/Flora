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
  listSavedBouquets,
} from '../../services/user';
import { getNavMetrics } from '../../utils/nav';
import { requestSplashReplay } from '../../utils/splash';
import { getTabMist } from '../../utils/tab-mist';
import type { UserProfile } from '../../types/user';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly coverUrl: string;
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
    isLoggedIn: false,
    ready: false,
    loadFailed: false,
    settingsOpen: false,
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    profile: null as UserProfile | null,
    profileAvatarUrl: '',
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

  async loadProfileData(version: number) {
    const [session, savedRecords] = await Promise.all([
      getUserSession(),
      listSavedBouquets(),
    ]);
    if (version !== this.refreshVersion) return;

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
      profile: session.isLoggedIn ? session.profile : null,
      profileAvatarUrl: session.isLoggedIn && session.profile
        ? (resolveMediaUrl(session.profile.avatarKey) || resolveMediaUrl(BRAND_ASSETS.icon))
        : '',
      savedCards,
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
    tabBar?.syncState?.(2, season);
    wx.showToast({ title: `已切换：${meta.label}`, icon: 'none' });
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
