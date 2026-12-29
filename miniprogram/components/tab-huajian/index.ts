import { scrollData, scrollMethods } from '../../utils/tab-scroll';
import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { isCatalogDegraded } from '../../services/catalog-client';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import {
  HUAJIAN_COLOR_OPTIONS,
  HUAJIAN_QUICK_FILTERS,
  HUAJIAN_SEASON_TABS,
  listSpeciesPage,
} from '../../services/species';
import type { ColorFamilyKey } from '../../types/scene-picker';
import type { SpeciesQuickFilterKey, SpeciesSeasonFilter, SpeciesSummary } from '../../types/species';
import { getHeaderLayout } from '../../utils/catalog-header';
import { openFloraRoute } from '../../utils/overlay-stack';

const PAGE_LIMIT = 24;

interface TileView {
  readonly id: string;
  readonly name: string;
  readonly nameLong: boolean;
  readonly meaningShort: string;
  readonly imageUrl: string;
  readonly primaryImageUrl: string;
  readonly fallbackImageUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

interface RefreshOverride {
  readonly category?: SpeciesSeasonFilter;
  readonly quickFilter?: SpeciesQuickFilterKey | '';
  readonly colorFamily?: ColorFamilyKey | '';
}

function toTile(sp: SpeciesSummary): TileView {
  const primaryImageUrl = resolveMediaUrl(sp.thumbImageKey || sp.imageKey);
  return {
    id: sp.id,
    name: sp.name,
    nameLong: sp.name.length >= 8,
    meaningShort: sp.meaningShort,
    imageUrl: primaryImageUrl,
    primaryImageUrl,
    fallbackImageUrl: resolveMediaUrl(sp.imageKey),
  };
}

function tabLabelOf(category: SpeciesSeasonFilter): string {
  return HUAJIAN_SEASON_TABS.find((item) => item.key === category)?.label || '全部';
}

Component({
  options: { pureDataPattern: /^_/ },
  properties: { locked: Boolean },
  data: {
    ...scrollData,
    _revision: 0,
    _loaded: false,
    _catalogVersion: '',
    _nextCursor: null as string | null,
    _cursorQueryKey: '',
    _loadingMore: false,
    _currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
    ...getHeaderLayout(),
    seasonClass: '',
    loading: true,
    failed: false,
    loadMoreFailed: false,
    catalogDegraded: false,
    hasMore: false,
    loadingMore: false,
    totalCount: 0,
    seasonTabs: HUAJIAN_SEASON_TABS.map((item) => ({ ...item })),
    quickFilters: HUAJIAN_QUICK_FILTERS.map((item) => ({ ...item })),
    colorOptions: HUAJIAN_COLOR_OPTIONS.map((item) => ({ ...item })),
    category: 'all' as SpeciesSeasonFilter,
    quickFilter: '' as SpeciesQuickFilterKey | '',
    colorFamily: '' as ColorFamilyKey | '',
    activeTabLabel: tabLabelOf('all'),
    scrollIntoTabId: '',
    tiles: [] as TileView[],
  },

  lifetimes: {
    detached() {
      this.data._revision += 1;
      this.deactivate();
    },
  },
  methods: {
    ...scrollMethods,
    entries() { return this.data.tiles; },
    headerBottom() { return this.data.headerHeight; },
    discardEntries() {
      this.data._revision++;
      this.data._loaded = false;
      this.setData({ tiles: [] });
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

    queryFingerprint(
      category?: SpeciesSeasonFilter,
      season?: SeasonKey,
      quickFilter?: SpeciesQuickFilterKey | '',
      colorFamily?: ColorFamilyKey | '',
    ): string {
      const cat = category ?? this.data.category;
      const sea = season ?? this.data._currentSeason;
      const qf = quickFilter ?? this.data.quickFilter;
      const cf = colorFamily ?? this.data.colorFamily;
      return `${sea}|${cat}|${qf}|${cf}`;
    },

    async activate() {
      this.resumeScroll();
      const turn = this.data._turn;
      if (this.syncSeason() || !this.data._loaded || this.data.failed) await this.refresh();
      await this.restoreEntries(turn);
    },

    async refresh(override?: SpeciesSeasonFilter | RefreshOverride) {
      const opts: RefreshOverride = typeof override === 'string' ? { category: override } : (override || {});
      const category = opts.category ?? this.data.category;
      const quickFilter = opts.quickFilter !== undefined ? opts.quickFilter : this.data.quickFilter;
      const colorFamily = opts.colorFamily !== undefined ? opts.colorFamily : this.data.colorFamily;
      const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
      this.data._currentSeason = season;
      const queryKey = this.queryFingerprint(category, season, quickFilter, colorFamily);
      const revision = ++this.data._revision;
      this.data._nextCursor = null;
      this.data._cursorQueryKey = '';
      this.data._loadingMore = false;
      this.setData({ loading: true, failed: false, loadMoreFailed: false, loadingMore: false });
      try {
        const page = await listSpeciesPage(
          { season, seasonTab: category, quickFilter, colorFamily },
          null,
          PAGE_LIMIT,
        );
        if (this.data._revision !== revision) return;
        this.data._loaded = true;
        this.data._catalogVersion = page.version;
        this.data._nextCursor = page.nextCursor;
        this.data._cursorQueryKey = queryKey;
        this.setData({
          tiles: page.items.map(toTile),
          totalCount: page.total,
          hasMore: Boolean(page.nextCursor),
          catalogDegraded: isCatalogDegraded(),
          loading: false,
          loadMoreFailed: false,
        });
      } catch {
        if (this.data._revision === revision) {
          this.setData({ loading: false, failed: true, tiles: [], totalCount: 0, hasMore: false });
        }
      }
    },

    async onReachBottom() {
      if (!this.data._active || this.data.locked) return;
      if (this.data._loadingMore || this.data.loading) return;
      const queryKey = this.queryFingerprint();
      if (this.data._cursorQueryKey && this.data._cursorQueryKey !== queryKey) {
        this.data._nextCursor = null;
        this.data._cursorQueryKey = '';
        await this.refresh();
        return;
      }
      if (!this.data._nextCursor) return;
      const revision = this.data._revision;
      const expectedVersion = this.data._catalogVersion;
      this.data._loadingMore = true;
      this.setData({ loadingMore: true, loadMoreFailed: false });
      try {
        const page = await listSpeciesPage(
          {
            season: this.data._currentSeason,
            seasonTab: this.data.category,
            quickFilter: this.data.quickFilter,
            colorFamily: this.data.colorFamily,
          },
          this.data._nextCursor,
          PAGE_LIMIT,
        );
        if (this.data._revision !== revision) return;
        if (expectedVersion && page.version && page.version !== expectedVersion) {
          this.data._loadingMore = false;
          await this.refresh();
          return;
        }
        const seen = new Set(this.data.tiles.map((t) => t.id));
        const newTiles = page.items.filter((sp) => !seen.has(sp.id)).map(toTile);
        this.data._nextCursor = page.nextCursor;
        this.data._cursorQueryKey = queryKey;
        this.data._loadingMore = false;
        const startIndex = this.data.tiles.length;
        if (newTiles.length > 0) {
          const patch: Record<string, unknown> = {
            totalCount: page.total,
            hasMore: Boolean(page.nextCursor),
            loadingMore: false,
            loadMoreFailed: false,
          };
          newTiles.forEach((tile, offset) => {
            patch[`tiles[${startIndex + offset}]`] = tile;
          });
          this.setData(patch);
          if (this.data.tiles.length === startIndex) {
            this.setData({ tiles: [...this.data.tiles, ...newTiles] });
          }
        } else {
          this.setData({ hasMore: Boolean(page.nextCursor), loadingMore: false, loadMoreFailed: false });
        }
      } catch (error) {
        if (this.data._revision !== revision) return;
        this.data._loadingMore = false;
        if (
          error instanceof FloraApiError &&
          (error.code === ERROR_CODES.SNAPSHOT_STALE || error.code === ERROR_CODES.BAD_REQUEST)
        ) {
          this.data._nextCursor = null;
          this.data._cursorQueryKey = '';
          await this.refresh();
          return;
        }
        this.setData({ loadingMore: false, loadMoreFailed: true });
      }
    },

    onRetryLoadMore() {
      return this.onReachBottom();
    },

    onTileImageError(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; index?: number };
      const idx = ds.id ? this.data.tiles.findIndex((t) => t.id === ds.id) : Number(ds.index);
      const tile = this.data.tiles[idx];
      if (!tile) return;
      if (!tile.fallbackUsed && tile.fallbackImageUrl && tile.fallbackImageUrl !== tile.imageUrl) {
        this.setData({
          [`tiles[${idx}]`]: { ...tile, imageUrl: tile.fallbackImageUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`tiles[${idx}]`]: { ...tile, imageError: true },
      });
    },

    onRetryTileImage(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.tiles.findIndex((t) => t.id === id) : -1;
      const tile = this.data.tiles[idx];
      if (!tile) return;
      this.setData({
        [`tiles[${idx}]`]: {
          ...tile,
          imageUrl: tile.primaryImageUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (tile.retryTick || 0) + 1,
        },
      });
    },

    applySeasonFilter(category: SpeciesSeasonFilter) {
      this.setData({
        category,
        activeTabLabel: tabLabelOf(category),
        scrollIntoTabId: `season-tab-${category}`,
      });
      this.resetScroll();
      this.refresh({ category });
    },

    onCategory(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: string }).key;
      const tab = HUAJIAN_SEASON_TABS.find((item) => item.key === key);
      if (!tab) return;
      this.applySeasonFilter(tab.key);
    },

    onQuickFilter(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: string }).key as SpeciesQuickFilterKey | undefined;
      if (!key || !HUAJIAN_QUICK_FILTERS.some((item) => item.key === key)) return;
      if (key === 'petSafe' && (this.data.catalogDegraded || isCatalogDegraded())) {
        wx.showToast({ title: '目录待更新，暂时停用养宠安全筛选', icon: 'none' });
        return;
      }
      const next: SpeciesQuickFilterKey | '' = this.data.quickFilter === key ? '' : key;
      this.setData({ quickFilter: next });
      this.resetScroll();
      this.refresh({ quickFilter: next });
    },

