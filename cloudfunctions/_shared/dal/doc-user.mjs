import { transition } from './avatar-ticket.mjs';
import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  IDEMPOTENCY_TTL_MS,
  MAX_SAVED_BOUQUETS,
  UNDO_TTL_MS,
  canonicalJson,
  deterministicDocKey,
  sha256Hex,
} from '../validation.mjs';
import { normalizeIsoNow } from './time.mjs';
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
          if (avatarKey.startsWith('cloud://')) {
            const key = ['avatar-owner', owner, avatarKey];
            const owned = await getDocOrNull(ticketsCol, deterministicDocKey(...key), key);
            if (owned?._openid !== owner || owned.status !== 'committed') throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用该头像');
          }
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
          const { ticketId, fileId, stagingFileId, expiresAtMs, mimeType, maxBytes } = mutation.payload;
          const meta = { mimeType, maxBytes };
          const tk = ticketKey(owner, ticketId);
          await ticketsCol.doc(tk.id).set({ _keyParts: tk.parts, _openid: owner, ...meta, ticketId,
            fileId, stagingFileId, expiresAtMs, status: 'pending' });
          result = { ticketId, fileId, stagingFileId, expiresAt: new Date(expiresAtMs).toISOString() };
        } else if (mutation.type.startsWith('avatar.ticket.')) {
          const { ticketId } = mutation.payload;
          const tk = ticketKey(owner, ticketId);
          const ticket = await getDocOrNull(ticketsCol, tk.id, tk.parts);
          if (ticket && ticket._openid !== owner) throw new FloraError(ERROR_CODES.FORBIDDEN);
          result = transition(ticket, mutation, clock());
          if (ticket.status !== 'committed') {
            await ticketsCol.doc(tk.id).set(result);
            if (result.status === 'committed') {
              const key = ['avatar-owner', owner, result.fileId];
              await ticketsCol.doc(deterministicDocKey(...key)).set({ _keyParts: key, _openid: owner, ticketId, status: 'committed' });
            }
          }
        } else {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的写操作类型', 'unknown_mutation');
        }

        if (result.previousAvatarKey?.startsWith('cloud://')) {
          const key = ['avatar-owner', owner, result.previousAvatarKey];
          const id = deterministicDocKey(...key);
          const old = await getDocOrNull(ticketsCol, id, key);
          if (old?._openid === owner) {
            await ticketsCol.doc(id).remove();
            if (old.ticketId) {
              const tk = ticketKey(owner, old.ticketId);
              const ticket = await getDocOrNull(ticketsCol, tk.id, tk.parts);
              if (ticket?._openid === owner) await ticketsCol.doc(tk.id).set({ ...ticket, status: 'revoked' });
            }
          }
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
