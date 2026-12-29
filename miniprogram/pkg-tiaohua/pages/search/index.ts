interface SearchShareView {
  readonly data?: {
    readonly activeScope?: 'tiaohua' | 'huajian';
    readonly keyword?: string;
  };
}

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

  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    const view = typeof this.selectComponent === 'function'
      ? (this.selectComponent('#search-view') as unknown as SearchShareView | null)
      : null;
    const scope = view?.data?.activeScope === 'huajian'
      ? 'huajian'
      : (this.data.scope === 'huajian' ? 'huajian' : 'tiaohua');
    const keyword = String(view?.data?.keyword ?? this.data.initialKeyword ?? '').trim();
    const qs = [`scope=${encodeURIComponent(scope)}`];
    if (keyword) qs.push(`keyword=${encodeURIComponent(keyword)}`);
    return {
      title: keyword ? `芙洛拉 · 搜索「${keyword}」` : '芙洛拉 · 搜索花束与花材',
      path: `/pkg-tiaohua/pages/search/index?${qs.join('&')}`,
    };
  },
});
