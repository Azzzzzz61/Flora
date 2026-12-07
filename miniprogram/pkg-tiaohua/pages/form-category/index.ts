import type { FloraAppOption } from '../../../app';
import { toCard, type BouquetCard } from '../../../components/bouquet-card/model';
import { resolveMediaUrl } from '../../../config/media';
import { getSeasonMeta } from '../../../config/seasons';
import { getFormDirectory, getFormTabs, getSubFilterTabs, listBouquets } from '../../../services/bouquet';
import type { BouquetFormFilter, BouquetItem, BouquetSubFilter } from '../../../types/bouquet';

const directory = getFormDirectory().map((form) => ({ ...form, imageUrl: resolveMediaUrl(form.imageKey) }));
const formTabs = getFormTabs();
const subTabs = getSubFilterTabs();

Page({
  catalog: [] as BouquetItem[],
  data: {
    directory, formTabs, subTabs,
    seasonClass: '',
    activeForm: 'bucket' as BouquetFormFilter,
    activeSub: 'all' as BouquetSubFilter,
    formName: '',
    subName: '',
    searchHint: '',
    dirOpen: false,
    ready: false,
    bouquets: [] as BouquetCard[],
    extras: [] as BouquetCard[],
  },

  async onLoad(options: Record<string, string | undefined>) {
    const form = formTabs.find((tab) => tab.id === options.form)?.id || 'bucket';
    this.setData({
      activeForm: form,
      dirOpen: options.openDir === '1',
      seasonClass: getSeasonMeta(getApp<FloraAppOption>().globalData.season).className,
    });
    this.updateResults();
    this.catalog = await listBouquets();
    this.updateResults();
    this.setData({ ready: true });
  },

  updateResults() {
    const { activeForm, activeSub } = this.data;
    const form = directory.find((item) => item.id === activeForm);
    const primary = activeForm === 'all' ? this.catalog.slice(0, 10) : this.catalog.filter((item) => item.form === activeForm);
    const matches = (item: BouquetItem) => activeSub === 'all' || item.subFilters.includes(activeSub);
    const results = primary.filter(matches);
    const selection = activeForm + '/' + activeSub;
    let extras: BouquetItem[] = [];
    if (activeForm !== 'all' && results.length < 4) {
      const others = this.catalog.filter((item) => item.form !== activeForm);
      extras = others.filter(matches).concat(others.filter((item) => !matches(item))).slice(0, 4);
    }
    this.setData({
      formName: form?.name || '推荐花束',
      subName: subTabs.find((tab) => tab.id === activeSub)?.label || '',
      searchHint: form ? `搜${form.name} · ${form.subtitle}…` : '搜花材、荔枝玫瑰、抱抱桶…',
      bouquets: results.map((item) => toCard(item, selection)),
      extras: extras.map((item) => toCard(item, selection)),
    });
  },

  onSelectForm(e: WechatMiniprogram.BaseEvent) {
    const tab = formTabs.find((item) => item.id === e.currentTarget.dataset.form);
    if (!tab) return;
    this.setData({ activeForm: tab.id, activeSub: 'all', dirOpen: false });
    this.updateResults();
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  onSelectSub(e: WechatMiniprogram.BaseEvent) {
    const tab = subTabs.find((item) => item.id === e.currentTarget.dataset.sub);
    if (!tab) return;
    this.setData({ activeSub: tab.id });
    this.updateResults();
  },

  openDirectory() { this.setData({ dirOpen: true }); },
  closeDirectory() { this.setData({ dirOpen: false }); },

  onOpenSearch() {
    wx.navigateTo({ url: '/pkg-guanghua/pages/search/index?scope=tiaohua' });
  },
  onOpenAiAdvisor() {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/ai-advisor/index' });
  },
  onOpenBouquet(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    wx.navigateTo({ url: `/pkg-tiaohua/pages/bouquet-detail/index?id=${encodeURIComponent(e.detail.id)}` });
  },
});
