import { recordRecSignal, type RecSignalEvent, type RecSignalType } from '../../services/rec-bridge';
import type { BouquetItem, BouquetRecipeCard, BouquetSummary } from '../../types/bouquet';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import { resolveBouquetColorFamily } from '../services/scene-picker';

type BouquetLike = BouquetSummary | BouquetItem | BouquetRecipeCard;
const EMPTY_SPECIES_MAP: ReadonlyMap<string, SpeciesSummary | FlowerSpecies> = new Map();

export function emitBouquetRecSignal(
  type: RecSignalType,
  bouquet?: BouquetLike | null,
  extra?: {
    readonly bouquetId?: string;
    readonly colorFamily?: string;
    readonly petSafe?: boolean;
    readonly form?: string;
    readonly dwellMs?: number;
    readonly speciesMap?: ReadonlyMap<string, SpeciesSummary | FlowerSpecies>;
  },
): void {
  const id = extra?.bouquetId || (bouquet ? ('id' in bouquet ? bouquet.id : bouquet.bouquetId) : undefined);
  const speciesIds = bouquet && 'speciesIds' in bouquet
    ? (bouquet.mainSpeciesIds?.length ? bouquet.mainSpeciesIds : bouquet.speciesIds)
    : undefined;
  const colorFamily = extra?.colorFamily
    || (bouquet && 'speciesIds' in bouquet ? resolveBouquetColorFamily(bouquet, extra?.speciesMap ?? EMPTY_SPECIES_MAP) : undefined);
  const form = extra?.form || bouquet?.form;
  const petSafe = extra?.petSafe !== undefined
    ? extra.petSafe
    : (bouquet && 'petSafe' in bouquet ? bouquet.petSafe : undefined);
  if (!id && !colorFamily && !form && petSafe === undefined) return;
  const event: RecSignalEvent = {
    type,
    ...(id ? { bouquetId: id } : {}),
    ...(colorFamily ? { colorFamily } : {}),
    ...(form && form !== 'all' ? { form } : {}),
    ...(speciesIds?.length ? { speciesIds } : {}),
    ...(bouquet?.wrappingStyle ? { wrappingStyle: bouquet.wrappingStyle } : {}),
    ...(typeof petSafe === 'boolean' ? { petSafe } : {}),
    ...(bouquet?.materialType ? { materialType: bouquet.materialType } : {}),
    ...(typeof extra?.dwellMs === 'number' ? { dwellMs: extra.dwellMs } : {}),
  };
  recordRecSignal(event);
}
