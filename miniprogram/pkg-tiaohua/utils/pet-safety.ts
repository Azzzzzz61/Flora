import type { BouquetItem } from '../../types/bouquet';
import type { FlowerSpecies } from '../../types/species';

/**
 * 养宠提示映射（仅基于真实 petSafe 与 petLabel 数据，不做任何推断放宽）
 *
 * 红线：
 * - 只有整束 petSafe === true 且全部花材均为 petSafe 时才显示「猫狗友好」，任何一种风险花材都按风险提示；
 * - 「剧毒 / 严禁」→ danger；「有毒 / 轻毒 / 慎用 / 刺激」及「高处摆放」类 → warn；
 * - 文案克制准确，不使用绝对化用语。
 */

export type PetTone = 'success' | 'warn' | 'danger';

export interface PetNote {
  readonly tone: PetTone;
  /** 详情页整句提示 */
  readonly text: string;
  /** 花束卡标签短句 */
  readonly short: string;
  /** 最需留意的花材 speciesId（可跳转单花详情），安全或无法定位时为空 */
  readonly speciesId: string;
  readonly speciesName: string;
}

interface PetEntry {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly safe: boolean;
}

/** 4 剧毒/严禁 · 3 有毒 · 2 轻毒/慎用/刺激 · 1 其余需留意（高处摆放等） · 0 友好 */
export function petRiskRank(label: string, safe: boolean): number {
  if (safe) return 0;
  if (/剧毒|严禁/.test(label)) return 4;
  if (/轻毒|慎用|刺激/.test(label)) return 2;
  if (/有毒/.test(label)) return 3;
  return 1;
}

export function petToneOf(label: string, safe: boolean): PetTone {
  const rank = petRiskRank(label, safe);
  if (rank === 0) return 'success';
  return rank === 4 ? 'danger' : 'warn';
}

/** 取标签首段作为毒性说明，如「对猫狗有毒 · 请高处摆放」→「对猫狗有毒」 */
function headOf(label: string): string {
  return label.split(/\s*[·，,]\s*/)[0].trim();
}

export const PET_SAFE_TEXT = '本束花材对猫狗友好，仍请避免宠物大量啃食';

export function getBouquetPetNote(
  bouquet: Pick<BouquetItem, 'petSafe' | 'speciesIds' | 'stems'>,
  species: readonly Pick<FlowerSpecies, 'id' | 'name' | 'petSafe' | 'petLabel'>[],
): PetNote {
  const byId = new Map(species.map(sp => [sp.id, sp]));
  const entries: PetEntry[] = [];
  const seen = new Set<string>();
  for (const id of bouquet.speciesIds) {
    const sp = byId.get(id);
    if (!sp || seen.has(sp.id)) continue;
    seen.add(sp.id);
    entries.push({ id: sp.id, name: sp.name, label: sp.petLabel, safe: sp.petSafe });
  }
  for (const stem of bouquet.stems) {
    const key = stem.speciesId || stem.id;
    if (seen.has(key) || stem.petSafe !== false) continue;
    seen.add(key);
    entries.push({
      id: stem.speciesId && byId.has(stem.speciesId) ? stem.speciesId : '',
      name: stem.name, label: stem.petLabel || '', safe: false,
    });
  }
  const risky = entries
    .filter(entry => !entry.safe)
    .map((entry, order) => ({ entry, order, rank: petRiskRank(entry.label, false) }))
    .sort((a, b) => b.rank - a.rank || a.order - b.order);

  if (bouquet.petSafe && !risky.length) {
    return { tone: 'success', text: PET_SAFE_TEXT, short: '花材猫狗友好', speciesId: '', speciesName: '' };
  }
  if (!risky.length) {
    return {
      tone: 'warn',
      text: '部分花材猫狗需留意，养宠家庭请注意高处摆放',
      short: '养宠留意',
      speciesId: '', speciesName: '',
    };
  }

  const worst = risky[0];
  const names = risky.map(item => item.entry.name);
  const count = names.length;
  const head = headOf(worst.entry.label);
  const explained = worst.rank >= 2 && head ? `（${head}）` : '';
  const tail = worst.rank === 4
    ? '，养宠家庭不建议摆放，点下方单花看详情'
    : '，养宠家庭请注意高处摆放，点下方单花看详情';
  const lead = explained
    ? `含${worst.entry.name}${explained}${count > 1 ? `等 ${count} 种需留意花材` : ''}`
    : count > 1
      ? `含${worst.entry.name}等 ${count} 种猫狗需留意花材`
      : `含${worst.entry.name}（猫狗需留意）`;
  const shortNames = names.slice(0, 2).join('、') + (count > 2 ? '等' : '');
  return {
    tone: worst.rank === 4 ? 'danger' : 'warn',
    text: lead + tail,
    short: '养宠留意：' + shortNames,
    speciesId: worst.entry.id,
    speciesName: worst.entry.name,
  };
}
