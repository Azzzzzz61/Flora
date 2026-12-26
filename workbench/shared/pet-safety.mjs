import database from './pet-safety-db.json' with { type: 'json' };

// 仅用登记的商品身份做放行判断。学名检索可查证据，不能登记新品种。
export const PET_SAFETY_DB = database;
export const PET_LABELS = Object.freeze({
  friendly: '对猫狗友好',
  unknown: '养宠慎用 · 请远离猫狗',
  processing: '加工风险 · 请远离猫狗',
  mechanical: '防误吞或划伤 · 请远离猫狗',
  toxic: '对猫狗有毒，请远离',
  catDanger: '对猫剧毒 · 养猫家庭严禁摆放',
  danger: '对猫狗剧毒 · 养宠家庭严禁摆放',
  dogDanger: '葡萄果实对犬高危 · 养宠家庭请避开',
});
export const PROCESS_KINDS = ['fresh', 'dyed', 'sprayed', 'bleached', 'preserved', 'dried', 'unknown'];
export const PROCESS_HINT = /喷色|吸色|染色|漂白|永生|干花|仿真|色素|喷漆|染料|染蓝|染粉|dyed|sprayed|bleached|preserved|dried|artificial/i;
export const normalizePetKey = value => typeof value === 'string'
  ? value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase() : '';
export const latinKey = value => normalizePetKey(value).split('·')[0].trim();
// 紧急禁绿名单独立于 DB 的可编辑字段。即使字段被同时篡改，也不能按天然母本放行。
export const PROCESSED_VARIANTS = Object.freeze({
  'rose-ice-blue': { kind: 'sprayed', parent: 'rose-avalanche' },
  'rose-mint': { kind: 'sprayed', parent: 'rose' },
  'rose-royal-blue': { kind: 'dyed', parent: 'rose' },
  'orchid-blue': { kind: 'dyed', parent: 'orchid' },
});
export const fresh = r => !Object.hasOwn(PROCESSED_VARIANTS, r?.id) && r?.processing?.verified === true && r.processing.kinds?.length === 1
  && r.processing.kinds[0] === 'fresh';

export function decision(r) {
  const e = r?.plantEvidence;
  const eligible = fresh(r) && !r.mechanical && e?.refs?.length > 0 &&
    ['species', 'genus', 'legacy', 'bouquetGuide'].includes(e.scope);
  const catSafe = eligible && e.cat === 'nonToxic';
  const dogSafe = eligible && e.dog === 'nonToxic';
  const petSafe = catSafe && dogSafe;
  const reasonCode = petSafe ? null : [e?.cat, e?.dog].includes('toxic') ? 'toxic'
    : !fresh(r) ? 'processing' : r.mechanical ? 'mechanical' : 'unknown';
  return { catSafe, dogSafe, petSafe, reasonCode };
}

export function recordIsSafe(r) {
  return Boolean(r?.petSafe === true && r.catSafe === true && r.dogSafe === true &&
    r.petLabel === PET_LABELS.friendly && decision(r).petSafe);
}

const indexes = new WeakMap();
function indexFor(db) {
  const list = Array.isArray(db) ? db : db?.species || db?.items || [];
  if (indexes.has(list)) return indexes.get(list);
  const ids = new Map(), names = new Map(), latins = new Map(), processedTaxa = new Set();
  for (const r of list) {
    if (!r) continue;
    if (!fresh(r)) processedTaxa.add(r.plantEvidence?.taxonId);
    for (const variant of [r, ...(r.variants || [])]) {
      const item = { variant, r };
      ids.set(variant.id, item);
      for (const alias of variant.names || []) names.set(normalizePetKey(alias), item);
    }
    for (const latin of [r.latin, ...(r.latinAliases || [])]) {
      const key = latinKey(latin);
      if (!latins.has(key)) latins.set(key, []);
      latins.get(key).push(r);
    }
  }
  const result = { ids, names, latins, processedTaxa };
  indexes.set(list, result);
  return result;
}

