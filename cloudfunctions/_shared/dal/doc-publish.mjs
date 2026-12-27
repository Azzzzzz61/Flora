import { createPageStore, decodeEvidence } from '../publish-batches.mjs';
import { checkPlan, memberDigest } from '../release-integrity.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import { deterministicDocKey } from '../validation-core.mjs';
import { normalizeIsoNow } from './time.mjs';
import { mapWithConcurrency } from '../concurrency.mjs';
import { getDocOrNull } from './doc-get.mjs';
import { createDocReader } from './doc-read.mjs';
const COLLECTIONS = Object.freeze({
  catalogHead: 'catalog_head',
  releases: 'releases',
  bouquets: 'bouquets',
  species: 'species',
});
const STAGE_WRITE_CONCURRENCY = 8;

// 与 64 位十六进制版本键分开命名，沿用仅管理员可写的 releases 集合。
const partKey = (kind, ...parts) => kind + deterministicDocKey(...parts).slice(0, 63);
// 旧 j 页只在封存与清理时按原键读取。删除续片成功后才删首片，便于中断重试。
async function legacyProof(col, plan, page, remove = false) {
  const key = n => partKey('j', plan, page, n);
  const first = await getDocOrNull(col, key(0));
  if (!first) return {};
  if (!Number.isInteger(first.parts) || first.parts < 1 || first.parts > 128) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
  const rest = await mapWithConcurrency(Array.from({ length: first.parts - 1 }, (_, i) => i + 1), 4, async n => {
    if (remove) return col.doc(key(n)).remove();
    const part = await getDocOrNull(col, key(n));
    if (part?.parts !== first.parts || typeof part.data !== 'string') throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
    return part.data;
  });
  if (remove) return col.doc(key(0)).remove();
  try { return decodeEvidence(first.data + rest.join('')); }
  catch { throw new FloraError(ERROR_CODES.VERSION_CONFLICT); }
}

