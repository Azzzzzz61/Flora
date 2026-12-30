import { scrollData, scrollMethods } from '../../utils/tab-scroll';
import type { FloraAppOption } from '../../app';
import { COLLECTION_CHANNELS } from '../../config/catalog-constants';
import { FEATURES, type SeasonKey } from '../../config/features';
import { TIAOHUA_KING_ICONS, resolveMediaUrl, type TiaohuaKingKey } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { toCard, type BouquetCard } from '../../components/bouquet-card/model';
import { getFormTabs, listRecommendedBouquetPage, prefetchRecAssets } from '../../services/bouquet';
import { isCatalogDegraded } from '../../services/catalog-client';
import { getRecSessionId, isPersonalizationEnabled, nextRecSessionId, recordRecImpressions } from '../../services/rec-bridge';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import type { BouquetFormFilter } from '../../types/bouquet';
import { getHeaderLayout } from '../../utils/catalog-header';
import { openFloraRoute, type OverlaySeed } from '../../utils/overlay-stack';

interface KingTabView {
  readonly key: TiaohuaKingKey;
  readonly label: string;
  readonly icon: string;
}

const KING_TAB_VIEWS: readonly KingTabView[] = COLLECTION_CHANNELS.map((channel) => ({
  key: channel.key,
  label: channel.title,
  icon: resolveMediaUrl(TIAOHUA_KING_ICONS[channel.key]),
}));

const PAGE_LIMIT = 12;

