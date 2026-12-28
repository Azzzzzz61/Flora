import { resolveMediaUrl } from '../../../config/media';
import { listBouquetPage } from '../../../services/bouquet';
import { isCatalogDegraded } from '../../../services/catalog-client';
import { listSpeciesPage } from '../../../services/species';
import type { BouquetSummary } from '../../../types/bouquet';
import type { SpeciesSummary } from '../../../types/species';
import { getHeaderLayout } from '../../../utils/catalog-header';
import { openFloraRoute, updateOverlayScrollTop } from '../../../utils/overlay-stack';

const TIAOHUA_SEARCH_PLACEHOLDER = '搜花材、韩式手捧、花盒抱桶、送长辈…';
const HUAJIAN_SEARCH_PLACEHOLDER = '搜花名、花语、星座、养宠安全…';

interface BouquetResultView {
  readonly id: string;
  readonly name: string;
  readonly stemsSummary: string;
  readonly coverUrl: string;
  readonly primaryCoverUrl: string;
  readonly fallbackCoverUrl: string;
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

function splitLatin(raw: string): { latinName: string; cultivarCn: string } {
  const idx = raw.indexOf(' · ');
  if (idx < 0) return { latinName: raw, cultivarCn: '' };
  return { latinName: raw.slice(0, idx), cultivarCn: raw.slice(idx + 3) };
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
    scope: {
      type: String,
      value: 'tiaohua',
    },
    initialKeyword: {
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
  },

  data: {
    _version: 0,
    _initialized: false,
    _focusTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    header: getHeaderLayout(),
    activeScope: 'tiaohua' as 'tiaohua' | 'huajian',
    speciesFirst: false,
    loading: false,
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
    hotQueries: ['韩式手捧', '蕾丝纱裙', '花盒抱桶', '瓶插桌花', '荔枝玫瑰', '郁金香', '马醉木', '猫狗友好'],
    bouquetResults: [] as BouquetResultView[],
    bouquetTotal: 0,
  },

  lifetimes: {
    attached() {
      this.setData({ header: getHeaderLayout() });
      if (this.properties.overlayMode && this.properties.overlayKey) {
        this.triggerEvent('ready', { key: this.properties.overlayKey });
      }
      this.initSearch({
        scope: this.properties.scope,
        keyword: this.properties.initialKeyword,
        scrollTop: this.properties.initialScrollTop,
      });
    },

    detached() {
      this.data._version += 1;
      if (this.data._focusTimer !== undefined) {
        clearTimeout(this.data._focusTimer);
        this.data._focusTimer = undefined;
      }
    },
  },

  pageLifetimes: {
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
      this.triggerEvent('close', { key: this.data.overlayKey });
    },

    onScroll(e: WechatMiniprogram.ScrollViewScroll) {
      const top = Math.max(0, Number(e?.detail?.scrollTop) || 0);
      const scrolled = top > 8;
      if (scrolled !== this.data.scrolled) this.setData({ scrolled });
      if (this.data.overlayMode && this.data.overlayKey) {
        updateOverlayScrollTop(this.data.overlayKey, top);
        this.triggerEvent('scrolltop', { key: this.data.overlayKey, scrollTop: top });
      }
    },

    onInput(e: WechatMiniprogram.Input) {
      this.clearFocusTimer();
      this.data._version += 1;
      this.setData({
        keyword: e.detail.value,
        searched: false,
        loading: false,
        empty: false,
        failed: false,
        bouquetResults: [],
        bouquetTotal: 0,
        speciesResults: [],
        speciesTotal: 0,
      });
    },

    onClear() {
      this.data._version += 1;
      this.setData({
        keyword: '',
        searched: false,
        loading: false,
        empty: false,
        failed: false,
        focus: true,
        bouquetResults: [],
        bouquetTotal: 0,
        speciesResults: [],
        speciesTotal: 0,
      });
    },

    onBlur() {
      this.setData({ focus: false });
    },

    onPickHot(e: WechatMiniprogram.BaseEvent) {
      const q = (e.currentTarget.dataset as { q?: string }).q;
      if (!q) return;
      this.setData({ keyword: q });
      this.runSearch(q);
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
      if (/养宠|猫|狗|宠物/.test(kw) && isCatalogDegraded()) {
        wx.showToast({ title: '目录待更新，暂时停用养宠安全搜索', icon: 'none' });
        return;
      }
      const version = ++this.data._version;
      this.setData({
        loading: true,
        searched: true,
        empty: false,
        failed: false,
        bouquetResults: [],
        bouquetTotal: 0,
        speciesResults: [],
        speciesTotal: 0,
      });
      try {
        const [bouquetPage, speciesPage] = await Promise.all([
          listBouquetPage({ keyword: kw }, null, 30),
          listSpeciesPage({ keyword: kw }, null, 30),
        ]);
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
        const recommended = empty
          ? (await listBouquetPage({}, null, 3).catch(() => ({ items: [] as BouquetSummary[] }))).items
          : [];
        if (version !== this.data._version) return;
        this.setData({
          loading: false,
          empty,
          speciesResults,
          speciesTotal: speciesPage.total,
          bouquetResults: bouquets.map(toResult),
          bouquetTotal: bouquetPage.total,
          suggestions: recommended.map(toResult),
        });
      } catch {
        if (version === this.data._version) this.setData({ loading: false, failed: true });
      }
    },

    onBouquetImageError(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; list?: 'suggestions' | 'bouquetResults' };
      const listKey = ds.list === 'suggestions' || this.data.empty ? 'suggestions' : 'bouquetResults';
      const list = this.data[listKey];
      const idx = ds.id ? list.findIndex((item) => item.id === ds.id) : -1;
      const item = list[idx];
      if (!item) return;
      if (!item.fallbackUsed && item.fallbackCoverUrl && item.fallbackCoverUrl !== item.coverUrl) {
        this.setData({
          [`${listKey}[${idx}]`]: { ...item, coverUrl: item.fallbackCoverUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`${listKey}[${idx}]`]: { ...item, imageError: true },
      });
    },

    onRetryBouquetImage(e: WechatMiniprogram.BaseEvent) {
      const ds = e.currentTarget.dataset as { id?: string; list?: 'suggestions' | 'bouquetResults' };
      const listKey = ds.list === 'suggestions' || this.data.empty ? 'suggestions' : 'bouquetResults';
      const list = this.data[listKey];
      const idx = ds.id ? list.findIndex((item) => item.id === ds.id) : -1;
      const item = list[idx];
      if (!item) return;
      this.setData({
        [`${listKey}[${idx}]`]: {
          ...item,
          coverUrl: item.primaryCoverUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (item.retryTick || 0) + 1,
        },
      });
    },

    onSpeciesImageError(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.speciesResults.findIndex((item) => item.id === id) : -1;
      const item = this.data.speciesResults[idx];
      if (!item) return;
      if (!item.fallbackUsed && item.fallbackCoverUrl && item.fallbackCoverUrl !== item.coverUrl) {
        this.setData({
          [`speciesResults[${idx}]`]: { ...item, coverUrl: item.fallbackCoverUrl, fallbackUsed: true, imageError: false },
        });
        return;
      }
      this.setData({
        [`speciesResults[${idx}]`]: { ...item, imageError: true },
      });
    },

    onRetrySpeciesImage(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      const idx = id ? this.data.speciesResults.findIndex((item) => item.id === id) : -1;
      const item = this.data.speciesResults[idx];
      if (!item) return;
      this.setData({
        [`speciesResults[${idx}]`]: {
          ...item,
          coverUrl: item.primaryCoverUrl,
          fallbackUsed: false,
          imageError: false,
          retryTick: (item.retryTick || 0) + 1,
        },
      });
    },

    onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
      const id = (e.currentTarget.dataset as { id?: string }).id;
      if (!id) return;
      const found = this.data.bouquetResults.find((item) => item.id === id)
        || this.data.suggestions.find((item) => item.id === id);
      openFloraRoute(
        'bouquet-detail',
        { id },
        found ? { coverUrl: found.coverUrl, name: found.name, subtitle: found.stemsSummary } : undefined,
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
