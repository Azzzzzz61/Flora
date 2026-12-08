import { resolveMediaUrl } from '../../config/media';
import type { BouquetItem } from '../../types/bouquet';

export function toCard(bouquet: BouquetItem, selection: string) {
  return {
    key: selection + '/' + bouquet.id,
    id: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    stemsSummary: bouquet.stemsSummary,
    coverUrl: resolveMediaUrl(bouquet.coverImageKey),
    orb: bouquet.orb,
    badgeText: bouquet.badgeText,
    badgeTone: bouquet.badgeTone,
  };
}

export type BouquetCard = ReturnType<typeof toCard>;
