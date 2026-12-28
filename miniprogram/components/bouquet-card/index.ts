import type { BouquetCard } from './model';

const MAX_CACHE_URLS = 500;
const loadedImageUrls = new Set<string>();

function rememberLoadedUrl(url: string): void {
  if (!url) return;
  if (loadedImageUrls.size >= MAX_CACHE_URLS) {
    const first = loadedImageUrls.values().next().value;
    if (first) loadedImageUrls.delete(first);
  }
  loadedImageUrls.add(url);
}

Component({
  options: { pureDataPattern: /^_/ },
  properties: {
    item: {
      type: Object,
      value: {} as Partial<BouquetCard>,
      observer(next: Partial<BouquetCard>) {
        const nextUrl = next?.coverUrl || '';
        if (nextUrl === this.data._lastCoverUrl) return;
        this.data._lastCoverUrl = nextUrl;
        const cached = Boolean(nextUrl && loadedImageUrls.has(nextUrl));
        this.setData({
          imgFallback: false,
          imgError: false,
          imgLoaded: cached,
          imgAnimate: !cached,
          retryTick: 0,
        });
      },
    },
    index: Number,
  },
  data: {
    _lastCoverUrl: '',
    imgFallback: false,
    imgError: false,
    imgLoaded: true,
    imgAnimate: false,
    retryTick: 0,
  },
  methods: {
    currentImageUrl(): string {
      const { imgFallback, item } = this.data;
      return imgFallback && item.fallbackCoverUrl ? item.fallbackCoverUrl : (item.coverUrl || '');
    },
    onTap() {
      if (this.data.item.id) this.triggerEvent('tap', { id: this.data.item.id });
    },
    onImageLoad() {
      const url = this.currentImageUrl();
      rememberLoadedUrl(url);
      if (!this.data.imgLoaded || this.data.imgError) {
        this.setData({ imgLoaded: true, imgError: false });
      }
    },
    onImageError() {
      const { imgFallback, item } = this.data;
      if (!imgFallback && item.fallbackCoverUrl && item.fallbackCoverUrl !== item.coverUrl) {
        const cached = loadedImageUrls.has(item.fallbackCoverUrl);
        this.setData({
          imgFallback: true,
          imgError: false,
          imgLoaded: cached,
          imgAnimate: !cached,
        });
        return;
      }
      this.setData({ imgError: true, imgLoaded: false });
    },
    onRetryImage() {
      this.setData({
        imgError: false,
        imgFallback: false,
        imgLoaded: false,
        imgAnimate: true,
        retryTick: this.data.retryTick + 1,
      });
    },
  },
});
