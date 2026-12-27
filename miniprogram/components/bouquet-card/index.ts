import type { BouquetCard } from './model';

Component({
  properties: {
    item: {
      type: Object,
      value: {} as Partial<BouquetCard>,
      observer() {
        if (this.data.imgFallback) {
          this.setData({ imgFallback: false });
        }
      },
    },
    index: Number,
  },
  data: {
    imgFallback: false,
  },
  methods: {
    onTap() {
      if (this.data.item.id) this.triggerEvent('tap', { id: this.data.item.id });
    },
    onImageError() {
      const { imgFallback, item } = this.data;
      if (!imgFallback && item.fallbackCoverUrl && item.fallbackCoverUrl !== item.coverUrl) {
        this.setData({ imgFallback: true });
      }
    },
  },
});
