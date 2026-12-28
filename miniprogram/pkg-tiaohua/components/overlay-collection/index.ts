import type { FloraAppOption } from '../../../app';
import { formatStemsBrief } from '../../../components/bouquet-card/model';
import { COLLECTION_CHANNELS, normalizeCollectionChannel } from '../../../config/catalog-constants';
import { FEATURES, type SeasonKey } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { bootstrapCatalog, isCatalogDegraded } from '../../../services/catalog-client';
import { ERROR_CODES, FloraApiError } from '../../../services/request';
import type { BouquetSummary } from '../../../types/bouquet';
import type { CollectionChannel, CollectionChannelKey, CollectionSubTabKey } from '../../../types/collection';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';
import { listCollectionBouquetPage } from '../../services/collection';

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
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

function getChannelMeta(key: CollectionChannelKey): CollectionChannel {
  return COLLECTION_CHANNELS.find((item) => item.key === key) || COLLECTION_CHANNELS[0];
}

function resolveCurrentSeason(): SeasonKey {
  if (typeof getApp === 'function') {
    const app = getApp<FloraAppOption>();
    if (app?.globalData?.season) return app.globalData.season;
  }
  return FEATURES.DEFAULT_SEASON;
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
  };
}

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    overlayMode: {
      type: Boolean,
      value: false,
    },
    overlayKey: {
      type: String,
      value: '',
    },
    channel: {
      type: String,
      value: 'daily',
    },
    seasonClass: {
      type: String,
      value: '',
    },
    initialScrollTop: {
      type: Number,
      value: 0,
    },
    refreshTick: {
      type: Number,
      value: 0,
    },
    isTop: {
      type: Boolean,
      value: true,
    },
  },

  data: {
    _attached: false,
    _requestSeq: 0,
    _disposed: false,
    _loadingMore: false,
    _offset: 0,
    _scrollTop: 0,
    channelKey: 'daily' as CollectionChannelKey,
    channelMeta: COLLECTION_CHANNELS[0] as CollectionChannel,
    subTabs: COLLECTION_CHANNELS[0].subTabs as CollectionChannel['subTabs'],
    activeSubTab: 'all' as CollectionSubTabKey,
    activeSeasonClass: '',
    scrolled: false,
    scrollTarget: 0,
    scrollAnimated: false,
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
      this.syncSeason();
      this.initChannel(this.properties.channel);
      const restoreTop = Math.max(0, Number(this.properties.initialScrollTop) || 0);
      this.data._scrollTop = restoreTop;
      if (restoreTop > 0) {
        this.setData({
          scrollTarget: restoreTop,
          scrollAnimated: false,
          scrolled: restoreTop > 8,
        });
      }
      if (this.properties.overlayMode && this.properties.overlayKey) {
        this.triggerEvent('ready', { key: this.properties.overlayKey });
      }
      this.loadFirstPage();
    },

    detached() {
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
      if (this.properties.seasonClass) {
        if (this.data.activeSeasonClass !== this.properties.seasonClass) {
          this.setData({ activeSeasonClass: this.properties.seasonClass });
        }
        return;
      }
      const cls = getSeasonMeta(resolveCurrentSeason()).className;
      if (cls !== this.data.activeSeasonClass) {
        this.setData({ activeSeasonClass: cls });
      }
    },

    initChannel(rawChannel?: string) {
      const channelKey = normalizeCollectionChannel(rawChannel);
      const channelMeta = getChannelMeta(channelKey);
      const defaultSubTab: CollectionSubTabKey = channelKey === 'season'
        ? resolveCurrentSeason()
        : (channelMeta.subTabs[0]?.key || 'all');
      this.setData({
        channelKey,
        channelMeta,
        subTabs: channelMeta.subTabs,
        activeSubTab: defaultSubTab,
        catalogDegraded: isCatalogDegraded(),
        degradedBlocked: false,
      });
    },

    onBack() {
      this.triggerEvent('close', { key: this.data.overlayKey });
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      const top = Math.max(0, Number(e?.detail?.scrollTop) || 0);
      this.data._scrollTop = top;
      const scrolled = top > 8;
      if (scrolled !== this.data.scrolled) this.setData({ scrolled });
      if (this.data.overlayMode && this.data.overlayKey) {
        updateOverlayScrollTop(this.data.overlayKey, top);
        this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: top });
      }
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

    async loadFirstPage() {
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
        const page = await listCollectionBouquetPage({
          channel: channelKey,
          subTab: activeSubTab,
          season: channelKey === 'season' ? (activeSubTab as SeasonKey) : resolveCurrentSeason(),
          offset: 0,
          limit: PAGE_SIZE,
        });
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
        const items = page.items.map(mapCollectionCard);
        const nextSubTabs = Array.isArray(page.subTabs) && page.subTabs.length
          ? page.subTabs
          : this.data.channelMeta.subTabs;
        const resolvedSubTab = nextSubTabs.some((tab) => tab.key === activeSubTab)
          ? activeSubTab
          : (nextSubTabs[0]?.key || 'all');
        this.data._offset = page.offset + page.items.length;
        this.setData({
          ready: true,
          loadFailed: false,
          degradedBlocked: false,
          catalogDegraded: degraded,
          subTabs: nextSubTabs,
          activeSubTab: resolvedSubTab,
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
          season: channelKey === 'season' ? (activeSubTab as SeasonKey) : resolveCurrentSeason(),
          offset,
          limit: PAGE_SIZE,
        });
        if (this.data._disposed || seq !== this.data._requestSeq) return;
        const degraded = isCatalogDegraded();
        if (channelKey === 'pet' && degraded) {
          this.data._loadingMore = false;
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
      this.setData({ activeSubTab: key });
      this.scrollToTop(true);
      return this.loadFirstPage();
    },

    onResetSubTab() {
      if (this.data.channelKey === 'season' || this.data.activeSubTab === 'all') return;
      this.setData({ activeSubTab: 'all' });
      this.scrollToTop(true);
      return this.loadFirstPage();
    },

    onCardImageError(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.items.findIndex((item) => item.id === id) : -1;
      const card = this.data.items[idx];
      if (!card) return;
      if (!card.fallbackUsed && card.fallbackCoverUrl && card.fallbackCoverUrl !== card.coverUrl) {
        this.setData({
          [`items[${idx}]`]: { ...card, coverUrl: card.fallbackCoverUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`items[${idx}]`]: { ...card, imageError: true },
      });
    },

    onRetryCardImage(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.items.findIndex((item) => item.id === id) : -1;
      const card = this.data.items[idx];
      if (!card) return;
      this.setData({
        [`items[${idx}]`]: {
          ...card,
          coverUrl: card.primaryCoverUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (card.retryTick || 0) + 1,
        },
      });
    },

    onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const card = this.data.items.find((item) => item.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        card
          ? {
              coverUrl: card.coverUrl,
              name: card.name,
              shortName: card.shortName,
              badgeText: card.badgeText,
              badgeTone: card.badgeTone,
            }
          : undefined,
      );
    },
  },
});
