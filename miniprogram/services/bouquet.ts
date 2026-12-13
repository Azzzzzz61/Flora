import { MOCK_SPECIES } from '../mock/species';
import { FEATURES } from '../config/features';
import {
  BOUQUET_FORM_DIRECTORY,
  FORM_TABS,
  MOCK_BOUQUETS,
  RECIPE_PREF_OPTIONS,
  SUB_FILTER_TABS,
} from '../mock/bouquets';
import type {
  BouquetFormDirectoryItem,
  BouquetFormFilter,
  BouquetItem,
  BouquetListQuery,
  BouquetRecipeCard,
  BouquetSubFilter,
  RecipePrefTag,
} from '../types/bouquet';
import { apiRequest, mockDelay } from './request';

export function getFormTabs(): readonly { readonly id: BouquetFormFilter; readonly label: string }[] {
  return FORM_TABS;
}

export function getSubFilterTabs(): readonly { readonly id: BouquetSubFilter; readonly label: string }[] {
  return SUB_FILTER_TABS;
}

export function getFormDirectory(): readonly BouquetFormDirectoryItem[] {
  return BOUQUET_FORM_DIRECTORY;
}

export function getRecipePrefOptions(): readonly RecipePrefTag[] {
  return RECIPE_PREF_OPTIONS;
}

export async function listBouquets(query: BouquetListQuery = {}): Promise<BouquetItem[]> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<BouquetItem[]>({
      path: '/v1/bouquets',
      data: {
        form: query.form || 'all',
        sub: query.sub || 'all',
        speciesId: query.speciesId || '',
        q: query.keyword || '',
      },
    });
  }

  let list = [...MOCK_BOUQUETS];
  if (query.form && query.form !== 'all') {
    list = list.filter((b) => b.form === query.form);
  }
  if (query.sub && query.sub !== 'all') {
    const sub = query.sub;
    list = list.filter((b) => b.subFilters.includes(sub));
  }
  if (query.speciesId) {
    const spId = query.speciesId;
    list = list.filter((b) => b.speciesIds.includes(spId));
  }
  if (query.keyword?.trim()) {
    const words = query.keyword.trim().toLowerCase().split(/\s+/);
    list = list.filter(b => {
      const form = FORM_TABS.find(item => item.id === b.form)?.label;
      const directory = BOUQUET_FORM_DIRECTORY.find(item => item.id === b.form);
      const uses = SUB_FILTER_TABS.filter(item => item.id !== 'all' && b.subFilters.includes(item.id));
      const species = MOCK_SPECIES.filter(s => b.speciesIds.includes(s.id));
      const searchable = [
        b.shortName, b.name, b.stemsSummary, b.toneLabel, b.badgeText,
        form, directory?.name, directory?.subtitle, ...uses.map(item => item.label),
        ...species.map(s => s.name), ...Object.values(b.recipeSummary),
        b.badgeText.includes('长辈') ? '送妈妈 母亲节' : '',
        b.form === 'mini' ? '小花束 迷你花束' : '',
      ].join(' ').toLowerCase();
      return words.every(word => searchable.includes(word));
    });
  }
  return mockDelay(list);
}

export async function getBouquetById(id: string): Promise<BouquetItem | null> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<BouquetItem | null>({ path: `/v1/bouquets/${encodeURIComponent(id)}` });
  }
  const found = MOCK_BOUQUETS.find((b) => b.id === id) || null;
  return mockDelay(found);
}

export async function getRecipeCardByBouquetId(
  bouquetId: string,
  overrides?: {
    readonly selectedPrefs?: readonly RecipePrefTag[];
    readonly customNote?: string;
    readonly greeting?: string;
    readonly budget?: string;
    readonly pickupTime?: string;
  }
): Promise<BouquetRecipeCard | null> {
  const bouquet = await getBouquetById(bouquetId);
  if (!bouquet) {
    return null;
  }
  return {
    bouquetId: bouquet.id,
    shortName: bouquet.shortName,
    name: bouquet.name,
    sizeSpec: bouquet.sizeSpec,
    coverImageKey: bouquet.coverImageKey,
    explodedImageKey: bouquet.explodedImageKey,
    orb: bouquet.orb,
    recipeSummary: bouquet.recipeSummary,
    vaseLife: bouquet.vaseLife,
    selectedPrefs: overrides?.selectedPrefs ?? ['允许当日同色系微调'],
    customNote: overrides?.customNote ?? '',
    greeting: overrides?.greeting ?? bouquet.defaultGreeting,
    budget: overrides?.budget ?? '',
    pickupTime: overrides?.pickupTime ?? '',
  };
}

export async function countBouquetsBySpecies(speciesId: string): Promise<number> {
  const list = await listBouquets({ speciesId });
  return list.length;
}
