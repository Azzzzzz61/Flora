import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { isCatalogDegraded } from '../../services/catalog-client';
import { ERROR_CODES, FloraApiError } from '../../services/request';
import { HUAJIAN_SEASON_TABS, listSpeciesPage } from '../../services/species';
import type { SpeciesSeasonFilter, SpeciesSummary } from '../../types/species';
import { getHeaderLayout } from '../../utils/catalog-header';
import { getTabMist } from '../../utils/tab-mist';

const RESET_DURATION = 180;
const PAGE_LIMIT = 24;

interface TileView {
  readonly id: string;
  readonly name: string;
  readonly nameLong: boolean;
  readonly meaningShort: string;
  readonly imageUrl: string;
  readonly fallbackImageUrl: string;
  readonly fallbackUsed?: boolean;
}

function toTile(sp: SpeciesSummary): TileView {
  return {
    id: sp.id,
    name: sp.name,
    nameLong: sp.name.length >= 8,
    meaningShort: sp.meaningShort,
    imageUrl: resolveMediaUrl(sp.thumbImageKey || sp.imageKey),
    fallbackImageUrl: resolveMediaUrl(sp.imageKey),
  };
}

function tabLabelOf(category: SpeciesSeasonFilter): string {
  return HUAJIAN_SEASON_TABS.find((item) => item.key === category)?.label || '全部';
}

