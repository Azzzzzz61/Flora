import { newFeedbackRecord } from './feedback-record.mjs';
import { transition } from './avatar-ticket.mjs';
import { checkPlan, memberDigest } from '../release-integrity.mjs';
import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from '../errors.mjs';
import {
  IDEMPOTENCY_TTL_MS,
  MAX_SAVED_BOUQUETS,
  OBJECT_KEY_REGEX,
  UNDO_TTL_MS,
  canonicalJson,
  sha256Hex,
} from '../validation.mjs';
import { normalizeIsoNow } from './interface.mjs';

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createSerialQueue() {
  let chain = Promise.resolve();
  return function enqueue(fn) {
    const next = chain.then(() => fn());
    chain = next.catch(() => {});
    return next;
  };
}

/**
 * 内存对象存储适配器（隔离 staging 私有暂存区、public 不可变公开区与 private 头像桶）
 */
export function createMemoryObjectStore({ publicOrigin = 'https://cdn.flora.invalid', envId = 'flora-test', privateBucket = 'flora-private' } = {}) {
  const staging = new Map();
  const publicObjects = new Map();
  const privateObjects = new Map();
  const stats = { putStagingCalls: 0, promoteCalls: 0, publicReads: 0 };

  function assertObjectKey(key) {
    if (typeof key !== 'string' || !OBJECT_KEY_REGEX.test(key)) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键格式不合法', 'invalid_object_key');
    }
  }

  return {
    driver: 'memory',
    envId,
    privateBucket,
    stats,
    async plan(objects = []) {
      const missing = [];
      const existing = [];
      for (const obj of objects) {
        assertObjectKey(obj.key);
        const present = publicObjects.get(obj.key) || staging.get(obj.key);
        if (present) {
          if (sha256Hex(present.bytes) !== obj.sha256 || present.bytes.length !== obj.bytes || present.contentType !== obj.contentType) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '远端对象内容摘要冲突', 'object_hash_collision');
          }
          existing.push(obj.key);
        } else {
          missing.push({
            key: obj.key,
            sha256: obj.sha256,
            bytes: obj.bytes,
            contentType: obj.contentType,
          });
        }
      }
      return { missing, existing };
    },
    async putStaging(key, rawBytes, { sha256: expectedSha, contentType = 'application/octet-stream' } = {}) {
      assertObjectKey(key);
      stats.putStagingCalls += 1;
      const buf = Buffer.isBuffer(rawBytes) ? Buffer.from(rawBytes) : Buffer.from(rawBytes);
      const actualSha = sha256Hex(buf);
      if (expectedSha && actualSha !== expectedSha) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '上传对象摘要校验失败', 'staging_sha_mismatch');
      }
      const existingPub = publicObjects.get(key);
      if (existingPub && existingPub.sha256 !== actualSha) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '不可变对象键冲突', 'immutable_collision');
      }
      staging.set(key, { bytes: buf, sha256: actualSha, contentType });
      return { key, sha256: actualSha, bytes: buf.length };
    },
    async verifyStaging(key, expectedSha256, expectedBytes) {
      assertObjectKey(key);
      const entry = staging.get(key) || publicObjects.get(key);
      if (!entry) return { ok: false, reason: 'missing' };
      const recomputed = sha256Hex(entry.bytes);
      if (recomputed !== expectedSha256) return { ok: false, reason: 'sha256_mismatch' };
      if (typeof expectedBytes === 'number' && entry.bytes.length !== expectedBytes) {
        return { ok: false, reason: 'size_mismatch' };
      }
      return { ok: true, data: Buffer.from(entry.bytes), sha256: recomputed, bytes: entry.bytes.length, contentType: entry.contentType };
    },
    async deleteStaging(key) {
      assertObjectKey(key);
      staging.delete(key);
    },
    async promoteToPublic(key, expected, { deferCleanup = false } = {}) {
      assertObjectKey(key);
      if (publicObjects.has(key)) return { key, promoted: false };
      const staged = staging.get(key);
      if (!staged) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '暂存对象不存在', 'staging_missing');
      }
      if (sha256Hex(staged.bytes) !== key.slice(8, 72)) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '暂存内容已改变');
      stats.promoteCalls += 1;
      publicObjects.set(key, { ...staged, bytes: Buffer.from(staged.bytes) });
      if (!deferCleanup) staging.delete(key);
      return { key, promoted: true };
    },
    async hasPublic(key) {
      assertObjectKey(key);
      return publicObjects.has(key);
    },
    async getPublic(key) {
      assertObjectKey(key);
      stats.publicReads += 1;
      const entry = publicObjects.get(key);
      if (!entry) return null;
      return { bytes: Buffer.from(entry.bytes), sha256: entry.sha256, contentType: entry.contentType };
    },
    async getPublicJson(key) {
      const entry = await this.getPublic(key);
      if (!entry) return null;
      return JSON.parse(entry.bytes.toString('utf8'));
    },
    resolve(key) {
      assertObjectKey(key);
      return `${publicOrigin.replace(/\/+$/, '')}/${key}`;
    },
    // 私有头像桶（独立于公开目录桶）
    async putPrivateObject(fileId, rawBytes, meta = {}) {
      const buf = Buffer.isBuffer(rawBytes) ? Buffer.from(rawBytes) : Buffer.from(rawBytes);
      if (privateObjects.get(fileId)?.frozen) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '禁止覆盖已冻结文件');
      privateObjects.set(fileId, {
        bytes: buf,
        sha256: sha256Hex(buf),
        owner: meta.owner || '',
        contentType: meta.contentType || 'image/jpeg',
        width: meta.width || 0,
        height: meta.height || 0,
        frozen: Boolean(meta.frozen),
      });
      return { fileId, bytes: buf.length };
    },
    async getPrivateObject(fileId, limit = Infinity) {
      const entry = privateObjects.get(fileId);
      if (entry?.bytes.length > limit) throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件过大');
      if (!entry) return null;
      return { ...entry, bytes: Buffer.from(entry.bytes) };
    },
    async deletePrivateObject(fileId) {
      return privateObjects.delete(fileId);
    },
  };
}

