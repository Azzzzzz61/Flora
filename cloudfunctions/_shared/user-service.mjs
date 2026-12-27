import crypto from 'node:crypto';
import { ERROR_CODES, FloraError } from './errors.mjs';
import {
  AVATAR_TICKET_TTL_MS,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_DIM,
  PRESET_AVATAR_KEYS,
  assertAllowedKeys,
  assertNonNegativeInt,
  assertSafeId,
  assertUuid,
  canonicalJson,
  isPlainObject,
  isValidCloudAvatarFileId,
  validateAvatarKeyForProfile,
  validateCity,
  validateRecipePrefs,
  validateSafeText,
} from './validation.mjs';

/**
 * 私有用户读写领域服务（供 cloudfunctions/flora-user 独占调用）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.2 & §4：
 * - 身份仅认云函数同步取得的 `OPENID` 与 `APPID`，绝不信任 event/headers/缓存；
 * - 持久化按 owner 限流：读 60/分、写 20/分、头像 5/时；
 * - 收藏上限 200、幂等键 24h、乐观锁 rev、60s 单次撤销票据；
 * - 头像 prepare → finish 校验所有权、类型、像素、大小，隔离临时与正式私有桶。
 */

const READ_LIMIT_PER_MIN = 60;
const WRITE_LIMIT_PER_MIN = 20;
const AVATAR_LIMIT_PER_HOUR = 5;
const DEFAULT_SAVED_PAGE_LIMIT = 20;
const MAX_SAVED_PAGE_LIMIT = 50;
const POLICY_VERSION_REGEX = /^v[0-9]+(?:\.[0-9]+){0,2}$/;
const MAX_SAVED_CURSOR_LENGTH = 512;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function encodeSavedCursor(cursor) {
  if (!cursor) return null;
  return Buffer.from(
    canonicalJson({
      rev: cursor.rev,
      savedAt: cursor.savedAt,
      bouquetId: cursor.bouquetId,
    }),
    'utf8',
  ).toString('base64url');
}

function decodeSavedCursor(rawCursor) {
  if (typeof rawCursor !== 'string' || rawCursor.length === 0 || rawCursor.length > MAX_SAVED_CURSOR_LENGTH) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法', 'cursor_bad_length');
  }
  if (!BASE64URL_REGEX.test(rawCursor)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标格式不合法', 'cursor_bad_charset');
  }
  let parsed;
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
    parsed = JSON.parse(decoded);
  } catch {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标解析失败', 'cursor_parse_error');
  }
  if (!isPlainObject(parsed)) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标结构不合法', 'cursor_not_object');
  }
  assertAllowedKeys(parsed, ['rev', 'savedAt', 'bouquetId'], 'user.saved.page.cursor');
  const rev = assertNonNegativeInt(parsed.rev, 'cursor.rev');
  const savedAt = validateSafeText(parsed.savedAt, { min: 20, max: 32, label: 'cursor.savedAt', required: true });
  if (!ISO_UTC_REGEX.test(savedAt) || !Number.isFinite(Date.parse(savedAt))) {
    throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页游标时间格式不合法', 'cursor_bad_iso');
  }
  const bouquetId = assertSafeId(parsed.bouquetId, 'cursor.bouquetId');
  return { rev, savedAt, bouquetId };
}

function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  return null;
}

