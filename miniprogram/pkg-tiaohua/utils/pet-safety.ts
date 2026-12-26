import type { BouquetItem } from '../../types/bouquet';
import type { FlowerSpecies, StemSpec } from '../../types/species';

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
  /** 顶部同排紧凑语义胶囊短标 */
  readonly pillLabel: string;
  /** 花束详情页顶部轻盈精简一行提醒（success 为空串） */
  readonly compactText: string;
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
  readonly rank: number;
}

const FRIENDLY_LABEL = '对猫狗友好';
const UNVERIFIED_LABEL = '花材安全性未确认';

/** 4 剧毒/严禁 · 3 有毒 · 2 轻毒/慎用/刺激 · 1 其余需留意（高处摆放等） · 0 友好 */
export function petRiskRank(label: string, safe: boolean): number {
  if (safe === true && label === FRIENDLY_LABEL) return 0;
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

/** 同为剧毒时优先展示明确覆盖猫、狗的警告，避免输入顺序缩窄提示范围。 */
function compareRisk(a: string, b: string): number {
  const diff = petRiskRank(a, false) - petRiskRank(b, false);
  return diff || Number(a.includes('对猫狗剧毒')) - Number(b.includes('对猫狗剧毒'));
}

/** 单花详情页顶部紧凑胶囊短标（区分「对猫剧毒」与「猫狗剧毒」，绝不张冠李戴） */
export function petPillLabelOf(label: string, safe: boolean): string {
  const tone = petToneOf(label, safe);
  if (tone === 'success') return '猫狗友好';
  if (tone === 'warn') return '猫狗慎用';
  return /对猫(?:剧毒|严禁)/.test(label) && !/猫狗/.test(label) ? '对猫剧毒' : '猫狗剧毒';
}

export const SPECIES_PET_SAFE_DETAIL = '对猫狗友好，仍请避免宠物大量啃食。';

/** 单材可省略养宠字段。只有档案明确友好且单材没有反证时才沿用友好结论。 */
export function resolveSpeciesPet(
  species: Pick<FlowerSpecies, 'petLabel' | 'petSafe'> | null,
  stem: Pick<StemSpec, 'petLabel' | 'petSafe'> | null,
) {
  const base = species?.petLabel || '';
  const extra = stem?.petLabel || '';
  const safe = species?.petSafe === true && base === FRIENDLY_LABEL
    && stem?.petSafe !== false && (!extra || extra === FRIENDLY_LABEL);
  if (safe) return { label: FRIENDLY_LABEL, safe };
  const risk = !base || base === FRIENDLY_LABEL || compareRisk(extra, base) > 0 ? extra : base;
  const label = risk.trim();
  return { label: !label || label === FRIENDLY_LABEL ? UNVERIFIED_LABEL : label, safe };
}

/** 单花详情页下方「养护与安全」明细说明 */
export function getSpeciesPetDetail(label: string, safe: boolean): string {
  if (petToneOf(label, safe) === 'success') return SPECIES_PET_SAFE_DETAIL;
  const clean = label.trim();
  if (!clean || clean === FRIENDLY_LABEL || clean === UNVERIFIED_LABEL) {
    return '花材安全性未确认，养宠家庭请避免猫狗接触。';
  }
  if (petToneOf(clean, false) === 'danger') {
    return `${clean}。请勿在养宠室内摆放，避免宠物接触花瓣、花粉、茎叶及瓶插水。`;
  }
  return `${clean}。建议置于猫狗无法触及的高处或独立空间，防止误食与接触汁液。`;
}

/** 取标签首段作为毒性说明，如「对猫狗有毒 · 请高处摆放」→「对猫狗有毒」 */
function headOf(label: string): string {
  return label.split(/\s*[·，,]\s*/)[0].trim();
}

export const PET_SAFE_TEXT = '本束花材对猫狗友好，仍请避免宠物大量啃食';

export const PET_UNVERIFIED: PetNote = {
  tone: 'warn',
  pillLabel: '猫狗慎用',
  compactText: '花材安全性未确认，养宠家庭请避免猫狗接触',
  text: '花材安全性未确认，养宠家庭请避免猫狗接触',
  short: '养宠留意：请避免猫狗接触',
  speciesId: '', speciesName: '',
};

export function getBouquetPetNote(
  bouquet: Pick<BouquetItem, 'petSafe' | 'speciesIds' | 'stems' | 'materialType'>,
  species: readonly Pick<FlowerSpecies, 'id' | 'name' | 'petSafe' | 'petLabel'>[],
): PetNote {
  if (bouquet.materialType === 'artificial') return PET_UNVERIFIED;
  const byId = new Map(species.map(sp => [sp.id, sp]));
  // 合并两处引用，缺失的档案不能作为友好证据。同一花材取更严的结论。
  const ids = new Set(bouquet.speciesIds);
  for (const stem of bouquet.stems) {
    if (stem.speciesId) ids.add(stem.speciesId);
  }
  let verified = ids.size > 0;
  const risks = new Map<string, PetEntry>();
  for (const id of ids) {
    const sp = byId.get(id);
    if (!sp) {
      verified = false;
      continue;
    }
    if (sp.petSafe === true && sp.petLabel === FRIENDLY_LABEL) continue;
    const label = sp.petLabel || '';
    risks.set(id, { id, name: sp.name, label, rank: petRiskRank(label, false) });
  }
  for (const stem of bouquet.stems) {
    if (!stem.speciesId) verified = false;
    const label = stem.petLabel || '';
    if (stem.petSafe !== false && (!label || label === FRIENDLY_LABEL)) continue;
    const key = stem.speciesId || stem.id;
    const previous = risks.get(key);
    if (previous && compareRisk(previous.label, label) >= 0) continue;
    risks.set(key, {
      // 仅单材给出更强警示，不能跳到风险更低甚至显示友好的档案。
      id: '',
      name: stem.name, label, rank: petRiskRank(label, false),
    });
  }
  // 统一风险标签后同级花材可能有多种。紧凑提示优先用较短的花名，保留完整警示。
  const risky = [...risks.values()].sort((a, b) =>
    compareRisk(b.label, a.label) || (a.label === b.label ? a.name.length - b.name.length : 0));
  if (!risky.length) {
    if (bouquet.materialType === 'dried-preserved' || bouquet.petSafe !== true || !verified) return PET_UNVERIFIED;
    return {
      tone: 'success',
      pillLabel: '养宠友好',
      compactText: '',
      text: PET_SAFE_TEXT,
      short: '猫狗友好，仍请避免大量啃食',
      speciesId: '',
      speciesName: '',
    };
  }

  const worst = risky[0];
  const names = risky.map(item => item.name);
  const count = names.length;
  const head = headOf(worst.label);
  const explained = worst.rank >= 2 && head ? `（${head}）` : '';
  const tail = worst.rank === 4
    ? '，养宠家庭不建议摆放，请避免接触'
    : '，养宠家庭请放在猫狗接触不到的地方';
  const lead = explained
    ? `含${worst.name}${explained}${count > 1 ? `等 ${count} 种需留意花材` : ''}`
    : count > 1
      ? `含${worst.name}等 ${count} 种猫狗需留意花材`
      : `含${worst.name}（猫狗需留意）`;
  const shortNames = names.slice(0, 2).join('、') + (count > 2 ? '等' : '');
  const isDanger = worst.rank === 4;
  const compactText = lead + (isDanger ? '，请勿摆放，严禁接触' : '，请远离猫狗')
    + (worst.id ? '，查看单花详情' : '');
  return {
    tone: isDanger ? 'danger' : 'warn',
    pillLabel: isDanger ? '含剧毒花材' : '猫狗慎用',
    compactText,
    text: lead + tail + (worst.id ? '，点下方单花看详情' : ''),
    short: isDanger
      ? `养宠留意：${worst.name}${explained}，请勿摆放`
      : `养宠留意：${shortNames}，请远离猫狗`,
    speciesId: worst.id,
    speciesName: worst.name,
  };
}
