import { canonicalJson, sha256Hex, OBJECT_KEY_REGEX } from './validation-core.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';

function ensure(valid) {
  if (!valid) throw new FloraError(ERROR_CODES.BAD_REQUEST, '发布内容或引用与清单不一致');
}
const digest = value => sha256Hex(canonicalJson(value));
const sorted = (items, key) => [...items].sort((a,b) => a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
const mime = { jpg: 'image/jpeg', webp: 'image/webp', json: 'application/json' };

export function objectDigest(objects) {
  const keys = new Set();
  for (const o of objects) {
    ensure(typeof o.key === 'string' && OBJECT_KEY_REGEX.test(o.key) && o.key.slice(8,72) === o.sha256 &&
      mime[o.key.split('.')[1]] === o.contentType && o.bytes > 0 && !keys.has(o.key));
    keys.add(o.key);
  }
  return digest(sorted(objects, 'key'));
}

export function memberDigest({ bouquets, species }) {
  const result = {};
  for (const [kind, rows] of Object.entries({ bouquets, species })) {
    ensure(new Set(rows.map(x => x.id)).size === rows.length);
    result[kind] = sorted(rows, 'id');
  }
  return digest(result);
}

export function freezePlan(meta, objects, members) {
  const keys = new Set(objects.map(o => o.key));
  ensure(meta.manifestKey === 'objects/' + meta.version + '.json');
  for (const key of [meta.manifestKey, meta.firstKey, ...members.bouquets.concat(members.species).map(x => x.detailKey)]) {
    ensure(keys.has(key) && key.endsWith('.json'));
  }
  const frozen = { ...meta, objectDigest: objectDigest(objects), memberDigest: memberDigest(members) };
  return { ...frozen, planDigest: digest(frozen) };
}

export function checkPlan(row, planDigest) {
  if (!planDigest || row?.planDigest !== planDigest || row.state === 'revoked') {
    throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布计划已冻结或不可用');
  }
}

// Keep one compact, sorted inventory in the administrator-only release. A bit
// refers to a position in that exact inventory, never to a client-supplied key.
export function promotionRecord(rel, objects, epoch, offset = 0, length = 0) {
  const sortedObjects = sorted(objects, 'key');
  ensure(objects.length && objectDigest(sortedObjects) === rel.objectDigest);
  const inventory = sortedObjects.map(o => [o.key.slice(8), o.bytes]);
  let bits = '0'.repeat(objects.length);
  const summary = mask => digest([rel.planDigest, rel.objectDigest, epoch, mask]);
  const prior = rel.promotion;
  if (prior?.epoch === epoch) {
    ensure(typeof prior.bits === 'string' && prior.bits.length === objects.length &&
      /^[01]+$/.test(prior.bits) && prior.digest === summary(prior.bits) &&
      canonicalJson(prior.inventory) === canonicalJson(inventory));
    bits = prior.bits;
  }
  ensure(offset + length <= bits.length);
  bits = bits.slice(0, offset) + '1'.repeat(length) + bits.slice(offset + length);
  return { epoch, inventory, bits, digest: summary(bits) };
}

export function promotionObjects(rel, epoch) {
  ensure(rel.promotion?.epoch === epoch && Array.isArray(rel.promotion.inventory));
  const objects = rel.promotion.inventory.map(([suffix, bytes]) => ({
    key: 'objects/' + suffix, bytes, sha256: suffix.slice(0, 64), contentType: mime[suffix.split('.')[1]],
  }));
  promotionRecord(rel, objects, epoch);
  return objects;
}

export function inspectObject(obj, entry) {
  const data = entry?.data ?? entry?.bytes;
  ensure(Buffer.isBuffer(data) && data.length === obj.bytes && entry.contentType === obj.contentType &&
    sha256Hex(data) === obj.sha256);
  if (obj.key.endsWith('.jpg')) ensure(data[0] === 255 && data[1] === 216 && data[2] === 255);
  if (obj.key.endsWith('.webp')) ensure(data.toString('latin1',0,4) === 'RIFF' && data.toString('latin1',8,12) === 'WEBP');
  if (obj.key.endsWith('.json')) {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)); }
    catch { ensure(false); }
  }
  return null;
}

