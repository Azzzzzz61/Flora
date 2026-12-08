import { FEATURES } from '../config/features';
import {
  MOCK_AI_MATCHER_RULES,
  SHORT_GREETINGS,
  MOCK_AI_QUICK_PROMPTS,
  MOCK_AI_SEED_CONVERSATION,
} from '../mock/ai';
import { MOCK_SPECIES } from '../mock/species';
import { FORM_TABS, MOCK_BOUQUETS } from '../mock/bouquets';
import type {
  AiAdvisorReply,
  AiAdvisorRequest,
  AiConversationItem,
  AiQuickPrompt,
  OpenAIChatCompletionRequest,
  OpenAIChatCompletionResponse,
} from '../types/ai';
import { apiRequest } from './request';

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
          `你是芙洛拉 Flora 的花艺顾问。季节为${request.season}，只从站内花束库推荐至多${request.maxRecommendations ?? 2}款。返回 JSON 对象，包含 replyText、recommendedBouquetIds（字符串数组）、bouquetReasons（按 ID 对应推荐理由）和 greetingCard。`,
      },
      ...request.messages,
    ],
  };
}

const greetingIntent = /贺卡|文案|祝福语|换一句|短一点|简短/;
const petIntent = /养宠|宠物|猫|狗/;
const negativeMaterial = /(?:不要|不想要|不喜欢|避免|避开|不含|不放|忌用|过敏)(?:(?!想要|喜欢|换成|改用)[^，。；,;但])*$/;
const materialNames = [...new Set([...MOCK_SPECIES.map(species => species.name), '雪柳', '尤加利', '满天星', '洋桔梗', '百合', '马醉木', '芦苇', '吊钟叶', '山茶', '荔枝玫瑰', '卡布奇诺'])].sort((a, b) => b.length - a.length);
const materialPattern = new RegExp(materialNames.join('|'), 'g');

