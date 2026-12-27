import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { ERROR_CODES, FloraError } from './errors.mjs';
import { canonicalJson, sha256Hex } from './validation-core.mjs';
import { mapWithConcurrency } from './concurrency.mjs';
import { inspectObject, objectDigest, verifyClosure } from './release-integrity.mjs';

export const BATCH_LIMIT = 30;
export const BYTE_LIMIT = 5_000_000; // V2 单对象硬上限。新对象含一次暂存读、一次写、一次目标回读。
export const PLAN_PART_SIZE = 2000;
const PAGE = 1024;
const digest = value => sha256Hex(canonicalJson(value));
const conflict = () => { throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布计划或验真进度不一致'); };

export function batchLength(objects, offset, limit = BATCH_LIMIT) {
  let bytes = 0;
  let n = 0;
  while (n < limit && n < BATCH_LIMIT && offset + n < objects.length) {
    bytes += objects[offset + n].bytes;
    if (bytes > BYTE_LIMIT) break;
    n++;
  }
  if (!n) throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象超出分片预算或位置越界');
  return n;
}

// 文档库仅在 release 上保留页摘要、位图和游标。页内成员跟随其详情对象分片写入并回查。
export async function prepareInventory(repo, objects, members) {
  const byKey = new Map();
  for (const [kind, rows] of Object.entries(members)) {
    for (const row of rows) {
      const list = byKey.get(row.detailKey) || [];
      if (list.length >= 2 || list.some(m => m.kind === kind)) conflict();
      list.push({ kind, row });
      byKey.set(row.detailKey, list);
    }
  }
  const sorted = [...objects].sort((a,b) => a.key < b.key ? -1 : 1);
  const pages = [];
  for (let i = 0; i < sorted.length; i += PAGE) {
    const rows = sorted.slice(i, i + PAGE).map(o => [o, byKey.get(o.key) || []]);
    pages.push({ hash: digest(rows), rows });
  }
  await mapWithConcurrency(pages, 6, p => repo.putPage(p.hash, p.rows));
  return pages.map(p => ({ hash: p.hash }));
}

function stamp(rel, p) {
  return digest([2, rel.planDigest, rel.objectDigest, p.epoch, p.pages.map(page => page.hash), p.bits, p.cleanupOffset]);
}

export function progressOf(rel, epoch) {
  const p = rel?.promotion;
  if (!rel.planDigest || p?.format !== 2 || p.epoch !== epoch || typeof p.bits !== 'string' ||
      !/^[01]+$/.test(p.bits) || p.pages?.length !== Math.ceil(p.bits.length / PAGE) ||
      p.digest !== stamp(rel, p)) conflict();
  return p;
}

export function initialProgress(rel, epoch, pages, total) {
  // 旧版位图没有持久化 JSON 证据，升级或代际改变时必须从零验真。
  if (rel.promotion?.format === 2 && rel.promotion.epoch === epoch) {
    const p = progressOf(rel, epoch);
    if (p.bits.length !== total || pages.some((page,i) => page.hash !== p.pages[i].hash)) conflict();
    return p;
  }
  const p = { format: 2, epoch, pages, bits: '0'.repeat(total), cleanupOffset: 0 };
  return { ...p, digest: stamp(rel, p) };
}

export function markBatch(rel, epoch, offset, length, verified) {
  const p = progressOf(rel, epoch);
  if (offset + length > p.bits.length) conflict();
  p.bits = p.bits.slice(0, offset) + (verified ? '1' : '0').repeat(length) + p.bits.slice(offset + length);
  return { ...p, digest: stamp(rel, p) };
}

export function advanceCleanup(rel, offset, end) {
  const p = progressOf(rel, rel.promotion.epoch);
  if (rel.state !== 'committed' || p.bits.includes('0') || offset > p.cleanupOffset || end > p.bits.length) conflict();
  p.cleanupOffset = Math.max(p.cleanupOffset, end);
  return { ...p, digest: stamp(rel, p) };
}

async function pageRows(repo, p, i) {
  const page = p.pages[i];
  const rows = await repo.getPage(page.hash);
  if (!rows || digest(rows) !== page.hash || rows.length !== Math.min(PAGE, p.bits.length - i * PAGE)) conflict();
  return rows;
}

export async function readBatch(repo, p, offset, limit) {
  if (offset >= p.bits.length) throw new FloraError(ERROR_CODES.BAD_REQUEST, '分片位置越界');
  const i = Math.floor(offset / PAGE);
  const rows = (await pageRows(repo, p, i)).slice(offset % PAGE, offset % PAGE + limit);
  if (rows.length < limit && i + 1 < p.pages.length) {
    rows.push(...(await pageRows(repo, p, i+1)).slice(0, limit - rows.length));
  }
  const objects = rows.map(r => r[0]);
  const length = batchLength(objects, 0, limit);
  return { slice: objects.slice(0, length), members: rows.slice(0, length).flatMap(r => r[1]) };
}

// 只留已经过鉴权回读的 JSON 原字节，按页压缩。封存时逐份重算摘要，绝不信任解析后的客户端对象。
export function encodeEvidence(entries) {
  return deflateRawSync(Buffer.from(JSON.stringify(entries)), { level: 1 }).toString('base64');
}
export function decodeEvidence(data) {
  return JSON.parse(inflateRawSync(Buffer.from(data, 'base64'), { maxOutputLength: 192 * 1024 * 1024 }).toString());
}
export async function storeEvidence(repo, rel, entries) {
  const groups = new Map();
  for (const [i, raw] of entries) {
    const page = Math.floor(i / PAGE);
    if (!groups.has(page)) groups.set(page, {});
    groups.get(page)[i] = raw;
  }
  for (const [page, data] of groups) await repo.mergeEvidence(rel.planDigest, page, data);
}

export async function closureFromProgress(repo, rel, p) {
  if (p.bits.includes('0')) conflict();
  const docs = new Map();
  const pages = await mapWithConcurrency(p.pages, 6, async (_, i) => {
    const rows = await pageRows(repo, p, i);
    const evidence = rows.some(([o]) => o.key.endsWith('.json'))
      ? await repo.readEvidence(rel.planDigest, i) : null;
    return rows.map(([o], j) => {
      if (o.key.endsWith('.json')) {
        const pos = i * PAGE + j;
        const raw = evidence?.[pos];
        if (!raw) conflict();
        docs.set(o.key, inspectObject(o, { bytes: Buffer.from(raw, 'base64'), contentType: o.contentType }));
      }
      return o;
    });
  });
  const objects = pages.flat();
  if (objectDigest(objects) !== rel.objectDigest) conflict();
  const { version, manifestKey, firstKey, petDigest, approvalDigest, speciesN, bouquetN, minSchema, objectDigest: inventory, memberDigest } = rel;
  if (digest({ version, manifestKey, firstKey, petDigest, approvalDigest, speciesN, bouquetN, minSchema,
    objectDigest: inventory, memberDigest }) !== rel.planDigest) conflict();
  return verifyClosure(rel, objects, docs);
}
