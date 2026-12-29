import { resolveMediaUrl } from '../../config/media';
import type { BouquetItem, BouquetSummary } from '../../types/bouquet';

/** 挑花双列卡片摘要展示：超过 2 种花材时收拢为「主花 等 N 种」，避免 375 屏截断在词中 */
export function formatStemsBrief(stemsSummary: string): string {
  const parts = stemsSummary.split(' · ').map((part) => part.trim()).filter(Boolean);
  return parts.length > 2 ? `${parts[0]} 等 ${parts.length} 种` : stemsSummary;
}

export function toCard(bouquet: BouquetSummary | BouquetItem, _selection = '') {
  const thumbKey = bouquet.thumbImageKey || bouquet.coverImageKey;
  return {
    key: bouquet.id,
    id: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    stemsSummary: bouquet.stemsSummary,
    stemsBrief: formatStemsBrief(bouquet.stemsSummary),
    coverUrl: resolveMediaUrl(thumbKey),
    fallbackCoverUrl: resolveMediaUrl(bouquet.coverImageKey),
    detailKey: bouquet.detailKey || '',
    orb: bouquet.orb,
    badgeText: bouquet.badgeText,
    badgeTone: bouquet.badgeTone,
  };
}

export type BouquetCard = ReturnType<typeof toCard>;
