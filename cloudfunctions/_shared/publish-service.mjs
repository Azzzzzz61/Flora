import { BATCH_LIMIT, BYTE_LIMIT, PLAN_PART_SIZE, advanceCleanup, cleanupEvidence, closureFromProgress, initialProgress,
  markBatch, prepareInventory, progressOf, readBatch, storeEvidence } from './publish-batches.mjs';
import { checkPlan, freezePlan, inspectObject, objectDigest } from './release-integrity.mjs';
import { mapWithConcurrency, storageConcurrency } from './concurrency.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';
import {
  OBJECT_KEY_REGEX, canonicalJson, sha256Hex,
  assertAllowedKeys,
  assertNonNegativeInt,
  assertSafeId,
  assertSha256,
} from './validation-core.mjs';

/**
 * 受控发布管理领域服务（供 cloudfunctions/flora-catalog-publish 独占调用）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.2 & §3.3：
 * - 物理独立入口 + 运维 IAM 身份校验（绝不靠 event.admin 提权）；
 * - 状态机：plan → probe → upload(staging) → promote → seal(闭包与原子激活) → cleanup；
 * - 业务内容一致（相同 version 且已为当前 live）直接 no-op，不增加 epoch。
 */

const ALLOWED_CONTENT_TYPES = new Set(['application/json', 'image/webp', 'image/jpeg']);

