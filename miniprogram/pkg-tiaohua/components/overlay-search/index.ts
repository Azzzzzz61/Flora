import { STORAGE_KEYS } from '../../../utils/storage';
import { resolveMediaUrl } from '../../../config/media';
import { listBouquetPage } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { searchCatalog, type BouquetBatch } from '../../services/search-intent';
import type { BouquetSummary } from '../../../types/bouquet';
import type { SpeciesSummary } from '../../../types/species';
import { getHeaderLayout } from '../../../utils/catalog-header';
import { openFloraRoute } from '../../../utils/overlay-stack';
import { emitBouquetRecSignal } from '../../utils/rec-signal';
import {
  handleCoverListError,
  handleCoverListRetry,
  notifyOverlayReady,
  OVERLAY_BASE_PROPERTIES,
  splitLatin,
  syncOverlayScroll,
  triggerOverlayClose,
} from '../../utils/overlay-common';

const TIAOHUA_SEARCH_PLACEHOLDER = '搜花束、花材、送礼…';
const HUAJIAN_SEARCH_PLACEHOLDER = '搜花名、花语、养宠…';
const HISTORY_KEY = STORAGE_KEYS.SEARCH_HISTORY;

function readHistory(): string[] {
  try {
    const value: unknown = wx.getStorageSync(HISTORY_KEY);
    if (Array.isArray(value)) {
      return [...new Set(value.filter((q): q is string => typeof q === 'string' && !!q.trim()))].slice(0, 8);
    }
  } catch { /* 本地存储不可用时仍允许搜索 */ }
  return [];
}

