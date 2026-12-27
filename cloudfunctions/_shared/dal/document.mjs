import crypto from 'node:crypto';
import { mapWithConcurrency } from '../concurrency.mjs';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  IDEMPOTENCY_TTL_MS,
  MAX_SAVED_BOUQUETS,
  UNDO_TTL_MS,
  canonicalJson,
  deterministicDocKey,
  sha256Hex,
} from '../validation.mjs';
import { normalizeIsoNow } from './interface.mjs';

/**
 * Flora CloudBase 文档数据库适配器（兼容传统文档库与 DOC_KIND=pgdoc）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.3 文档事务约束：
 * - 事务内仅按确定性主键 doc(_id) 逐项读写，禁止 where() 或外部调用；
 * - 主键统一用 K(...) 定长分隔 SHA-256，命中后校验完整原键 _keyParts，冲突即拒；
 * - 每次写操作均由服务端显式写入 _openid，绝不依赖客户端字段；
 * - 列表分页在事务外按 _openid + savedAt DESC + bouquetId ASC 查询，并前后核对 rev。
 */

const COLLECTIONS = Object.freeze({
  catalogHead: 'catalog_head',
  releases: 'releases',
  bouquets: 'bouquets',
  species: 'species',
  userProfiles: 'user_profiles',
  savedBouquets: 'saved_bouquets',
  userOps: 'user_ops',
  userUndos: 'user_undos',
  userAvatarTickets: 'user_avatar_tickets',
  rateLimits: 'rate_limits',
});

function assertKeyMatch(doc, expectedParts) {
  if (!doc) return;
  if (Array.isArray(doc._keyParts) && canonicalJson(doc._keyParts) !== canonicalJson(expectedParts)) {
    throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '文档主键哈希冲突', 'doc_key_collision');
  }
}

const STAGE_WRITE_CONCURRENCY = 16;

function isDocNotFoundError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.errCode ?? err.code ?? '').toUpperCase();
  const msg = String(err.errMsg ?? err.message ?? '').toLowerCase();
  if (code === 'DOCUMENT_NOT_FOUND' || code === 'DATABASE_DOCUMENT_NOT_FOUND' || code === '-502005') {
    return true;
  }
  if (msg.includes('document.get:fail') && (msg.includes('does not exist') || msg.includes('not exist') || msg.includes('not found'))) {
    return true;
  }
  if (msg.includes('cannot find document') || msg.includes('document does not exist') || msg.includes('doc not found')) {
    return true;
  }
  return false;
}

async function getDocOrNull(collection, id, expectedParts = null) {
  let res;
  try {
    res = await collection.doc(id).get();
  } catch (err) {
    if (isDocNotFoundError(err)) return null;
    throw err;
  }
  const data = Array.isArray(res?.data) ? res.data[0] : res?.data;
  if (!data) return null;
  if (expectedParts) assertKeyMatch(data, expectedParts);
  return data;
}

