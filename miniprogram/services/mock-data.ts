import { BOUQUET_FORM_DIRECTORY, MOCK_BOUQUETS } from '../mock/bouquets';
import { DEFAULT_PICKER_ORDER, RECIPIENT_AFFINITY, VIBE_AFFINITY } from '../mock/scene-picker';
import { HUAJIAN_COLLECTIONS, MOCK_SPECIES } from '../mock/species';
import { createEmptyLocalProfile } from '../mock/user';
import type { BouquetFormDirectoryItem, BouquetItem } from '../types/bouquet';
import type { RecipientKey, VibeKey } from '../types/scene-picker';
import type { FlowerSpecies, HuajianCollection } from '../types/species';
import type { UserProfile } from '../types/user';

/**
 * 隔离式 Mock 数据桥接层（唯一允许引用 `../mock/*` 的服务入口）。
 * Cloud 生产裁剪构包脚本（scripts/build-cloud-pack.mjs）仅替换本文件为空桩并移出 mock/ 与 assets/mock/，
 * 确保生产包零静态 Mock 导入、零本地样本图残留。
 */
export interface MockCatalogProvider {
  readonly bouquets: readonly BouquetItem[];
  readonly species: readonly FlowerSpecies[];
  readonly formDirectory: readonly BouquetFormDirectoryItem[];
  readonly huajianCollections: readonly HuajianCollection[];
  readonly recipientAffinity: Readonly<Record<RecipientKey, readonly string[]>>;
  readonly vibeAffinity: Readonly<Record<Exclude<VibeKey, 'mild'>, readonly string[]>>;
  readonly defaultPickerOrder: readonly string[];
  createEmptyLocalProfile(): UserProfile;
}

export const MOCK_DATA: MockCatalogProvider = {
  bouquets: MOCK_BOUQUETS,
  species: MOCK_SPECIES,
  formDirectory: BOUQUET_FORM_DIRECTORY,
  huajianCollections: HUAJIAN_COLLECTIONS,
  recipientAffinity: RECIPIENT_AFFINITY,
  vibeAffinity: VIBE_AFFINITY,
  defaultPickerOrder: DEFAULT_PICKER_ORDER,
  createEmptyLocalProfile,
};
