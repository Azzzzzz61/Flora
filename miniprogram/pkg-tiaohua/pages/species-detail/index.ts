Page({
  data: {
    ready: false,
    speciesId: '',
    mode: '',
    bouquetId: '',
    stemId: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    this.setData({
      ready: true,
      speciesId: options.id || options.speciesId || '',
      mode: options.mode || '',
      bouquetId: options.bouquetId || '',
      stemId: options.stemId || '',
    });
  },
});
