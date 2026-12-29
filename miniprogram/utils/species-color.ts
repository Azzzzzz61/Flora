import type { ColorFamilyKey } from '../types/scene-picker';
import type { SpeciesQuickFilterKey, SpeciesSummary } from '../types/species';

/**
 * 单花纯前端色系归类与轻筛判定工具（主包独立零分包依赖）
 * 100% 仅依赖 speciesIndex 22 键，严禁倒引 pkg-tiaohua。
 */

export const SPECIES_MILD_SCENT_PATTERN = /无明显香味|几乎无香|极清淡|极清雅|无香|极淡/;
export const SPECIES_STRONG_SCENT_PATTERN = /浓郁|甜润|清冽森林/;

export function isMildScentSpecies(sp: Pick<SpeciesSummary, 'scent'>): boolean {
  const scent = sp.scent || '';
  return !SPECIES_STRONG_SCENT_PATTERN.test(scent) && SPECIES_MILD_SCENT_PATTERN.test(scent);
}

function speciesColorHint(sp: Pick<SpeciesSummary, 'name' | 'vibe' | 'category'>): ColorFamilyKey {
  const text = (sp.name || '') + (sp.vibe || '');
  const word = text.match(/黑红|酒红|暗红|深红|粉红|玫红|蜜桃|香槟|墨黑|炭黑|黑紫|曜黑|银灰|灰绿|青绿|红|粉|蓝|紫|绿|橙|橘|黄|桃|白|奶|黑|银/)?.[0] || '';
  if (/粉|玫红/.test(word)) return 'pink';
  if (/红/.test(word)) return 'crimson';
  if (/黑|蓝|紫/.test(word)) return 'cool';
  if (/绿/.test(word)) return 'green';
  if (/橙|橘|黄|桃/.test(word)) return 'peach';
  if (/银/.test(word)) return sp.category === 'foliage' ? 'green' : 'cream';
  return sp.category === 'foliage' ? 'green' : 'cream';
}

/**
 * 基于单花主色 orb[0] 的 HSL 精确归入 6 大色系，并对极暗黑紫/炭黑及低饱和银叶做出精准修正。
 */
export function resolveSpeciesColorFamily(
  sp: Pick<SpeciesSummary, 'orb' | 'name' | 'vibe' | 'category'>,
): ColorFamilyKey {
  const hex = sp.orb?.[0] || '';
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return speciesColorHint(sp);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const light = (max + min) / 2;
  if (light >= 0.94 || (light >= 0.86 && delta < 0.095)) return 'cream';
  if (delta < 0.04 || light < 0.12) return speciesColorHint(sp);
  const saturation = delta / (1 - Math.abs(2 * light - 1));
  if (saturation < 0.13) return speciesColorHint(sp);
  const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  const hue = (sector * 60 + 360) % 360;
  if (hue >= 65 && hue < 175) return 'green';
  if (hue >= 175 && hue < 300) return 'cool';
  if (hue >= 13 && hue < 65) {
    if (light > 0.85 && (hue >= 30 || speciesColorHint(sp) === 'cream')) return 'cream';
    return 'peach';
  }
  if (hue >= 300 && hue < 338) return 'pink';
  if (light < 0.55 || (light < 0.65 && saturation > 0.72)) return 'crimson';
  if (hue >= 5 && hue < 13 && speciesColorHint(sp) === 'peach') return 'peach';
  return 'pink';
}

export function matchesSpeciesQuickFilter(
  sp: Pick<SpeciesSummary, 'petSafe' | 'careDifficulty' | 'longLasting' | 'scent'>,
  quickFilter: SpeciesQuickFilterKey,
): boolean {
  switch (quickFilter) {
    case 'petSafe':
      return sp.petSafe === true;
    case 'easyCare':
      return sp.careDifficulty === '省心好养';
    case 'longLasting':
      return sp.longLasting === true;
    case 'mildScent':
      return isMildScentSpecies(sp);
  }
}
