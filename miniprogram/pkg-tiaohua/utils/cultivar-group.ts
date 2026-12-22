import type { FlowerSpecies } from '../../types/species';

export interface CultivarSwitcherItem {
  readonly id: string;
  readonly domId: string;
  readonly name: string;
  readonly imageUrl: string;
  readonly active: boolean;
}

const GENUS_PATTERN = /^[A-Za-z][A-Za-z-]*$/;

/**
 * 从规范双段学名（如 "Rosa 'Pink O'Hara' · 荔枝玫瑰"）中提取首词植物属名。
 * 空值或非法文本返回空字符串。
 */
export function extractGenus(latin?: string | null): string {
  if (typeof latin !== 'string') return '';
  const scientificPart = latin.split(' · ')[0].trim();
  if (!scientificPart) return '';
  const firstWord = scientificPart.split(/\s+/)[0] || '';
  if (!GENUS_PATTERN.test(firstWord)) return '';
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1).toLowerCase();
}

/**
 * 按植物属名（忽略大小写）筛选同属全部单花，保持 allSpecies 原顺序。
 * 仅当同属条目数 >= 2 时返回完整数组，独苗或未命中返回 []。
 */
export function getCultivarSiblings(
  allSpecies: readonly FlowerSpecies[],
  targetSpeciesId: string,
): FlowerSpecies[] {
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

/**
 * 将同属单花列表转换为详情页圆图切换器渲染项。
 */
export function buildCultivarSwitcherItems(
  siblings: readonly FlowerSpecies[],
  activeId: string,
  resolveImage: (imageKey: string) => string,
): CultivarSwitcherItem[] {
  return siblings.map((item) => ({
    id: item.id,
    domId: `cultivar-${item.id}`,
    name: item.name,
    imageUrl: resolveImage(item.imageKey),
    active: item.id === activeId,
  }));
}
