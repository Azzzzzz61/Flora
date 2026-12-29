Page({
  data: {
    ready: false,
    bouquetId: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    this.setData({
      ready: true,
      bouquetId: options.id || options.bouquetId || '',
    });
  },
});
