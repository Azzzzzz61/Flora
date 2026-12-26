import { createHash } from 'node:crypto';
import { PET_SAFETY_DB } from './pet-safety.mjs';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const dbRevision = digest(PET_SAFETY_DB);
export const PET_DB_DIGEST = dbRevision;
export const petDbDigest = (db = PET_SAFETY_DB) => (db === PET_SAFETY_DB ? dbRevision : digest(db));
const fields = row => [
  row?.id, row?.speciesId, row?.role, row?.name, row?.latin, row?.materialType,
  row?.processing, row?.petSafe, row?.petLabel, row?.catSafe, row?.dogSafe,
];
const list = rows => Array.isArray(rows) ? rows.map(fields) : null;

// 只绑定养宠审批的输入。媒体、历史和审批时间不参与，避免把写回的 QA 自身纳入摘要。
export function petRevision(value, db = PET_SAFETY_DB) {
  const input = value.bouquet ? [
    value.id, value.materialType, value.sourceMeta?.materialType, value.provenance?.sourceMeta?.materialType,
    fields(value.bouquet), value.bouquet.speciesIds, list(value.ingredients), list(value.newSpecies), list(value.bouquet.stems),
  ] : fields(value);
  return { version: 2, db: db === PET_SAFETY_DB ? dbRevision : digest(db), input: digest(input) };
}

export function currentPetRevision(value, report, db = PET_SAFETY_DB) {
  const expected = petRevision(value, db);
  return Object.entries(expected).every(([key, v]) => report?.petRevision?.[key] === v);
}
