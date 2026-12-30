import { formatStemsBrief } from '../../../components/bouquet-card/model';
import { COLLECTION_CHANNELS, normalizeCollectionChannel } from '../../../config/catalog-constants';
import { FEATURES, type SeasonKey } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { bootstrapCatalog, isCatalogDegraded } from '../../../services/catalog-client';
import { nextRecSessionId, recordRecImpressions } from '../../../services/rec-bridge';
import { ERROR_CODES, FloraApiError } from '../../../services/request';
import type { BouquetSummary } from '../../../types/bouquet';
import type { CollectionChannel, CollectionChannelKey, CollectionSubTabKey } from '../../../types/collection';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';
import { COLLECTION_SUB_TABS, listCollectionBouquetPage } from '../../services/collection';
import {
  buildInitialScrollPatch,
  handleCoverListError,
  handleCoverListRetry,
  notifyOverlayReady,
  OVERLAY_TOP_PROPERTIES,
  resolveCurrentSeasonKey,
  resolveOverlaySeasonClass,
  syncOverlayScroll,
  triggerOverlayClose,
} from '../../utils/overlay-common';

const PAGE_SIZE = 12;

interface CollectionCardView {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
  readonly stemsBrief: string;
  readonly badgeText: string;
  readonly badgeTone: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly detailKey?: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

function getChannelMeta(key: CollectionChannelKey): CollectionChannel {
  return COLLECTION_CHANNELS.find((item) => item.key === key) || COLLECTION_CHANNELS[0];
}

function mapCollectionCard(bouquet: BouquetSummary): CollectionCardView {
  const primaryCoverUrl = resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey);
  return {
    id: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    stemsBrief: formatStemsBrief(bouquet.stemsSummary),
    badgeText: bouquet.badgeText,
    badgeTone: bouquet.badgeTone,
    coverUrl: primaryCoverUrl,
    primaryCoverUrl,
    fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
    detailKey: bouquet.detailKey || '',
  };
}

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    ...OVERLAY_TOP_PROPERTIES,
    channel: { type: String, value: 'daily' },
    seasonClass: { type: String, value: '' },
  },

  data: {
    _attached: false,
    _requestSeq: 0,
    _disposed: false,
    _loadingMore: false,
    _offset: 0,
    _scrollTop: 0,
    _sessionId: 0,
    _exposedIds: [] as string[],
    _clickedIds: {} as Record<string, 1>,
    _spinTimer: null as ReturnType<typeof setTimeout> | null,
    channelKey: 'daily' as CollectionChannelKey,
    channelMeta: COLLECTION_CHANNELS[0] as CollectionChannel,
    subTabs: COLLECTION_SUB_TABS.daily,
    activeSubTab: 'all' as CollectionSubTabKey,
    activeSubTabScrollId: 'col-sub-all',
    activeSeasonClass: '',
    scrolled: false,
    scrollTarget: 0,
    scrollAnimated: false,
    refreshingSpin: false,
    ready: false,
    loadFailed: false,
    degradedBlocked: false,
    catalogDegraded: false,
    loadingMore: false,
    loadMoreFailed: false,
    hasMore: false,
    listAnimTick: 0,
    items: [] as CollectionCardView[],
    totalMatched: 0,
  },

  lifetimes: {
    attached() {
      this.data._attached = true;
      this.data._sessionId = nextRecSessionId();
      this.data._exposedIds = [];
      this.data._clickedIds = {};
      this.syncSeason();
      this.initChannel(this.properties.channel);
      const { top, patch } = buildInitialScrollPatch(this.properties.initialScrollTop, 8, true);
      this.data._scrollTop = top;
      if (Object.keys(patch).length) this.setData(patch);
      notifyOverlayReady(this);
      this.loadFirstPage();
    },

    detached() {
      this.flushImpressions();
      if (this.data._spinTimer !== null) {
        clearTimeout(this.data._spinTimer);
        this.data._spinTimer = null;
      }
      this.data._disposed = true;
      this.data._requestSeq += 1;
      this.data._loadingMore = false;
    },
  },

  pageLifetimes: {
    show() {
      this.syncSeason();
      const degraded = isCatalogDegraded();
      if (degraded !== this.data.catalogDegraded) {
        this.setData({ catalogDegraded: degraded });
        if (this.data.channelKey === 'pet') {
          this.loadFirstPage();
        }
      }
    },
  },

  observers: {
    channel(nextChannel: string) {
      if (!this.data._attached) return;
      const normalized = normalizeCollectionChannel(nextChannel);
      if (normalized !== this.data.channelKey) {
        this.flushImpressions();
        this.data._sessionId = nextRecSessionId();
        this.initChannel(normalized);
        this.scrollToTop(false);
        this.loadFirstPage();
      }
    },
    seasonClass(nextSeasonClass: string) {
      if (nextSeasonClass && nextSeasonClass !== this.data.activeSeasonClass) {
        this.setData({ activeSeasonClass: nextSeasonClass });
      }
    },
    refreshTick() {
      this.syncSeason();
      const degraded = isCatalogDegraded();
      if (this.data._attached && this.data.channelKey === 'pet' && degraded !== this.data.catalogDegraded) {
        this.loadFirstPage();
      }
    },
  },

  methods: {
    syncSeason() {
      const cls = resolveOverlaySeasonClass(this.properties.seasonClass);
      if (cls !== this.data.activeSeasonClass) {
        this.setData({ activeSeasonClass: cls });
      }
    },

    initChannel(rawChannel?: string) {
      const channelKey = normalizeCollectionChannel(rawChannel);
      const channelMeta = getChannelMeta(channelKey);
      const subTabs = COLLECTION_SUB_TABS[channelKey];
      const defaultSubTab: CollectionSubTabKey = channelKey === 'season'
        ? resolveCurrentSeasonKey()
        : (subTabs[0]?.key || 'all');
      this.setData({
        channelKey,
        channelMeta,
        subTabs,
        activeSubTab: defaultSubTab,
        activeSubTabScrollId: `col-sub-${defaultSubTab}`,
        catalogDegraded: isCatalogDegraded(),
        degradedBlocked: false,
      });
    },

    trackExposed(items: readonly CollectionCardView[]) {
      const seen = new Set(this.data._exposedIds);
      for (const item of items) {
        if (item.id && !seen.has(item.id)) {
          seen.add(item.id);
          this.data._exposedIds.push(item.id);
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

    onBack() {
      this.flushImpressions();
      triggerOverlayClose(this);
    },

    async onShuffleBatch() {
      if (this.data.degradedBlocked) return;
      try {
        wx.vibrateShort({ type: 'light' });
      } catch {
        // 忽略不支持轻触感反馈的环境
      }
      if (this.data._spinTimer !== null) clearTimeout(this.data._spinTimer);
      this.setData({ refreshingSpin: true });
      this.data._spinTimer = setTimeout(() => {
        this.data._spinTimer = null;
        if (!this.data._disposed) this.setData({ refreshingSpin: false });
      }, 480);
      this.flushImpressions();
      this.data._sessionId = nextRecSessionId();
      this.scrollToTop(true);
      await this.loadFirstPage();
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      this.data._scrollTop = syncOverlayScroll(this, e, 8);
    },

    scrollToTop(animated = true) {
      if (this.data._scrollTop > 0) {
        this.data._scrollTop = 0;
        const nextTarget = this.data.scrollTarget === 0 ? 0.1 : 0;
        this.setData({ scrollAnimated: animated, scrollTarget: nextTarget, scrolled: false });
        if (this.data.overlayMode && this.data.overlayKey) {
          updateOverlayScrollTop(this.data.overlayKey, 0);
          this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: 0 });
        }
      }
    },

    syncShareCover(imageUrl = '') {
      if (!this.data.overlayMode) this.triggerEvent('sharecover', { imageUrl });
    },

    async loadFirstPage(): Promise<void> {
      this.syncShareCover();
      const seq = ++this.data._requestSeq;
      this.data._loadingMore = false;
      this.data._offset = 0;

      const channelKey = this.data.channelKey;
      const activeSubTab = this.data.activeSubTab;

      if (channelKey === 'pet' && isCatalogDegraded()) {
        this.setData({
          ready: true,
          loadFailed: false,
          degradedBlocked: true,
          catalogDegraded: true,
          loadingMore: false,
          loadMoreFailed: false,
          hasMore: false,
          items: [],
          totalMatched: 0,
        });
        return;
      }

      this.setData({
        ready: false,
        loadFailed: false,
        degradedBlocked: false,
        catalogDegraded: isCatalogDegraded(),
        loadingMore: false,
        loadMoreFailed: false,
        hasMore: false,
        items: [],
        totalMatched: 0,
      });

      try {
        if (!this.data._sessionId) this.data._sessionId = nextRecSessionId();
        const page = await listCollectionBouquetPage({
          channel: channelKey,
          subTab: activeSubTab,
          season: channelKey === 'season' ? (activeSubTab as SeasonKey) : resolveCurrentSeasonKey(),
          offset: 0,
          limit: PAGE_SIZE,
        }, { enabled: true, sessionId: this.data._sessionId });
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const degraded = isCatalogDegraded();
        if (channelKey === 'pet' && degraded) {
          this.setData({
            ready: true,
            loadFailed: false,
            degradedBlocked: true,
            catalogDegraded: true,
            items: [],
            totalMatched: 0,
            hasMore: false,
          });
          return;
        }
        const nextSubTabs = Array.isArray(page.subTabs) && page.subTabs.length
          ? page.subTabs
          : COLLECTION_SUB_TABS[channelKey];
        const resolvedSubTab = nextSubTabs.some((tab) => tab.key === activeSubTab)
          ? activeSubTab
          : (nextSubTabs[0]?.key || 'all');
        // 切版后原标签可能已隐藏，回到首项时同步重取对应列表。
        if (resolvedSubTab !== activeSubTab) {
          this.setData({
            subTabs: nextSubTabs,
            activeSubTab: resolvedSubTab,
            activeSubTabScrollId: `col-sub-${resolvedSubTab}`,
          });
          return this.loadFirstPage();
        }
        const items = page.items.map(mapCollectionCard);
        this.data._exposedIds = [];
        this.data._clickedIds = {};
        this.trackExposed(items);
        this.syncShareCover(items[0]?.fallbackCoverUrl);
        this.data._offset = page.offset + page.items.length;
        this.setData({
          ready: true,
          loadFailed: false,
          degradedBlocked: false,
          catalogDegraded: degraded,
          subTabs: nextSubTabs,
          items,
          totalMatched: page.totalMatched,
          hasMore: page.hasMore,
          listAnimTick: this.data.listAnimTick + 1,
        });
      } catch (error) {
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const degraded = isCatalogDegraded();
        const isPetDegraded = channelKey === 'pet'
          && (degraded || (error instanceof FloraApiError && error.code === ERROR_CODES.SERVICE_UNAVAILABLE));
        if (isPetDegraded) {
          this.setData({
            ready: true,
            loadFailed: false,
            degradedBlocked: true,
            catalogDegraded: true,
            loadingMore: false,
            loadMoreFailed: false,
            hasMore: false,
            items: [],
            totalMatched: 0,
          });
          return;
        }
        this.setData({
          ready: true,
          loadFailed: true,
          degradedBlocked: false,
          catalogDegraded: degraded,
          loadingMore: false,
        });
      }
    },

    async onLoadMore() {
      if (
        !this.data.ready
        || this.data.loadFailed
        || this.data.degradedBlocked
        || !this.data.hasMore
        || this.data._loadingMore
      ) {
        return;
      }
      const seq = this.data._requestSeq;
      const offset = this.data._offset || this.data.items.length;
      const channelKey = this.data.channelKey;
      const activeSubTab = this.data.activeSubTab;

      this.data._loadingMore = true;
      this.setData({ loadingMore: true, loadMoreFailed: false });

      try {
        const page = await listCollectionBouquetPage({
          channel: channelKey,
          subTab: activeSubTab,
          season: channelKey === 'season' ? (activeSubTab as SeasonKey) : resolveCurrentSeasonKey(),
          offset,
          limit: PAGE_SIZE,
        }, { enabled: true, sessionId: this.data._sessionId || nextRecSessionId() });
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const degraded = isCatalogDegraded();
        if (channelKey === 'pet' && degraded) {
          this.data._loadingMore = false;
          this.syncShareCover();
          this.setData({
            degradedBlocked: true,
            catalogDegraded: true,
            loadingMore: false,
            loadMoreFailed: false,
            hasMore: false,
            items: [],
            totalMatched: 0,
          });
          return;
        }
        const seen = new Set(this.data.items.map((item) => item.id));
        const appended = page.items.filter((item) => !seen.has(item.id)).map(mapCollectionCard);
        this.trackExposed(appended);
        this.data._offset = page.offset + page.items.length;
        this.data._loadingMore = false;
        this.setData({
          items: [...this.data.items, ...appended],
          totalMatched: page.totalMatched,
          hasMore: page.hasMore,
          loadingMore: false,
          loadMoreFailed: false,
          catalogDegraded: degraded,
        });
      } catch (error) {
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        this.data._loadingMore = false;
        const degraded = isCatalogDegraded();
        if (
          channelKey === 'pet'
          && (degraded || (error instanceof FloraApiError && error.code === ERROR_CODES.SERVICE_UNAVAILABLE))
        ) {
          this.syncShareCover();
          this.setData({
            degradedBlocked: true,
            catalogDegraded: true,
            loadingMore: false,
            loadMoreFailed: false,
            hasMore: false,
            items: [],
            totalMatched: 0,
          });
          return;
        }
        this.setData({ loadingMore: false, loadMoreFailed: true });
      }
    },

    onRetryLoadMore() {
      return this.onLoadMore();
    },

    async onRetry() {
      if (!FEATURES.USE_MOCK_DATA && this.data.degradedBlocked) {
        await bootstrapCatalog({ force: true }).catch(() => null);
      }
      return this.loadFirstPage();
    },

    onSelectSubTab(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: CollectionSubTabKey }).key;
      if (!key || key === this.data.activeSubTab) return;
      if (!this.data.subTabs.some((tab) => tab.key === key)) return;
      this.flushImpressions();
      this.setData({ activeSubTab: key, activeSubTabScrollId: `col-sub-${key}` });
      this.scrollToTop(true);
      return this.loadFirstPage();
    },

    onResetSubTab() {
      if (this.data.channelKey === 'season' || this.data.activeSubTab === 'all') return;
      this.flushImpressions();
      this.setData({ activeSubTab: 'all', activeSubTabScrollId: 'col-sub-all' });
      this.scrollToTop(true);
      return this.loadFirstPage();
    },

    onCardImageError(e: WechatMiniprogram.BaseEvent) {
      handleCoverListError(this, 'items', this.data.items, (e.currentTarget.dataset as { id?: string }).id);
    },

    onRetryCardImage(e: WechatMiniprogram.BaseEvent) {
      handleCoverListRetry(this, 'items', this.data.items, (e.currentTarget.dataset as { id?: string }).id);
    },

    onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      this.data._clickedIds[id] = 1;
      const card = this.data.items.find((item) => item.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        card
          ? {
              coverUrl: card.coverUrl,
              hdCoverUrl: card.fallbackCoverUrl,
              detailKey: card.detailKey,
              name: card.name,
              shortName: card.shortName,
              badgeText: card.badgeText,
              badgeTone: card.badgeTone,
              subtitle: card.stemsBrief,
            }
          : undefined,
      );
    },
  },
});
