import type { SeasonKey } from '../config/features';
import type { BouquetForm, BouquetSummary } from './bouquet';

export type CollectionChannelKey = 'daily' | 'festival' | 'season' | 'cool' | 'pet';

export type CollectionSubTabKey =
  | 'all' | BouquetForm | 'long' | 'vessel' | 'green'
  | 'bouquet-group' | 'container-box' | 'vase-basket'
  | 'romance' | 'mothers' | 'birthday' | 'winter-fest'
  | SeasonKey
  | 'obsidian' | 'blue-violet' | 'crimson' | 'minimal';

export interface CollectionChannel {
  readonly key: CollectionChannelKey;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: string;
  readonly petSafetyNotice?: string;
}

export interface CollectionQuery {
  readonly channel: CollectionChannelKey;
  readonly subTab?: CollectionSubTabKey;
  /** 尚未手选季节时使用当前应用季节。 */
  readonly season?: SeasonKey;
  readonly offset?: number;
  readonly limit?: number;
}

export interface CollectionPage {
  readonly subTabs: readonly { readonly key: CollectionSubTabKey; readonly label: string }[];
  readonly items: readonly BouquetSummary[];
  readonly totalMatched: number;
  readonly hasMore: boolean;
  readonly offset: number;
  readonly limit: number;
}
