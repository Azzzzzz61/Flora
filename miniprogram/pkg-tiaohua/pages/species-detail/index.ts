import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById, listBouquets } from '../../../services/bouquet';
import { listSpecies } from '../../../services/species';
import type { FlowerSpecies, StemSpec } from '../../../types/species';

type Entry = FlowerSpecies | StemSpec;
type DetailTab = 'story' | 'care';
type BouquetTile = { id: string; name: string; shortName: string; imageUrl: string };
interface ArchiveView {
  readonly zodiac: string;
  readonly birthMonth: string;
  readonly giftFor: readonly string[];
}
interface AttrView {
  readonly scent: string;
  readonly vaseLife: string;
  readonly careLevel: string;
}

function careLevelOf(entry: Entry): string {
  if ('role' in entry) {
    return entry.role === 'wrapping' ? '无需养护' : '省心好养';
  }
  if (entry.category === 'foliage' || entry.longLasting) {
    return '省心好养';
  }
  return entry.petSafe ? '日常照料' : '适中 · 需勤换水';
}

Page({
  speciesMap: new Map<string, FlowerSpecies>(),
  bouquets: [] as (BouquetTile & { speciesIds: readonly string[] })[],
  data: {
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    species: null as Entry | null,
    activeTab: 'story' as DetailTab,
    imageUrl: '',
    related: [] as BouquetTile[],
    wrapping: false,
    foliage: false,
    months: [] as { month: number; peak: boolean; current: boolean }[],
    expanded: false,
    message: '正在加载图鉴…',
    storyQuote: '',
    storyBody: '',
    archive: null as ArchiveView | null,
    attrs: { scent: '', vaseLife: '', careLevel: '' } as AttrView,
    seasonLabel: '',
    petSafe: false,
    petLabel: '',
    buyingTips: [] as readonly string[],
    rescueTips: [] as readonly string[],
    careSteps: [] as readonly string[],
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      const stemMode = options.mode === 'stem';
      const entries: readonly Entry[] = stemMode
        ? (await getBouquetById(options.bouquetId || ''))?.stems || []
        : await listSpecies();
      const [bouquets, speciesList] = await Promise.all([
        listBouquets(),
        stemMode ? listSpecies() : Promise.resolve<readonly FlowerSpecies[]>([]),
      ]);
      this.speciesMap = new Map(speciesList.map((sp) => [sp.id, sp]));
      this.bouquets = bouquets.map((b) => ({
        id: b.id, name: b.name, shortName: b.shortName, speciesIds: b.speciesIds,
        imageUrl: resolveMediaUrl(b.coverImageKey),
      }));
      const id = stemMode ? options.stemId : options.id || options.speciesId;
      const selected = id ? entries.find((item) => item.id === id)
        : stemMode && options.speciesId
          ? entries.find((item) => 'speciesId' in item && item.speciesId === options.speciesId)
          : entries[0];
      if (!selected) {
        this.setData({ message: '未找到这份花材图鉴' });
        return;
      }
      this.showEntry(selected);
    } catch {
      this.setData({ message: '图鉴加载失败，请返回重试' });
    }
  },

  showEntry(entry: Entry) {
    let flower: FlowerSpecies | null = null;
    let stem: StemSpec | null = null;
    if ('role' in entry) {
      stem = entry;
    } else {
      flower = entry;
    }
    const isStem = Boolean(stem);
    const baseSpecies = stem?.speciesId ? this.speciesMap.get(stem.speciesId) : undefined;
    const source = flower || baseSpecies || null;
    const currentMonth = new Date().getMonth() + 1;
    const related = this.bouquets.filter((b) => isStem
      ? Boolean(stem && stem.relatedBouquetIds.includes(b.id))
      : Boolean(flower && b.speciesIds.includes(flower.id)));
    this.setData({
      species: entry,
      expanded: false,
      foliage: flower ? flower.category === 'foliage' : Boolean(stem && stem.role === 'foliage'),
      months: flower ? Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        peak: flower ? flower.peakMonths.includes(index + 1) : false,
        current: currentMonth === index + 1,
      })) : [],
      wrapping: Boolean(stem && stem.role === 'wrapping'),
      imageUrl: resolveMediaUrl(entry.imageKey),
      related,
      storyQuote: flower ? flower.meaningShort : stem ? stem.meaning : '',
      storyBody: flower ? flower.story : baseSpecies ? baseSpecies.story : '',
      archive: source ? {
        zodiac: source.zodiac,
        birthMonth: source.birthMonth,
        giftFor: source.giftFor,
      } : null,
      attrs: {
        scent: entry.scent,
        vaseLife: entry.vaseLife,
        careLevel: careLevelOf(entry),
      },
      seasonLabel: entry.season,
      petSafe: Boolean(entry.petSafe),
      petLabel: entry.petLabel || '',
      buyingTips: flower ? flower.buyingTips : [],
      rescueTips: flower ? flower.rescueTips : [],
      careSteps: entry.careSteps,
    });
  },

  onSwitchTab(e: WechatMiniprogram.BaseEvent) {
    const tab = (e.currentTarget.dataset as { tab?: DetailTab }).tab;
    if (!tab || tab === this.data.activeTab) return;
    this.setData({ activeTab: tab });
  },

  onOpenBouquet(e: WechatMiniprogram.BaseEvent) {
    wx.navigateTo({ url: '/pkg-tiaohua/pages/bouquet-detail/index?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },

  onSeeAll() {
    this.setData({ expanded: !this.data.expanded });
  },

  onGoGuanghuaNotes() {
    if (!this.data.species) return;
    wx.navigateTo({
      url: '/pkg-guanghua/pages/search/index?keyword=' + encodeURIComponent(this.data.species.name),
    });
  },
});