Page({
  revision: 0,
  loaded: false,
  catalogVersion: '',
  nextCursor: null as string | null,
  loadingMore: false,
  currentSeason: FEATURES.DEFAULT_SEASON as SeasonKey,
  lastScrollTop: 0,
  resetTimer: undefined as ReturnType<typeof setTimeout> | undefined,

  data: {
    ...getHeaderLayout(),
    ...getTabMist(),
    seasonClass: '',
    navSolid: false,
    loading: true,
    failed: false,
    catalogDegraded: false,
    hasMore: false,
    loadingMore: false,
    totalCount: 0,
    seasonTabs: HUAJIAN_SEASON_TABS.map((item) => ({ ...item })),
    category: 'all' as SpeciesSeasonFilter,
    activeTabLabel: tabLabelOf('all'),
    scrollIntoTabId: '',
    tiles: [] as TileView[],
  },

  async onShow() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    const seasonChanged = season !== this.currentSeason;
    this.currentSeason = season;
    this.setData({ ...getTabMist(this.data.mistAlternate), seasonClass: getSeasonMeta(season).className });
    const bar = this.getTabBar?.() as {
      syncState?: (index: number, season: SeasonKey) => void;
      setHidden?: (hidden: boolean) => void;
    } | undefined;
    bar?.syncState?.(0, season);
    bar?.setHidden?.(false);
    if (!this.loaded || this.data.failed || seasonChanged) {
      await this.refresh();
    }
  },

  onResize() {
    this.setData(getHeaderLayout());
  },

  onPageScroll({ scrollTop }: WechatMiniprogram.Page.IPageScrollOption) {
    if (this.resetTimer !== undefined && scrollTop > 0) return;
    this.cancelReset();
    this.lastScrollTop = scrollTop;
    const navSolid = scrollTop > 10;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
  },

  syncViewport() {
    if (typeof this.createSelectorQuery !== 'function') return;
    const previous = this.lastScrollTop;
    this.createSelectorQuery().selectViewport().scrollOffset(({ scrollTop }) => {
      if (this.lastScrollTop === previous) this.onPageScroll({ scrollTop });
    }).exec();
  },

  cancelReset() {
    if (this.resetTimer === undefined) return;
    clearTimeout(this.resetTimer);
    this.resetTimer = undefined;
  },

  onUnload() {
    this.revision += 1;
    this.cancelReset();
  },

  resetScroll() {
    const shouldScroll = this.lastScrollTop > 0;
    this.lastScrollTop = 0;
    if (this.data.navSolid) this.setData({ navSolid: false });
    if (!shouldScroll) return;
    this.resetTimer = setTimeout(() => {
      this.resetTimer = undefined;
      this.syncViewport();
    }, RESET_DURATION + 40);
    wx.pageScrollTo({ scrollTop: 0, duration: RESET_DURATION });
  },

  async refresh(overrideCategory?: SpeciesSeasonFilter) {
    const category = overrideCategory ?? this.data.category;
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.currentSeason = season;
    const revision = ++this.revision;
    this.nextCursor = null;
    this.loadingMore = false;
    this.setData({ loading: true, failed: false, loadingMore: false });
    try {
      const page = await listSpeciesPage({ season, seasonTab: category }, null, PAGE_LIMIT);
      if (this.revision !== revision) return;
      this.loaded = true;
      this.catalogVersion = page.version;
      this.nextCursor = page.nextCursor;
      this.setData({
        tiles: page.items.map(toTile),
        totalCount: page.total,
        hasMore: Boolean(page.nextCursor),
        catalogDegraded: isCatalogDegraded(),
        loading: false,
      });
    } catch {
      if (this.revision === revision) {
        this.setData({ loading: false, failed: true, tiles: [], totalCount: 0, hasMore: false });
      }
    }
  },

  async onReachBottom() {
    if (this.loadingMore || !this.nextCursor || this.data.loading) return;
    const revision = this.revision;
    const expectedVersion = this.catalogVersion;
    this.loadingMore = true;
    this.setData({ loadingMore: true });
    try {
      const page = await listSpeciesPage(
        { season: this.currentSeason, seasonTab: this.data.category },
        this.nextCursor,
        PAGE_LIMIT,
      );
      if (this.revision !== revision) return;
      if (expectedVersion && page.version && page.version !== expectedVersion) {
        this.loadingMore = false;
        await this.refresh();
        return;
      }
      const seen = new Set(this.data.tiles.map((t) => t.id));
      const newTiles = page.items.filter((sp) => !seen.has(sp.id)).map(toTile);
      this.nextCursor = page.nextCursor;
      this.loadingMore = false;
      const startIndex = this.data.tiles.length;
      if (newTiles.length > 0) {
        const patch: Record<string, unknown> = {
          totalCount: page.total,
          hasMore: Boolean(page.nextCursor),
          loadingMore: false,
        };
        newTiles.forEach((tile, offset) => {
          patch[`tiles[${startIndex + offset}]`] = tile;
        });
        this.setData(patch);
        if (this.data.tiles.length === startIndex) {
          this.setData({ tiles: [...this.data.tiles, ...newTiles] });
        }
      } else {
        this.setData({ hasMore: Boolean(page.nextCursor), loadingMore: false });
      }
    } catch (error) {
      if (this.revision !== revision) return;
      this.loadingMore = false;
      if (error instanceof FloraApiError && error.code === ERROR_CODES.SNAPSHOT_STALE) {
        await this.refresh();
        return;
      }
      this.setData({ loadingMore: false });
    }
  },

  onTileImageError(e: WechatMiniprogram.BaseEvent) {
    const idx = Number((e.currentTarget.dataset as { index?: number }).index);
    const tile = this.data.tiles[idx];
    if (!tile || tile.fallbackUsed || !tile.fallbackImageUrl || tile.fallbackImageUrl === tile.imageUrl) return;
    const next = [...this.data.tiles];
    next[idx] = { ...tile, imageUrl: tile.fallbackImageUrl, fallbackUsed: true };
    this.setData({ tiles: next });
  },

  applySeasonFilter(category: SpeciesSeasonFilter) {
    this.setData({
      category,
      activeTabLabel: tabLabelOf(category),
      scrollIntoTabId: `season-tab-${category}`,
    });
    this.resetScroll();
    this.refresh(category);
  },

  onCategory(e: WechatMiniprogram.BaseEvent) {
    const key = (e.currentTarget.dataset as { key?: string }).key;
    const tab = HUAJIAN_SEASON_TABS.find((item) => item.key === key);
    if (!tab) return;
    this.applySeasonFilter(tab.key);
  },

  onReset() {
    if (this.data.failed) {
      this.refresh();
      return;
    }
    this.applySeasonFilter('all');
  },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/search/index?scope=huajian' });
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },
});