export function verifyClosure(rel, objects, docs) {
  const keys = new Map(objects.map(o => [o.key, o]));
  const root = docs.get(rel.manifestKey);
  ensure(rel.manifestKey === 'objects/' + rel.version + '.json' && root?.schemaVersion === rel.minSchema &&
    root.firstKey === rel.firstKey && root.petDigest === rel.petDigest && root.indexes &&
    (!Object.hasOwn(root, 'version') || root.version === rel.version));
  const seen = new Set();
  function visit(value, depth = 0) {
    ensure(depth <= 32);
    if (typeof value === 'string' && value.startsWith('objects/')) {
      ensure(keys.has(value));
      if (!seen.has(value)) {
        seen.add(value);
        if (value.endsWith('.json')) visit(docs.get(value), depth + 1);
      }
    } else if (value && typeof value === 'object') {
      for (const [field, item] of Object.entries(value)) {
        if (['imageKey','coverImageKey','thumbImageKey','detailKey','firstKey'].includes(field)) {
          const ext = field === 'thumbImageKey' ? '.webp' : field.endsWith('ImageKey') || field === 'imageKey' ? '.jpg' : '.json';
          ensure(keys.has(item) && item.endsWith(ext));
        }
        visit(item, depth + 1);
      }
    }
  }
  visit(rel.manifestKey);
  ensure(seen.size === keys.size);
  const members = {};
  for (const name of ['bouquets','species','similar','speciesBouquet','sceneConfig']) {
    const o = keys.get(root.indexes[name+'Key']);
    ensure(o?.contentType === 'application/json');
    if (name+'Sha256' in root.indexes) ensure(root.indexes[name+'Sha256'] === o.sha256);
    if (name+'Bytes' in root.indexes) ensure(root.indexes[name+'Bytes'] === o.bytes);
  }
  if (root.firstSha256 !== undefined) ensure(root.firstSha256 === keys.get(rel.firstKey).sha256);
  for (const kind of ['bouquets','species']) {
    const rows = docs.get(root.indexes[kind+'Key'])?.items;
    ensure(Array.isArray(rows) && rows.length === (kind === 'bouquets' ? rel.bouquetN : rel.speciesN));
    if (root.counts) ensure(rows.length === root.counts[kind]);
    members[kind] = rows.map(({ id, detailKey, petSafe, materialType }) => {
      const detail = docs.get(detailKey);
      ensure(detail?.id === id && detail.petSafe === petSafe);
      if (kind === 'bouquets') ensure(detail.materialType === materialType);
      return { id, detailKey, petSafe, ...(kind === 'bouquets' ? { materialType } : {}) };
    });
  }
  ensure(memberDigest(members) === rel.memberDigest);
  const bouquets = new Map(members.bouquets.map(b => [b.id, b]));
  const species = new Set(members.species.map(s => s.id));
  for (const b of members.bouquets) {
    const detail = docs.get(b.detailKey);
    for (const id of [...(detail.speciesIds || []), ...(detail.mainSpeciesIds || [])]) ensure(species.has(id));
    for (const stem of detail.stems || []) if (stem.speciesId) ensure(species.has(stem.speciesId));
  }
  for (const s of members.species) {
    for (const id of docs.get(s.detailKey).relatedBouquetIds || []) ensure(bouquets.has(id));
  }
  const related = docs.get(root.indexes.speciesBouquetKey);
  const similar = docs.get(root.indexes.similarKey);
  ensure(related?.speciesToBouquetIds && related.counts && similar);
  for (const [id, ids] of Object.entries(related.speciesToBouquetIds)) {
    ensure(species.has(id) && Array.isArray(ids) && new Set(ids).size === ids.length &&
      ids.length === related.counts[id] && ids.every(b => bouquets.has(b)));
  }
  for (const [id, ids] of Object.entries(similar)) {
    ensure(bouquets.has(id) && Array.isArray(ids) && new Set(ids).size === ids.length &&
      ids.every(b => b !== id && bouquets.has(b)));
  }
  const listed = new Set();
  const pages = root.shelfPages ?? [{ key: rel.firstKey }];
  ensure(pages[0]?.key === rel.firstKey);
  for (const p of pages) {
    const meta = keys.get(p.key);
    const page = docs.get(p.key);
    ensure(meta && Array.isArray(page?.items) && page.total === bouquets.size);
    if (root.shelfPages) ensure(meta.sha256 === p.sha256 && meta.bytes === p.bytes &&
      page.offset === p.offset && p.offset === listed.size);
    for (const item of page.items) {
      const member = bouquets.get(item.id);
      ensure(member && !listed.has(item.id) && member.detailKey === item.detailKey &&
        member.petSafe === item.petSafe && member.materialType === item.materialType);
      listed.add(item.id);
    }
  }
  if (root.shelfPages) ensure(listed.size === bouquets.size);
  return members;
}
