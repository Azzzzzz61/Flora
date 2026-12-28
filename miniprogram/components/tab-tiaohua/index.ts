import { scrollData, scrollMethods } from '../../utils/tab-scroll';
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
import { openFloraRoute, type OverlaySeed } from '../../utils/overlay-stack';

interface KingTabView {
  readonly key: TiaohuaKingKey;
  readonly label: string;
  readonly icon: string;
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
    ...getHeaderLayout(),
    seasonClass: '',
    loadFailed: false,
    loadMoreFailed: false,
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

    async activate(speciesId?: string) {
      this.resumeScroll();
      const turn = this.data._turn;
      const changed = this.syncSeason();
      if (speciesId && speciesId !== this.data.speciesId) {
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
        king: this.data.activeKing || undefined,
        season: this.data._currentSeason,
      };
    },

    queryFingerprint(): string {
      return `${this.data._currentSeason}|${this.data.activeForm}|${this.data.activeKing}|${this.data.speciesId}`;
    },

    async loadFirstPage() {
      const seq = ++this.data._requestSeq;
      const queryKey = this.queryFingerprint();
      this.data._nextCursor = null;
      this.data._cursorQueryKey = '';
      this.data._loadingMore = false;
      const isInitial = !this.data.catalogReady;
      this.setData({
        loadFailed: false,
        loadMoreFailed: false,
        loadingMore: false,
        ...(isInitial ? { catalogReady: false } : {}),
      });

      try {
        const page = await listBouquetPage(this.currentQuery(), null, PAGE_LIMIT);
        if (seq !== this.data._requestSeq) return;
        this.data._catalogVersion = page.version;
        this.data._nextCursor = page.nextCursor;
        this.data._cursorQueryKey = queryKey;
        this.setData({
          catalogReady: true,
          loadFailed: false,
          loadMoreFailed: false,
          catalogDegraded: isCatalogDegraded(),
          totalCount: page.total,
          hasMore: Boolean(page.nextCursor),
          bouquets: page.items.map((item) => toCard(item)),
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
        const page = await listBouquetPage(this.currentQuery(), this.data._nextCursor, PAGE_LIMIT);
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
      const activeKing = this.data.activeKing === key ? '' : key;
      this.setData({ activeKing });
      this.resetScroll();
      this.loadFirstPage();
    },

    onResetFilters() {
      this.setData({ activeForm: 'all', speciesId: '', activeKing: '', scrollIntoTabId: 'form-tab-all' });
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
      let resolvedSeed = seed;
      if (!resolvedSeed) {
        const card = this.data.bouquets.find((b) => b.id === id);
        if (card) {
          resolvedSeed = {
            coverUrl: card.coverUrl,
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
