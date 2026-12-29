import { scrollData, scrollMethods } from '../../utils/tab-scroll';
import type { FloraAppOption } from '../../app';
import { FEATURES } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { formatStemsBrief } from '../../components/bouquet-card/model';
import { getBouquetSummaries } from '../../services/bouquet';
import {
  clearLocalCache,
  getSavedMutationState,
  getUserSession,
  listSavedBouquetPage,
  logout,
  resolveUserAvatarUrl,
} from '../../services/user';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import type { SavedPageCursor, UserProfile } from '../../types/user';
import { getNavMetrics } from '../../utils/nav';
import { openFloraRoute } from '../../utils/overlay-stack';
import { requestSplashReplay } from '../../utils/splash';
import { goToTab } from '../../utils/tab-shell';

interface SavedBouquetCardView {
  readonly bouquetId: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

const SAVED_PAGE_LIMIT = 20;
const MAX_EMPTY_PAGE_DRAINS = 5;

function getProfileInitial(nickname?: string | null): string {
  const first = Array.from((nickname || '').trim())[0];
  return first ? first.toUpperCase() : 'F';
}

function computeEffectiveSavedTotal(
  cardsLength: number,
  rawSavedTotal: number,
  hasMore: boolean,
  unresolvedCount: number,
): number {
  if (!hasMore) return cardsLength;
  const adjusted = Math.max(0, rawSavedTotal - Math.max(0, unresolvedCount));
  return Math.max(cardsLength, adjusted);
}

Component({
  options: { pureDataPattern: /^_/ },
  properties: { locked: Boolean },
  data: {
    ...scrollData,
    _refreshVersion: 0,
    _lastSavedMutationVersion: 0,
    _clearingCache: false,
    _clearingProfile: false,
    _savedNextCursor: null as SavedPageCursor | null,
    _rawSavedTotal: 0,
    _unresolvedSavedMap: {} as Record<string, true>,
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
    profileAvatarFallback: false,
    profileInitial: 'F',
    savedTotal: 0,
    savedHasMore: false,
    savedLoadingMore: false,
    savedLoadMoreFailed: false,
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
      this.data._savedNextCursor = null;
      this.data._rawSavedTotal = 0;
      this.data._unresolvedSavedMap = {};
      this.setData({ savedCards: [], savedTotal: 0, savedHasMore: false, ready: false });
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
        const primaryCoverUrl = resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey);
        cards.push({
          bouquetId: bouquet.id,
          shortName: bouquet.shortName,
          name: bouquet.name,
          stemsBrief: formatStemsBrief(bouquet.stemsSummary),
          coverUrl: primaryCoverUrl,
          primaryCoverUrl,
          fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
        });
      }
      return cards;
    },

