import { createCatalogService } from '../_shared/catalog-service.mjs';
import { ERROR_CODES, FloraError, buildSafeLogEntry, createRequestId, errorEnvelope, okEnvelope } from '../_shared/errors.mjs';
import { parseRequestEnvelope } from '../_shared/validation-core.mjs';

/**
 * 公开只读目录云函数 Handler（cloudfunctions/flora-catalog）
 * 仅允许 7 个公开只读操作：
 *   catalog.bootstrap | catalog.page | catalog.detail | catalog.batch | catalog.similar | catalog.scene | catalog.bySpecies
 * 绝不打入任何 admin 写 handler 或用户私有读写逻辑。
 */
const ALLOWED_OPS = new Set([
  'catalog.bootstrap',
  'catalog.page',
  'catalog.detail',
  'catalog.batch',
  'catalog.similar',
  'catalog.scene',
  'catalog.bySpecies',
]);

export function createCatalogHandler({ catalogRepo, objectStore, cursorSecret, clock = () => Date.now(), logger } = {}) {
  const service = createCatalogService({ catalogRepo, objectStore, cursorSecret, clock });

  return async function handleCatalogEvent(event) {
    const requestId = createRequestId();
    const startMs = Date.now();
    let op = 'unknown';

    try {
      const req = parseRequestEnvelope(event, {
        miniProgram: true,
        allowedTopKeys: ['apiVersion', 'op', 'input'],
        maxBytes: 16 * 1024,
        maxDepth: 5,
      });
      op = req.op;
      if (!ALLOWED_OPS.has(op)) {
        throw new FloraError(ERROR_CODES.FORBIDDEN, '公开目录入口禁止执行该操作', `op_not_allowed:${op}`);
      }

      let data;
      switch (op) {
        case 'catalog.bootstrap':
          data = await service.bootstrap(req.input);
          break;
        case 'catalog.page':
          data = await service.page(req.input);
          break;
        case 'catalog.detail':
          data = await service.detail(req.input);
          break;
        case 'catalog.batch':
          data = await service.batch(req.input);
          break;
        case 'catalog.similar':
          data = await service.similar(req.input);
          break;
        case 'catalog.scene':
          data = await service.scene(req.input);
          break;
        case 'catalog.bySpecies':
          data = await service.bySpecies(req.input);
          break;
        default:
          throw new FloraError(ERROR_CODES.FORBIDDEN, '不支持的公开目录操作', 'unreachable');
      }

      if (typeof logger === 'function') {
        logger(buildSafeLogEntry({
          requestId,
          op,
          code: ERROR_CODES.OK,
          durationMs: Date.now() - startMs,
          version: data?.version,
          epoch: data?.epoch,
          count: Array.isArray(data?.items) ? data.items.length : undefined,
        }));
      }
      return okEnvelope(data, requestId);
    } catch (error) {
      const env = errorEnvelope(error, requestId);
      if (typeof logger === 'function') {
        logger(buildSafeLogEntry({
          requestId,
          op,
          code: env.code,
          durationMs: Date.now() - startMs,
        }));
      }
      return env;
    }
  };
}