/**
 * 内存持久化限流器（按 owner + bucket 固定窗口计数）
 */
export function createMemoryRateLimiter({ clock = () => Date.now() } = {}) {
  const buckets = new Map();
  return {
    async checkAndConsume(owner, bucket, limit, windowMs) {
      const now = clock();
      const windowStart = Math.floor(now / windowMs) * windowMs;
      const key = `${owner}|${bucket}|${windowStart}`;
      const hits = (buckets.get(key) || 0) + 1;
      if (hits > limit) {
        throw new FloraError(ERROR_CODES.RATE_LIMITED, '操作过于频繁，请稍后再试', `rate_limit:${bucket}`);
      }
      buckets.set(key, hits);
      return { hits, limit, remaining: limit - hits };
    },
    reset() {
      buckets.clear();
    },
  };
}

/**
 * 内存 CatalogRepo 实现（完整支持 staging / ready / committed / revoked 与单事务 CAS）
 */
export function createMemoryCatalogRepo({ clock = () => Date.now() } = {}) {
  const pages = new Map();
  const evidence = new Map();
  const queue = createSerialQueue();
  let head = {
    slot: 'live',
    epoch: 0,
    version: null,
    previous: null,
    updatedAt: normalizeIsoNow(clock),
  };
  const releases = new Map();
  const bouquetsByVersion = new Map();
  const speciesByVersion = new Map();

  async function activateTx(expectedEpoch, version, approvalDigest) {
    if (head.epoch !== expectedEpoch) {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，请重新检查状态', 'epoch_conflict');
    }
    const rel = releases.get(version);
    if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '目标发布版本不存在', 'release_not_found');
    if (rel.state === 'revoked') {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本已被撤销', 'release_revoked');
    }
    if (approvalDigest && rel.approvalDigest !== approvalDigest) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '签核摘要不匹配', 'approval_digest_mismatch');
    }
    if (head.version === version && rel.state === 'committed') {
      return { noOp: true, epoch: head.epoch, version: head.version, previous: head.previous };
    }
    if (rel.state !== 'ready' && rel.state !== 'committed') {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '目标版本尚未完成封存', 'release_not_ready');
    }
    const now = normalizeIsoNow(clock);
    rel.state = 'committed';
    rel.updatedAt = now;
    const prev = head.version;
    head = {
      slot: 'live',
      epoch: head.epoch + 1,
      version,
      previous: prev,
      updatedAt: now,
    };
    return { noOp: false, epoch: head.epoch, version: head.version, previous: head.previous };
  }

  return {
    driver: 'memory',
    async head() {
      const currentRelease = head.version ? releases.get(head.version) : null;
      return {
        ...deepClone(head),
        manifestKey: currentRelease?.state === 'committed' ? currentRelease.manifestKey : null,
        firstKey: currentRelease?.state === 'committed' ? currentRelease.firstKey : null,
        minSchema: currentRelease?.state === 'committed' ? currentRelease.minSchema : 1,
      };
    },
    async release(version) {
      const rel = releases.get(version);
      return rel ? deepClone(rel) : null;
    },
    async contains(version, kind, id) {
      const rel = releases.get(version);
      if (!rel || rel.state !== 'committed') return false;
      const map = kind === 'species' ? speciesByVersion.get(version) : bouquetsByVersion.get(version);
      return Boolean(map && map.has(id));
    },
    async getMember(version, kind, id) {
      const rel = releases.get(version);
      if (!rel || rel.state !== 'committed') return null;
      const map = kind === 'species' ? speciesByVersion.get(version) : bouquetsByVersion.get(version);
      const item = map?.get(id);
      return item ? deepClone(item) : null;
    },
    async putPage(hash, rows) { pages.set(hash, deepClone(rows)); },
    async getPage(hash) { return deepClone(pages.get(hash)); },
    async readLegacyEvidence() { return {}; },
    async removeLegacyEvidence() {},
    async readEvidence(key) { return evidence.get(key); },
    async putEvidence(key, data) { evidence.set(key, { ...evidence.get(key), ...data }); },
    async removeEvidence(key) { evidence.delete(key); },
    async stage(batch) {
      return queue(async () => {
        const now = normalizeIsoNow(clock);
        const existing = releases.get(batch.version);
        if (existing) {
          checkPlan(existing, batch.planDigest);
          return deepClone(existing);
        }
        const record = {
          version: batch.version,
          state: 'staging',
          planDigest: batch.planDigest, objectDigest: batch.objectDigest, memberDigest: batch.memberDigest,
          membersReady: true,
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
        releases.set(batch.version, record);
        if (Array.isArray(batch.bouquets)) {
          const bMap = new Map();
          for (const b of batch.bouquets) {
            if (b.materialType === 'artificial') {
              throw new FloraError(ERROR_CODES.BAD_REQUEST, '仿真花束禁止进入目录库', 'artificial_forbidden');
            }
            if (b.petSafe && b.materialType !== 'fresh') {
              throw new FloraError(ERROR_CODES.BAD_REQUEST, '非鲜切花束禁止标记养宠友好', 'non_fresh_petsafe');
            }
            bMap.set(b.id, deepClone(b));
          }
          bouquetsByVersion.set(batch.version, bMap);
        }
        if (Array.isArray(batch.species)) {
          const sMap = new Map();
          for (const s of batch.species) {
            sMap.set(s.id, deepClone(s));
          }
          speciesByVersion.set(batch.version, sMap);
        }
        return deepClone(record);
      });
    },
    async updatePromotion(version, update) {
      return queue(async () => {
        const rel = releases.get(version);
        const promotion = update(deepClone(rel), head.epoch);
        rel.promotion = deepClone(promotion);
        return promotion;
      });
    },
    async seal(version, planDigest, members, activation, proof) {
      return queue(async () => {
        const rel = releases.get(version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
        checkPlan(rel, planDigest);
        if (!proof || proof !== rel.promotion?.digest || rel.promotion.bits.includes('0') || !rel.membersReady || memberDigest(members) !== rel.memberDigest) throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '成员索引未就绪');
        if (rel.state === 'revoked') {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可重新封存', 'release_revoked');
        }
        if (activation && (head.epoch !== activation.expectedEpoch || rel.approvalDigest !== activation.approvalDigest)) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        }
        if (rel.state === 'committed' || rel.state === 'ready') {
          if (activation) return { state: 'ready', ...await activateTx(activation.expectedEpoch, version, activation.approvalDigest) };
          return deepClone(rel);
        }
        const bCount = bouquetsByVersion.get(version)?.size ?? 0;
        const sCount = speciesByVersion.get(version)?.size ?? 0;
        if (bCount !== rel.bouquetN || sCount !== rel.speciesN) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '成员索引数量与清单不一致', 'member_count_mismatch');
        }
        rel.state = 'ready';
        rel.updatedAt = normalizeIsoNow(clock);
        if (activation) return { state: 'ready', ...await activateTx(activation.expectedEpoch, version, activation.approvalDigest) };
        return deepClone(rel);
      });
    },
    async activate(expectedEpoch, version, { approvalDigest } = {}) {
      return queue(async () => {
        return activateTx(expectedEpoch, version, approvalDigest);
      });
    },
    async rollback(expectedEpoch, targetVersion) {
      return queue(async () => {
        if (head.epoch !== expectedEpoch) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '发布代际已变更，无法回滚', 'epoch_conflict');
        }
        const rel = releases.get(targetVersion);
        if (!rel || rel.state !== 'committed') {
          throw new FloraError(ERROR_CODES.NOT_FOUND, '目标回滚版本不存在或不可用', 'rollback_target_invalid');
        }
        const now = normalizeIsoNow(clock);
        const prev = head.version;
        head = {
          slot: 'live',
          epoch: head.epoch + 1,
          version: targetVersion,
          previous: prev,
          updatedAt: now,
        };
        return { epoch: head.epoch, version: head.version, previous: head.previous };
      });
    },
    async revoke(version) {
      return queue(async () => {
        const rel = releases.get(version);
        if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND, '版本不存在', 'release_not_found');
        rel.state = 'revoked';
        rel.updatedAt = normalizeIsoNow(clock);
        if (head.version === version) {
          head = {
            slot: 'live',
            epoch: head.epoch + 1,
            version: null,
            previous: version,
            updatedAt: rel.updatedAt,
          };
        }
        return deepClone(rel);
      });
    },
  };
}