    async reconcileSavedCards(
      firstPageIds: readonly string[],
      rawSavedTotal: number,
      firstPageNextCursor: SavedPageCursor | null,
    ): Promise<{
      readonly cards: SavedBouquetCardView[];
      readonly keepExisting: boolean;
      readonly nextCursor: SavedPageCursor | null;
      readonly hasMore: boolean;
      readonly unresolvedMap: Record<string, true>;
    }> {
      const existing = this.data.savedCards;
      const mutationState = getSavedMutationState();
      const prevUnresolved = this.data._unresolvedSavedMap || {};
      const prevUnresolvedCount = Object.keys(prevUnresolved).length;
      const unchanged =
        this.data.ready &&
        prevUnresolvedCount === 0 &&
        rawSavedTotal === this.data._rawSavedTotal &&
        firstPageIds.length <= existing.length &&
        firstPageIds.every((id, i) => existing[i]?.bouquetId === id);

      if (unchanged) {
        this.data._lastSavedMutationVersion = mutationState.version;
        return {
          cards: existing,
          keepExisting: true,
          nextCursor: this.data._savedNextCursor,
          hasMore: this.data.savedHasMore,
          unresolvedMap: prevUnresolved,
        };
      }

      // 优先利用收藏变更版本号与变更花束 ID 增量对账（保留已翻过的第 21+ 项与滚动位置）
      if (this.data.ready && existing.length > 0) {
        const delta = mutationState.entries.filter(
          (entry) => entry.version > this.data._lastSavedMutationVersion,
        );
        const continuousDelta =
          delta.length > 0 &&
          delta[0].version === this.data._lastSavedMutationVersion + 1;

        if (continuousDelta) {
          let nextCards = existing.slice();
          const nextUnresolved: Record<string, true> = { ...prevUnresolved };
          const toInsertIds: string[] = [];
          for (const entry of delta) {
            nextCards = nextCards.filter((card) => card.bouquetId !== entry.bouquetId);
            delete nextUnresolved[entry.bouquetId];
            if (entry.saved) {
              const existingIdx = toInsertIds.indexOf(entry.bouquetId);
              if (existingIdx >= 0) toInsertIds.splice(existingIdx, 1);
              toInsertIds.unshift(entry.bouquetId);
            }
          }
          if (toInsertIds.length > 0) {
            const inserted = await this.mapRecordsToCards(toInsertIds);
            const insertedIds = new Set(inserted.map((c) => c.bouquetId));
            for (const id of toInsertIds) {
              if (!insertedIds.has(id)) nextUnresolved[id] = true;
            }
            nextCards = [...inserted, ...nextCards.filter((c) => !insertedIds.has(c.bouquetId))];
          }
          // 校验增量对账后的前排与最新首页一致，且确保没有把已翻页截断
          const headMatches =
            nextCards.length >= firstPageIds.length &&
            firstPageIds.every((id, i) => nextCards[i]?.bouquetId === id);
          if (headMatches) {
            this.data._lastSavedMutationVersion = mutationState.version;
            const hasMore = nextCards.length + Object.keys(nextUnresolved).length < rawSavedTotal;
            let nextCursor = hasMore ? this.data._savedNextCursor : null;
            if (hasMore && nextCards.length <= SAVED_PAGE_LIMIT) {
              nextCursor = firstPageNextCursor;
            } else if (
              hasMore &&
              FEATURES.USE_MOCK_DATA &&
              nextCards.length > 0
            ) {
              nextCursor = `mock_cur:${nextCards[nextCards.length - 1].bouquetId}`;
            }
            return {
              cards: nextCards,
              keepExisting: false,
              nextCursor,
              hasMore: Boolean(nextCursor),
              unresolvedMap: nextUnresolved,
            };
          }
        }

        // 兜底：若已翻过 20+ 条且发生了跨端小幅新增/移除，按首屏 ID 集增量合并保留后续页
        if (existing.length > SAVED_PAGE_LIMIT) {
          const existingMap = new Map(existing.map((c) => [c.bouquetId, c]));
          const firstPageSet = new Set(firstPageIds);
          const missingHeadIds = firstPageIds.filter((id) => !existingMap.has(id));
          const tail = existing.slice(SAVED_PAGE_LIMIT).filter((c) => !firstPageSet.has(c.bouquetId));
          const overlapCount = firstPageIds.filter((id) => existingMap.has(id)).length;
          if (overlapCount >= Math.max(1, firstPageIds.length - 3)) {
            const fetched = missingHeadIds.length ? await this.mapRecordsToCards(missingHeadIds) : [];
            const fetchedMap = new Map(fetched.map((c) => [c.bouquetId, c]));
            const nextUnresolved: Record<string, true> = { ...prevUnresolved };
            for (const id of missingHeadIds) {
              if (fetchedMap.has(id)) delete nextUnresolved[id];
              else nextUnresolved[id] = true;
            }
            const headCards = firstPageIds
              .map((id) => existingMap.get(id) || fetchedMap.get(id))
              .filter((c): c is SavedBouquetCardView => Boolean(c));
            const merged = [...headCards, ...tail];
            this.data._lastSavedMutationVersion = mutationState.version;
            const hasMore = merged.length + Object.keys(nextUnresolved).length < rawSavedTotal;
            const nextCursor = hasMore
              ? (FEATURES.USE_MOCK_DATA && merged.length > 0
                  ? `mock_cur:${merged[merged.length - 1].bouquetId}`
                  : this.data._savedNextCursor)
              : null;
            return {
              cards: merged,
              keepExisting: false,
              nextCursor,
              hasMore: Boolean(nextCursor),
              unresolvedMap: nextUnresolved,
            };
          }
        }
      }

      const freshCards = await this.mapRecordsToCards(firstPageIds);
      const resolvedIds = new Set(freshCards.map((c) => c.bouquetId));
      const unresolvedMap: Record<string, true> = {};
      for (const id of firstPageIds) {
        if (!resolvedIds.has(id)) unresolvedMap[id] = true;
      }
      this.data._lastSavedMutationVersion = mutationState.version;
      return {
        cards: freshCards,
        keepExisting: false,
        nextCursor: firstPageNextCursor,
        hasMore: Boolean(firstPageNextCursor),
        unresolvedMap,
      };
    },