export function reconcilePetRecord(speciesId, name, latin, db = PET_SAFETY_DB) {
  const { ids, names, latins, processedTaxa } = indexFor(db);
  const id = typeof speciesId === 'string' ? speciesId.trim() : '';
  const nm = normalizePetKey(name);
  const lt = latinKey(latin);
  const badType = [speciesId, name, latin].some(v => v != null && typeof v !== 'string');
  const byId = ids.get(id), byName = names.get(nm);
  const chosen = byId || byName;
  const group = latins.get(lt) || [];
  const exact = chosen?.r;
  // 同一学名只共享植物证据。不同工艺允许不同的成品裁决，同工艺不允许布尔值分歧。
  const selected = exact || group.find(fresh) || group[0];
  const unverifiedLatin = badType || Boolean(normalizePetKey(latin) && !group.length && exact);
  const inconsistent = group.some(r => {
    const e = r.plantEvidence, root = selected?.plantEvidence;
    return !e || e.taxonId !== root?.taxonId || e.cat !== root.cat || e.dog !== root.dog ||
      (fresh(r) === fresh(selected) && ['catSafe', 'dogSafe', 'petSafe'].some(key =>
        typeof r[key] !== 'boolean' || r[key] !== selected[key]));
  });
  const mismatched = (id && !byId) || (nm && !byName) || (byId && byName && byId !== byName) ||
    (lt && !group.includes(selected)) || (lt && chosen && chosen.variant !== exact && latinKey(chosen.variant.latin) !== lt);
  const malformed = typeof latin === 'string' && latin.includes('·') &&
    (!lt || latin.split('·').length !== 2 || !latin.split('·')[1].trim());
  const disguised = fresh(selected) && PROCESS_HINT.test(normalizePetKey(name) + ' ' + normalizePetKey(latin));
  const ambiguous = !chosen && selected?.petSafe && processedTaxa.has(selected.plantEvidence?.taxonId);
  const conflict = Boolean(unverifiedLatin || inconsistent || malformed || disguised || ambiguous || (selected && mismatched));
  const matchedFields = [], unmatchedFields = [];
  function add(field, value, record) {
    if (!value) return;
    if (record) matchedFields.push({ field, value, recordId: record.id });
    else unmatchedFields.push({ field, value });
  }
  add('speciesId', id, byId?.r);
  add('name', name, byName?.r);
  add('latin', latin, group.includes(exact) ? exact : group[0]);
  if (unverifiedLatin) matchedFields.push({ field: 'latin', value: latin, recordId: 'UNKNOWN_UNVERIFIED_LATIN' });
  const records = [...new Set([byId?.r, byName?.r, ...(inconsistent ? group : [group.includes(exact) ? exact : group[0]])].filter(Boolean))];
  return { record: conflict ? null : selected || null, records, conflict, unverifiedLatin, matchedFields, unmatchedFields };
}

export function findPetRecord(speciesId, name, latin, db = PET_SAFETY_DB) {
  return reconcilePetRecord(speciesId, name, latin, db).record;
}

// 不能用 fresh 声明洗掉不可逆加工，也不能让输入中的加工字段在规范化时丢失。
export function processingConflict(value, record) {
  const p = value?.processing;
  if (!record) return false;
  const pinned = PROCESSED_VARIANTS[record.id];
  if (pinned && (record.inheritsFrom !== pinned.parent || record.processing?.verified !== true ||
      record.processing.kinds?.length !== 1 || record.processing.kinds[0] !== pinned.kind)) return true;
  return (value.materialType != null && value.materialType !== 'fresh' && fresh(record)) ||
    (p !== undefined && (p?.verified !== true || !Array.isArray(p.kinds) ||
      JSON.stringify([...p.kinds].sort()) !== JSON.stringify([...record.processing.kinds].sort())));
}

export function materialConflict(job) {
  const types = [job.materialType, job.bouquet?.materialType, job.sourceMeta?.materialType,
    job.provenance?.sourceMeta?.materialType].filter(t => t != null);
  return new Set(types).size > 1 || types.some(t => !['fresh', 'dried-preserved', 'artificial'].includes(t));
}