    onColorFamily(e: WechatMiniprogram.BaseEvent) {
      const key = (e.currentTarget.dataset as { key?: string }).key as ColorFamilyKey | undefined;
      if (!key || !HUAJIAN_COLOR_OPTIONS.some((item) => item.key === key)) return;
      const next: ColorFamilyKey | '' = this.data.colorFamily === key ? '' : key;
      this.setData({ colorFamily: next });
      this.resetScroll();
      this.refresh({ colorFamily: next });
    },

    onClearQuickFilters() {
      if (!this.data.quickFilter && !this.data.colorFamily) return;
      this.setData({ quickFilter: '', colorFamily: '' });
      this.resetScroll();
      this.refresh({ quickFilter: '', colorFamily: '' });
    },

    onReset() {
      if (this.data.failed) {
        this.refresh();
        return;
      }
      this.setData({
        category: 'all',
        quickFilter: '',
        colorFamily: '',
        activeTabLabel: tabLabelOf('all'),
        scrollIntoTabId: 'season-tab-all',
      });
      this.resetScroll();
      this.refresh({ category: 'all', quickFilter: '', colorFamily: '' });
    },

    onOpenSearch() {
      openFloraRoute('search', { scope: 'huajian' });
    },

    onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
      const id = String((e.currentTarget.dataset as { id?: string }).id || '');
      if (!id) return;
      const tile = this.data.tiles.find((t) => t.id === id);
      openFloraRoute(
        'species-detail',
        { id },
        tile ? { coverUrl: tile.imageUrl, name: tile.name, meaningShort: tile.meaningShort } : undefined,
      );
    },
  },
});
