import { checkPlan, freezePlan, inspectObject, objectDigest, verifyClosure } from './release-integrity.mjs';
import { mapWithConcurrency } from './concurrency.mjs';
import { ERROR_CODES, FloraError } from './errors.mjs';
import {
  OBJECT_KEY_REGEX,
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
 * - 状态机：plan → upload(staging) → seal(核验全部对象真实 SHA-256 与闭包后晋升 public + 写 ready) → activate(单事务 CAS expectedEpoch) / rollback(递增 epoch) / status；
 * - 业务内容一致（相同 version 且已为当前 live）直接 no-op，不增加 epoch。
 */

const ALLOWED_CONTENT_TYPES = new Set(['application/json', 'image/webp', 'image/jpeg']);
const SEAL_CONCURRENCY = 16;

export function createPublishService({ catalogRepo, objectStore, envId, onHeadCommitted }) {
  function assertTargetEnv(inputEnv) {
    if (typeof inputEnv !== 'string' || !inputEnv.trim()) {
      throw new FloraError(ERROR_CODES.BAD_REQUEST, '缺少目标环境标识', 'missing_env');
    }
    if (!envId?.trim() || inputEnv !== envId) {
      throw new FloraError(ERROR_CODES.FORBIDDEN, '目标环境与当前发布端不匹配', 'env_mismatch');
    }
  }

  return {
    async plan(input = {}) {
      assertAllowedKeys(input, [
        'env', 'version', 'expectedEpoch', 'manifestKey', 'firstKey', 'petDigest',
        'approvalDigest', 'speciesN', 'bouquetN', 'minSchema', 'objects', 'members',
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
      if (!Array.isArray(input.objects) || input.objects.length === 0) {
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
        const bytes = assertNonNegativeInt(obj.bytes, 'object.bytes', 20 * 1024 * 1024);
        if (!ALLOWED_CONTENT_TYPES.has(obj.contentType)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '不支持的对象 MIME 类型', 'bad_content_type');
        }
        const expectedPrefix = `objects/${sha}.`;
        if (!obj.key.startsWith(expectedPrefix)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键与内容摘要不一致', 'key_sha_mismatch');
        }
        return { key: obj.key, sha256: sha, bytes, contentType: obj.contentType };
      });

      const members = input.members || {};
      assertAllowedKeys(members, ['bouquets', 'species'], 'plan.members');
      const bouquets = Array.isArray(members.bouquets) ? members.bouquets : [];
      const species = Array.isArray(members.species) ? members.species : [];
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
      const existing = await catalogRepo.release(version);
      if (existing) checkPlan(existing, frozen.planDigest);
      if (head.version === version) {
        checkPlan(existing, frozen.planDigest);
        return { noOp: true, epoch: head.epoch, version, missingObjects: [], existingCount: validatedObjects.length };
      }
      const diff = await objectStore.plan(validatedObjects);
      await catalogRepo.stage({ ...frozen, bouquets, species });

      return {
        noOp: false,
        epoch: head.epoch,
        version,
        missingObjects: diff.missing,
        existingCount: diff.existing.length,
      };
    },

    async seal(input = {}) {
      assertAllowedKeys(input, ['env', 'version', 'objects'], 'admin.seal.input');
      assertTargetEnv(input.env);
      const version = assertSha256(input.version, 'version');
      if (!Array.isArray(input.objects) || input.objects.length === 0) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '待封存对象清单不能为空', 'empty_seal_objects');
      }

      const rel = await catalogRepo.release(version);
      if (!rel) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '待封存版本不存在', 'release_not_found');
      }
      if (rel.state === 'revoked') {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '已撤销版本不可封存', 'release_revoked');
      }

      // 先校验全部对象结构合法性，避免并发中途出现非法键
      for (const obj of input.objects) {
        assertAllowedKeys(obj, ['key', 'sha256', 'bytes', 'contentType'], 'seal.object');
        if (!OBJECT_KEY_REGEX.test(obj.key || '')) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '对象键不合法', 'bad_object_key');
        }
        assertSha256(obj.sha256, 'seal.object.sha256');
        assertNonNegativeInt(obj.bytes, 'seal.object.bytes', 20 * 1024 * 1024);
      }

      const objects = input.objects;
      if (!rel.planDigest || rel.objectDigest !== objectDigest(objects) || !rel.membersReady) {
        throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '封存清单与冻结计划不一致或成员未就绪');
      }
      // No public writes until every object and reference has passed.
      const docs = new Map();
      const missing = [];
      await mapWithConcurrency(objects, SEAL_CONCURRENCY, async obj => {
        const present = await objectStore.getPublic(obj.key);
        const entry = present || await objectStore.verifyStaging(obj.key, obj.sha256, obj.bytes);
        const doc = inspectObject(obj, entry);
        if (doc) docs.set(obj.key, doc);
        if (!present) missing.push(obj);
      });
      const members = verifyClosure(rel, objects, docs);
      let promotedObjects = 0;
      await mapWithConcurrency(missing, SEAL_CONCURRENCY, async obj => {
        const result = await objectStore.promoteToPublic(obj.key, obj);
        if (result.promoted) promotedObjects += 1;
      });
      await mapWithConcurrency(objects, SEAL_CONCURRENCY, async obj => {
        inspectObject(obj, await objectStore.getPublic(obj.key));
      });
      const skippedObjects = objects.length - promotedObjects;
      const sealed = await catalogRepo.seal(version, rel.planDigest, members);
      return {
        version: sealed.version,
        state: sealed.state,
        verifiedObjects: input.objects.length,
        promotedObjects,
        skippedObjects,
      };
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
      if (!result.noOp && typeof onHeadCommitted === 'function') {
        try {
          await onHeadCommitted(result);
        } catch {
          // 缓存投影失败仅延后可见性，绝不反向修改数据库 head
        }
      }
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
      return {
        env: envId || input.env,
        head,
        release,
      };
    },
  };
}
