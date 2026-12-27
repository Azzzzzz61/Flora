import type { FlowerSpecies, SpeciesSummary } from '../../types/species';

export interface CultivarSwitcherItem {
  readonly id: string;
  readonly domId: string;
  readonly name: string;
  readonly imageUrl: string;
  readonly fallbackImageUrl: string;
  readonly active: boolean;
}

const GENUS_PATTERN = /^[A-Za-z][A-Za-z-]*$/;

export function extractGenus(latin?: string | null): string {
  if (typeof latin !== 'string') return '';
  const scientificPart = latin.split(' · ')[0].trim();
  if (!scientificPart) return '';
  const firstWord = scientificPart.split(/\s+/)[0] || '';
  if (!GENUS_PATTERN.test(firstWord)) return '';
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1).toLowerCase();
}

export function getCultivarSiblings<T extends Pick<SpeciesSummary, 'id' | 'latin'> | FlowerSpecies>(
  allSpecies: readonly T[],
  targetSpeciesId: string,
): T[] {
  if (!targetSpeciesId || !allSpecies.length) return [];
  const target = allSpecies.find((item) => item.id === targetSpeciesId);
  if (!target) return [];
  const targetGenus = extractGenus(target.latin).toLowerCase();
  if (!targetGenus) return [];
  const siblings = allSpecies.filter(
    (item) => extractGenus(item.latin).toLowerCase() === targetGenus,
  );
  return siblings.length >= 2 ? siblings : [];
}

export function buildCultivarSwitcherItems(
  siblings: readonly (Pick<SpeciesSummary, 'id' | 'name' | 'imageKey'> & { readonly thumbImageKey?: string })[],
  activeId: string,
  resolveImage: (imageKey: string) => string,
): CultivarSwitcherItem[] {
  return siblings.map((item) => ({
    id: item.id,
    domId: `cultivar-${item.id}`,
    name: item.name,
    imageUrl: resolveImage(item.thumbImageKey || item.imageKey),
    fallbackImageUrl: resolveImage(item.imageKey),
    active: item.id === activeId,
  }));
}