export function createUserService({
  userRepo,
  objectStore,
  rateLimiter,
  envId = 'flora-test',
  privateBucket = 'flora-private',
  clock = () => Date.now(),
}) {
  async function consumeRead(owner) {
    if (rateLimiter) {
      await rateLimiter.checkAndConsume(owner, 'read', READ_LIMIT_PER_MIN, 60 * 1000);
    }
  }

  async function consumeWrite(owner) {
    if (rateLimiter) {
      await rateLimiter.checkAndConsume(owner, 'write', WRITE_LIMIT_PER_MIN, 60 * 1000);
    }
  }

  async function consumeAvatar(owner) {
    if (rateLimiter) {
      await rateLimiter.checkAndConsume(owner, 'avatar', AVATAR_LIMIT_PER_HOUR, 60 * 60 * 1000);
    }
  }

  return {
    async me(owner, input = {}) {
      assertAllowedKeys(input, [], 'user.me.input');
      await consumeRead(owner);
      return userRepo.read(owner);
    },

    async savedPage(owner, input = {}) {
      assertAllowedKeys(input, ['cursor', 'limit'], 'user.saved.page.input');
      await consumeRead(owner);
      const limit = input.limit === undefined
        ? DEFAULT_SAVED_PAGE_LIMIT
        : assertNonNegativeInt(input.limit, 'limit', MAX_SAVED_PAGE_LIMIT);
      if (limit < 1) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '分页大小必须大于 0', 'bad_limit');
      }
      let cursor = null;
      if (input.cursor !== undefined && input.cursor !== null && input.cursor !== '') {
        cursor = decodeSavedCursor(input.cursor);
      }
      const page = await userRepo.page(owner, cursor, limit);
      return {
        ...page,
        nextCursor: page.nextCursor ? encodeSavedCursor(page.nextCursor) : null,
      };
    },

    async savedGet(owner, input = {}) {
      assertAllowedKeys(input, ['bouquetId'], 'user.saved.get.input');
      await consumeRead(owner);
      const bouquetId = assertSafeId(input.bouquetId, 'bouquetId');
      const record = await userRepo.getSaved(owner, bouquetId);
      return { bouquetId, saved: Boolean(record), record };
    },

    async savedSet(owner, { input = {}, mutationId, expectedRev }) {
      assertAllowedKeys(input, ['bouquetId', 'saved'], 'user.saved.set.input');
      await consumeWrite(owner);
      const safeMutationId = assertUuid(mutationId, 'mutationId');
      const safeExpectedRev = expectedRev === undefined ? undefined : assertNonNegativeInt(expectedRev, 'expectedRev');
      const bouquetId = assertSafeId(input.bouquetId, 'bouquetId');
      if (typeof input.saved !== 'boolean') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '收藏目标状态必须为布尔值', 'saved_not_bool');
      }
      return userRepo.mutate(owner, {
        type: 'saved.set',
        mutationId: safeMutationId,
        expectedRev: safeExpectedRev,
        payload: { bouquetId, saved: input.saved },
      });
    },

    async savedRestore(owner, { input = {}, mutationId, expectedRev }) {
      assertAllowedKeys(input, ['undoId'], 'user.saved.restore.input');
      await consumeWrite(owner);
      const safeMutationId = assertUuid(mutationId, 'mutationId');
      const safeExpectedRev = expectedRev === undefined ? undefined : assertNonNegativeInt(expectedRev, 'expectedRev');
      const undoId = assertUuid(input.undoId, 'undoId');
      return userRepo.mutate(owner, {
        type: 'saved.restore',
        mutationId: safeMutationId,
        expectedRev: safeExpectedRev,
        payload: { undoId },
      });
    },

    async recipePut(owner, { input = {}, mutationId, expectedRev }) {
      assertAllowedKeys(
        input,
        ['bouquetId', 'selectedPrefs', 'customNote', 'customGreeting', 'budget', 'pickupTime', 'addIfMissing'],
        'user.recipe.put.input',
      );
      await consumeWrite(owner);
      const safeMutationId = assertUuid(mutationId, 'mutationId');
      const safeExpectedRev = expectedRev === undefined ? undefined : assertNonNegativeInt(expectedRev, 'expectedRev');
      const bouquetId = assertSafeId(input.bouquetId, 'bouquetId');
      if (input.addIfMissing !== undefined && typeof input.addIfMissing !== 'boolean') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, 'addIfMissing 必须为布尔值', 'bad_addIfMissing');
      }
      const recipe = {
        selectedPrefs: validateRecipePrefs(input.selectedPrefs),
        customNote: validateSafeText(input.customNote, { min: 0, max: 200, label: 'customNote' }),
        customGreeting: validateSafeText(input.customGreeting, { min: 0, max: 120, label: 'customGreeting' }),
        budget: validateSafeText(input.budget, { min: 0, max: 24, label: 'budget' }),
        pickupTime: validateSafeText(input.pickupTime, { min: 0, max: 40, label: 'pickupTime' }),
      };
      return userRepo.mutate(owner, {
        type: 'recipe.put',
        mutationId: safeMutationId,
        expectedRev: safeExpectedRev,
        payload: { bouquetId, recipe, addIfMissing: Boolean(input.addIfMissing) },
      });
    },

    async profilePut(owner, { input = {}, mutationId, expectedRev }) {
      assertAllowedKeys(input, ['nickname', 'avatarKey', 'city', 'bio', 'policyAgreed', 'policyVersion'], 'user.profile.put.input');
      await consumeWrite(owner);
      const safeMutationId = assertUuid(mutationId, 'mutationId');
      const safeExpectedRev = expectedRev === undefined ? undefined : assertNonNegativeInt(expectedRev, 'expectedRev');
      const nickname = validateSafeText(input.nickname, { min: 1, max: 16, label: 'nickname', required: true });
      const bio = validateSafeText(input.bio, { min: 0, max: 36, label: 'bio' });
      const city = validateCity(input.city);
      const avatarKey = validateAvatarKeyForProfile(input.avatarKey, { envId, privateBucket });

      let policyVersion = '';
      if (input.policyAgreed === true) {
        const rawVer = typeof input.policyVersion === 'string' && input.policyVersion.trim()
          ? input.policyVersion.trim()
          : 'v1.0';
        if (!POLICY_VERSION_REGEX.test(rawVer)) {
          throw new FloraError(ERROR_CODES.BAD_REQUEST, '协议版本号格式不合法', 'bad_policy_version');
        }
        policyVersion = rawVer;
      } else if (input.policyAgreed !== undefined && input.policyAgreed !== false) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '协议勾选字段必须为布尔值', 'bad_policy_bool');
      }

      if (avatarKey && !PRESET_AVATAR_KEYS.includes(avatarKey)) {
        await userRepo.mutate(owner, {
          type: 'avatar.verifyOwner',
          payload: { fileId: avatarKey },
        });
      }

      const res = await userRepo.mutate(owner, {
        type: 'profile.put',
        mutationId: safeMutationId,
        expectedRev: safeExpectedRev,
        payload: { nickname, avatarKey, city, bio, policyVersion },
      });

      // 替换成功后清理无引用旧私有头像对象
      if (
        res.previousAvatarKey &&
        isValidCloudAvatarFileId(res.previousAvatarKey, { envId, privateBucket }) &&
        objectStore?.deletePrivateObject
      ) {
        await objectStore.deletePrivateObject(res.previousAvatarKey).catch(() => {});
      }

      const { previousAvatarKey: _ignored, ...publicResult } = res;
      return publicResult;
    },

    async profileClear(owner, { input = {}, mutationId, expectedRev }) {
      assertAllowedKeys(input, [], 'user.profile.clear.input');
      await consumeWrite(owner);
      const safeMutationId = assertUuid(mutationId, 'mutationId');
      const safeExpectedRev = expectedRev === undefined ? undefined : assertNonNegativeInt(expectedRev, 'expectedRev');
      const res = await userRepo.mutate(owner, {
        type: 'profile.clear',
        mutationId: safeMutationId,
        expectedRev: safeExpectedRev,
        payload: {},
      });
      if (
        res.previousAvatarKey &&
        isValidCloudAvatarFileId(res.previousAvatarKey, { envId, privateBucket }) &&
        objectStore?.deletePrivateObject
      ) {
        await objectStore.deletePrivateObject(res.previousAvatarKey).catch(() => {});
      }
      const { previousAvatarKey: _ignored, ...publicResult } = res;
      return publicResult;
    },

    async avatarPrepare(owner, { input = {} }) {
      assertAllowedKeys(input, ['mimeType', 'bytes'], 'user.avatar.prepare.input');
      await consumeAvatar(owner);
      if (input.mimeType !== 'image/jpeg' && input.mimeType !== 'image/png') {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像仅支持 JPEG 或 PNG 格式', 'bad_avatar_mime');
      }
      const bytes = assertNonNegativeInt(input.bytes, 'bytes', MAX_AVATAR_BYTES);
      if (bytes < 16) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件大小不合法', 'avatar_too_small');
      }
      const ticketId = crypto.randomUUID();
      const ownerRand = crypto.randomBytes(16).toString('hex');
      const objRand = crypto.randomBytes(16).toString('hex');
      const stagingFileId = `cloud://${envId}.${privateBucket}/private/avatars-staging/${ownerRand}/${objRand}.tmp`;
      const fileId = `cloud://${envId}.${privateBucket}/private/avatars/${ownerRand}/${objRand}.jpg`;
      const expiresAtMs = clock() + AVATAR_TICKET_TTL_MS;

      const created = await userRepo.mutate(owner, {
        type: 'avatar.ticket.create',
        payload: { ticketId, fileId, stagingFileId, expiresAtMs },
      });

      return {
        ticketId: created.ticketId,
        uploadTarget: created.stagingFileId,
        maxBytes: MAX_AVATAR_BYTES,
        allowedMimeTypes: ['image/jpeg', 'image/png'],
        expiresAt: created.expiresAt,
      };
    },

    async avatarFinish(owner, { input = {} }) {
      assertAllowedKeys(input, ['ticketId'], 'user.avatar.finish.input');
      await consumeAvatar(owner);
      const ticketId = assertUuid(input.ticketId, 'ticketId');

      const committed = await userRepo.mutate(owner, {
        type: 'avatar.ticket.commit',
        payload: { ticketId },
      });

      if (!objectStore?.getPrivateObject) {
        throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '头像存储服务暂不可用', 'avatar_store_unavailable');
      }
      const staged = await objectStore.getPrivateObject(committed.stagingFileId);
      if (!staged) {
        throw new FloraError(ERROR_CODES.NOT_FOUND, '未找到已上传的头像临时文件', 'avatar_staging_missing');
      }
      if (staged.owner && staged.owner !== owner) {
        throw new FloraError(ERROR_CODES.FORBIDDEN, '无权使用他人上传的头像对象', 'avatar_owner_mismatch');
      }
      if (staged.bytes.length > MAX_AVATAR_BYTES || staged.bytes.length < 16) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件大小超出限制', 'avatar_bytes_invalid');
      }
      const realMime = detectImageType(staged.bytes);
      if (!realMime) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像文件不是有效的 JPEG 或 PNG 图片', 'avatar_magic_invalid');
      }
      if (staged.width > MAX_AVATAR_DIM || staged.height > MAX_AVATAR_DIM) {
        throw new FloraError(ERROR_CODES.BAD_REQUEST, '头像图片尺寸超出 2048px 上限', 'avatar_dim_exceeded');
      }

      // 冻结至最终私有头像桶，并清理临时上传文件
      await objectStore.putPrivateObject(committed.fileId, staged.bytes, {
        owner,
        contentType: 'image/jpeg',
        width: Math.min(staged.width || 512, 512),
        height: Math.min(staged.height || 512, 512),
        frozen: true,
      });
      if (objectStore.deletePrivateObject) {
        await objectStore.deletePrivateObject(committed.stagingFileId).catch(() => {});
      }

      return {
        avatarKey: committed.fileId,
        frozen: true,
      };
    },
  };
}
