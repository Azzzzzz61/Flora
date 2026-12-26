import { currentPetRevision, petRevision } from '../../../workbench/shared/pet-revision.mjs';
import { isDeepStrictEqual } from 'node:util';
import {
  PET_LABELS, PROCESS_KINDS, PROCESS_HINT, PROCESSED_VARIANTS, computePetSafety, decision, findPetRecord, fresh,
  latinKey, materialConflict, normalizePetKey, processingConflict,
} from '../../../workbench/shared/pet-safety.mjs';
import { deriveSpeciesIds, hasPlantReferences, resolveMaterialType } from '../../../workbench/shared/schema.mjs';

const text = value => typeof value === 'string' && value.trim() !== '';
const array = value => Array.isArray(value) ? value : [];
const validId = id => text(id) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
const scientific = name => text(name) && /^[A-Z][a-z]+ [\p{L}.'× -]+$/u.test(name) && name === name.trim();
const evidenceScopes = new Set(['legacy', 'species', 'genus', 'bouquetGuide', 'identity', 'otherSpecies', 'unknown', 'exposure']);
const flags = ['catSafe', 'dogSafe', 'petSafe'];

// b4b2cd8 遗留的双友好结论仅允许原有商品沿用。新正证必须有可核对的外部来源。
const legacyFriendly = new Set([
  'spiraea', 'camellia', 'olive', 'sunflower', 'lisianthus', 'globe-amaranth', 'jasmine', 'palm-leaf',
  'freesia', 'scabiosa', 'lisianthus-green', 'lisianthus-peach', 'lisianthus-purple-edge', 'gerbera-cream',
  'freesia-yellow', 'waxflower-pink', 'scabiosa-blue', 'sword-fern', 'cymbidium-green', 'liatris',
  'aspidistra-leaf', 'snapdragon-yellow', 'celosia-red', 'fennel-leaf', 'lily-grass', 'muscari-blue',
  'stephanotis-white', 'peperomia-argyreia', 'gerbera-black-eye-pink', 'echinops-blue',
  'celosia-plumosa-orange', 'zinnia-orange', 'calathea-lancifolia-leaf',
]);

export function auditDatabase(db, issue) {
  const ids = new Map(), names = new Map(), latins = new Map(), taxa = new Map();
  const claim = (map, key, value, code) => {
    if (map.has(key)) issue(code, value, key, map.get(key), 'unique');
    else map.set(key, value);
  };
  for (const [index, r] of db.entries()) {
    const id = r?.id ?? '#' + index;
    const fail = (code, path, expected) => issue(code, id, path, r?.[path], expected);
    if (!r || !validId(r.id) || r.version !== 2 || !text(r.source) || !text(r.riskNote) ||
        flags.some(k => typeof r[k] !== 'boolean') || r.petSafe !== (r.catSafe && r.dogSafe) ||
        (r.mechanical !== undefined && typeof r.mechanical !== 'boolean')) {
      fail('STRUCTURE', 'version', 'v2 / boolean safety tuple / source + riskNote');
    }
    if (!r) continue;
    const e = r.plantEvidence, p = r.processing;
    const aliases = [r.latin, ...array(r.latinAliases)];
    if ((r.latinAliases !== undefined && !Array.isArray(r.latinAliases)) ||
        aliases.some(name => !scientific(name)) || new Set(aliases.map(latinKey)).size !== aliases.length) {
      fail('LATIN', 'latin', 'registered scientific name');
    }
    if (r.variants !== undefined && (!Array.isArray(r.variants) || !fresh(r))) fail('VARIANT', 'variants', 'natural variants only');
    for (const v of [r, ...array(r.variants)]) {
      if (!validId(v?.id) || !array(v.names).length || !v.names.every(text) || !aliases.includes(v.latin) ||
          (v !== r && (Object.keys(v).some(k => !['id', 'names', 'latin'].includes(k)) ||
            PROCESS_HINT.test([v.id, v.latin, ...v.names].join(' '))))) {
        fail('IDENTITY', 'names', 'registered ID, names and latin');
        continue;
      }
      claim(ids, v.id, v.id, 'DUPLICATE_ID');
      for (const name of v.names) claim(names, normalizePetKey(name), v.id, 'ALIAS_COLLISION');
    }
    const kinds = array(p?.kinds);
    if (!text(p?.source) || typeof p?.verified !== 'boolean' || !kinds.length || new Set(kinds).size !== kinds.length ||
        kinds.some(k => !PROCESS_KINDS.includes(k)) || (kinds.includes('fresh') && kinds.length !== 1) ||
        (fresh(r) && PROCESS_HINT.test([id, ...array(r.names), ...aliases].join(' '))) ||
        (!fresh(r) && flags.some(k => r[k] !== false))) fail('PROCESSING', 'processing', 'explicit processing and no friendly label');
    if (!e || !scientific(e.taxonId) || !evidenceScopes.has(e.scope) ||
        ![e.cat, e.dog].every(k => ['nonToxic', 'toxic', 'unknown'].includes(k)) ||
        !Array.isArray(e.refs) || (e.scope !== 'unknown' && !e.refs.length) ||
        (['unknown', 'identity', 'otherSpecies', 'exposure'].includes(e.scope) && [e.cat, e.dog].some(k => k !== 'unknown')) ||
        e.refs.some(ref => !text(ref?.organization) || !text(ref?.latin) || !text(ref?.animals) ||
          ref.scope !== e.scope || (e.scope === 'legacy'
            ? !/^git:b4b2cd8:workbench\/shared\/pet-safety-db\.json#[a-z0-9-]+$/.test(ref.page)
            : !/^https:\/\/[^/]+\//.test(ref.page) || !/^\d{4}-\d{2}-\d{2}$/.test(ref.checkedAt)) ||
          (e.scope === 'species' && ref.latin !== e.taxonId) ||
          (['genus', 'bouquetGuide'].includes(e.scope) && ref.latin.split(' ')[0] !== e.taxonId.split(' ')[0])) ||
        (r.petSafe && (/spp?\.$/.test(r.latin) || !e.refs.some(ref => ref.animals === 'cat,dog')))) {
      fail('EVIDENCE', 'plantEvidence', 'scoped evidence, no unverified positive');
      continue;
    }
    if (!aliases.some(name => typeof name === 'string' && (name === e.taxonId ||
        name.startsWith(e.taxonId + " '") || name.replace(' × ', ' ') === e.taxonId))) {
      fail('TAXON_IDENTITY', 'latin', e.taxonId);
    }
    if (e.scope === 'legacy' && (r.catSafe || r.dogSafe) && !legacyFriendly.has(id) &&
        !(id === 'lily-reflexed-pink' && !r.catSafe && r.dogSafe)) {
      fail('UNREVIEWED_POSITIVE', 'plantEvidence', 'verified reference for new positive');
    }
    const expected = decision(r);
    const labels = expected.reasonCode === 'toxic' ? [PET_LABELS.toxic, PET_LABELS.danger, PET_LABELS.catDanger, PET_LABELS.dogDanger]
      : [PET_LABELS[expected.reasonCode ?? 'friendly']];
    if (Object.entries(expected).some(([k, v]) => r[k] !== v) || !labels.includes(r.petLabel) ||
        (expected.reasonCode !== 'toxic' && /对猫狗剧毒|对猫剧毒/.test(r.riskNote)) ||
        (!fresh(r) && /食用级|严禁/.test(r.riskNote) && expected.reasonCode === 'processing')) {
      fail('DECISION', 'petLabel', expected);
    }
    for (const name of aliases) {
      const key = latinKey(name);
      const existing = latins.get(key);
      if (existing && existing.plantEvidence.taxonId !== e.taxonId) fail('LATIN_CONFLICT', 'latin', existing.id);
      latins.set(key, r);
    }
    if (taxa.has(e.taxonId) && !isDeepStrictEqual(taxa.get(e.taxonId), e)) fail('TAXON_CONFLICT', 'plantEvidence', e.taxonId);
    taxa.set(e.taxonId, e);
  }
  const records = new Map(db.filter(Boolean).map(r => [r.id, r]));
  for (const r of records.values()) {
    let node = r;
    const seen = new Set([r.id]);
    while (node.inheritsFrom !== undefined) {
      const parent = records.get(node.inheritsFrom);
      if (!parent || seen.has(parent.id) || !isDeepStrictEqual(parent.plantEvidence, node.plantEvidence) ||
          fresh(node) || !fresh(parent) || node.petSafe !== false) {
        issue('INHERITANCE', r.id, 'inheritsFrom', node.inheritsFrom, 'same taxon / fresh evidence root / acyclic');
        break;
      }
      seen.add(parent.id);
      node = parent;
    }
  }
  for (const [id, { kind, parent }] of Object.entries(PROCESSED_VARIANTS)) {
    const r = records.get(id);
    if (r?.processing?.verified !== true || !isDeepStrictEqual(r.processing.kinds, [kind])) {
      issue('PROCESSING', id, 'processing.kinds', r?.processing?.kinds, [kind]);
    }
    if (r?.inheritsFrom !== parent) issue('INHERITANCE', id, 'inheritsFrom', r?.inheritsFrom, parent);
    if (r?.reasonCode !== 'processing' || flags.some(k => r[k] !== false)) issue('DYED', id, 'petSafe', r?.petSafe, false);
  }
  for (const [id, latin, safe] of [
    ['rose-avalanche', "Rosa 'Avalanche'", true], ['bells-of-ireland', 'Moluccella laevis', false],
    ['campanula-unspecified', 'Campanula spp.', false], ['tweedia', 'Oxypetalum coeruleum', false],
    ['lace-flower', 'Ammi majus', false], ['gypsophila', 'Gypsophila paniculata', false],
    ['oncidium-yellow', 'Oncidesa Gower Ramsey', false],
  ]) {
    const r = records.get(id);
    if (r?.latin !== latin || r.petSafe !== safe) issue('PINNED', id, 'latin', r?.latin, latin);
  }
  for (const [name, target] of [['风铃草', 'campanula-unspecified'], ['贝壳花', 'bells-of-ireland'],
    ['白星芹', 'astrantia-white'], ['牛角瓜', 'calotropis-white']]) {
    if (names.get(name) !== target) issue('PINNED_ALIAS', target, 'names', names.get(name), name);
  }
}

export function auditCatalog(rows, db, issue, prefix) {
  const seen = new Set();
  for (const s of rows) {
    const id = s?.id;
    const r = s && findPetRecord(id, s.name, s.latin, db);
    if (!id || !text(s.name) || !text(s.latin) || !r || seen.has(id) || processingConflict(s, r)) {
      issue('CATALOG_IDENTITY', id, prefix, s?.latin, 'unique registered variant');
    } else {
      for (const k of ['petSafe', 'petLabel']) if (s[k] !== r[k]) issue('CATALOG_DRIFT', id, prefix + '.' + k, s[k], r[k]);
    }
    seen.add(id);
  }
}

export function auditSnapshot({ jobs, species, batches = [], qaCache = null, jobsGeneration = null }, db, issue) {
  const masters = new Map(), seen = new Set(), repairs = [];
  const avalanche = { natural: 0, sprayed: 0, conflicts: 0 };
  let stemCount = 0;
  let embeddedDrift = 0;
  const masterDrift = [], computedDrift = [], labelDrift = new Set();
  let legacyQa = 0;
  const hasSplitCache = Boolean(qaCache && typeof qaCache === 'object');
  if (hasSplitCache && jobsGeneration && qaCache.generation !== jobsGeneration) {
    issue('QA_CACHE', 'qa-cache.json', 'generation', qaCache.generation, jobsGeneration);
  }
  // 旧版 QA 没有签批摘要，单列待重审，绝不作为新导出的批准依据。
  function checkRevision(target, value, qa) {
    if (!qa?.petRevision) legacyQa++;
    else if (!currentPetRevision(value, qa, db)) issue('REVISION', target, 'petRevision', qa.petRevision, petRevision(value, db));
  }
  function inspect(item, target, path, { optional = false, batch = false } = {}) {
    const id = item?.speciesId ?? item?.id;
    const r = item && findPetRecord(id, item.name, item.latin, db);
    if (!id || !text(item.name) || (!optional && !text(item.latin)) || !r || processingConflict(item, r)) {
      issue('IDENTITY', target, path, id, 'registered ID / name / latin / processing');
      return null;
    }
    const check = (field, want, required = false, code = 'SAFETY') => {
      if ((required || Object.hasOwn(item, field)) && item[field] !== want) issue(code, target, path + '.' + field, item[field], want, id);
    };
    check('petSafe', r.petSafe, !optional);
    check('catSafe', r.catSafe);
    check('dogSafe', r.dogSafe);
    check('petLabel', r.petLabel, !optional, 'LABEL');
    check('petRiskNote', r.riskNote, false, 'NOTE');
    check('petSafetySource', r.source, false, 'SOURCE');
    check('petSafetyRecordId', r.id);
    if (batch && item.petSafety !== undefined) {
      for (const [k, want] of Object.entries({ recordId: r.id, source: r.source, riskNote: r.riskNote, petLabel: r.petLabel,
        catSafe: r.catSafe, dogSafe: r.dogSafe, petSafe: r.petSafe })) {
        if (item.petSafety?.[k] !== want) issue('BATCH', target, path + '.petSafety.' + k, item.petSafety?.[k], want, id);
      }
    }
    return r;
  }
  for (const [i, s] of species.entries()) {
    if (masters.has(s?.id)) issue('DUPLICATE_ID', s?.id, 'species', i, 'unique');
    const r = inspect(s, s?.id, 'species[' + i + ']');
    if (r && s.petSafe !== r.petSafe) masterDrift.push(s.id);
    if (s?.qaReport) checkRevision(s.id, s, s.qaReport);
    if (r && s.qaReport?.computedPetSafe !== undefined && s.qaReport.computedPetSafe !== r.petSafe) {
      issue('SPECIES_QA', s.id, 'qaReport.computedPetSafe', s.qaReport.computedPetSafe, r.petSafe);
    }
    masters.set(s?.id, s);
  }
  for (const { file, rows } of batches) {
    const ids = new Set();
    for (const [i, s] of rows.entries()) {
      if (ids.has(s?.id)) issue('DUPLICATE_ID', s?.id, file, i, 'unique');
      ids.add(s?.id);
      inspect(s, s?.id, file + '[' + i + ']', { batch: true });
    }
  }
  for (const j of jobs) {
    const draft = j?.sourceMeta?.draftId || j?.id;
    if (!j?.id || seen.has(j.id) || !j.bouquet || !Array.isArray(j.ingredients) || !Array.isArray(j.bouquet.stems)) {
      issue('JOB', draft, 'id / bouquet / ingredients / stems', j?.id, 'complete and unique');
      continue;
    }
    seen.add(j.id);
    const b = j.bouquet, material = resolveMaterialType(j);
    const ingredients = j.ingredients.filter(row => row?.role !== 'wrapping');
    const ids = deriveSpeciesIds(ingredients);
    const embedded = array(j.newSpecies);
    const result = computePetSafety(ingredients, db, embedded, material);
    if (materialConflict(j) || (material === 'artificial' ? hasPlantReferences(j) : !ids.length)) {
      issue('MATERIAL', draft, 'materialType', material, 'consistent material + recipe');
    }
    if (!isDeepStrictEqual(ids, b.speciesIds) || ingredients.length !== b.stems.length || ingredients.length !== j.ingredients.length) {
      issue('RECIPE', draft, 'bouquet.speciesIds', b.speciesIds, ids);
    }
    if (result.conflicts.length || result.unknownSpecies.length) issue('RESOLUTION', draft, 'ingredients',
      [...result.conflicts, ...result.unknownSpecies].map(row => row.speciesId), 'registered identity');
    if (typeof b.petSafe !== 'boolean' || b.petSafe && !result.computedPetSafe) issue('BOUQUET', draft, 'bouquet.petSafe', b.petSafe, false);
    let qa = j.qa ?? null;
    if (!qa && hasSplitCache && qaCache.entries && Object.hasOwn(qaCache.entries, j.id)) {
      const entry = qaCache.entries[j.id];
      if (entry && typeof entry === 'object' && entry.qa && typeof entry.qa === 'object') {
        if (entry.jobUpdatedAt !== undefined && entry.jobUpdatedAt !== (j.updatedAt || '')) {
          issue('QA_CACHE', draft, 'qa-cache.jobUpdatedAt', entry.jobUpdatedAt, j.updatedAt || '');
        }
        qa = entry.qa;
      }
    }
    checkRevision(draft, j, qa);
    if (j.suggestedPetSafe !== result.computedPetSafe) computedDrift.push(draft);
    const gate = array(qa?.checks).find(c => c?.id === 'pet-safety.aspca');
    for (const [key, v] of [['suggestedPetSafe', j.suggestedPetSafe], ['qa.computedPetSafe', qa?.computedPetSafe],
      ['qa.pet-safety.computedPetSafe', gate?.computedPetSafe]]) {
      if (v !== result.computedPetSafe) issue('COMPUTED', draft, key, v, result.computedPetSafe);
    }
    if (array(gate?.records).length !== result.records.length) issue('QA_COUNT', draft, 'qa.records', gate?.records?.length, result.records.length);
    for (const [i, row] of array(gate?.records).entries()) {
      const current = result.records[i];
      if (!current) continue;
      for (const field of ['speciesId', ...flags, 'petLabel', 'riskNote']) {
        if (row?.[field] !== current[field]) issue(field === 'petLabel' ? 'LABEL' : field === 'riskNote' ? 'NOTE' : 'QA',
          draft, 'qa.records[' + i + '].' + field, row?.[field], current[field], current.speciesId);
      }
    }
    for (const [i, sp] of embedded.entries()) {
      const r = inspect(sp, draft, 'newSpecies[' + i + ']');
      if (r && sp.petSafe !== r.petSafe) embeddedDrift++;
      if (!ids.includes(sp?.id)) issue('UNUSED', draft, 'newSpecies', sp?.id, 'recipe member');
    }
    for (const [i, item] of ingredients.entries()) {
      inspect(item, draft, 'ingredients[' + i + ']', { optional: true });
      if (!masters.has(item?.speciesId) && !embedded.some(s => s?.id === item?.speciesId)) {
        issue('MISSING_MASTER', draft, 'ingredients[' + i + ']', item?.speciesId, 'catalog or newSpecies');
      }
    }
    const pending = ingredients.slice(), fixes = [];
    let natural = false, sprayed = false, conflict = false;
    for (const [i, stem] of b.stems.entries()) {
      stemCount++;
      const id = stem?.speciesId, path = 'bouquet.stems[' + i + ']';
      const r = inspect(stem, draft, path);
      if (r && stem?.petLabel !== r.petLabel) labelDrift.add(draft);
      const pos = pending.findIndex(item => item?.speciesId === id && item?.role === stem?.role && item?.name === stem?.name);
      if (pos < 0) issue('STEM_IDENTITY', draft, path, id, 'one matching ingredient');
      else pending.splice(pos, 1);
      if (id === 'rose-avalanche' || id === 'rose-ice-blue') {
        natural ||= id === 'rose-avalanche';
        sprayed ||= id === 'rose-ice-blue';
        conflict ||= r?.id !== id || r?.petSafe !== (id === 'rose-avalanche') || pos < 0;
      }
      if (r && (stem.petSafe !== r.petSafe || (stem.petLabel === PET_LABELS.friendly) !== r.petSafe)) {
        fixes.push({ index: i, speciesId: id, recordId: r.id, before: [stem.petSafe, stem.petLabel], after: [r.petSafe, r.petLabel] });
      }
    }
    avalanche.natural += Number(natural);
    avalanche.sprayed += Number(sprayed);
    avalanche.conflicts += Number(conflict || ((natural || sprayed) && result.conflicts.length > 0));
    if (fixes.length) repairs.push({ draft, jobId: j.id, status: j.status, computedPetSafe: result.computedPetSafe, fixes });
  }
  repairs.sort((a, b) => a.draft.localeCompare(b.draft, 'en'));
  return { species: masters.size, jobs: jobs.length, stems: stemCount, batches: batches.length, avalanche, legacyQa,
    masterDrift: masterDrift.sort(), embeddedDrift, computedDrift: computedDrift.sort(), jobsWithLabelDrift: labelDrift.size,
    affected: repairs.length, staleStems: repairs.reduce((n, r) => n + r.fixes.length, 0), repairs };
}

export function auditExports(files, db, issue) {
  for (const { file, data } of files) {
    if (file.endsWith('bouquet.json')) {
      const stems = array(data.stems);
      auditCatalog(stems.map(s => ({ ...s, id: s.speciesId })), db, issue, file);
      const ids = deriveSpeciesIds(stems);
      const result = computePetSafety(stems, db, [], resolveMaterialType(data));
      if (!isDeepStrictEqual(ids, data.speciesIds) || typeof data.petSafe !== 'boolean' || data.petSafe && !result.computedPetSafe) {
        issue('EXPORT', data.id, file, data.petSafe, result.computedPetSafe);
      }
    } else if (file.endsWith('qa-report.json')) {
      const gate = data.checks?.find(c => c.id === 'pet-safety.aspca');
      if (!gate || gate.level !== 'pass' || data.summary?.canApprove !== true) issue('EXPORT_QA', file, 'qa', gate?.level, 'pass');
      for (const item of array(gate?.records).concat(gate?.record || [])) {
        const r = findPetRecord(item.speciesId || item.id, item.name, item.latin, db);
        if (!r || item.petSafe !== r.petSafe || item.petLabel !== r.petLabel) issue('EXPORT_QA', file, 'record', item.speciesId || item.id, r?.petLabel);
      }
    } else auditCatalog(Array.isArray(data) ? data : [data], db, issue, file);
  }
}
