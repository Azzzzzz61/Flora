interface SpeciesDetailShareView {
  readonly data?: {
    readonly species?: { readonly id?: string; readonly name?: string } | null;
    readonly imageUrl?: string;
    readonly seedCoverUrl?: string;
  };
}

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

  onShareAppMessage(): WechatMiniprogram.Page.ICustomShareContent {
    const view = typeof this.selectComponent === 'function'
      ? (this.selectComponent('#species-detail-view') as unknown as SpeciesDetailShareView | null)
      : null;
    const species = view?.data?.species;
    const imageUrl = view?.data?.imageUrl || view?.data?.seedCoverUrl || '';
    const isStem = this.data.mode === 'stem' && Boolean(this.data.bouquetId) && Boolean(this.data.stemId);
    const speciesId = (!isStem && species?.id) ? species.id : this.data.speciesId;
    let path = '/pkg-tiaohua/pages/species-detail/index';
    if (isStem) {
      const qs = [
        'mode=stem',
        `bouquetId=${encodeURIComponent(this.data.bouquetId)}`,
        `stemId=${encodeURIComponent(this.data.stemId)}`,
        ...(speciesId ? [`speciesId=${encodeURIComponent(speciesId)}`] : []),
      ];
      path = `${path}?${qs.join('&')}`;
    } else if (speciesId) {
      path = `${path}?id=${encodeURIComponent(speciesId)}`;
    }
    return {
      title: species?.name ? `芙洛拉 · ${species.name}单花图鉴` : '芙洛拉 · 单花图鉴',
      path,
      ...(imageUrl ? { imageUrl } : {}),
    };
  },
});
