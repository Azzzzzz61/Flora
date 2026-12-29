interface RecipeCardShareView {
  readonly data?: {
    readonly recipe?: { readonly bouquetId?: string; readonly name?: string } | null;
    readonly coverUrl?: string;
    readonly seedCoverUrl?: string;
  };
}

Page({
  data: {
    ready: false,
    bouquetId: '',
    source: '',
  },

  onLoad(options: Record<string, string | undefined> = {}) {
    this.setData({
      ready: true,
      bouquetId: options.id || options.bouquetId || '',
      source: options.source || '',
    });
  },

  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    const view = typeof this.selectComponent === 'function'
      ? (this.selectComponent('#recipe-card-view') as unknown as RecipeCardShareView | null)
      : null;
    const recipe = view?.data?.recipe;
    const id = recipe?.bouquetId || this.data.bouquetId;
    const imageUrl = view?.data?.coverUrl || view?.data?.seedCoverUrl || '';
    return {
      title: recipe?.name ? `芙洛拉 · ${recipe.name}花束卡` : '芙洛拉 · 花束卡',
      path: id ? `/pkg-tiaohua/pages/recipe-card/index?bouquetId=${encodeURIComponent(id)}` : '/pkg-tiaohua/pages/recipe-card/index',
      ...(imageUrl ? { imageUrl } : {}),
    };
  },
});