/**
 * 内存 UserRepo 实现（严格按 owner 隔离、串行事务队列、200 收藏硬上限、24h 幂等、60s 单次撤销）
 */
export function createMemoryUserRepo({ catalogRepo, feedback = new Map(), clock = () => Date.now() } = {}) {
  const ownerQueues = new Map();
  const roots = new Map();
  const savedByOwner = new Map();
  const opsByOwner = new Map();
  const undosByOwner = new Map();
  const avatarTicketsByOwner = new Map();

  function enqueueOwner(owner, fn) {
    if (!ownerQueues.has(owner)) ownerQueues.set(owner, createSerialQueue());
    return ownerQueues.get(owner)(fn);
  }

  function ensureOwnerRoot(owner, nowIso) {
    let root = roots.get(owner);
    if (!root) {
      root = {
        _openid: owner,
        profileId: `u_${crypto.randomBytes(12).toString('hex')}`,
        profile: null,
        policyVersion: null,
        policyAgreedAt: null,
        rev: 0,
        savedTotal: 0,
        updatedAt: nowIso,
      };
      roots.set(owner, root);
      savedByOwner.set(owner, new Map());
      opsByOwner.set(owner, new Map());
      undosByOwner.set(owner, new Map());
      avatarTicketsByOwner.set(owner, new Map());
    }
    return root;
  }

  function assertOwnerBound(owner) {
    if (typeof owner !== 'string' || !owner.trim()) {
      throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
    }
  }

  return {
    driver: 'memory',
    async createUserFeedback(input) {
      const row = newFeedbackRecord(input);
      feedback.set(row.id, deepClone(row));
      return row;
    },
    async read(owner) {
      assertOwnerBound(owner);
      const root = roots.get(owner);
      if (!root) {
        return {
          hasProfile: false,
          policyAgreed: false,
          profile: null,
          rev: 0,
          savedTotal: 0,
        };
      }
      return {
        hasProfile: Boolean(root.profile),
        policyAgreed: Boolean(root.policyVersion),
        profile: root.profile ? deepClone(root.profile) : null,
        rev: root.rev,
        savedTotal: root.savedTotal,
      };
    },
    async getSaved(owner, bouquetId) {
      assertOwnerBound(owner);
      const savedMap = savedByOwner.get(owner);
      const rec = savedMap?.get(bouquetId);
      return rec ? deepClone(rec) : null;
    },
    async page(owner, afterCursor = null, limit = 20) {
      assertOwnerBound(owner);
      const root = roots.get(owner);
      if (!root) {
        return { items: [], rev: 0, savedTotal: 0, nextCursor: null };
      }
      const savedMap = savedByOwner.get(owner) || new Map();
      const sorted = [...savedMap.values()].sort((a, b) => {
        if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        return a.bouquetId < b.bouquetId ? -1 : a.bouquetId > b.bouquetId ? 1 : 0;
      });
      let startIdx = 0;
      if (afterCursor) {
        if (typeof afterCursor.rev === 'number' && afterCursor.rev !== root.rev) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '收藏列表已更新，请从首页刷新', 'page_rev_changed');
        }
        startIdx = sorted.findIndex((item) =>
          item.savedAt < afterCursor.savedAt ||
          (item.savedAt === afterCursor.savedAt && item.bouquetId > afterCursor.bouquetId),
        );
        if (startIdx < 0) startIdx = sorted.length;
      }
      const slice = sorted.slice(startIdx, startIdx + limit).map(deepClone);
      const last = slice[slice.length - 1];
      const hasMore = startIdx + slice.length < sorted.length;
      return {
        items: slice,
        rev: root.rev,
        savedTotal: root.savedTotal,
        nextCursor: hasMore && last
          ? { rev: root.rev, savedAt: last.savedAt, bouquetId: last.bouquetId }
          : null,
      };
    },
    async mutate(owner, mutation) {
      assertOwnerBound(owner);
      return enqueueOwner(owner, async () => {
        const nowMs = clock();
        const nowIso = new Date(nowMs).toISOString();
        const root = ensureOwnerRoot(owner, nowIso);
        const savedMap = savedByOwner.get(owner);
        const opsMap = opsByOwner.get(owner);
        const undosMap = undosByOwner.get(owner);
        const ticketsMap = avatarTicketsByOwner.get(owner);

        // 1. 幂等键检查（24h 窗口，先于 rev 检查；同键不同内容返回 40902）
        const mutationId = mutation.mutationId;
        const requestHash = sha256Hex(canonicalJson({
          type: mutation.type,
          payload: mutation.payload,
        }));
        if (mutationId) {
          const existingOp = opsMap.get(mutationId);
          if (existingOp && existingOp.expiresAtMs > nowMs) {
            if (existingOp.requestHash !== requestHash) {
              throw new FloraError(ERROR_CODES.IDEMPOTENCY_CONFLICT, '重复请求标识与内容不一致', 'idempotency_mismatch');
            }
            return deepClone(existingOp.result);
          }
        }

        // 2. 乐观锁 rev 检查
        if (mutation.expectedRev !== undefined && mutation.expectedRev !== root.rev) {
          throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '数据版本已更新，请刷新后重试', 'rev_conflict');
        }

        async function assertBouquetInLiveCatalog(bouquetId) {
          if (!catalogRepo) return;
          const head = await catalogRepo.head();
          if (!head.version) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '目录尚未发布可用版本', 'catalog_empty');
          }
          const ok = await catalogRepo.contains(head.version, 'bouquet', bouquetId);
          if (!ok) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '花束不存在或已下架', 'bouquet_not_in_live');
          }
        }

        let result;
        if (mutation.type === 'saved.set') {
          const { bouquetId, saved } = mutation.payload;
          const existing = savedMap.get(bouquetId);
          if (saved) {
            if (existing) {
              // 幂等保存：不改 savedAt、不清备注
              result = {
                rev: root.rev,
                savedTotal: root.savedTotal,
                saved: true,
                record: deepClone(existing),
                undoId: null,
              };
            } else {
              await assertBouquetInLiveCatalog(bouquetId);
              if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
                throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
              }
              const record = {
                bouquetId,
                savedAt: nowIso,
                recipe: {
                  selectedPrefs: [],
                  customNote: '',
                  customGreeting: '',
                  budget: '',
                  pickupTime: '',
                },
              };
              savedMap.set(bouquetId, record);
              root.savedTotal += 1;
              root.rev += 1;
              root.updatedAt = nowIso;
              result = {
                rev: root.rev,
                savedTotal: root.savedTotal,
                saved: true,
                record: deepClone(record),
                undoId: null,
              };
            }
          } else if (!existing) {
            // 幂等删除不存在项
            result = {
              rev: root.rev,
              savedTotal: root.savedTotal,
              saved: false,
              record: null,
              undoId: null,
            };
          } else {
            savedMap.delete(bouquetId);
            root.savedTotal = Math.max(0, root.savedTotal - 1);
            root.rev += 1;
            root.updatedAt = nowIso;
            const undoId = crypto.randomUUID();
            undosMap.set(undoId, {
              undoId,
              owner,
              bouquetId,
              snapshot: deepClone(existing),
              consumed: false,
              expiresAtMs: nowMs + UNDO_TTL_MS,
            });
            result = {
              rev: root.rev,
              savedTotal: root.savedTotal,
              saved: false,
              record: null,
              undoId,
            };
          }
        } else if (mutation.type === 'saved.restore') {
          const { undoId } = mutation.payload;
          const ticket = undosMap.get(undoId);
          if (!ticket) {
            throw new FloraError(ERROR_CODES.NOT_FOUND, '撤销票据不存在或已失效', 'undo_not_found');
          }
          if (ticket.owner !== owner) {
            throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用此撤销票据', 'undo_wrong_owner');
          }
          if (ticket.consumed) {
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已使用', 'undo_already_consumed');
          }
          if (ticket.expiresAtMs <= nowMs) {
            undosMap.delete(undoId);
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '撤销票据已过期', 'undo_expired');
          }
          if (savedMap.has(ticket.bouquetId)) {
            ticket.consumed = true;
            throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '该花束已被重新收藏，无法撤销', 'undo_overwritten');
          }
          await assertBouquetInLiveCatalog(ticket.bouquetId);
          if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
            throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
          }
          ticket.consumed = true;
          const restored = deepClone(ticket.snapshot);
          savedMap.set(ticket.bouquetId, restored);
          root.savedTotal += 1;
          root.rev += 1;
          root.updatedAt = nowIso;
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            record: deepClone(restored),
          };
        } else if (mutation.type === 'recipe.put') {
          const { bouquetId, recipe, addIfMissing } = mutation.payload;
          let existing = savedMap.get(bouquetId);
          if (!existing) {
            if (!addIfMissing) {
              throw new FloraError(ERROR_CODES.NOT_FOUND, '请先收藏该花束再保存配方备注', 'saved_record_missing');
            }
            await assertBouquetInLiveCatalog(bouquetId);
            if (root.savedTotal >= MAX_SAVED_BOUQUETS) {
              throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '收藏数量已达 200 束上限', 'saved_limit_200');
            }
            existing = {
              bouquetId,
              savedAt: nowIso,
              recipe: deepClone(recipe),
            };
            savedMap.set(bouquetId, existing);
            root.savedTotal += 1;
          } else {
            existing.recipe = deepClone(recipe);
          }
          root.rev += 1;
          root.updatedAt = nowIso;
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            record: deepClone(existing),
          };
        } else if (mutation.type === 'profile.put') {
          const { nickname, avatarKey, city, bio, policyVersion } = mutation.payload;
          if (avatarKey.startsWith('cloud://')) {
            const owned = [...ticketsMap.values()].find(t => t.status === 'committed' && t.fileId === avatarKey);
            if (!owned) throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用该头像');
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
          result = {
            rev: root.rev,
            savedTotal: root.savedTotal,
            hasProfile: true,
            policyAgreed: Boolean(root.policyVersion),
            profile: deepClone(root.profile),
            previousAvatarKey: previousAvatar !== avatarKey ? previousAvatar : '',
          };
        } else if (mutation.type === 'profile.clear') {
          const previousAvatar = root.profile?.avatarKey || '';
          root.profile = null;
          root.rev += 1;
          root.updatedAt = nowIso;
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
          ticketsMap.set(ticketId, { ...meta, ticketId, fileId, stagingFileId, expiresAtMs, status: 'pending' });
          result = { ticketId, fileId, stagingFileId, expiresAt: new Date(expiresAtMs).toISOString() };
        } else if (mutation.type.startsWith('avatar.ticket.')) {
          const { ticketId } = mutation.payload;
          result = transition(ticketsMap.get(ticketId), mutation, clock());
          ticketsMap.set(ticketId, result);
        } else {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的写操作类型', 'unknown_mutation');
        }

        if (result.previousAvatarKey?.startsWith('cloud://')) {
          const old = [...ticketsMap.values()].find(t => t.fileId === result.previousAvatarKey);
          if (old) old.status = 'revoked';
        }
        if (mutationId) {
          opsMap.set(mutationId, {
            mutationId,
            requestHash,
            result: deepClone(result),
            expiresAtMs: nowMs + IDEMPOTENCY_TTL_MS,
          });
        }
        return deepClone(result);
      });
    },
  };
}
