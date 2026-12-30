import { ERROR_CODES, FloraError, buildSafeLogEntry, createRequestId, errorEnvelope, okEnvelope } from '../_shared/errors.mjs';
import { createUserService } from '../_shared/user-service.mjs';
import { MAX_USER_REQUEST_BYTES, parseRequestEnvelope } from '../_shared/validation.mjs';

/**
 * 私有用户读写云函数 Handler（cloudfunctions/flora-user）
 *
 * 严格遵循 cloudbase-arch-contract.md §4：
 * - 在 handler 开头同步读取本次请求的身份快照，只认平台注入的 OPENID、APPID、ENV 与调用来源；
 * - 核对目标 AppID、部署环境与平台认证的小程序调用渠道，不符直接拒（不访问 DAL）；
 * - 严禁从 event、headers、实例缓存或客户端 token 恢复身份；
 * - 业务载荷拒绝身份与系统字段，网关注入的顶层 userInfo 仅校验形状后丢弃。
 */

const ALLOWED_OPS = new Set([
  'user.feedback.submit',
  'user.me',
  'user.saved.page',
  'user.saved.get',
  'user.saved.set',
  'user.saved.restore',
  'user.recipe.put',
  'user.profile.put',
  'user.avatar.prepare',
  'user.avatar.finish',
  'user.profile.clear',
]);

const BASE_ALLOWED_CHANNELS = new Set(['wx_client', 'wx_miniprogram']);
const DEVTOOLS_CHANNEL = 'wx_devtools';

function parseAndValidateSourceChannel(rawSource, allowDevtoolsChannel) {
  if (typeof rawSource !== 'string' || !rawSource.trim()) {
    throw new FloraError(ERROR_CODES.FORBIDDEN, '仅允许小程序官方通道访问用户数据', 'bad_channel:empty');
  }
  const parts = rawSource.split(',');
  if (parts.some((p) => !p.trim())) {
    throw new FloraError(ERROR_CODES.FORBIDDEN, '仅允许小程序官方通道访问用户数据', `bad_channel:${rawSource}`);
  }
  const tokens = parts.map((p) => p.trim());
  const allowed = allowDevtoolsChannel === true
    ? new Set([...BASE_ALLOWED_CHANNELS, DEVTOOLS_CHANNEL])
    : BASE_ALLOWED_CHANNELS;
  if (!tokens.every((t) => allowed.has(t))) {
    throw new FloraError(ERROR_CODES.FORBIDDEN, '仅允许小程序官方通道访问用户数据', `bad_channel:${rawSource}`);
  }
  return tokens;
}

function extractTrustedWxIdentity(
  getWXContext,
  runtimeContext,
  { expectedAppId, expectedEnvId, allowDevtoolsChannel = false },
) {
  if (typeof getWXContext !== 'function') {
    throw new FloraError(ERROR_CODES.UNAUTHORIZED, '平台身份上下文不可用', 'missing_wx_context_fn');
  }
  const wx = getWXContext(runtimeContext);
  if (!wx || typeof wx !== 'object') {
    throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'empty_wx_context');
  }
  const openId = typeof wx.OPENID === 'string' ? wx.OPENID.trim() : '';
  const appId = typeof wx.APPID === 'string' ? wx.APPID.trim() : '';
  const env = typeof wx.ENV === 'string' ? wx.ENV.trim() : '';
  const source = typeof wx.SOURCE === 'string' ? wx.SOURCE.trim() : '';

  if (!openId || !appId) {
    throw new FloraError(ERROR_CODES.UNAUTHORIZED, '未获取到可信微信用户身份', 'missing_openid_or_appid');
  }
  if (!expectedAppId || appId !== expectedAppId) {
    throw new FloraError(ERROR_CODES.FORBIDDEN, '小程序来源身份不匹配', 'appid_mismatch');
  }
  if (!expectedEnvId || env !== expectedEnvId) {
    throw new FloraError(ERROR_CODES.FORBIDDEN, '运行环境不匹配', 'env_mismatch');
  }
  parseAndValidateSourceChannel(source, allowDevtoolsChannel);
  // V2 多并发交叉核验：若运行时同时携带逐请求绑定身份，必须 100% 一致
  if (runtimeContext && 'requestOpenId' in runtimeContext && runtimeContext.requestOpenId !== openId) {
    throw new FloraError(ERROR_CODES.UNAUTHORIZED, '请求身份隔离校验失败', 'cross_request_identity_mismatch');
  }
  return { owner: openId, appId, source };
}

