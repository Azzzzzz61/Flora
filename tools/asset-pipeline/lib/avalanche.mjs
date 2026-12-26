import { computePetSafety, findPetRecord } from '../../../workbench/shared/pet-safety.mjs';

// 2026-12-26 只取 125 束历史配方中的有序物种 ID（保留重复束）。不含店铺、来源、标签或旧判定。
export function checkAvalanche(recipes, db) {
  const byId = new Map();
  for (const r of db) {
    for (const v of [r, ...(r.variants || [])]) {
      byId.set(v.id, { speciesId: v.id, name: v.names[0], latin: v.latin, role: 'main' });
    }
  }
  const result = { natural: 0, sprayed: 0, conflicts: 0 };
  for (const ids of recipes) {
    const ingredients = ids.map(id => byId.get(id));
    const safety = computePetSafety(ingredients, db);
    const natural = ids.includes('rose-avalanche');
    const sprayed = ids.includes('rose-ice-blue');
    result.natural += Number(natural);
    result.sprayed += Number(sprayed);
    const variant = byId.get(natural ? 'rose-avalanche' : 'rose-ice-blue');
    if (natural === sprayed || safety.conflicts.length || safety.unknownSpecies.length ||
        safety.records.length !== ids.length || !variant || findPetRecord(variant.speciesId, variant.name,
          "Rosa 'Avalanche'" + (natural ? ' · 纯白切花月季' : ' · 喷色碎冰蓝雪山玫瑰'), db)?.petSafe !== natural ||
        (sprayed && safety.computedPetSafe)) result.conflicts++;
  }
  return result;
}
