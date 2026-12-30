import { ERROR_CODES, FloraError } from './errors.mjs';
import {
  buildFeedbackSenderTag, validateFeedbackAdminListInput, validateFeedbackAdminUpdateInput,
  validateFeedbackSubmitInput,
} from './feedback-core.mjs';

// 传输层绑定目标环境。仅在核对后移除信封字段，业务输入仍然闭合。
function unpack(ctx, { env, ...input }) {
  if (env !== undefined && env !== ctx.envId) throw new FloraError(ERROR_CODES.FORBIDDEN);
  return input;
}

function adminItem(envId, row) {
  const { id, category, content, contact, status, devNote, clientMeta, createdAt, updatedAt } = row;
  const senderTag = buildFeedbackSenderTag(envId, row._openid ?? row.openid);
  // 显式投影，嵌套元数据也只允许经过校验的标量。
  const fields = validateFeedbackSubmitInput({ category, content, contact, clientMeta });
  const admin = validateFeedbackAdminUpdateInput({ id, status, devNote });
  return {
    ...admin, senderTag, ...fields,
    createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
  };
}

export async function listFeedbackAdmin(ctx, payload) {
  const filters = validateFeedbackAdminListInput(unpack(ctx, payload));
  const { items, total, hasMore, counts } = await ctx.feedbackRepo.listFeedbackForAdmin(filters);
  return { items: items.map(row => adminItem(ctx.envId, row)), total, hasMore, counts };
}

export async function updateFeedbackAdmin(ctx, payload) {
  const { id, ...patch } = validateFeedbackAdminUpdateInput(unpack(ctx, payload));
  return adminItem(ctx.envId, await ctx.feedbackRepo.updateFeedbackForAdmin(id, patch));
}
