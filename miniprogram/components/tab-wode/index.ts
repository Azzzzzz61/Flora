import { scrollData, scrollMethods } from '../../utils/tab-scroll';
import type { FloraAppOption } from '../../app';
import { FEATURES } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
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
import { goToTab } from '../../utils/tab-shell';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly coverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
}

const SAVED_PAGE_LIMIT = 20;

Component({
  options: { pureDataPattern: /^_/ },
  properties: { locked: Boolean },
  data: {
    ...scrollData,
    _refreshVersion: 0,
    _clearingCache: false,
    _clearingProfile: false,
    _savedNextCursor: null as SavedPageCursor | null,
    _loadingMoreSaved: false,
    _refreshing: false,
    nav: getNavMetrics(),
    isLocalMode: FEATURES.USE_MOCK_DATA,
    seasonClass: '',
    isLoggedIn: false,
    ready: false,
    loadFailed: false,
    brandIcon: resolveMediaUrl(BRAND_ASSETS.icon),
    profile: null as UserProfile | null,
    profileAvatarUrl: '',
    savedTotal: 0,
    savedHasMore: false,
    savedCards: [] as SavedBouquetCardView[],
  },

  lifetimes: {
    detached() {
      this.data._refreshVersion++;
      this.deactivate();
    },
  },
  methods: {
    ...scrollMethods,
    entries() { return this.data.savedCards; },
    headerBottom() { return this.data.nav.totalHeaderHeight; },
    discardEntries() {
      this.data._refreshVersion++;
      this.setData({ savedCards: [], ready: false });
    },
    onResize() { this.setData({ nav: getNavMetrics() }); },
    syncSeason() {
      const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
      this.setData({ seasonClass: getSeasonMeta(season).className });
    },
    async activate() {
      this.resumeScroll();
      const turn = this.data._turn;
      this.syncSeason();
      await this.refresh();
      await this.restoreEntries(turn);
    },

    async refresh() {
      const version = ++this.data._refreshVersion;
      this.data._loadingMoreSaved = false;
      this.data._refreshing = true;
      this.setData({ loadFailed: false });
      try {
        await this.loadProfileData(version);
      } catch {
        if (version === this.data._refreshVersion) this.setData({ ready: false, loadFailed: true });
      } finally {
        if (version === this.data._refreshVersion) this.data._refreshing = false;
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
      if (version !== this.data._refreshVersion) return;

      // 首批未变时不覆盖已追加的收藏，保留当前滚动位置与下一页游标。
      const ids = savedPage.items.map(rec => rec.bouquetId);
      const unchanged = this.data.ready && savedPage.savedTotal === this.data.savedTotal
        && ids.every((id, i) => this.data.savedCards[i]?.bouquetId === id);
      const savedCards = unchanged ? this.data.savedCards : await this.mapRecordsToCards(ids);
      if (version !== this.data._refreshVersion) return;

      if (!unchanged) this.data._savedNextCursor = savedPage.nextCursor;
      this.setData({
        ready: true,
        isLoggedIn: session.isLoggedIn,
        profile: session.isLoggedIn ? session.profile : null,
        profileAvatarUrl: session.isLoggedIn && session.profile
          ? (resolveMediaUrl(session.profile.avatarKey) || resolveMediaUrl(BRAND_ASSETS.icon))
          : '',
        savedTotal: savedPage.savedTotal,
        ...(!unchanged ? { savedHasMore: Boolean(savedPage.nextCursor), savedCards } : {}),
      });
    },

    async onReachBottom() {
      if (!this.data._active || this.data.locked || !this.data.ready || this.data._refreshing ||
          this.data._loadingMoreSaved || !this.data._savedNextCursor) return;
      const version = this.data._refreshVersion;
      this.data._loadingMoreSaved = true;
      try {
        const nextPage = await listSavedBouquetPage(this.data._savedNextCursor, SAVED_PAGE_LIMIT);
        if (version !== this.data._refreshVersion) return;
        const moreCards = await this.mapRecordsToCards(nextPage.items.map((r) => r.bouquetId));
        if (version !== this.data._refreshVersion) return;
        const existing = new Set(this.data.savedCards.map((c) => c.bouquetId));
        const deduped = moreCards.filter((c) => !existing.has(c.bouquetId));
        this.data._savedNextCursor = nextPage.nextCursor;
        this.setData({
          savedTotal: nextPage.savedTotal,
          savedHasMore: Boolean(nextPage.nextCursor),
          savedCards: deduped.length ? [...this.data.savedCards, ...deduped] : this.data.savedCards,
        });
      } catch {
        // 触底加载失败不清空已有收藏列表
      } finally {
        if (version === this.data._refreshVersion) this.data._loadingMoreSaved = false;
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
      wx.navigateTo({ url: '/pkg-wode/pages/login/index' });
    },

    onOpenSettings() {
      if (!this.data.ready || this.data._clearingProfile) return;
      this.triggerEvent('settings', {
        isLoggedIn: this.data.isLoggedIn,
        maskedPhone: this.data.profile?.maskedPhone || '',
      });
    },

    onOpenLegal() {
      wx.navigateTo({ url: '/pkg-wode/pages/legal/index?doc=terms' });
    },

    async onClearCache() {
      if (this.data._clearingCache) return;
      this.data._clearingCache = true;
      try {
        const removed = await clearLocalCache();
        wx.showToast({ title: removed ? '本地缓存已清除' : '当前暂无可清理缓存', icon: 'none' });
      } catch {
        wx.showToast({ title: '清理失败，请重试', icon: 'none' });
      } finally {
        this.data._clearingCache = false;
      }
    },

    async onLogout() {
      if (this.data._clearingProfile) return;
      this.data._clearingProfile = true;
      try {
        await logout();
        this.data._refreshVersion += 1;
        this.data._loadingMoreSaved = false;
        this.data._refreshing = false;
        this.setData({ isLoggedIn: false, profile: null, profileAvatarUrl: '' });
        wx.showToast({ title: this.data.isLocalMode ? '已退出资料状态' : '已清除个人资料', icon: 'none' });
      } catch {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' });
      } finally {
        this.data._clearingProfile = false;
      }
    },

    onGoTiaohua() {
      goToTab(1);
    },

    onReplaySplash() {
      requestSplashReplay();
    },
  },
});