export function createDocumentCatalogRepo({ dbClient, docKind = 'classic', clock = () => Date.now() }) {
  if (!dbClient || typeof dbClient.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:document_tx');
  }

  return {
    driver: 'document',
    docKind,
    async head() {
      const headDoc = await getDocOrNull(dbClient.collection(COLLECTIONS.catalogHead), 'live');
      if (!headDoc) {
        return {
          slot: 'live',
          epoch: 0,
          version: null,
          previous: null,
          updatedAt: normalizeIsoNow(clock),
          manifestKey: null,
          firstKey: null,
          minSchema: 1,
        };
      }
      const rel = headDoc.version
        ? await getDocOrNull(dbClient.collection(COLLECTIONS.releases), headDoc.version)
        : null;
      return {
        slot: 'live',
        epoch: headDoc.epoch ?? 0,
        version: headDoc.version ?? null,
        previous: headDoc.previous ?? null,
        updatedAt: headDoc.updatedAt,
        manifestKey: rel?.state === 'committed' ? rel.manifestKey : null,
        firstKey: rel?.state === 'committed' ? rel.firstKey : null,
        minSchema: rel?.state === 'committed' ? (rel.minSchema ?? 1) : 1,
      };
    },
    async release(version) {
      return getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
    },
    async contains(version, kind, id) {
      const rel = await getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
      if (!rel || rel.state !== 'committed') return false;
      const col = kind === 'species' ? COLLECTIONS.species : COLLECTIONS.bouquets;
      const docId = deterministicDocKey(version, id);
      const doc = await getDocOrNull(dbClient.collection(col), docId, [version, id]);
      return Boolean(doc);
    },
    async getMember(version, kind, id) {
      const rel = await getDocOrNull(dbClient.collection(COLLECTIONS.releases), version);
      if (!rel || rel.state !== 'committed') return null;
      const col = kind === 'species' ? COLLECTIONS.species : COLLECTIONS.bouquets;
      const docId = deterministicDocKey(version, id);
      return getDocOrNull(dbClient.collection(col), docId, [version, id]);
    },
    async stage(batch) {
      const now = normalizeIsoNow(clock);
      // 先在事务中写 release 元数据（按主键），成员分批幂等写入未激活集合（避免跨全库大事务）
      const releaseRecord = await dbClient.runTransaction(async (tx) => {
        const relCol = tx.collection(COLLECTIONS.releases);
        const existing = await getDocOrNull(relCol, batch.version);
        if (existing && (existing.state === 'committed' || existing.state === 'revoked')) {
          return existing;
        }
        const doc = {
          _id: batch.version,
          version: batch.version,
          state: 'staging',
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
      if (releaseRecord.state === 'committed' || releaseRecord.state === 'revoked') {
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
      return releaseRecord;
    },
    async seal(version) {
      return dbClient.runTransaction(async (tx) => {
        const relCol = tx.collection(COLLECTIONS.releases);
        const rel = await getDocOrNull(relCol, version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        if (rel.state === 'committed' || rel.state === 'ready') return rel;
        const updated = { ...rel, state: 'ready', updatedAt: normalizeIsoNow(clock) };
        await relCol.doc(version).set(updated);
        return updated;
      });
    },
    async activate(expectedEpoch, version, { approvalDigest } = {}) {
      return dbClient.runTransaction(async (tx) => {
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
        const rel = await getDocOrNull(relCol, version);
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

export function createDocumentUserRepo({ dbClient, appId = 'wx4b648e2f9b410591', docKind = 'classic', clock = () => Date.now() }) {
  if (!dbClient || typeof dbClient.runTransaction !== 'function') {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:document_tx');
  }

  function rootKey(owner) {
    return { id: deterministicDocKey(appId, owner), parts: [appId, owner] };
  }

  function savedKey(owner, bouquetId) {
    return { id: deterministicDocKey(owner, bouquetId), parts: [owner, bouquetId] };
  }

  function opKey(owner, mutationId) {
    return { id: deterministicDocKey(owner, mutationId), parts: [owner, mutationId] };
  }

  function undoKey(owner, undoId) {
    return { id: deterministicDocKey(owner, undoId), parts: [owner, undoId] };
  }

  function ticketKey(owner, ticketId) {
    return { id: deterministicDocKey(owner, ticketId), parts: [owner, ticketId] };
  }

  function assertOwnerBound(owner) {
    if (typeof owner !== 'string' || !owner.trim()) {
      throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
    }
  }

  return {
    driver: 'document',
    docKind,
    async read(owner) {
      assertOwnerBound(owner);
      const rk = rootKey(owner);
      const root = await getDocOrNull(dbClient.collection(COLLECTIONS.userProfiles), rk.id, rk.parts);
      if (!root) {
        return { hasProfile: false, policyAgreed: false, profile: null, rev: 0, savedTotal: 0 };
      }
      return {
        hasProfile: Boolean(root.profile),
        policyAgreed: Boolean(root.policyVersion),
        profile: root.profile ? JSON.parse(JSON.stringify(root.profile)) : null,
        rev: root.rev,
        savedTotal: root.savedTotal,
      };
    },
    async getSaved(owner, bouquetId) {
      assertOwnerBound(owner);
      const sk = savedKey(owner, bouquetId);
      const doc = await getDocOrNull(dbClient.collection(COLLECTIONS.savedBouquets), sk.id, sk.parts);
      if (!doc || doc._openid !== owner) return null;
      return {
        bouquetId: doc.bouquetId,
        savedAt: doc.savedAt,
        recipe: JSON.parse(JSON.stringify(doc.recipe)),
      };
    },
    async page(owner, afterCursor = null, limit = 20) {
      assertOwnerBound(owner);
      const rk = rootKey(owner);
      const rootBefore = await getDocOrNull(dbClient.collection(COLLECTIONS.userProfiles), rk.id, rk.parts);
      if (!rootBefore) {
        return { items: [], rev: 0, savedTotal: 0, nextCursor: null };
      }
      if (afterCursor && typeof afterCursor.rev === 'number' && afterCursor.rev !== rootBefore.rev) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '收藏列表已更新，请从首页刷新', 'page_rev_changed');
      }
      // 事务外按 _openid 查询，前后核对 rev 防止并发翻转
      const rows = await dbClient.querySavedByOwner(owner);
      const rootAfter = await getDocOrNull(dbClient.collection(COLLECTIONS.userProfiles), rk.id, rk.parts);
      if (!rootAfter || rootAfter.rev !== rootBefore.rev) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '收藏列表已更新，请重试', 'page_rev_drift');
      }
      let startIdx = 0;
      if (afterCursor) {
        startIdx = rows.findIndex((item) =>
          item.savedAt < afterCursor.savedAt ||
          (item.savedAt === afterCursor.savedAt && item.bouquetId > afterCursor.bouquetId),
        );
        if (startIdx < 0) startIdx = rows.length;
      }
      const slice = rows.slice(startIdx, startIdx + limit).map((d) => ({
        bouquetId: d.bouquetId,
        savedAt: d.savedAt,
        recipe: JSON.parse(JSON.stringify(d.recipe)),
      }));
      const last = slice[slice.length - 1];
      const hasMore = startIdx + slice.length < rows.length;
      return {
        items: slice,
        rev: rootAfter.rev,
        savedTotal: rootAfter.savedTotal,
        nextCursor: hasMore && last
          ? { rev: rootAfter.rev, savedAt: last.savedAt, bouquetId: last.bouquetId }
          : null,
      };
    },
    async mutate(owner, mutation) {
      assertOwnerBound(owner);
      return dbClient.runTransaction(async (tx) => {
        const nowMs = clock();
        const nowIso = new Date(nowMs).toISOString();
        const rk = rootKey(owner);
        const profileCol = tx.collection(COLLECTIONS.userProfiles);
        const savedCol = tx.collection(COLLECTIONS.savedBouquets);
        const opsCol = tx.collection(COLLECTIONS.userOps);
        const undosCol = tx.collection(COLLECTIONS.userUndos);
        const ticketsCol = tx.collection(COLLECTIONS.userAvatarTickets);

        // 1. 按确定性主键读/建用户根文档
        let root = await getDocOrNull(profileCol, rk.id, rk.parts);
        if (!root) {
          root = {
            _id: rk.id,
            _keyParts: rk.parts,
            _openid: owner,
            profileId: `u_${crypto.randomBytes(12).toString('hex')}`,
            profile: null,
            policyVersion: null,
            policyAgreedAt: null,
            rev: 0,
            savedTotal: 0,
            updatedAt: nowIso,
          };
        }

        // 2. 按确定性主键检查幂等记录（24h）
        const mutationId = mutation.mutationId;
        const requestHash = sha256Hex(canonicalJson({ type: mutation.type, payload: mutation.payload }));
        let okDocKey = null;
        if (mutationId) {
          okDocKey = opKey(owner, mutationId);
          const existingOp = await getDocOrNull(opsCol, okDocKey.id, okDocKey.parts);
          if (existingOp && existingOp.expiresAtMs > nowMs) {
            if (existingOp.requestHash !== requestHash) {
              throw new FloraError(ERROR_CODES.IDEMPOTENCY_CONFLICT, '重复请求标识与内容不一致', 'idempotency_mismatch');
            }
            return JSON.parse(JSON.stringify(existingOp.result));
          }
        }

        // 3. 乐观锁 rev 检查
        if (mutation.expectedRev !== undefined && mutation.expectedRev !== root.rev) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '数据版本已更新，请刷新后重试', 'rev_conflict');
        }

        async function assertBouquetInLiveTx(bouquetId) {
          const headDoc = await getDocOrNull(tx.collection(COLLECTIONS.catalogHead), 'live');
          if (!headDoc || !headDoc.version) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '目录尚未发布可用版本', 'catalog_empty');
          }
          const rel = await getDocOrNull(tx.collection(COLLECTIONS.releases), headDoc.version);
          if (!rel || rel.state !== 'committed') {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '目录版本不可用', 'catalog_not_committed');
          }
          const memberId = deterministicDocKey(headDoc.version, bouquetId);
          const member = await getDocOrNull(tx.collection(COLLECTIONS.bouquets), memberId, [headDoc.version, bouquetId]);
          if (!member) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '花束不存在或已下架', 'bouquet_not_in_live');
          }
        }

        let result;
        if (mutation.type === 'saved.set') {
          const { bouquetId, saved } = mutation.payload;
          const sk = savedKey(owner, bouquetId);
          const existing = await getDocOrNull(savedCol, sk.id, sk.parts);
          if (saved) {
            if (existing) {
              result = {
                rev: root.rev,
                savedTotal: root.savedTotal,
                saved: true,
                record: { bouquetId: existing.bouquetId, savedAt: existing.savedAt, recipe: existing.recipe },
                undoId: null,
              };
            } else {
              await assertBouquetInLiveTx(bouquetId);
              if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
                throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
              }
              const doc = {
                _id: sk.id,
                _keyParts: sk.parts,
                _openid: owner,
                bouquetId,
                savedAt: nowIso,
                recipe: { selectedPrefs: [], customNote: '', customGreeting: '', budget: '', pickupTime: '' },
              };
              await savedCol.doc(sk.id).set(doc);
              root.savedTotal += 1;
              root.rev += 1;
              root.updatedAt = nowIso;
              await profileCol.doc(rk.id).set(root);
              result = {
                rev: root.rev,
                savedTotal: root.savedTotal,
                saved: true,
                record: { bouquetId: doc.bouquetId, savedAt: doc.savedAt, recipe: doc.recipe },
                undoId: null,
              };
            }
          } else if (!existing) {
            await profileCol.doc(rk.id).set(root);
            result = { rev: root.rev, savedTotal: root.savedTotal, saved: false, record: null, undoId: null };
          } else {
            await savedCol.doc(sk.id).remove();
            root.savedTotal = Math.max(0, root.savedTotal - 1);
            root.rev += 1;
            root.updatedAt = nowIso;
            await profileCol.doc(rk.id).set(root);
            const undoId = crypto.randomUUID();
            const uk = undoKey(owner, undoId);
            await undosCol.doc(uk.id).set({
              _id: uk.id,
              _keyParts: uk.parts,
              _openid: owner,
              undoId,
              bouquetId,
              snapshot: { bouquetId: existing.bouquetId, savedAt: existing.savedAt, recipe: existing.recipe },
              consumed: false,
              expiresAtMs: nowMs + UNDO_TTL_MS,
            });
            result = { rev: root.rev, savedTotal: root.savedTotal, saved: false, record: null, undoId };
          }
        } else if (mutation.type === 'saved.restore') {
          const { undoId } = mutation.payload;
          const uk = undoKey(owner, undoId);
          const ticket = await getDocOrNull(undosCol, uk.id, uk.parts);
          if (!ticket) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '撤销票据不存在或已失效', 'undo_not_found');
          }
          if (ticket._openid !== owner) {
            throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用此撤销票据', 'undo_wrong_owner');
          }
          if (ticket.consumed) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已使用', 'undo_already_consumed');
          }
          if (ticket.expiresAtMs <= nowMs) {
            await undosCol.doc(uk.id).remove();
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已过期', 'undo_expired');
          }
          const sk = savedKey(owner, ticket.bouquetId);
          const already = await getDocOrNull(savedCol, sk.id, sk.parts);
          if (already) {
            await undosCol.doc(uk.id).set({ ...ticket, consumed: true });
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '该花束已被重新收藏，无法撤销', 'undo_overwritten');
          }
          await assertBouquetInLiveTx(ticket.bouquetId);
          if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
            throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
          }
          await undosCol.doc(uk.id).set({ ...ticket, consumed: true });
          const restoredDoc = {
            _id: sk.id,
            _keyParts: sk.parts,
            _openid: owner,
            bouquetId: ticket.snapshot.bouquetId,
            savedAt: ticket.snapshot.savedAt,
            recipe: ticket.snapshot.recipe,
          };
          await savedCol.doc(sk.id).set(restoredDoc);
          root.savedTotal += 1;
          root.rev += 1;
          root.updatedAt = nowIso;
          await profileCol.doc(rk.id).set(root);
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            record: { bouquetId: restoredDoc.bouquetId, savedAt: restoredDoc.savedAt, recipe: restoredDoc.recipe },
          };
        } else if (mutation.type === 'recipe.put') {
          const { bouquetId, recipe, addIfMissing } = mutation.payload;
          const sk = savedKey(owner, bouquetId);
          let doc = await getDocOrNull(savedCol, sk.id, sk.parts);
          if (!doc) {
            if (!addIfMissing) {
              throw new FloraError(ERROR_CODES.NOT_FOUND, '请先收藏该花束再保存配方备注', 'saved_record_missing');
            }
            await assertBouquetInLiveTx(bouquetId);
            if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
              throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
            }
            doc = { _id: sk.id, _keyParts: sk.parts, _openid: owner, bouquetId, savedAt: nowIso, recipe };
            root.savedTotal += 1;
          } else {
            doc = { ...doc, recipe };
          }
          await savedCol.doc(sk.id).set(doc);
          root.rev += 1;
          root.updatedAt = nowIso;
          await profileCol.doc(rk.id).set(root);
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            record: { bouquetId: doc.bouquetId, savedAt: doc.savedAt, recipe: doc.recipe },
          };
        } else if (mutation.type === 'profile.put') {
          const { nickname, avatarKey, city, bio, policyVersion } = mutation.payload;
          if (!root.policyVersion && !policyVersion) {
            throw new FloraError(ERROR_CODES.BAD_REQUEST, '请先阅读并同意用户协议与隐私政策', 'policy_required');
          }
          if (policyVersion) {
            root.policyVersion = policyVersion;
            root.policyAgreedAt = nowIso;
          }
          const previousAvatar = root.profile?.avatarKey || '';
          root.profile = {
            id: root.profileId,
            nickname,
            avatarKey,
            city,
            bio,
            authMode: 'openid_profile',
          };
          root.rev += 1;
          root.updatedAt = nowIso;
          await profileCol.doc(rk.id).set(root);
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            hasProfile: true,
            policyAgreed: Boolean(root.policyVersion),
            profile: root.profile,
            previousAvatarKey: previousAvatar !== avatarKey ? previousAvatar : '',
          };
        } else if (mutation.type === 'profile.clear') {
          const previousAvatar = root.profile?.avatarKey || '';
          root.profile = null;
          root.rev += 1;
          root.updatedAt = nowIso;
          await profileCol.doc(rk.id).set(root);
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            hasProfile: false,
            policyAgreed: Boolean(root.policyVersion),
            profile: null,
            previousAvatarKey: previousAvatar,
          };
        } else if (mutation.type === 'avatar.ticket.create') {
          const { ticketId, fileId, stagingFileId, expiresAtMs } = mutation.payload;
          const tk = ticketKey(owner, ticketId);
          await ticketsCol.doc(tk.id).set({
            _id: tk.id,
            _keyParts: tk.parts,
            _openid: owner,
            ticketId,
            fileId,
            stagingFileId,
            status: 'pending',
            expiresAtMs,
          });
          result = { ticketId, fileId, stagingFileId, expiresAt: new Date(expiresAtMs).toISOString() };
        } else if (mutation.type === 'avatar.ticket.read') {
          const { ticketId } = mutation.payload;
          const tk = ticketKey(owner, ticketId);
          const ticket = await getDocOrNull(ticketsCol, tk.id, tk.parts);
          if (!ticket) throw new FloraError(ERROR_CODES.NOT_FOUND, '头像上传票据不存在', 'avatar_ticket_missing');
          if (ticket._openid !== owner) throw new FloraError(ERROR_CODES.FORBIDDEN, '无权访问该头像票据', 'avatar_ticket_wrong_owner');
          if (ticket.status !== 'pending') throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已失效', 'avatar_ticket_used');
          if (ticket.expiresAtMs <= nowMs) {
            await ticketsCol.doc(tk.id).set({ ...ticket, status: 'revoked' });
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已过期', 'avatar_ticket_expired');
          }
          result = { ticketId, fileId: ticket.fileId, stagingFileId: ticket.stagingFileId };
        } else if (mutation.type === 'avatar.ticket.commit') {
          const { ticketId } = mutation.payload;
          const tk = ticketKey(owner, ticketId);
          const ticket = await getDocOrNull(ticketsCol, tk.id, tk.parts);
          if (!ticket) throw new FloraError(ERROR_CODES.NOT_FOUND, '头像上传票据不存在', 'avatar_ticket_missing');
          if (ticket._openid !== owner) throw new FloraError(ERROR_CODES.FORBIDDEN, '无权提交该头像票据', 'avatar_ticket_wrong_owner');
          if (ticket.status !== 'pending') throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已失效', 'avatar_ticket_used');
          if (ticket.expiresAtMs <= nowMs) {
            await ticketsCol.doc(tk.id).set({ ...ticket, status: 'revoked' });
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像上传票据已过期', 'avatar_ticket_expired');
          }
          await ticketsCol.doc(tk.id).set({ ...ticket, status: 'committed' });
          // 额外写一张 fileId -> owner 索引键以便事务内 O(1) 按主键核验归属
          const fk = { id: deterministicDocKey('avatar-owner', owner, ticket.fileId), parts: ['avatar-owner', owner, ticket.fileId] };
          await ticketsCol.doc(fk.id).set({
            _id: fk.id,
            _keyParts: fk.parts,
            _openid: owner,
            fileId: ticket.fileId,
            status: 'committed',
          });
          result = { ticketId, fileId: ticket.fileId, stagingFileId: ticket.stagingFileId };
        } else if (mutation.type === 'avatar.verifyOwner') {
          const { fileId } = mutation.payload;
          const fk = { id: deterministicDocKey('avatar-owner', owner, fileId), parts: ['avatar-owner', owner, fileId] };
          const owned = await getDocOrNull(ticketsCol, fk.id, fk.parts);
          if (!owned || owned._openid !== owner || owned.status !== 'committed') {
            throw new FloraError(ERROR_CODES.FORBIDDEN, '头像不属于当前账号或未完成校验', 'avatar_not_owned');
          }
          result = { ok: true };
        } else {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的写操作类型', 'unknown_mutation');
        }

        if (mutationId && okDocKey) {
          await opsCol.doc(okDocKey.id).set({
            _id: okDocKey.id,
            _keyParts: okDocKey.parts,
            _openid: owner,
            mutationId,
            requestHash,
            result,
            expiresAtMs: nowMs + IDEMPOTENCY_TTL_MS,
          });
        }
        return JSON.parse(JSON.stringify(result));
      });
    },
  };
}

