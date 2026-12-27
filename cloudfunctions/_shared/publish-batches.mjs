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
  const first = await pageRows(repo, p, i);
  const shards = evidenceShards(first, i);
  const rows = first.slice(offset % PAGE, offset % PAGE + limit);
  if (rows.length < limit && i + 1 < p.pages.length) {
    const next = await pageRows(repo, p, i+1);
    rows.push(...next.slice(0, limit - rows.length));
    shards.push(...evidenceShards(next, i+1));
  }
  const objects = rows.map(r => r[0]);
  const length = batchLength(objects, 0, limit);
  return { slice: objects.slice(0, length), shards, members: rows.slice(0, length).flatMap(r => r[1]) };
}

// 清单页与旧证据的压缩格式保持不变。
export function encodeEvidence(entries) {
  return deflateRawSync(Buffer.from(JSON.stringify(entries)), { level: 1 }).toString('base64');
}
export function decodeEvidence(data) {
  return JSON.parse(inflateRawSync(Buffer.from(data, 'base64'), { maxOutputLength: 192 * 1024 * 1024 }).toString());
}
// 传输计划分段与冻结目录页都可能超过文档预算。先写续片，最后发布首片。
export function createPageStore(get, set) {
  const chunk = 192 * 1024;
  const key = (hash, n) => n ? digest(['inventory', hash, n]) : hash;
  return {
    async putPage(hash, rows) {
      const data = encodeEvidence(rows);
      const parts = Math.ceil(data.length / chunk);
      if (parts > 32) throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED);
      for (let n = parts - 1; n >= 0; n--) {
        await set(key(hash, n), { parts, data: data.slice(n * chunk, (n + 1) * chunk) });
      }
    },
    async getPage(hash) {
      const first = await get(hash);
      if (!first || !Object.hasOwn(first, 'data')) return first; // 旧关系库直接保存原始结构
      const parts = first.parts ?? 1;
      if (!Number.isInteger(parts) || parts < 1 || parts > 32) conflict();
      let data = first.data;
      for (let n = 1; n < parts; n++) {
        const part = await get(key(hash, n));
        if (part?.parts !== parts || typeof part.data !== 'string') conflict();
        data += part.data;
      }
      return decodeEvidence(data);
    },
  };
}

// 布局只依赖冻结清单，重放、乱序、跨页或更改批宽都可精确定位。
// 每片最多 30 个位置、112 KiB Base64。超大单份独占连续片，绝不进合并事务。
const SHARD_OBJECTS = 30;
const SHARD_BYTES = 112 * 1024;
function evidenceShards(rows, page) {
  const shards = [];
  let group;
  for (const [j, [obj]] of rows.entries()) {
    const pos = page * PAGE + j;
    if (pos % SHARD_OBJECTS === 0) group = null;
    if (!obj.key.endsWith('.json')) continue;
    const size = 4 * Math.ceil(obj.bytes / 3);
    if (size > SHARD_BYTES) {
      group = null;
      for (let start = 0; start < size; start += SHARD_BYTES) {
        shards.push({ positions: [pos], start });
      }
      continue;
    }
    if (!group || group.size + size > SHARD_BYTES) {
      group = { positions: [], start: 0, size: 0 };
      shards.push(group);
    }
    group.positions.push(pos);
    group.size += size;
  }
  return shards;
}

const shardKey = (rel, shard) => sha256Hex(canonicalJson([
  'proof', rel.planDigest, rel.promotion.epoch, shard.positions[0], shard.start,
]));

export async function storeEvidence(repo, rel, shards, entries) {
  if (!entries.length) return;
  const raw = new Map(entries);
  const writes = shards.filter(s => s.positions.some(pos => raw.has(pos)));
  await mapWithConcurrency(writes, 4, shard => {
    const data = {};
    for (const pos of shard.positions) {
      if (raw.has(pos)) data[pos] = raw.get(pos).slice(shard.start, shard.start + SHARD_BYTES);
    }
    return repo.putEvidence(shardKey(rel, shard), data, Object.keys(data).length !== shard.positions.length);
  });
}

async function pageEvidence(repo, rel, rows, page) {
  const shards = evidenceShards(rows, page);
  if (!shards.length) return {};
  const legacy = await repo.readLegacyEvidence(rel.planDigest, page);
  const parts = await mapWithConcurrency(shards, 4, shard => repo.readEvidence(shardKey(rel, shard)));
  const fresh = {};
  for (const [i, shard] of shards.entries()) {
    for (const pos of shard.positions) {
      const value = parts[i]?.[pos];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !value.length || value.length > SHARD_BYTES ||
          (fresh[pos]?.length ?? 0) !== shard.start) conflict();
      fresh[pos] = (fresh[pos] ?? '') + value;
    }
  }
  return { ...legacy, ...fresh };
}

export async function cleanupEvidence(repo, rel, shards, offset, end) {
  const completed = shards.filter(({ positions }) => positions.at(-1) >= offset && positions.at(-1) < end);
  await mapWithConcurrency(completed, 4, shard => repo.removeEvidence(shardKey(rel, shard)));
  for (let i = Math.floor(offset / PAGE); i * PAGE < end; i++) {
    if (Math.min((i + 1) * PAGE, rel.promotion.bits.length) <= end) {
      await repo.removeLegacyEvidence(rel.planDigest, i);
    }
  }
}

export async function closureFromProgress(repo, rel, p) {
  if (p.bits.includes('0')) conflict();
  const docs = new Map();
  const pages = await mapWithConcurrency(p.pages, 6, async (_, i) => {
    const rows = await pageRows(repo, p, i);
    const evidence = await pageEvidence(repo, rel, rows, i);
    return rows.map(([o], j) => {
      if (o.key.endsWith('.json')) {
        const pos = i * PAGE + j;
        const raw = evidence?.[pos];
        if (typeof raw !== 'string' || raw.length !== 4 * Math.ceil(o.bytes / 3)) conflict();
        const bytes = Buffer.from(raw, 'base64');
        if (bytes.toString('base64') !== raw) conflict();
        docs.set(o.key, inspectObject(o, { bytes, contentType: o.contentType }));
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
