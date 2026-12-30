import type { BouquetItem, BouquetSummary } from '../../types/bouquet';
import type { FlowerSpecies, SpeciesSummary } from '../../types/species';
import type { RecBouquetPageOptions, RecEngineApi, RecSignalEvent, RecSignalType } from '../../services/rec-bridge';

export type { RecBouquetPageOptions, RecEngineApi, RecSignalEvent, RecSignalType };

export interface RecRankRequest {
  readonly scopeKey: string;
  readonly sessionId: number;
  readonly catalogVersion: string;
  readonly bouquets: readonly (BouquetSummary | BouquetItem)[];
  readonly species: readonly (SpeciesSummary | FlowerSpecies)[];
  readonly similarMap?: Readonly<Record<string, readonly string[]>>;
  readonly offset: number;
  readonly limit: number;
  readonly pinnedPrefixIds?: readonly string[];
  readonly skipFormDiversity?: boolean;
  readonly personalized?: boolean;
  readonly now?: Date;
}

export interface RecRankResult {
  readonly items: readonly BouquetSummary[];
  readonly total: number;
}