Component({
  options: { pureDataPattern: /^_/ },
  properties: { locked: Boolean, splashPhase: String },
  data: {
    ...scrollData,
    _currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    _requestSeq: 0,
    _catalogVersion: '',
    _nextCursor: null as string | null,
    _cursorQueryKey: '',
    _loadingMore: false,
    _sessionId: getRecSessionId(),
    _pinnedPrefixIds: [] as string[],
    _exposedIds: [] as string[],
    _clickedIds: {} as Record<string, 1>,
    _lastRecEnabled: isPersonalizationEnabled(),
    _prefetchTimer: null as ReturnType<typeof setTimeout> | null,
    _prefetched: false,
    ...getHeaderLayout(),
    seasonClass: '',
    loadFailed: false,
    loadMoreFailed: false,
    catalogReady: false,
    catalogDegraded: false,
    hasMore: false,
    loadingMore: false,
    isRefreshing: false,
    isPulling: false,
    totalCount: 0,
    formTabs: getFormTabs(),
    kingTabs: KING_TAB_VIEWS,
    scrollIntoTabId: '',
    activeForm: 'all' as BouquetFormFilter,
    bouquets: [] as BouquetCard[],
    speciesId: '',
  },

  lifetimes: {
    detached() {
      this.data._requestSeq += 1;
      this.deactivate();
    },
  },
  methods: {
    ...scrollMethods,
    clearPrefetchTimer() {
      if (this.data._prefetchTimer !== null) {
        clearTimeout(this.data._prefetchTimer);
        this.data._prefetchTimer = null;
      }
    },
    schedulePrefetch() {
      if (this.data._prefetched || this.data._prefetchTimer !== null) return;
      this.data._prefetchTimer = setTimeout(() => {
        this.data._prefetchTimer = null;
        this.data._prefetched = true;
        void prefetchRecAssets();
      }, 800);
    },
    trackExposed(cards: readonly BouquetCard[]) {
      const seen = new Set(this.data._exposedIds);
      for (const card of cards) {
        if (card.id && !seen.has(card.id)) {
          seen.add(card.id);
          this.data._exposedIds.push(card.id);
        }
      }
    },
    flushImpressions() {
      const exposed = this.data._exposedIds;
      if (!exposed.length) return;
      const clicked = this.data._clickedIds;
      const unclicked = exposed.filter((id) => !clicked[id]);
      this.data._exposedIds = [];
      this.data._clickedIds = {};
      if (unclicked.length) recordRecImpressions(unclicked);
    },
    deactivate() {
      this.flushImpressions();
      this.clearPrefetchTimer();
      scrollMethods.deactivate.call(this);
    },
    onScroll(e: WechatMiniprogram.CustomEvent<{ scrollTop: number }>) {
      if (e.detail.scrollTop < 0) return;
      scrollMethods.onScroll.call(this, e);
    },
    entries() { return this.data.bouquets; },
    headerBottom() { return this.data.headerHeight; },
    discardEntries() {
      this.data._requestSeq++;
      this.setData({ bouquets: [], catalogReady: false });
    },
    onResize() { this.setData(getHeaderLayout()); },
    syncSeason() {
      const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
      const changed = this.data._currentSeason !== season;
      this.data._currentSeason = season;
      if (changed) {
        this.data._nextCursor = null;
        this.data._cursorQueryKey = '';
      }
      if (changed || !this.data.seasonClass) this.setData({ seasonClass: getSeasonMeta(season).className });
      return changed;
    },

    async syncPersonalization() {
      const enabled = isPersonalizationEnabled();
      if (enabled === this.data._lastRecEnabled) return false;
      this.data._lastRecEnabled = enabled;
      this.data._sessionId = nextRecSessionId();
      this.data._pinnedPrefixIds = [];
      if (this.data.catalogReady) {
        this.resetScroll(false);
        await this.loadFirstPage(true);
      }
      return true;
    },

    async activate(speciesId?: string) {
      this.resumeScroll();
      const turn = this.data._turn;
      const changed = this.syncSeason();
      const recChanged = this.data._lastRecEnabled !== isPersonalizationEnabled();
      if (recChanged) {
        this.data._lastRecEnabled = isPersonalizationEnabled();
        this.data._sessionId = nextRecSessionId();
        this.data._pinnedPrefixIds = [];
        this.resetScroll(false);
        await this.loadFirstPage(true);
      } else if (speciesId && speciesId !== this.data.speciesId) {
        this.setData({ speciesId });
        this.resetScroll(false);
        await this.loadFirstPage();
      } else if (changed || this.data._bookmark || (!this.data.catalogReady && !this.data._requestSeq)) {
        await this.loadFirstPage();
      }
      await this.restoreEntries(turn);
    },

    onClearSpecies() {
      this.setData({ speciesId: '' });
      this.resetScroll();
      this.loadFirstPage();
    },

    currentQuery() {
      return {
        form: this.data.activeForm,
        speciesId: this.data.speciesId || undefined,
        season: this.data._currentSeason,
      };
    },

    queryFingerprint(): string {
      return `${this.data._currentSeason}|${this.data.activeForm}|${this.data.speciesId}`;
    },

    async loadFirstPage(forceFullRank?: boolean | WechatMiniprogram.BaseEvent) {
      const full = forceFullRank === true;
      const seq = ++this.data._requestSeq;
      const queryKey = this.queryFingerprint();
      this.data._nextCursor = null;
      this.data._cursorQueryKey = '';
      this.data._loadingMore = false;
      if (full) this.data._pinnedPrefixIds = [];
      const isInitial = !this.data.catalogReady;
      this.setData({
        loadFailed: false,
        loadMoreFailed: false,
        loadingMore: false,
        ...(isInitial ? { catalogReady: false } : {}),
      });

      try {
        const page = await listRecommendedBouquetPage(this.currentQuery(), null, PAGE_LIMIT, {
          sessionId: this.data._sessionId,
          preferFastFirstPage: !full,
        });
        if (seq !== this.data._requestSeq) return;
        this.data._catalogVersion = page.version;
        this.data._nextCursor = page.nextCursor;
        this.data._cursorQueryKey = queryKey;
        this.data._pinnedPrefixIds = !full && this.data.activeForm === 'all' && !this.data.speciesId
          ? page.items.map((item) => item.id)
          : [];
        const cards = page.items.map((item) => toCard(item));
        this.data._exposedIds = [];
        this.data._clickedIds = {};
        this.trackExposed(cards);
        this.setData({
          catalogReady: true,
          loadFailed: false,
          loadMoreFailed: false,
          catalogDegraded: isCatalogDegraded(),
          totalCount: page.total,
          hasMore: Boolean(page.nextCursor),
          bouquets: cards,
        }, () => {
          this.schedulePrefetch();
        });
      } catch {
        if (seq !== this.data._requestSeq) return;
        this.setData({ loadFailed: true, loadingMore: false });
      }
    },

    async onReachBottom() {
      if (!this.data._active || this.data.locked) return;
      if (this.data._loadingMore || !this.data.catalogReady) return;
      const queryKey = this.queryFingerprint();
      if (this.data._cursorQueryKey && this.data._cursorQueryKey !== queryKey) {
        this.data._nextCursor = null;
        this.data._cursorQueryKey = '';
        await this.loadFirstPage();
        return;
      }
      if (!this.data._nextCursor) return;
      const seq = this.data._requestSeq;
      const expectedVersion = this.data._catalogVersion;
      this.data._loadingMore = true;
      this.setData({ loadingMore: true, loadMoreFailed: false });

      try {
        const page = await listRecommendedBouquetPage(this.currentQuery(), this.data._nextCursor, PAGE_LIMIT, {
          sessionId: this.data._sessionId,
          preferFastFirstPage: false,
          pinnedPrefixIds: this.data._pinnedPrefixIds.length ? this.data._pinnedPrefixIds : undefined,
        });
        if (seq !== this.data._requestSeq) return;
        if (expectedVersion && page.version && page.version !== expectedVersion) {
          // 严禁跨版本拼接：清空并从第一页重拉
          this.data._loadingMore = false;
          await this.loadFirstPage();
          return;
        }
        const existingIds = new Set(this.data.bouquets.map((b) => b.id));
        const newCards = page.items
          .filter((item) => !existingIds.has(item.id))
          .map((item) => toCard(item));
        this.trackExposed(newCards);

        this.data._nextCursor = page.nextCursor;
        this.data._cursorQueryKey = queryKey;
        this.data._loadingMore = false;
        const startIndex = this.data.bouquets.length;
        if (newCards.length > 0) {
          const patch: Record<string, unknown> = {
            hasMore: Boolean(page.nextCursor),
            loadingMore: false,
            loadMoreFailed: false,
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
          this.setData({ hasMore: Boolean(page.nextCursor), loadingMore: false, loadMoreFailed: false });
        }
      } catch (error) {
        if (seq !== this.data._requestSeq) return;
        this.data._loadingMore = false;
        if (
          error instanceof FloraApiError &&
          (error.code === ERROR_CODES.SNAPSHOT_STALE || error.code === ERROR_CODES.BAD_REQUEST)
        ) {
          this.data._nextCursor = null;
          this.data._cursorQueryKey = '';
          await this.loadFirstPage();
          return;
        }
        this.setData({ loadingMore: false, loadMoreFailed: true });
      }
    },

    onPulling(e: WechatMiniprogram.CustomEvent<{ dy?: number }>) {
      const dy = Number(e?.detail?.dy || 0);
      if (dy >= 24 && !this.data.isPulling) this.setData({ isPulling: true });
      else if (dy < 16 && this.data.isPulling && !this.data.isRefreshing) this.setData({ isPulling: false });
    },

    async onPullRefresh() {
      if (this.data.isRefreshing) return;
      this.setData({ isRefreshing: true, isPulling: true });
      this.flushImpressions();
      this.data._sessionId = nextRecSessionId();
      this.data._pinnedPrefixIds = [];
      try {
        await this.loadFirstPage(true);
      } finally {
        this.setData({ isRefreshing: false, isPulling: false });
      }
    },

    onPullRefreshRestore() {
      if (this.data.isRefreshing || this.data.isPulling) {
        this.setData({ isRefreshing: false, isPulling: false });
      }
    },

    onRetryLoadMore() {
      return this.onReachBottom();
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
      openFloraRoute('collection', { channel: key });
    },

    onResetFilters() {
      this.setData({ activeForm: 'all', speciesId: '', scrollIntoTabId: 'form-tab-all' });
      this.resetScroll();
      this.loadFirstPage();
    },

    onOpenScenePicker() {
      openFloraRoute('scene-picker');
    },

    onOpenSearch() {
      openFloraRoute('search', { scope: 'tiaohua' });
    },

    onOpenBouquet(e: WechatMiniprogram.CustomEvent<{ id: string; seed?: OverlaySeed }>) {
      const { id, seed } = e.detail;
      if (!id) return;
      this.data._clickedIds[id] = 1;
      let resolvedSeed = seed;
      if (!resolvedSeed) {
        const card = this.data.bouquets.find((b) => b.id === id);
        if (card) {
          resolvedSeed = {
            coverUrl: card.coverUrl,
            hdCoverUrl: card.fallbackCoverUrl,
            detailKey: card.detailKey,
            name: card.name,
            shortName: card.shortName,
            badgeText: card.badgeText,
            badgeTone: card.badgeTone,
            subtitle: card.stemsBrief,
          };
        }
      }
      openFloraRoute('bouquet-detail', { id }, resolvedSeed);
    },
  },
});
