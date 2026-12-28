/**
 * 2x2 anti-fatigue bouquet clustering & deduplication precheck.
 * Shared by stage1-build.mjs and stage1-verify.mjs.
 *
 * Rules (Flora SOP v2.0):
 * - Same main-flower cluster + same wrappingPalette + same wrappingStyle => duplicate, keep best 1
 * - Same main-flower cluster + different wrapping => cap at maxVariants (default 3)
 * - Different normalized forms are separate clusters
 */
import { bouquetFormOf, normalizeBouquetRecord } from '../../../workbench/shared/catalog-algo.mjs';

export function scoreBouquetPriority(b) {
  let score = 0;
  const form = bouquetFormOf(b);
  if (['hug-bucket', 'gift-box', 'hand-basket', 'table-vase'].includes(form)) score += 30;
  else if (form === 'mini-bouquet' || form === 'creative-bouquet') score += 10;

  if (['dark-black', 'crimson-red'].includes(b.wrappingPalette)) score += 90;
  else if (
    [
      'kraft-oat',
      'pastel-blue',
      'lavender',
      'mint-sage',
      'blush-pink',
      'clear-acrylic',
      'natural-rattan',
      'bare-stem',
    ].includes(b.wrappingPalette)
  ) {
    score += 75;
  } else if (b.wrappingStyle === 'organza-lace' || b.wrappingStyle === 'hatbox-bucket') {
    score += 55;
  } else if (b.wrappingPalette === 'cream-white') {
    score += 15;
  }

  if (b.plushiePlacement === 'embedded') score += 15;
  if (/\bcar\b|passenger seat|steering wheel|leather seat/i.test(b.promptNote || '')) score -= 25;
  if (b.isReel) score -= 12;
  if (!/remove person/i.test(b.promptNote || '')) score += 5;

  return score;
}

export function runClusterAndDedupe(bouquets, { maxVariants = 3 } = {}) {
  const byCluster = new Map();
  for (const raw of bouquets) {
    const b = normalizeBouquetRecord(raw);
    const key = b.clusterKey || `${b.form || 'creative-bouquet'}:${b.materialType || 'fresh'}:unknown`;
    if (!byCluster.has(key)) byCluster.set(key, []);
    byCluster.get(key).push(b);
  }

  const selected = [];
  const overflow = [];
  const clusterReports = [];

  for (const [clusterKey, items] of [...byCluster.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ranked = [...items].sort((a, b) => {
      const diff = scoreBouquetPriority(b) - scoreBouquetPriority(a);
      if (diff !== 0) return diff;
      return String(a.draftId || '').localeCompare(String(b.draftId || ''));
    });

    const seenWrapSignature = new Set();
    const kept = [];
    const dropped = [];

    for (const item of ranked) {
      const wrapSig = `${item.wrappingPalette || ''}|${item.wrappingStyle || ''}`;
      if (seenWrapSignature.has(wrapSig)) {
        dropped.push({
          ...item,
          shelfTier: 'archive',
          precheckReason: `同簇同包装重复款 (${wrapSig})`,
        });
        continue;
      }
      if (kept.length >= maxVariants) {
        dropped.push({
          ...item,
          shelfTier: 'archive',
          precheckReason: `同主花簇超出单店 ${maxVariants} 款防疲劳上限`,
        });
        continue;
      }
      seenWrapSignature.add(wrapSig);
      kept.push({
        ...item,
        shelfTier: kept.length === 0 ? 'primary' : 'variant',
      });
    }

    selected.push(...kept);
    overflow.push(...dropped);
    clusterReports.push({
      clusterKey,
      total: items.length,
      keptCount: kept.length,
      overflowCount: dropped.length,
      keptIds: kept.map((x) => x.draftId),
      overflowIds: dropped.map((x) => x.draftId),
    });
  }

  selected.sort((a, b) => String(a.draftId || '').localeCompare(String(b.draftId || '')));
  overflow.sort((a, b) => String(a.draftId || '').localeCompare(String(b.draftId || '')));

  return {
    maxVariants,
    totalInput: bouquets.length,
    selectedCount: selected.length,
    overflowCount: overflow.length,
    clusterCount: clusterReports.length,
    selected,
    overflow,
    clusters: clusterReports,
  };
}
