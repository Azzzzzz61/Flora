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
const STAGE_WRITE_CONCURRENCY = 16;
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
    async stage(batch) {
      const now = normalizeIsoNow(clock);
      // 先在事务中写 release 元数据（按主键），成员分批幂等写入未激活集合（避免跨全库大事务）
      const releaseRecord = await dbClient.runTransaction(async (tx) => {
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
      if (releaseRecord.membersReady) {
        return releaseRecord;
      }
      if (Array.isArray(batch.bouquets) && batch.bouquets.length > 0) {
        for (const b of batch.bouquets) {
          if (b.materialType === 'artificial') {
            throw new FloraError(ERROR_CODES.BAD_REQUEST, '仿真花束禁止进入目录库', 'artificial_forbidden');
          }
          if (b.petSafe && b.materialType !== 'fresh') {
            throw new FloraError(ERROR_CODES.BAD_REQUEST, '非鲜切花束禁止标记养宠友好', 'non_fresh_petsafe');
          }
        }
        const bCol = dbClient.collection(COLLECTIONS.bouquets);
        await mapWithConcurrency(batch.bouquets, STAGE_WRITE_CONCURRENCY, async (b) => {
          const docId = deterministicDocKey(batch.version, b.id);
          await bCol.doc(docId).set({
            _id: docId,
            _keyParts: [batch.version, b.id],
            version: batch.version,
            id: b.id,
            detailKey: b.detailKey,
            materialType: b.materialType,
            petSafe: Boolean(b.petSafe),
          });
        });
      }
      if (Array.isArray(batch.species) && batch.species.length > 0) {
        const sCol = dbClient.collection(COLLECTIONS.species);
        await mapWithConcurrency(batch.species, STAGE_WRITE_CONCURRENCY, async (s) => {
          const docId = deterministicDocKey(batch.version, s.id);
          await sCol.doc(docId).set({
            _id: docId,
            _keyParts: [batch.version, s.id],
            version: batch.version,
            id: s.id,
            detailKey: s.detailKey,
            petSafe: Boolean(s.petSafe),
          });
        });
      }
      return dbClient.runTransaction(async tx => {
        const col = tx.collection(COLLECTIONS.releases);
        const record = await getDocOrNull(col, batch.version);
        checkPlan(record, batch.planDigest);
        if (record.membersReady) return record;
        if (record.state !== 'staging') throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        const updated = { ...record, membersReady: true };
        await col.doc(batch.version).set(updated);
        return updated;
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
    async seal(version, planDigest, members, activation) {
      for (const [kind, rows] of Object.entries(members)) {
        await mapWithConcurrency(rows, STAGE_WRITE_CONCURRENCY, async row => {
          const doc = await getDocOrNull(dbClient.collection(COLLECTIONS[kind]), deterministicDocKey(version, row.id), [version,row.id]);
          if (doc?.version !== version || Object.keys(row).some(k => doc[k] !== row[k])) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        });
      }
      return dbClient.runTransaction(async (tx) => {
        const relCol = tx.collection(COLLECTIONS.releases);
        const rel = await getDocOrNull(relCol, version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        checkPlan(rel, planDigest);
        if (!rel.membersReady || memberDigest(members) !== rel.memberDigest) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '成员索引未就绪');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        const updated = rel.state === 'staging' ? { ...rel, state: 'ready', updatedAt: normalizeIsoNow(clock) } : rel;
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
