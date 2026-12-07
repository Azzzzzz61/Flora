import { FEATURES } from '../config/features';
import {
  MOCK_AI_MATCHER_RULES,
  MOCK_AI_QUICK_PROMPTS,
  MOCK_AI_SEED_CONVERSATION,
} from '../mock/ai';
import { MOCK_BOUQUETS } from '../mock/bouquets';
import type {
  AiAdvisorReply,
  AiAdvisorRequest,
  AiConversationItem,
  AiQuickPrompt,
  OpenAIChatCompletionRequest,
} from '../types/ai';
import { apiRequest, mockDelay } from './request';

/**
 * 智能挑花 AI 花艺顾问服务（标准 OpenAI 兼容协议层）
 *
 * 架构与安全红线（见 AGENTS.md & docs/architecture.md §5.3）：
 * 1. 生产环境绝不把 DeepSeek / 通义千问 / 豆包等大模型 API Key 打包进小程序前端！
 * 2. 当 `FEATURES.USE_MOCK_DATA = false` 时，本服务仅调用自有后端代理接口
 *    `FEATURES.AI_ADVISOR_ENDPOINT`（默认 `/v1/ai/advisor/chat`），由服务端完成鉴权、
 *    内容审核、站内花束库 ID 校验与 OpenAI `/v1/chat/completions` 路由切换；
 * 3. 当 `FEATURES.USE_MOCK_DATA = true` 时，走本地站内花束库结构化匹配模拟。
 */

export function getInitialAiConversation(): readonly AiConversationItem[] {
  return MOCK_AI_SEED_CONVERSATION;
}

export function getAiQuickPrompts(): readonly AiQuickPrompt[] {
  return MOCK_AI_QUICK_PROMPTS;
}

/**
 * 构造后端代理通用的 OpenAI ChatCompletion 请求模板（供前后端协议对齐文档与联调校验）
 * 注意：model 最终由后端配置决定（如 deepseek-chat / qwen-plus / doubao-1-5-pro）
 */
export function buildOpenAICompatiblePayload(
  request: AiAdvisorRequest,
  modelAlias = 'flora-floral-advisor'
): OpenAIChatCompletionRequest {
  return {
    model: modelAlias,
    temperature: 0.6,
    max_tokens: 512,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          '你是芙洛拉 Flora 的专业花艺顾问。请仅从站内标准化花束库中推荐 1-2 款匹配花束，并附克制自然的手写贺卡语，返回 JSON。',
      },
      ...request.messages,
    ],
  };
}

function runLocalStructuredMatcher(request: AiAdvisorRequest): AiAdvisorReply {
  const lastUserMsg = [...request.messages]
    .reverse()
    .find((m) => m.role === 'user');
  const text = (lastUserMsg?.content || '').trim();
  const limit = request.maxRecommendations ?? 2;

  const matchedRule = MOCK_AI_MATCHER_RULES.find((rule) =>
    rule.keywords.some((kw) => text.includes(kw))
  );

  const recommendedIds = matchedRule
    ? matchedRule.bouquetIds.slice(0, limit)
    : ['lychee', 'bucket-rose'].slice(0, limit);

  const bouquetReasons: Record<string, string> = {};
  for (const id of recommendedIds) {
    const bouquet = MOCK_BOUQUETS.find((b) => b.id === id);
    if (bouquet) {
      bouquetReasons[id] = bouquet.aiReason;
    }
  }

  return {
    replyText:
      matchedRule?.replyText ||
      '收到你的想法！按这个气质，为你挑了两款不容易撞款的标准化花束配方：',
    recommendedBouquetIds: recommendedIds,
    bouquetReasons,
    greetingCard:
      matchedRule?.greetingCard ||
      '把这一刻的好心情包进花里，愿收到它的人笑起来比春天更明亮。',
    source: 'mock-matcher',
  };
}

export async function requestAiFloralAdvice(request: AiAdvisorRequest): Promise<AiAdvisorReply> {
  if (!FEATURES.USE_MOCK_DATA) {
    return apiRequest<AiAdvisorReply>({
      path: FEATURES.AI_ADVISOR_ENDPOINT,
      method: 'POST',
      data: {
        season: request.season,
        messages: request.messages,
        maxRecommendations: request.maxRecommendations ?? 2,
      },
      timeout: 25000,
    });
  }

  return mockDelay(runLocalStructuredMatcher(request));
}
