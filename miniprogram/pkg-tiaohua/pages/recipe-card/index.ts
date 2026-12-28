Page({
  data: {
    ready: false,
    bouquetId: '',
    source: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    this.setData({
      ready: true,
      bouquetId: options.bouquetId || '',
      source: options.source || '',
    });
  },
});
