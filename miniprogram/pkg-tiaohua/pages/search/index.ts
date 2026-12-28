Page({
  data: {
    ready: false,
    scope: 'tiaohua' as 'tiaohua' | 'huajian',
    initialKeyword: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    this.setData({
      ready: true,
      scope: options.scope === 'huajian' ? 'huajian' : 'tiaohua',
      initialKeyword: options.keyword || '',
    });
  },
});
