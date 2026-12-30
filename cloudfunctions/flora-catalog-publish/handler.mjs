import { createRuntimeVerifyAdminCaller } from '../_shared/runtime/admin-auth.mjs';
import { ERROR_CODES, FloraError, buildSafeLogEntry, createRequestId, errorEnvelope, okEnvelope } from '../_shared/errors.mjs';
import { listFeedbackAdmin, updateFeedbackAdmin } from '../_shared/feedback-admin-service.mjs';
import { createPublishService } from '../_shared/publish-service.mjs';
import { parseRequestEnvelope } from '../_shared/validation-core.mjs';

/**
 * 受控发布管理云函数 Handler（cloudfunctions/flora-catalog-publish）
 *
 * 严格遵循 cloudbase-arch-contract.md §1.2：
 * - 物理独立入口，操作名仅允许下列白名单。
 * - 仅接受平台认证的运维 IAM 调用方身份（verifyAdminCaller(context)）；
 *   严禁靠 event.admin、固定口令或客户端自报来源字符串提权。
 */

const ALLOWED_OPS = new Set([
  'feedback.admin.list',
  'feedback.admin.updateStatus',
  'catalog.admin.planPart',
  'catalog.admin.probe',
  'catalog.admin.cleanup',
  'catalog.admin.plan',
  'catalog.admin.promote',
  'catalog.admin.seal',
  'catalog.admin.activate',
  'catalog.admin.rollback',
  'catalog.admin.status',
]);

export function createPublishHandler({
  catalogRepo,
  feedbackRepo,
  objectStore,
  envId,
  verifyAdminCaller = createRuntimeVerifyAdminCaller(),
  onHeadCommitted,
  logger,
} = {}) {
  const service = createPublishService({ catalogRepo, objectStore, envId, onHeadCommitted });

  return async function handlePublishEvent(event, runtimeContext = {}) {
    const requestId = createRequestId();
    const startMs = Date.now();
    let op = 'unknown';

    try {
      // 身份校验先于一切业务与 DAL 访问；绝不读取 event.admin 或 event.token
      const callerOk = await Promise.resolve(verifyAdminCaller(runtimeContext, event));
      if (!callerOk) {
        throw new FloraError(ERROR_CODES.FORBIDDEN, '仅限授权运维通道调用发布入口', 'iam_auth_required');
      }

      const req = parseRequestEnvelope(event, {
        allowedTopKeys: ['apiVersion', 'op', 'input', 'expectedEpoch', 'proof'],
        maxBytes: 2 * 1024 * 1024, // plan 可能携带首批对象元数据清单
        maxDepth: 6,
      });
      op = req.op;
      if (!ALLOWED_OPS.has(op)) {
        throw new FloraError(ERROR_CODES.FORBIDDEN, '发布入口不支持该操作', `op_not_allowed:${op}`);
      }

      let data;
      const mergedInput = req.expectedEpoch !== undefined && req.input.expectedEpoch === undefined
        ? { ...req.input, expectedEpoch: req.expectedEpoch }
        : req.input;

      switch (op) {
        case 'feedback.admin.list':
          data = await listFeedbackAdmin({ feedbackRepo, envId }, mergedInput);
          break;
        case 'feedback.admin.updateStatus':
          data = await updateFeedbackAdmin({ feedbackRepo, envId }, mergedInput);
          break;
        case 'catalog.admin.planPart':
          data = await service.planPart(mergedInput);
          break;
        case 'catalog.admin.probe':
          data = await service.probe(mergedInput);
          break;
        case 'catalog.admin.cleanup':
          data = await service.cleanup(mergedInput);
          break;
        case 'catalog.admin.plan':
          data = await service.plan(mergedInput);
          break;
        case 'catalog.admin.promote':
          data = await service.promote(mergedInput);
          break;
        case 'catalog.admin.seal':
          data = await service.seal(mergedInput);
          break;
        case 'catalog.admin.activate':
          data = await service.activate(mergedInput);
          break;
        case 'catalog.admin.rollback':
          data = await service.rollback(mergedInput);
          break;
        case 'catalog.admin.status':
          data = await service.status(mergedInput);
          break;
        default:
          throw new FloraError(ERROR_CODES.FORBIDDEN, '不支持的发布操作', 'unreachable');
      }

      if (typeof logger === 'function') {
        logger(buildSafeLogEntry({
          requestId,
          op,
          code: ERROR_CODES.OK,
          durationMs: Date.now() - startMs,
          version: data?.version || data?.head?.version,
          epoch: data?.epoch ?? data?.head?.epoch,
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
