import type { BouquetCard } from './model';

Component({
  properties: {
    item: { type: Object, value: {} as Partial<BouquetCard> },
    index: Number,
  },
  methods: {
    onTap() {
      if (this.data.item.id) this.triggerEvent('tap', { id: this.data.item.id });
    },
  },
});
