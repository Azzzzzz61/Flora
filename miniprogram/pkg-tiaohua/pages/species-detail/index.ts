import { FEATURES } from '../../../config/features';
import { resolveMediaUrl } from '../../../config/media';
import { getBouquetById, listBouquets } from '../../../services/bouquet';
import { listSpecies } from '../../../services/species';
import type { FlowerSpecies, StemSpec } from '../../../types/species';

type Entry = FlowerSpecies | StemSpec;
type BouquetTile = { id: string; name: string; imageUrl: string };

// 服务提供平替色值；为读屏提供最接近的中文色名。
const swatches: readonly [string, number, number, number][] = [
  ['浅粉色', 244, 194, 207], ['蜜桃色', 246, 193, 170], ['米白色', 246, 241, 230],
  ['浅绿色', 219, 231, 206], ['灰绿色', 152, 178, 151], ['浅蓝色', 157, 192, 230],
  ['浅紫色', 216, 203, 232], ['浅黄色', 246, 227, 166], ['金黄色', 242, 196, 58],
  ['浅棕色', 184, 132, 104],
];

function colorName(hex: string): string {
  const rgb = parseInt(hex.slice(1), 16);
  const distance = ([, r, g, b]: typeof swatches[number]) =>
    ((rgb >> 16) - r) ** 2 + (((rgb >> 8) & 255) - g) ** 2 + ((rgb & 255) - b) ** 2;
  return swatches.reduce((best, next) => distance(next) < distance(best) ? next : best)[0];
}

Page({
  entries: [] as readonly Entry[],
  bouquets: [] as (BouquetTile & { speciesIds: readonly string[] })[],
  data: {
    enableGuanghua: FEATURES.ENABLE_GUANGHUA,
    species: null as Entry | null,
    imageUrl: '',
    chips: [] as { id: string; label: string }[],
    alternatives: [] as { name: string; hex: string; color: string }[],
    related: [] as BouquetTile[],
    wrapping: false,
    expanded: false,
    message: '正在加载图鉴…',
  },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      const stemMode = options.mode === 'stem';
      const [entries, bouquets] = await Promise.all([
        stemMode ? getBouquetById(options.bouquetId || '').then(b => b?.stems || []) : listSpecies(),
        listBouquets(),
      ]);
      this.entries = entries;
      this.bouquets = bouquets.map(b => ({
        id: b.id, name: b.name, speciesIds: b.speciesIds, imageUrl: resolveMediaUrl(b.coverImageKey),
      }));
      const id = stemMode ? options.stemId : options.id || options.speciesId;
      const selected = id ? entries.find(item => item.id === id)
        : stemMode && options.speciesId ? entries.find(item => 'speciesId' in item && item.speciesId === options.speciesId)
        : entries[0];
      if (!selected) {
        this.setData({ message: '未找到这份花材图鉴' });
        return;
      }
      this.setData({ chips: entries.map(item => ({ id: item.id, label: item.name })) });
      this.showEntry(selected);
    } catch {
      this.setData({ message: '图鉴加载失败，请返回重试' });
    }
  },

  showEntry(entry: Entry) {
    const isStem = 'role' in entry;
    const related = this.bouquets.filter(b => isStem
      ? entry.relatedBouquetIds.includes(b.id) : b.speciesIds.includes(entry.id));
    this.setData({
      species: entry, expanded: false,
      wrapping: isStem && entry.role === 'wrapping',
      imageUrl: resolveMediaUrl(entry.imageKey),
      alternatives: entry.alternatives.map(alt => ({ ...alt, color: colorName(alt.hex) })),
      related,
    });
  },

  onSelect(e: WechatMiniprogram.BaseEvent) {
    const entry = this.entries.find(item => item.id === e.currentTarget.dataset.id);
    if (entry) this.showEntry(entry);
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