    async loadProfileData(version: number) {
      const [session, savedPage] = await Promise.all([
        getUserSession(),
        listSavedBouquetPage(null, SAVED_PAGE_LIMIT),
      ]);
      if (version !== this.data._refreshVersion) return;

      const ids = savedPage.items.map((rec) => rec.bouquetId);
      const reconciled = await this.reconcileSavedCards(ids, savedPage.savedTotal, savedPage.nextCursor);
      if (version !== this.data._refreshVersion) return;

      let cards = reconciled.cards;
      let nextCursor = reconciled.nextCursor;
      let hasMore = reconciled.hasMore;
      let rawSavedTotal = savedPage.savedTotal;
      let keepExisting = reconciled.keepExisting;
      const unresolvedMap: Record<string, true> = { ...reconciled.unresolvedMap };

      // 首页全为失效旧 ID 且仍有后续页时，最多自动续拉数页以定位有效收藏或确认彻底为空
      for (let guard = 0; guard < MAX_EMPTY_PAGE_DRAINS && cards.length === 0 && nextCursor; guard += 1) {
        const extraPage = await listSavedBouquetPage(nextCursor, SAVED_PAGE_LIMIT);
        if (version !== this.data._refreshVersion) return;
        const extraIds = extraPage.items.map((rec) => rec.bouquetId);
        const extraCards = await this.mapRecordsToCards(extraIds);
        if (version !== this.data._refreshVersion) return;
        const resolvedSet = new Set(extraCards.map((c) => c.bouquetId));
        for (const id of extraIds) {
          if (resolvedSet.has(id)) delete unresolvedMap[id];
          else unresolvedMap[id] = true;
        }
        cards = extraCards;
        rawSavedTotal = extraPage.savedTotal;
        nextCursor = extraPage.nextCursor;
        hasMore = Boolean(nextCursor);
        keepExisting = false;
      }

      this.data._savedNextCursor = nextCursor;
      this.data._rawSavedTotal = rawSavedTotal;
      this.data._unresolvedSavedMap = unresolvedMap;
      const effectiveSavedTotal = computeEffectiveSavedTotal(
        cards.length,
        rawSavedTotal,
        hasMore,
        Object.keys(unresolvedMap).length,
      );

      this.setData({
        ready: true,
        isLoggedIn: session.isLoggedIn,
        profile: session.isLoggedIn ? session.profile : null,
        profileAvatarUrl: session.isLoggedIn && session.profile
          ? resolveUserAvatarUrl(session.profile.avatarKey)
          : '',
        profileAvatarFallback: false,
        profileInitial: getProfileInitial(session.isLoggedIn ? session.profile?.nickname : ''),
        savedTotal: effectiveSavedTotal,
        savedLoadingMore: false,
        savedLoadMoreFailed: false,
        ...(!keepExisting
          ? { savedHasMore: hasMore, savedCards: cards }
          : {}),
      });
    },