/**
 * 离线测试用文档数据库模拟驱动（忠实模拟 CloudBase runTransaction：
 * 事务内拒绝 where()，按 doc(_id) 原子隔离提交、失败全回滚）
 */
export function createMockCloudBaseDocClient() {
  const store = new Map();
  let txChain = Promise.resolve();

  function getColMap(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function makeCollectionHandle(backingMap, inTx) {
    return {
      doc(id) {
        return {
          async get() {
            const val = backingMap.get(id);
            return { data: val ? clone(val) : null };
          },
          async set(doc) {
            backingMap.set(id, clone({ ...doc, _id: id }));
            return { updated: 1 };
          },
          async remove() {
            const deleted = backingMap.delete(id) ? 1 : 0;
            return { deleted };
          },
        };
      },
      where() {
        if (inTx) {
          throw new Error('CloudBase document transaction forbids where() queries');
        }
        throw new Error('Use explicit indexed query helper outside transactions');
      },
    };
  }

  return {
    collection(name) {
      return makeCollectionHandle(getColMap(name), false);
    },
    async querySavedByOwner(owner) {
      const col = getColMap(COLLECTIONS.savedBouquets);
      const rows = [];
      for (const doc of col.values()) {
        if (doc._openid === owner) rows.push(clone(doc));
      }
      rows.sort((a, b) => {
        if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        return a.bouquetId < b.bouquetId ? -1 : a.bouquetId > b.bouquetId ? 1 : 0;
      });
      return rows;
    },
    async runTransaction(fn) {
      const task = txChain.then(async () => {
        // 快照隔离：仅在 fn 成功时原子交换，异常全回滚
        const snapshot = new Map();
        for (const [colName, map] of store.entries()) {
          const copy = new Map();
          for (const [k, v] of map.entries()) copy.set(k, clone(v));
          snapshot.set(colName, copy);
        }
        const tx = {
          collection(name) {
            if (!snapshot.has(name)) snapshot.set(name, new Map());
            return makeCollectionHandle(snapshot.get(name), true);
          },
        };
        const result = await fn(tx);
        store.clear();
        for (const [colName, map] of snapshot.entries()) store.set(colName, map);
        return result;
      });
      txChain = task.catch(() => {});
      return task;
    },
  };
}
