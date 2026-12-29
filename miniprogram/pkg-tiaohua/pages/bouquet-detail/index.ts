interface BouquetDetailShareView {
  readonly data?: {
    readonly bouquet?: { readonly id?: string; readonly name?: string } | null;
    readonly coverUrl?: string;
    readonly seedCoverUrl?: string;
  };
}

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

  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    const view = typeof this.selectComponent === 'function'
      ? (this.selectComponent('#bouquet-detail-view') as unknown as BouquetDetailShareView | null)
      : null;
    const bouquet = view?.data?.bouquet;
    const id = bouquet?.id || this.data.bouquetId;
    const imageUrl = view?.data?.coverUrl || view?.data?.seedCoverUrl || '';
    return {
      title: bouquet?.name ? `芙洛拉 · ${bouquet.name}` : '芙洛拉 · 花束详情',
      path: id ? `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(id)}` : '/pkg-tiaohua/pages/bouquet-detail/index',
      ...(imageUrl ? { imageUrl } : {}),
    };
  },
});