    async onReachBottom() {
      if (!this.data._active || this.data.locked || !this.data.ready || this.data._refreshing ||
          this.data._loadingMoreSaved || !this.data._savedNextCursor) return;
      const version = this.data._refreshVersion;
      this.data._loadingMoreSaved = true;
      this.setData({ savedLoadingMore: true, savedLoadMoreFailed: false });
      try {
        const nextPage = await listSavedBouquetPage(this.data._savedNextCursor, SAVED_PAGE_LIMIT);
        if (version !== this.data._refreshVersion) return;
        const pageIds = nextPage.items.map((r) => r.bouquetId);
        const moreCards = await this.mapRecordsToCards(pageIds);
        if (version !== this.data._refreshVersion) return;
        const resolvedInPage = new Set(moreCards.map((c) => c.bouquetId));
        for (const id of pageIds) {
          if (resolvedInPage.has(id)) delete this.data._unresolvedSavedMap[id];
          else this.data._unresolvedSavedMap[id] = true;
        }
        const existing = new Set(this.data.savedCards.map((c) => c.bouquetId));
        const deduped = moreCards.filter((c) => !existing.has(c.bouquetId));
        this.data._savedNextCursor = nextPage.nextCursor;
        this.data._rawSavedTotal = nextPage.savedTotal;
        const nextHasMore = Boolean(nextPage.nextCursor);
        const startIndex = this.data.savedCards.length;
        const effectiveSavedTotal = computeEffectiveSavedTotal(
          startIndex + deduped.length,
          nextPage.savedTotal,
          nextHasMore,
          Object.keys(this.data._unresolvedSavedMap).length,
        );
        if (deduped.length > 0) {
          const patch: Record<string, unknown> = {
            savedTotal: effectiveSavedTotal,
            savedHasMore: nextHasMore,
            savedLoadingMore: false,
            savedLoadMoreFailed: false,
          };
          deduped.forEach((card, offset) => {
            patch[`savedCards[${startIndex + offset}]`] = card;
          });
          this.setData(patch);
          if (this.data.savedCards.length === startIndex) {
            this.setData({ savedCards: [...this.data.savedCards, ...deduped] });
          }
        } else {
          this.setData({
            savedTotal: effectiveSavedTotal,
            savedHasMore: nextHasMore,
            savedLoadingMore: false,
            savedLoadMoreFailed: false,
          });
        }
      } catch (error) {
        if (version !== this.data._refreshVersion) return;
        if (
          error instanceof FloraApiError &&
          (error.code === ERROR_CODES.SNAPSHOT_STALE || error.code === ERROR_CODES.BAD_REQUEST)
        ) {
          this.data._savedNextCursor = null;
          this.data._loadingMoreSaved = false;
          await this.refresh();
          return;
        }
        // 触底加载失败不清空已有收藏列表，提供原位重试
        this.setData({ savedLoadingMore: false, savedLoadMoreFailed: true });
      } finally {
        if (version === this.data._refreshVersion) this.data._loadingMoreSaved = false;
      }
    },

    onAvatarError() {
      const fallbackIcon = resolveMediaUrl(BRAND_ASSETS.icon);
      if (this.data.profileAvatarUrl && this.data.profileAvatarUrl !== fallbackIcon) {
        this.setData({ profileAvatarUrl: fallbackIcon, profileAvatarFallback: false });
        return;
      }
      if (!this.data.profileAvatarFallback) {
        this.setData({ profileAvatarFallback: true });
      }
    },

    onRetryLoadMore() {
      return this.onReachBottom();
    },

    onSavedImageError(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; index?: number };
      const idx = ds.id
        ? this.data.savedCards.findIndex((c) => c.bouquetId === ds.id)
        : Number(ds.index);
      const card = this.data.savedCards[idx];
      if (!card) return;
      if (!card.fallbackUsed && card.fallbackCoverUrl && card.fallbackCoverUrl !== card.coverUrl) {
        this.setData({
          [`savedCards[${idx}]`]: { ...card, coverUrl: card.fallbackCoverUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`savedCards[${idx}]`]: { ...card, imageError: true },
      });
    },

    onRetrySavedImage(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.savedCards.findIndex((c) => c.bouquetId === id) : -1;
      const card = this.data.savedCards[idx];
      if (!card) return;
      this.setData({
        [`savedCards[${idx}]`]: {
          ...card,
          coverUrl: card.primaryCoverUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (card.retryTick || 0) + 1,
        },
      });
    },

    onOpenRecipeCard(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const card = this.data.savedCards.find((c) => c.bouquetId === id);
      openFloraRoute(
        'recipe-card',
        { source: 'saved', bouquetId: id },
        card
          ? { coverUrl: card.coverUrl, name: card.name, shortName: card.shortName }
          : undefined,
      );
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
        this.setData({ isLoggedIn: false, profile: null, profileAvatarUrl: '', profileAvatarFallback: false, profileInitial: 'F' });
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