interface BouquetResultView {
  readonly id: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly detailKey?: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

function toResult(bouquet: BouquetSummary): BouquetResultView {
  const primaryCoverUrl = resolveMediaUrl(bouquet.thumbImageKey || bouquet.coverImageKey);
  return {
    id: bouquet.id,
    name: bouquet.name,
    stemsSummary: bouquet.stemsSummary,
    coverUrl: primaryCoverUrl,
    primaryCoverUrl,
    fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
    detailKey: bouquet.detailKey || '',
  };
}

interface SpeciesResultView extends Pick<SpeciesSummary, 'id' | 'name' | 'latin'> {
  readonly latinName: string;
  readonly cultivarCn: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
  readonly fallbackUsed?: boolean;
  readonly imageError?: boolean;
  readonly retryTick?: number;
}

Component({
  options: {
    pureDataPattern: /^_/,
  },

  properties: {
    ...OVERLAY_BASE_PROPERTIES,
    scope: { type: String, value: 'tiaohua' },
    initialKeyword: { type: String, value: '' },
  },

  data: {
    _version: 0,
    _nextBatch: undefined as BouquetBatch['next'],
    _bouquetMap: {} as Record<string, BouquetSummary>,
    _loadingMore: false,
    _initialized: false,
    _focusTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    header: getHeaderLayout(),
    activeScope: 'tiaohua' as 'tiaohua' | 'huajian',
    isRootPage: false,
    speciesFirst: false,
    loading: false,
    loadingMore: false,
    empty: false,
    failed: false,
    focus: false,
    scrolled: false,
    scrollTarget: 0,
    searched: false,
    suggestions: [] as BouquetResultView[],
    keyword: '',
    title: '搜索花束与花材',
    placeholder: TIAOHUA_SEARCH_PLACEHOLDER,
    speciesResults: [] as SpeciesResultView[],
    speciesTotal: 0,
    hotQueries: ['韩式手捧', '抱抱桶', '精致花盒', '瓶插桌花', '蝴蝶兰', '郁金香', '芍药', '猫狗友好'],
    searchHistory: [] as string[],
    hasMoreBouquets: false,
    totalBouquetCount: 0,
    bouquetResults: [] as BouquetResultView[],
    bouquetTotal: 0,
  },

  lifetimes: {
    attached() {
      this.setData({ header: getHeaderLayout(), searchHistory: readHistory() });
      this.syncRootState();
      notifyOverlayReady(this);
      this.initSearch({
        scope: this.properties.scope,
        keyword: this.properties.initialKeyword,
        scrollTop: this.properties.initialScrollTop,
      });
    },

    detached() {
      this.data._version += 1;
      this.data._nextBatch = undefined;
      if (this.data._focusTimer !== undefined) {
        clearTimeout(this.data._focusTimer);
        this.data._focusTimer = undefined;
      }
    },
  },

  pageLifetimes: {
    show() {
      this.syncRootState();
    },
    resize() {
      this.setData({ header: getHeaderLayout() });
    },
  },

  observers: {
    'scope, initialKeyword'(nextScope: string, nextKeyword: string) {
      if (!this.data._initialized) return;
      const scope = nextScope === 'huajian' ? 'huajian' : 'tiaohua';
      if (scope !== this.data.activeScope) {
        const speciesFirst = scope === 'huajian';
        this.setData({
          activeScope: scope,
          speciesFirst,
          placeholder: speciesFirst ? HUAJIAN_SEARCH_PLACEHOLDER : TIAOHUA_SEARCH_PLACEHOLDER,
        });
      }
      if (nextKeyword && nextKeyword !== this.data.keyword && !this.data.searched) {
        let decoded = nextKeyword;
        try { decoded = decodeURIComponent(decoded); } catch { /* 保留未编码搜索词 */ }
        this.setData({ keyword: decoded });
        this.runSearch(decoded);
      }
    },
  },

  methods: {
    syncRootState() {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const isRootPage = !this.properties.overlayMode && pages.length === 1;
      if (isRootPage !== this.data.isRootPage) {
        this.setData({ isRootPage });
      }
    },

    initSearch(options: { scope?: string; keyword?: string; scrollTop?: number } = {}) {
      this.data._initialized = true;
      const scope = options.scope === 'huajian' ? 'huajian' : 'tiaohua';
      const speciesFirst = scope === 'huajian';
      const restoreTop = Math.max(0, Number(options.scrollTop) || 0);
      this.setData({
        activeScope: scope,
        speciesFirst,
        placeholder: speciesFirst ? HUAJIAN_SEARCH_PLACEHOLDER : TIAOHUA_SEARCH_PLACEHOLDER,
        ...(restoreTop > 0 ? { scrollTarget: restoreTop, scrolled: restoreTop > 8 } : {}),
      });
      let initial = options.keyword || '';
      try { initial = decodeURIComponent(initial); } catch { /* 保留未编码搜索词 */ }
      if (initial) {
        this.setData({ keyword: initial });
        this.runSearch(initial);
      } else if (this.properties.overlayMode) {
        // 浮层原地展开模式：错峰延迟 220ms 聚焦弹起键盘，待面板展开就位后再柔和升起键盘，杜绝第 0ms 撞车
        if (this.data._focusTimer !== undefined) clearTimeout(this.data._focusTimer);
        this.data._focusTimer = setTimeout(() => {
          this.data._focusTimer = undefined;
          this.setData({ focus: true });
        }, 220);
      } else {
        this.setData({ focus: true });
      }
    },

    clearFocusTimer() {
      if (this.data._focusTimer !== undefined) {
        clearTimeout(this.data._focusTimer);
        this.data._focusTimer = undefined;
      }
    },

    onBack() {
      this.clearFocusTimer();
      this.setData({ focus: false });
      triggerOverlayClose(this);
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      syncOverlayScroll(this, e, 8);
    },

    resetResults(keyword: string, loading = false) {
      this.data._version += 1;
      this.data._nextBatch = undefined;
      this.data._bouquetMap = {};
      this.data._loadingMore = false;
      this.setData({
        keyword,
        searched: loading,
        loading,
        loadingMore: false,
        empty: false,
        failed: false,
        suggestions: [],
        bouquetResults: [],
        bouquetTotal: 0,
        totalBouquetCount: 0,
        hasMoreBouquets: false,
        speciesResults: [],
        speciesTotal: 0,
      });
    },

    onInput(e: WechatMiniprogram.Input) {
      this.clearFocusTimer();
      this.resetResults(e.detail.value);
    },

    onClear() {
      this.resetResults('');
      this.setData({ focus: true });
    },

    onBlur() {
      this.setData({ focus: false });
    },

    onPickHot(e: WechatMiniprogram.BaseEvent) {
      const q = (e.currentTarget.dataset as { q?: string }).q;
      if (!q) return;
      return this.runSearch(q);
    },

    onPickHistory(e: WechatMiniprogram.BaseEvent) {
      return this.onPickHot(e);
    },

    saveHistory(searchHistory: string[]) {
      this.setData({ searchHistory });
      try { wx.setStorageSync(HISTORY_KEY, searchHistory); } catch { /* 仅保留本次会话 */ }
    },

    onClearHistory() {
      this.saveHistory([]);
    },

    onSearch() {
      this.runSearch();
    },

    async runSearch(overrideKeyword?: string) {
      this.clearFocusTimer();
      const kw = (overrideKeyword ?? this.data.keyword).trim();
      if (!kw) {
        this.onClear();
        return;
      }
      const pets = /养宠|猫|狗|宠物/.test(kw);
      if (pets && isCatalogDegraded()) {
        this.resetResults(kw);
        wx.showToast({ title: '目录待更新，暂时停用养宠安全搜索', icon: 'none' });
        return;
      }
      this.resetResults(kw, true);
      const version = this.data._version;
      this.saveHistory([kw, ...this.data.searchHistory.filter(q => q !== kw)].slice(0, 8));
      try {
        const { bouquetPage, speciesPage } = await searchCatalog(kw);
        if (version !== this.data._version) return;

        const bouquets = bouquetPage.items;
        const speciesResults: SpeciesResultView[] = speciesPage.items.map((sp) => {
          const primaryCoverUrl = resolveMediaUrl(sp.thumbImageKey || sp.imageKey);
          return {
            id: sp.id,
            name: sp.name,
            latin: sp.latin,
            ...splitLatin(sp.latin),
            coverUrl: primaryCoverUrl,
            primaryCoverUrl,
            fallbackCoverUrl: resolveMediaUrl(sp.imageKey),
          };
        });
        const empty = !bouquets.length && !speciesResults.length;
        // 空态推荐失败不得覆盖已成功的搜索结果
        const recommended = empty && !pets && !/永生|干花/.test(kw)
          ? (await listBouquetPage({}, null, 3).catch(() => ({ items: [] as BouquetSummary[] }))).items
          : [];
        if (version !== this.data._version) return;
        this.data._nextBatch = bouquetPage.next;
        for (const item of bouquets) this.data._bouquetMap[item.id] = item;
        for (const item of recommended) this.data._bouquetMap[item.id] = item;
        this.setData({
          loading: false,
          searched: true,
          empty,
          speciesResults,
          speciesTotal: speciesPage.total,
          bouquetResults: bouquets.map(toResult),
          bouquetTotal: bouquetPage.total,
          totalBouquetCount: bouquetPage.total,
          hasMoreBouquets: Boolean(bouquetPage.next),
          suggestions: recommended.map(toResult),
        });
      } catch {
        if (version === this.data._version) this.setData({ loading: false, failed: true });
      }
    },

    async onLoadMoreBouquets() {
      const { _nextBatch, _version, _loadingMore, keyword } = this.data;
      if (!_nextBatch || _loadingMore) return;
      this.data._loadingMore = true;
      this.setData({ loadingMore: true });
      try {
        const batch = await _nextBatch();
        if (_version !== this.data._version) return;
        if (/养宠|猫|狗|宠物/.test(keyword) && isCatalogDegraded()) {
          this.resetResults(keyword);
          wx.showToast({ title: '目录待更新，暂时停用养宠安全搜索', icon: 'none' });
          return;
        }
        this.data._nextBatch = batch.next;
        const offset = this.data.bouquetResults.length;
        const patch: Record<string, BouquetResultView> = {};
        batch.items.forEach((b, i) => {
          this.data._bouquetMap[b.id] = b;
          patch['bouquetResults[' + (offset + i) + ']'] = toResult(b);
        });
        this.setData({ ...patch, hasMoreBouquets: Boolean(batch.next), loadingMore: false });
      } catch {
        if (_version === this.data._version) {
          this.setData({ loadingMore: false });
          wx.showToast({ title: '加载失败，请重试', icon: 'none' });
        }
      } finally {
        if (_version === this.data._version) this.data._loadingMore = false;
      }
    },

    onBouquetImageError(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; list?: 'suggestions' | 'bouquetResults' };
      const listKey = ds.list === 'suggestions' || this.data.empty ? 'suggestions' : 'bouquetResults';
      handleCoverListError(this, listKey, this.data[listKey], ds.id);
    },

    onRetryBouquetImage(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; list?: 'suggestions' | 'bouquetResults' };
      const listKey = ds.list === 'suggestions' || this.data.empty ? 'suggestions' : 'bouquetResults';
      handleCoverListRetry(this, listKey, this.data[listKey], ds.id);
    },

    onSpeciesImageError(e: WechatMiniprogram.BaseEvent) {
      handleCoverListError(this, 'speciesResults', this.data.speciesResults, (e.currentTarget.dataset as { id?: string }).id);
    },

    onRetrySpeciesImage(e: WechatMiniprogram.BaseEvent) {
      handleCoverListRetry(this, 'speciesResults', this.data.speciesResults, (e.currentTarget.dataset as { id?: string }).id);
    },

    onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      emitBouquetRecSignal('search_intent', this.data._bouquetMap?.[id] || null, { bouquetId: id });
      const found = this.data.bouquetResults.find((item) => item.id === id)
        || this.data.suggestions.find((item) => item.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        found
          ? {
              coverUrl: found.coverUrl,
              hdCoverUrl: found.fallbackCoverUrl,
              detailKey: found.detailKey,
              name: found.name,
              subtitle: found.stemsSummary,
            }
          : undefined,
      );
    },

    onOpenSpecies(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const found = this.data.speciesResults.find((item) => item.id === id);
      openFloraRoute(
        'species-detail',
        { id },
        found ? { coverUrl: found.coverUrl, name: found.name, subtitle: found.latinName } : undefined,
      );
    },
  },
});