export function createPublishService({ catalogRepo, objectStore, envId, onHeadCommitted }) {
  function assertTargetEnv(inputEnv) {
    if (typeof inputEnv !== 'string' || !inputEnv.trim()) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '缺少目标环境标识', 'missing_env');
    }
    if (!envId?.trim() || inputEnv !== envId) {
      throw new FloraError(ERROR_CODES.FORBIDDEN, '目标环境与当前发布端不匹配', 'env_mismatch');
    }
  }

  const concurrency = storageConcurrency(objectStore?.storageConcurrency);

  function assertPublishing(rel, epoch, expectedEpoch, planDigest) {
    checkPlan(rel, planDigest);
    if (!['staging','committed'].includes(rel.state) || (!catalogRepo.stageMembers && !rel.membersReady) || epoch !== expectedEpoch) {
      throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '计划未就绪或代际已变更');
    }
  }

  async function notifyHead(result) {
    if (!result.noOp && typeof onHeadCommitted === 'function') {
      try { await onHeadCommitted(result); } catch { /* 缓存投影失败不反向修改 head */ }
    }
  }

  function checkPart(part) {
    assertAllowedKeys(part, ['objects', 'members']);
    assertAllowedKeys(part.members, ['bouquets', 'species']);
    for (const list of [part.objects, part.members.bouquets, part.members.species]) {
      if (!Array.isArray(list) || list.length > PLAN_PART_SIZE) throw new FloraError(ERROR_CODES.BAD_REQUEST);
    }
    for (const o of part.objects) assertAllowedKeys(o, ['key','sha256','bytes','contentType'], 'part.object');
    for (const b of part.members.bouquets) assertAllowedKeys(b, ['id','detailKey','materialType','petSafe'], 'part.bouquet');
    for (const s of part.members.species) assertAllowedKeys(s, ['id','detailKey','petSafe'], 'part.species');
    return sha256Hex(canonicalJson(part));
  }

  async function batch(input, action) {
    assertAllowedKeys(input, ['env', 'version', 'expectedEpoch', 'planDigest', 'offset', 'limit'], 'admin.' + action);
    assertTargetEnv(input.env);
    const version = assertSha256(input.version, 'version');
    const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
    const offset = assertNonNegativeInt(input.offset, 'offset');
    const limit = input.limit === undefined ? BATCH_LIMIT : input.limit;
    if (!Number.isSafeInteger(limit)) throw new FloraError(ERROR_CODES.BAD_REQUEST);
    const rel = await catalogRepo.release(version);
    checkPlan(rel, input.planDigest === undefined ? rel?.planDigest : assertSha256(input.planDigest));
    const head = await catalogRepo.head();
    const cleanup = action === 'cleanup';
    if (cleanup) {
      if (rel.state !== 'committed' || head.version !== version || head.epoch !== expectedEpoch) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
      }
    } else {
      if (head.version === version) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
      assertPublishing(rel, head.epoch, expectedEpoch, rel.planDigest);
    }
    const p = progressOf(rel, cleanup ? rel.promotion?.epoch : expectedEpoch);
    if (cleanup && (offset > p.cleanupOffset || p.bits.includes('0'))) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
    const { slice, shards, members } = await readBatch(catalogRepo, p, offset, Math.min(BATCH_LIMIT, Math.max(1, limit)));
    const totalObjects = p.bits.length;
    const store = objectStore.forBatch?.() ?? objectStore;
    return { rel, slice, shards, members, store, expectedEpoch, info: { version, totalObjects, offset, processed: slice.length } };
  }

  return {
    async planPart(input = {}) {
      assertAllowedKeys(input, ['env','version','expectedEpoch','part']);
      assertTargetEnv(input.env);
      const version = assertSha256(input.version, 'version');
      const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
      if (!catalogRepo.putPage || (await catalogRepo.head()).epoch !== expectedEpoch) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
      const hash = checkPart(input.part);
      await catalogRepo.putPage(hash, input.part);
      return { version, hash };
    },

    async plan(input = {}) {
      assertAllowedKeys(input, [
        'env', 'version', 'expectedEpoch', 'manifestKey', 'firstKey', 'petDigest',
        'approvalDigest', 'speciesN', 'bouquetN', 'minSchema', 'objects', 'members', 'parts',
      ], 'admin.plan.input');
      assertTargetEnv(input.env);
      const version = assertSha256(input.version, 'version');
      const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
      const petDigest = assertSha256(input.petDigest, 'petDigest');
      const approvalDigest = assertSha256(input.approvalDigest, 'approvalDigest');
      const speciesN = assertNonNegativeInt(input.speciesN, 'speciesN', 100000);
      const bouquetN = assertNonNegativeInt(input.bouquetN, 'bouquetN', 100000);
      const minSchema = input.minSchema === undefined ? 1 : assertNonNegativeInt(input.minSchema, 'minSchema', 100);

      if (!OBJECT_KEY_REGEX.test(input.manifestKey || '') || !OBJECT_KEY_REGEX.test(input.firstKey || '')) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '清单或首屏对象键不合法', 'invalid_manifest_key');
      }
      if (input.parts !== undefined) {
        if (!catalogRepo.getPage || input.objects !== undefined || input.members !== undefined ||
            !Array.isArray(input.parts) || !input.parts.length || input.parts.length > 25) throw new FloraError(ERROR_CODES.BAD_REQUEST);
        const parts = await mapWithConcurrency(input.parts, 6, async hash => {
          const part = await catalogRepo.getPage(assertSha256(hash));
          if (checkPart(part) !== hash) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
          return part;
        });
        input = { ...input, objects: parts.flatMap(p => p.objects), members: {
          bouquets: parts.flatMap(p => p.members.bouquets), species: parts.flatMap(p => p.members.species),
        } };
      }
      if (!Array.isArray(input.objects) || !input.objects.length || input.objects.length > 50000) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '发布对象列表不能为空', 'empty_objects');
      }

      const head = await catalogRepo.head();
      if (head.epoch !== expectedEpoch) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '当前发布代际与预期不符', 'epoch_mismatch');
      }

      const validatedObjects = input.objects.map((obj) => {
        assertAllowedKeys(obj, ['key', 'sha256', 'bytes', 'contentType'], 'plan.object');
        if (!OBJECT_KEY_REGEX.test(obj.key)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键不合法', 'bad_object_key');
        }
        const sha = assertSha256(obj.sha256, 'object.sha256');
        const bytes = assertNonNegativeInt(obj.bytes, 'object.bytes', BYTE_LIMIT);
        if (!ALLOWED_CONTENT_TYPES.has(obj.contentType)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的对象 MIME 类型', 'bad_content_type');
        }
        const expectedPrefix = `objects/${sha}.`;
        if (!obj.key.startsWith(expectedPrefix)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键与内容摘要不一致', 'key_sha_mismatch');
        }
        return { key: obj.key, sha256: sha, bytes, contentType: obj.contentType };
      });

      const members = input.members ?? {};
      assertAllowedKeys(members, ['bouquets', 'species'], 'plan.members');
      if ((members.bouquets !== undefined && !Array.isArray(members.bouquets)) ||
          (members.species !== undefined && !Array.isArray(members.species))) throw new FloraError(ERROR_CODES.BAD_REQUEST);
      const bouquets = members.bouquets ?? [];
      const species = members.species ?? [];
      if (bouquets.length !== bouquetN || species.length !== speciesN) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '成员列表计数与声明不符', 'member_count_mismatch');
      }
      for (const b of bouquets) {
        assertAllowedKeys(b, ['id', 'detailKey', 'materialType', 'petSafe'], 'plan.members.bouquet');
        assertSafeId(b.id, 'bouquet.id');
        if (!OBJECT_KEY_REGEX.test(b.detailKey)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '花束详情键不合法', 'bad_detail_key');
        if (b.materialType !== 'fresh' && b.materialType !== 'dried-preserved') {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '非法花束材质类型', 'bad_material_type');
        }
        if (typeof b.petSafe !== 'boolean' || (b.petSafe && b.materialType !== 'fresh')) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '养宠标记与材质冲突', 'bad_petsafe');
        }
      }
      for (const s of species) {
        assertAllowedKeys(s, ['id', 'detailKey', 'petSafe'], 'plan.members.species');
        assertSafeId(s.id, 'species.id');
        if (!OBJECT_KEY_REGEX.test(s.detailKey)) throw new FloraError(ERROR_CODES.BAD_REQUEST, '单花详情键不合法', 'bad_detail_key');
        if (typeof s.petSafe !== 'boolean') throw new FloraError(ERROR_CODES.BAD_REQUEST, '单花养宠标记必须为布尔值', 'bad_petsafe');
      }

      const frozen = freezePlan({ version, manifestKey: input.manifestKey, firstKey: input.firstKey,
        petDigest, approvalDigest, speciesN, bouquetN, minSchema }, validatedObjects, { bouquets, species });
      const jsonBytes = validatedObjects.reduce((sum, o) => sum + (o.key.endsWith('.json') ? o.bytes : 0), 0);
      if (jsonBytes > 96 * 1024 * 1024) throw new FloraError(ERROR_CODES.LIMIT_EXCEEDED, '目录元数据超出预算');
      const existing = await catalogRepo.release(version);
      if (existing) checkPlan(existing, frozen.planDigest);
      const totalObjects = validatedObjects.length;
      const base = { epoch: head.epoch, version, totalObjects, planDigest: frozen.planDigest };
      if (head.version === version) {
        checkPlan(existing, frozen.planDigest);
        const cleanupOffset = existing.promotion?.format === 2
          ? progressOf(existing, existing.promotion.epoch).cleanupOffset : totalObjects;
        return { ...base, noOp: true, cleanupOffset };
      }
      const staged = await catalogRepo.stage({ ...frozen, bouquets, species });
      if (staged.state === 'ready') return { ...base, noOp: false, promoteOffset: totalObjects };
      if (!['staging','committed'].includes(staged.state)) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
      const pages = await prepareInventory(catalogRepo, validatedObjects, { bouquets, species });
      const progress = await catalogRepo.updatePromotion(version, (row, epoch) => {
        assertPublishing(row, epoch, expectedEpoch, frozen.planDigest);
        return initialProgress(row, expectedEpoch, pages, totalObjects);
      });
      const gap = progress.bits.indexOf('0');
      return { ...base, noOp: false, promoteOffset: gap < 0 ? totalObjects : gap };
    },

    async probe(input = {}) {
      const { slice, store, info } = await batch(input, 'probe');
      const diff = await store.plan(slice);
      return { ...info, missingObjects: diff.missing, existingCount: diff.existing.length };
    },

    async promote(input = {}) {
      const { rel, slice, shards, members, store, expectedEpoch, info } = await batch(input, 'promote');
      const { version, offset, processed, totalObjects } = info;
      const update = ok => catalogRepo.updatePromotion(version, (row, epoch) => {
        assertPublishing(row, epoch, expectedEpoch, rel.planDigest);
        return markBatch(row, expectedEpoch, offset, processed, ok);
      });
      // 已验区间重新验证前先撤下旧凭证。若回读发现冲突或中途失败，seal 也无法沿用旧位。
      const prior = rel.promotion.bits.slice(offset, offset + processed);
      if (prior.includes('1')) await update(false);
      const entries = [];
      const missing = [];
      await mapWithConcurrency(slice, concurrency, async (obj, i) => {
        const present = await store.getPublic(obj.key, obj.bytes);
        if (!present && prior[i] === '1') throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        const entry = present || await store.verifyStaging(obj.key, obj.sha256, obj.bytes);
        inspectObject(obj, entry);
        if (!present) missing.push({ obj, sourceBytes: entry.data });
        if (obj.key.endsWith('.json')) entries.push([offset + i, (entry.data ?? entry.bytes).toString('base64')]);
      });
      let promoted = 0;
      await mapWithConcurrency(missing, concurrency, async ({ obj, sourceBytes }) => {
        const result = await store.promoteToPublic(obj.key, obj, { knownMissing: true, sourceBytes, deferCleanup: true });
        inspectObject(obj, result.entry ?? await store.getPublic(obj.key, obj.bytes));
        if (result.promoted) promoted++;
      });
      await catalogRepo.stageMembers?.(version, members, rel.state);
      await storeEvidence(catalogRepo, rel, shards, entries);
      const progress = await update(true);
      const gap = progress.bits.indexOf('0');
      return { ...info, promoted, reused: processed - promoted,
        nextOffset: gap < 0 ? totalObjects : gap, done: gap < 0 };
    },

    async seal(input = {}) {
      assertAllowedKeys(input, ['env','version','objects','planDigest','expectedEpoch','approvalDigest'], 'admin.seal.input');
      assertTargetEnv(input.env);
      const version = assertSha256(input.version, 'version');
      const rel = await catalogRepo.release(version);
      if (!rel) throw new FloraError(ERROR_CODES.NOT_FOUND);
      checkPlan(rel, input.planDigest === undefined ? rel.planDigest : assertSha256(input.planDigest));
      if (input.objects !== undefined || input.planDigest === undefined) {
        if (!Array.isArray(input.objects) || !input.objects.length) throw new FloraError(ERROR_CODES.BAD_REQUEST);
        for (const obj of input.objects) assertAllowedKeys(obj, ['key','sha256','bytes','contentType'], 'seal.object');
        if (objectDigest(input.objects) !== rel.objectDigest) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
      }
      let activation;
      const head = await catalogRepo.head();
      if (input.expectedEpoch !== undefined || input.approvalDigest !== undefined) {
        const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
        const approvalDigest = assertSha256(input.approvalDigest, 'approvalDigest');
        if (head.epoch !== expectedEpoch || approvalDigest !== rel.approvalDigest) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        activation = { expectedEpoch, approvalDigest };
      }
      const progress = progressOf(rel, head.epoch);
      const members = await closureFromProgress(catalogRepo, rel, progress);
      const sealed = await catalogRepo.seal(version, rel.planDigest, members, activation, progress.digest);
      if (activation) await notifyHead(sealed);
      return { version: sealed.version, state: sealed.state,
        ...(activation ? { epoch: sealed.epoch, previous: sealed.previous, noOp: sealed.noOp } : {}),
        verifiedObjects: progress.bits.length, promotedObjects: 0, skippedObjects: progress.bits.length };
    },

    async cleanup(input = {}) {
      const { slice, shards, rel, store, info, expectedEpoch } = await batch(input, 'cleanup');
      await mapWithConcurrency(slice, concurrency, obj => store.deleteStaging(obj.key));
      await cleanupEvidence(catalogRepo, rel, shards, info.offset, info.offset + info.processed);
      const progress = await catalogRepo.updatePromotion(info.version, (row, epoch) => {
        checkPlan(row, rel.planDigest);
        if (epoch !== expectedEpoch) throw new FloraError(ERROR_CODES.VERSION_CONFLICT);
        return advanceCleanup(row, info.offset, info.offset + info.processed);
      });
      return { ...info, nextOffset: progress.cleanupOffset, done: progress.cleanupOffset === info.totalObjects };
    },

    async activate(input = {}) {
      assertAllowedKeys(input, ['env', 'version', 'expectedEpoch', 'approvalDigest'], 'admin.activate.input');
      assertTargetEnv(input.env);
      const version = assertSha256(input.version, 'version');
      const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
      const approvalDigest = assertSha256(input.approvalDigest, 'approvalDigest');

      const release = await catalogRepo.release(version);
      if (release?.state === 'ready' && (!release.membersReady || !release.planDigest)) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '请重新封存发布计划');
      }
      const result = await catalogRepo.activate(expectedEpoch, version, { approvalDigest });
      await notifyHead(result);
      return result;
    },

    async rollback(input = {}) {
      assertAllowedKeys(input, ['env', 'targetVersion', 'expectedEpoch'], 'admin.rollback.input');
      assertTargetEnv(input.env);
      const targetVersion = assertSha256(input.targetVersion, 'targetVersion');
      const expectedEpoch = assertNonNegativeInt(input.expectedEpoch, 'expectedEpoch');
      const result = await catalogRepo.rollback(expectedEpoch, targetVersion);
      if (typeof onHeadCommitted === 'function') {
        try {
          await onHeadCommitted(result);
        } catch {
          // 忽略缓存投影失败
        }
      }
      return result;
    },

    async status(input = {}) {
      assertAllowedKeys(input, ['env', 'version'], 'admin.status.input');
      assertTargetEnv(input.env);
      const head = await catalogRepo.head();
      const release = input.version
        ? await catalogRepo.release(assertSha256(input.version, 'version'))
        : (head.version ? await catalogRepo.release(head.version) : null);
      if (release) delete release.promotion;
      return {
        env: envId || input.env,
        head,
        release,
      };
    },
  };
}