function runLocalStructuredMatcher(request: AiAdvisorRequest): AiAdvisorReply {
  const turns = request.messages.filter(message => message.role === 'user').map(message => message.content.trim());
  const latest = turns[turns.length - 1] || '';
  if (greetingIntent.test(latest)) {
    const rewrites = turns.filter(text => greetingIntent.test(text)).length;
    return {
      source: 'mock-matcher', replyText: '这句短一些，适合手写在卡片上。',
      recommendedBouquetIds: [], bouquetReasons: {},
      greetingCard: SHORT_GREETINGS[(rewrites - 1) % SHORT_GREETINGS.length],
    };
  }

  // A new recipient starts a new brief. Follow-up constraints apply to the current brief.
  let start = 0;
  turns.forEach((text, index) => {
    if (/送(?:给)?(?:妈妈|长辈|朋友|闺蜜|男生|女友|男友)|生日蛋糕花|换个场景/.test(text)) start = index;
  });
  const brief = turns.slice(start).filter(text => !greetingIntent.test(text)).reverse();
  const context = brief.join('，');
  const rule = brief.map(text => MOCK_AI_MATCHER_RULES.find(item =>
    item.keywords.some(keyword => text.includes(keyword)))).find(Boolean);
  const limit = Math.max(0, Math.min(2, request.maxRecommendations ?? 2));
  const base = { source: 'mock-matcher' as const, recommendedBouquetIds: [], bouquetReasons: {}, greetingCard: '' };
  if (petIntent.test(context)) {
    return { ...base, replyText: '现有配方里还没有整束花材和配叶都确认适合养宠家庭的款式。可以请花店先逐项确认，再决定配方。' };
  }

  const excluded = new Set<string>();
  const wanted = new Set<string>();
  // Read newest turns first so a correction replaces the earlier preference.
  for (const turn of brief) {
    for (const match of turn.matchAll(materialPattern)) {
      const name = match[0];
      if (excluded.has(name) || wanted.has(name)) continue;
      const position = match.index ?? 0;
      if (negativeMaterial.test(turn.slice(0, position)) || turn.slice(position + name.length).startsWith('过敏')) {
        excluded.add(name);
      } else {
        wanted.add(name);
      }
    }
  }
  const lightScent = /无香|淡香|不要浓香|怕浓香|香味敏感|不要.*浓香/.test(context);
  const form = brief.map(text => FORM_TABS.find(tab =>
    tab.id !== 'all' && text.includes(tab.label))?.id ||
    (/蛋糕/.test(text) ? 'cake' : /花盒/.test(text) ? 'box' : /桌花/.test(text) ? 'table' : /小束/.test(text) ? 'mini' : undefined)
  ).find(Boolean);
  const budget = /百元|一百|性价比|平价|预算\s*\d+|\d+\s*[元块]/.test(context);
  const lowBudget = /百元|一百|性价比|平价/.test(context) ||
    Number(context.match(/(?:预算\s*(\d+)|(\d+)\s*[元块])/)?.slice(1).find(Boolean) ?? Infinity) <= 150;
  const candidates = MOCK_BOUQUETS.map(bouquet => {
    const recipe = bouquet.recipeSummary;
    const materials = [bouquet.stemsSummary, recipe.main, recipe.secondary, recipe.foliage].join(' ');
    const rank = rule?.bouquetIds.indexOf(bouquet.id) ?? -1;
    const mildMain = MOCK_SPECIES.some(species => bouquet.speciesIds.includes(species.id) &&
      /无香|极清淡|极清雅/.test(species.scent) && recipe.main.includes(species.name));
    const fits = (!form || form === bouquet.form) && (!lightScent || mildMain) &&
      [...excluded].every(name => !materials.includes(name)) &&
      [...wanted].every(name => materials.includes(name));
    const score = (rank >= 0 ? 10 - rank : 0) + (lowBudget && bouquet.form === 'mini' ? 20 : 0);
    return { bouquet, fits, score };
  }).filter(candidate => candidate.fits).sort((a, b) => b.score - a.score);

  const ranked = candidates.filter(candidate => candidate.score > 0);
  const picks = (ranked.length ? ranked : candidates).slice(0, limit).map(candidate => candidate.bouquet);
  if (!picks.length) return { ...base, replyText: '暂时没找到同时符合这些条件的花束。你愿意换个花材或款式吗？' };
  const useRuleCopy = rule && picks.length === rule.bouquetIds.length && picks.every(b => rule.bouquetIds.includes(b.id));
  let replyText = useRuleCopy ? rule.replyText : '按你提到的偏好，可以从下面的配方挑起。';
  if (lightScent) replyText += '优先选了气味较淡的主花，请花店再确认配花的香气。';
  if (budget && !replyText.includes('报价')) replyText += '具体价格还要看花店当天的报价。';
  return {
    source: 'mock-matcher', replyText,
    recommendedBouquetIds: picks.map(b => b.id),
    bouquetReasons: Object.fromEntries(picks.map(b => [b.id, b.aiReason])),
    greetingCard: rule?.greetingCard || picks[0].defaultGreeting,
  };
}

export async function requestAiFloralAdvice(request: AiAdvisorRequest): Promise<AiAdvisorReply> {
  if (!FEATURES.USE_MOCK_DATA) {
    const response = await apiRequest<AiAdvisorReply | OpenAIChatCompletionResponse>({
      path: FEATURES.AI_ADVISOR_ENDPOINT,
      method: 'POST',
      data: {
        season: request.season,
        messages: request.messages,
        maxRecommendations: request.maxRecommendations ?? 2,
      },
      timeout: 25000,
    });
    const reply: Partial<AiAdvisorReply> = 'choices' in response
      ? JSON.parse(response.choices[0]?.message.content || '{}')
      : response;
    if (typeof reply.replyText !== 'string' || !Array.isArray(reply.recommendedBouquetIds) ||
        !reply.recommendedBouquetIds.every(id => typeof id === 'string') ||
        !reply.bouquetReasons || typeof reply.bouquetReasons !== 'object' ||
        !Object.values(reply.bouquetReasons).every(reason => typeof reason === 'string') ||
        typeof reply.greetingCard !== 'string') throw new Error('顾问回复格式有误');
    return { replyText: reply.replyText, recommendedBouquetIds: reply.recommendedBouquetIds,
      bouquetReasons: reply.bouquetReasons, greetingCard: reply.greetingCard, source: 'backend-proxy' };
  }

  const reply = runLocalStructuredMatcher(request);
  // Give local conversations a readable thinking state, including card-only replies.
  await new Promise<void>(resolve => setTimeout(resolve, 650));
  return reply;
}
