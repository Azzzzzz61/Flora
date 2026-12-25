import type { FloraAppOption } from '../../app';
import { FEATURES, type SeasonKey } from '../../config/features';
import { resolveMediaUrl } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { HUAJIAN_SEASON_TABS, filterSpeciesBySeason, listSpecies } from '../../services/species';
import type { FlowerSpecies, SpeciesSeasonFilter } from '../../types/species';
import { getHeaderLayout } from '../../utils/catalog-header';
import { getTabMist } from '../../utils/tab-mist';

const RESET_DURATION = 180;

interface TileView {
  readonly id: string;
  readonly name: string;
  readonly nameLong: boolean;
  readonly meaningShort: string;
  readonly imageUrl: string;
}

function toTile(sp: FlowerSpecies): TileView {
  return {
    id: sp.id,
    name: sp.name,
    nameLong: sp.name.length >= 8,
    meaningShort: sp.meaningShort,
    imageUrl: resolveMediaUrl(sp.imageKey),
  };
}

function tabLabelOf(category: SpeciesSeasonFilter): string {
  return HUAJIAN_SEASON_TABS.find((item) => item.key === category)?.label || '全部';
}

Page({
  revision: 0,
  loaded: false,
  allSpecies: [] as FlowerSpecies[],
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
    if (!this.loaded || this.data.failed) {
      await this.refresh();
      return;
    }
    if (seasonChanged) this.setData({ tiles: this.buildTiles(this.data.category) });
  },

  onResize() {
    this.setData(getHeaderLayout());
  },

  onPageScroll({ scrollTop }: WechatMiniprogram.Page.IPageScrollOption) {
    // 回顶动画的中间帧不能重新打开遮罩。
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

  buildTiles(category: SpeciesSeasonFilter): TileView[] {
    return filterSpeciesBySeason(this.allSpecies, category).map(toTile);
  },

  async refresh() {
    const season = getApp<FloraAppOption>().globalData.season || FEATURES.DEFAULT_SEASON;
    this.currentSeason = season;
    const revision = ++this.revision;
    this.setData({ loading: true, failed: false });
    try {
      const all = await listSpecies('all', season, 'all');
      if (this.revision !== revision) return;
      this.allSpecies = all;
      this.loaded = true;
      this.setData({
        tiles: this.buildTiles(this.data.category),
        loading: false,
      });
    } catch {
      if (this.revision === revision) this.setData({ loading: false, failed: true, tiles: [] });
    }
  },

  applySeasonFilter(category: SpeciesSeasonFilter) {
    this.setData({
      category,
      activeTabLabel: tabLabelOf(category),
      scrollIntoTabId: `season-tab-${category}`,
      tiles: this.buildTiles(category),
    });
    this.resetScroll();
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
    wx.navigateTo({ url: '/pkg-guanghua/pages/search/index?scope=huajian' });
  },

  onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/species-detail/index?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },
});