export function createDocumentCatalogRepo({ dbClient, docKind = 'classic', clock = () => Date.now() }) {
  if (!dbClient || typeof dbClient.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:document_tx');
  }

  async function activateTx(tx, expectedEpoch, version, approvalDigest, sealed) {
    const headCol = tx.collection(COLLECTIONS.catalogHead);
    const relCol = tx.collection(COLLECTIONS.releases);
    const headDoc = (await getDocOrNull(headCol, 'live')) || {
      _id: 'live',
      slot: 'live',
      epoch: 0,
      version: null,
      previous: null,
      updatedAt: normalizeIsoNow(clock),
    };
    if (headDoc.epoch !== expectedEpoch) {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，请重新检查状态', 'epoch_conflict');
    }
    const rel = sealed ?? await getDocOrNull(relCol, version);
    if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '目标发布版本不存在', 'release_not_found');
    if (rel.state === 'revoked') {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本已被撤销', 'release_revoked');
    }
    if (approvalDigest && rel.approvalDigest !== approvalDigest) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '签核摘要不匹配', 'approval_digest_mismatch');
    }
    if (headDoc.version === version && rel.state === 'committed') {
      return { noOp: true, epoch: headDoc.epoch, version: headDoc.version, previous: headDoc.previous };
    }
    if (rel.state !== 'ready' && rel.state !== 'committed') {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本尚未完成封存', 'release_not_ready');
    }
    const now = normalizeIsoNow(clock);
    await relCol.doc(version).set({ ...rel, state: 'committed', updatedAt: now });
    const nextHead = {
      _id: 'live',
      slot: 'live',
      epoch: headDoc.epoch + 1,
      version,
      previous: headDoc.version,
      updatedAt: now,
    };
    await headCol.doc('live').set(nextHead);
    return { noOp: false, epoch: nextHead.epoch, version: nextHead.version, previous: nextHead.previous };
  }

  return {
    driver: 'document',
    docKind,
    ...createDocReader({ dbClient, docKind, clock }),
    async release(version) {
      return getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
    },
    ...createPageStore(
      hash => getDocOrNull(dbClient.collection(COLLECTIONS.releases), partKey('p', hash)),
      (hash, doc) => dbClient.collection(COLLECTIONS.releases).doc(partKey('p', hash)).set(doc),
    ),
    async readLegacyEvidence(plan, page) {
      return legacyProof(dbClient.collection(COLLECTIONS.releases), plan, page);
    },
    async removeLegacyEvidence(plan, page) {
      return legacyProof(dbClient.collection(COLLECTIONS.releases), plan, page, true);
    },
    async readEvidence(key) {
      return (await getDocOrNull(dbClient.collection(COLLECTIONS.releases), partKey('s', key)))?.entries;
    },
    async removeEvidence(key) {
      await dbClient.collection(COLLECTIONS.releases).doc(partKey('s', key)).remove();
    },
    async putEvidence(key, entries, partial) {
      const id = partKey('s', key);
      const write = (col, data) => {
        if (Buffer.byteLength(JSON.stringify(data)) > 120 * 1024) throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED);
        return col.doc(id).set({ entries: data });
      };
      if (!partial) return write(dbClient.collection(COLLECTIONS.releases), entries);
      // 仅批次切在片内时合并同一小片，避免并发覆盖其他位置。读写合计小于 256 KiB。
      return dbClient.runTransaction(async tx => {
        const col = tx.collection(COLLECTIONS.releases);
        const old = await getDocOrNull(col, id);
        await write(col, { ...old?.entries, ...entries });
      });
    },
    async stage(batch) {
      const now = normalizeIsoNow(clock);
      return dbClient.runTransaction(async tx => {
        const relCol = tx.collection(COLLECTIONS.releases);
        const existing = await getDocOrNull(relCol, batch.version);
        if (existing) {
          checkPlan(existing, batch.planDigest);
          return existing;
        }
        const doc = {
          _id: batch.version,
          version: batch.version,
          state: 'staging',
          planDigest: batch.planDigest, objectDigest: batch.objectDigest, memberDigest: batch.memberDigest,
          membersReady: false,
          manifestKey: batch.manifestKey,
          firstKey: batch.firstKey,
          petDigest: batch.petDigest,
          approvalDigest: batch.approvalDigest,
          speciesN: batch.speciesN,
          bouquetN: batch.bouquetN,
          minSchema: batch.minSchema ?? 1,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        };
        await relCol.doc(batch.version).set(doc);
        return doc;
      });
    },
    async stageMembers(version, entries) {
      await mapWithConcurrency(entries, STAGE_WRITE_CONCURRENCY, async ({ kind, row }) => {
        const col = dbClient.collection(COLLECTIONS[kind]);
        const id = deterministicDocKey(version, row.id);
        const parts = [version, row.id];
        const existing = await getDocOrNull(col, id, parts);
        if (!existing) await col.doc(id).set({ _id: id, _keyParts: parts, version, ...row });
        const doc = existing ?? await getDocOrNull(col, id, parts);
        if (doc?.version !== version || Object.keys(row).some(k => doc[k] !== row[k])) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '成员索引不一致');
        }
      });
    },
    async updatePromotion(version, update) {
      return dbClient.runTransaction(async (tx) => {
        const head = await getDocOrNull(tx.collection(COLLECTIONS.catalogHead), 'live');
        const col = tx.collection(COLLECTIONS.releases);
        const rel = await getDocOrNull(col, version);
        const promotion = update(rel, head?.epoch ?? 0);
        await col.doc(version).set({ ...rel, promotion });
        return promotion;
      });
    },
    async seal(version, planDigest, members, activation, proof) {
      return dbClient.runTransaction(async (tx) => {
        const relCol = tx.collection(COLLECTIONS.releases);
        const rel = await getDocOrNull(relCol, version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        checkPlan(rel, planDigest);
        if (!proof || proof !== rel.promotion?.digest || rel.promotion.bits.includes('0') || memberDigest(members) !== rel.memberDigest) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '成员索引未就绪');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        const updated = rel.state === 'staging' ? { ...rel, membersReady: true, state: 'ready', updatedAt: normalizeIsoNow(clock) } : rel;
        if (activation) return { state: 'ready', ...await activateTx(tx, activation.expectedEpoch, version, activation.approvalDigest, updated) };
        if (rel.state === 'staging') await relCol.doc(version).set(updated);
        return updated;
      });
    },
    async activate(expectedEpoch, version, { approvalDigest } = {}) {
      return dbClient.runTransaction(async (tx) => {
        return activateTx(tx, expectedEpoch, version, approvalDigest);
      });
    },
    async rollback(expectedEpoch, targetVersion) {
      return dbClient.runTransaction(async (tx) => {
        const headCol = tx.collection(COLLECTIONS.catalogHead);
        const relCol = tx.collection(COLLECTIONS.releases);
        const headDoc = await getDocOrNull(headCol, 'live');
        const currentEpoch = headDoc?.epoch ?? 0;
        if (currentEpoch !== expectedEpoch) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，无法回滚', 'epoch_conflict');
        }
        const rel = await getDocOrNull(relCol, targetVersion);
        if (!rel || rel.state !== 'committed') {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '目标回滚版本不存在或不可用', 'rollback_target_invalid');
        }
        const now = normalizeIsoNow(clock);
        const nextHead = {
          _id: 'live',
          slot: 'live',
          epoch: currentEpoch + 1,
          version: targetVersion,
          previous: headDoc?.version ?? null,
          updatedAt: now,
        };
        await headCol.doc('live').set(nextHead);
        return { epoch: nextHead.epoch, version: nextHead.version, previous: nextHead.previous };
      });
    },
    async revoke(version) {
      return dbClient.runTransaction(async (tx) => {
        const headCol = tx.collection(COLLECTIONS.catalogHead);
        const relCol = tx.collection(COLLECTIONS.releases);
        const rel = await getDocOrNull(relCol, version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '版本不存在', 'release_not_found');
        const now = normalizeIsoNow(clock);
        const updated = { ...rel, state: 'revoked', updatedAt: now };
        await relCol.doc(version).set(updated);
        const headDoc = await getDocOrNull(headCol, 'live');
        if (headDoc && headDoc.version === version) {
          await headCol.doc('live').set({
            ...headDoc,
            epoch: headDoc.epoch + 1,
            version: null,
            previous: version,
            updatedAt: now,
          });
        }
        return updated;
      });
    },
  };
}
