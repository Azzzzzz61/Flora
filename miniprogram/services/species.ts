import { FEATURES, type SeasonKey } from '../config/features';
import { getSeasonMeta } from '../config/seasons';
import { MOCK_LYCHEE_STEMS, MOCK_SPECIES, SPECIES_FILTER_OPTIONS, type SpeciesFilterOption } from '../mock/species';
import type { FlowerSpecies, SpeciesFilterKey, StemSpec } from '../types/species';
import { apiRequest, mockDelay } from './request';

export function getSpeciesFilterOptions(): readonly SpeciesFilterOption[] {
  return SPECIES_FILTER_OPTIONS;
}

export async function listSpecies(
  filter: SpeciesFilterKey = 'all',
  season: SeasonKey = FEATURES.DEFAULT_SEASON
): Promise<FlowerSpecies[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FlowerSpecies[]>({
      path: '/v1/species',
      data: { filter, season },
    });
  }

  if (filter === 'all') {
    return mockDelay([...MOCK_SPECIES]);
  }
  if (filter === 'seasonal') {
    const ids = getSeasonMeta(season).spotlightSpeciesIds;
    const list = ids
      .map((id) => MOCK_SPECIES.find((sp) => sp.id === id))
      .filter((sp): sp is FlowerSpecies => Boolean(sp));
    return mockDelay(list);
  }
  if (filter === 'petSafe') {
    return mockDelay(MOCK_SPECIES.filter((sp) => sp.petSafe));
  }
  return mockDelay(MOCK_SPECIES.filter((sp) => sp.tags.includes(filter)));
}

export async function getSeasonalSpecies(
  season: SeasonKey = FEATURES.DEFAULT_SEASON
): Promise<FlowerSpecies[]> {
  return listSpecies('seasonal', season);
}

export async function getSpeciesById(id: string): Promise<FlowerSpecies | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<FlowerSpecies | null>({ path: `/v1/species/${encodeURIComponent(id)}` });
  }
  const found = MOCK_SPECIES.find((sp) => sp.id === id) || null;
  return mockDelay(found);
}

export async function getStemSpecById(stemId: string): Promise<StemSpec | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<StemSpec | null>({ path: `/v1/stems/${encodeURIComponent(stemId)}` });
  }
  const found = MOCK_LYCHEE_STEMS.find((s) => s.id === stemId) || null;
  return mockDelay(found);
}