/** 整束必须逐材通过。保留猫、犬各自的成品判定，未知与冲突均不得发友好标。 */
export function computePetSafety(ingredients = [], db = PET_SAFETY_DB, newSpecies = [], materialType = 'fresh') {
  const list = Array.isArray(ingredients) ? ingredients : [];
  const speciesList = Array.isArray(newSpecies) ? newSpecies : [];
  const records = [];
  const riskySpecies = [];
  const unknownSpecies = [];
  const conflicts = [];
  for (const ingredient of list) {
    if (!ingredient || ingredient.role === 'wrapping') continue;
    const speciesId = ingredient.speciesId || '';
    const newSpeciesEntry = speciesList.find(
      (sp) => sp && (sp.id === speciesId || (ingredient.name && sp.name === ingredient.name)),
    );
    const latin = ingredient.latin === '' || ingredient.latin == null ? newSpeciesEntry?.latin || '' : ingredient.latin;
    const identity = reconcilePetRecord(speciesId, ingredient.name, latin, db);
    // 查询 API 可仅凭学名回看历史资料，成品判断则必须有登记 ID 与品名。
    if (identity.record && (!speciesId || !normalizePetKey(ingredient.name) ||
        processingConflict(ingredient, identity.record) || (newSpeciesEntry &&
          (newSpeciesEntry.id !== speciesId || processingConflict(newSpeciesEntry, identity.record) ||
           findPetRecord(newSpeciesEntry.id, newSpeciesEntry.name, newSpeciesEntry.latin, db) !== identity.record)))) {
      identity.conflict = true;
      identity.record = null;
    }
    const record = identity.record;
    const entry = {
      speciesId: speciesId || null,
      name: ingredient.name || record?.names?.[0] || speciesId || '未知花材',
      latin: latin || record?.latin || '',
      isNewSpecies: Boolean(ingredient.isNewSpecies),
      recordId: record?.id,
      reasonCode: identity.conflict ? 'conflict' : record ? record.reasonCode : 'unknown',
      recordFound: Boolean(record),
      conflict: identity.conflict,
      conflictFields: identity.conflict ? identity.matchedFields : [],
      catSafe: record ? Boolean(record.catSafe) : null,
      dogSafe: record ? Boolean(record.dogSafe) : null,
      petSafe: record ? Boolean(record.petSafe) : null,
      petLabel: record?.petLabel || '',
      riskNote: record?.riskNote || '',
      source: record?.source || '',
      declaredSpeciesPetSafe: newSpeciesEntry ? newSpeciesEntry.petSafe : undefined,
      declaredIngredientPetSafe: ingredient.petSafe,
    };
    records.push(entry);
    if (identity.conflict) {
      const conflictEntry = {
        ...entry,
        reason: `speciesId / name / latin 指向不同物种记录：${identity.matchedFields
          .map((item) => `${item.field}「${item.value}」→ ${item.recordId}`)
          .join('、')}`,
      };
      conflicts.push(conflictEntry);
      riskySpecies.push({ ...conflictEntry, riskLevel: 'conflict' });
    } else if (!record) {
      const unknown = {
        speciesId: speciesId || null,
        name: entry.name,
        latin: entry.latin,
        reason: 'Flora 养宠库中未找到精确对应记录（未知物种一律按不安全处理）',
      };
      unknownSpecies.push(unknown);
      riskySpecies.push({ ...entry, riskLevel: 'unknown' });
    } else if (!recordIsSafe(record)) {
      riskySpecies.push({ ...entry, riskLevel: entry.reasonCode });
    }
  }
  const computedPetSafe =
    materialType === 'fresh' && records.length > 0 &&
    riskySpecies.length === 0 &&
    records.every(
      (item) =>
        item.recordFound &&
        item.conflict !== true &&
        item.catSafe === true &&
        item.dogSafe === true &&
        item.petSafe === true,
    );
  return { computedPetSafe, records, riskySpecies, unknownSpecies, conflicts };
}

/** QA 与导出各自调用。逐项核对快照，禁止直接复用审批时的绿灯。 */
export function petIssues(job, db, catalog, assessment) {
  const issues = [];
  const bouquet = job.bouquet || {};
  const stems = Array.isArray(bouquet.stems) ? bouquet.stems : [];
  const ingredients = Array.isArray(job.ingredients) ? job.ingredients.filter(i => i && i.role !== 'wrapping') : [];
  if (materialConflict(job)) issues.push('任务、来源与花束材质冲突');
  if (bouquet.petSafe === true && !assessment.computedPetSafe) issues.push('整束 petSafe 与材质或配方冲突');
  if (assessment.unknownSpecies.length || assessment.conflicts.length) issues.push('存在未核实的花材身份或加工信息');
  if ((bouquet.materialType || job.materialType || job.sourceMeta?.materialType) === 'artificial') {
    if (stems.length || ingredients.some(item => item.speciesId) || job.newSpecies?.length) issues.push('仿真花不得携带植物引用');
    return issues;
  }
  if (stems.length !== ingredients.length) issues.push('分卡数量与明细不一致');
  const pending = ingredients.slice();
  for (const stem of stems) {
    const id = stem?.speciesId;
    const i = pending.findIndex(row => row.speciesId === id && row.role === stem?.role && row.name === stem?.name);
    const record = findPetRecord(id, stem?.name, stem?.latin, db);
    const master = catalog.find(sp => sp.id === id);
    if (!id || !record || !stem?.latin || i < 0 || processingConflict(stem, record)) {
      issues.push('分卡身份或工艺不一致：' + (id || '缺少 ID'));
      continue;
    }
    const [row] = pending.splice(i, 1);
    if (stem.petSafe !== record.petSafe || stem.petLabel !== record.petLabel ||
        (master && (stem.petSafe !== master.petSafe || stem.petLabel !== master.petLabel))) {
      issues.push('分卡 ' + id + ' 的 petSafe / petLabel 已过期，须按母库和养宠库重新派生');
    }
    if ((row.petSafe !== undefined && row.petSafe !== record.petSafe) ||
        (row.petLabel !== undefined && row.petLabel !== record.petLabel)) {
      issues.push('明细 ' + id + ' 的 petSafe / petLabel 与养宠库不一致');
    }
  }
  for (const sp of Array.isArray(job.newSpecies) ? job.newSpecies : []) {
    const r = sp && findPetRecord(sp.id, sp.name, sp.latin, db);
    if (!r || processingConflict(sp, r) || sp.petSafe !== r.petSafe || sp.petLabel !== r.petLabel) {
      issues.push('内嵌单花 ' + (sp?.id || '缺少 ID') + ' 的工艺或养宠判断不一致');
    }
  }
  return issues;
}