export function createUserHandler({
  userRepo,
  objectStore,
  rateLimiter,
  requireRateLimiter = false,
  allowCustomAvatar = false, reencodeAvatar, reviewAvatar,
  getWXContext,
  expectedAppId = 'wx4b648e2f9b410591',
  envId = 'flora-test',
  privateBucket = 'flora-private',
  privateStagingPrefix = 'private-staging',
  allowDevtoolsChannel = false,
  clock = () => Date.now(),
  logger,
} = {}) {
  const service = createUserService({
    userRepo,
    objectStore,
    rateLimiter,
    requireRateLimiter, allowCustomAvatar, reencodeAvatar, reviewAvatar,
    envId,
    privateBucket,
    privateStagingPrefix,
    clock,
  });

  return async function handleUserEvent(event, runtimeContext = {}) {
    const requestId = createRequestId();
    const startMs = Date.now();
    let op = 'unknown';

    try {
      // 1. 同步提取并校验可信微信上下文（先于一切解析与 DAL 访问）
      const { owner, source } = extractTrustedWxIdentity(getWXContext, runtimeContext, {
        expectedAppId,
        expectedEnvId: envId,
        allowDevtoolsChannel,
      });

      // 2. 严格信封、大小、深度、原型污染与禁用身份字段校验
      const req = parseRequestEnvelope(event, {
        miniProgram: true,
        allowedTopKeys: ['apiVersion', 'op', 'input', 'mutationId', 'expectedRev'],
        maxBytes: MAX_USER_REQUEST_BYTES,
        maxDepth: 5,
      });
      // 启动与收藏别名复用原读写契约。收藏仍须指定目标状态与 mutationId，避免重试时翻转。
      op = req.op === 'user.bootstrap' ? 'user.me' : req.op === 'user.saved.toggle' ? 'user.saved.set' : req.op;
      if (!ALLOWED_OPS.has(op)) {
        throw new FloraError(ERROR_CODES.FORBIDDEN, '用户入口不支持该操作', `op_not_allowed:${op}`);
      }

      let data;
      switch (op) {
        case 'user.feedback.submit':
          parseAndValidateSourceChannel(source, false);
          data = await service.submitFeedback({ openId: owner }, req.input);
          break;
        case 'user.me':
          data = await service.me(owner, req.input);
          break;
        case 'user.saved.page':
          data = await service.savedPage(owner, req.input);
          break;
        case 'user.saved.get':
          data = await service.savedGet(owner, req.input);
          break;
        case 'user.saved.set':
          data = await service.savedSet(owner, {
            input: req.input,
            mutationId: req.mutationId,
            expectedRev: req.expectedRev,
          });
          break;
        case 'user.saved.restore':
          data = await service.savedRestore(owner, {
            input: req.input,
            mutationId: req.mutationId,
            expectedRev: req.expectedRev,
          });
          break;
        case 'user.recipe.put':
          data = await service.recipePut(owner, {
            input: req.input,
            mutationId: req.mutationId,
            expectedRev: req.expectedRev,
          });
          break;
        case 'user.profile.put':
          data = await service.profilePut(owner, {
            input: req.input,
            mutationId: req.mutationId,
            expectedRev: req.expectedRev,
          });
          break;
        case 'user.avatar.prepare':
          data = await service.avatarPrepare(owner, { input: req.input });
          break;
        case 'user.avatar.finish':
          data = await service.avatarFinish(owner, { input: req.input });
          break;
        case 'user.profile.clear':
          data = await service.profileClear(owner, {
            input: req.input,
            mutationId: req.mutationId,
            expectedRev: req.expectedRev,
          });
          break;
        default:
          throw new FloraError(ERROR_CODES.FORBIDDEN, '不支持的用户操作', 'unreachable');
      }

      if (typeof logger === 'function') {
        logger(buildSafeLogEntry({
          requestId,
          op,
          code: ERROR_CODES.OK,
          durationMs: Date.now() - startMs,
          count: Array.isArray(data?.items) ? data.items.length : undefined,
        }));
      }
      return okEnvelope(data, requestId);
    } catch (error) {
      const env = errorEnvelope(error, requestId);
      if (typeof logger === 'function') {
        logger(buildSafeLogEntry({
          requestId,
          op: ALLOWED_OPS.has(op) ? op : 'unknown',
          code: env.code,
          durationMs: Date.now() - startMs,
        }));
      }
      return env;
    }
  };
}
