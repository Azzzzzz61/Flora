import type { SeasonKey } from '../config/features';

/**
 * 领域模型 6：智能挑花 AI 花艺顾问（OpenAI 兼容协议层）
 * 对照：prototypes/tiaohua.html（S03）
 *
 * 安全红线：
 * 生产环境下小程序绝不直连模型厂商、绝不持有任何 API Key。
 * 小程序发送标准消息体给自有后端代理，后端按 OpenAI `/v1/chat/completions`
 * 无缝路由至 DeepSeek / 通义千问 / 豆包等国内直连模型。
 */

export type OpenAIChatRole = 'system' | 'user' | 'assistant';

export interface OpenAIChatMessage {
  readonly role: OpenAIChatRole;
  readonly content: string;
}

/** 标准 OpenAI Chat Completions 兼容请求结构（后端代理与协议对齐用） */
export interface OpenAIChatCompletionRequest {
  readonly model: string;
  readonly messages: readonly OpenAIChatMessage[];
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly response_format?: {
    readonly type: 'text' | 'json_object';
  };
}

/** 标准 OpenAI Chat Completions 兼容响应结构 */
export interface OpenAIChatCompletionResponse {
  readonly id: string;
  readonly object: 'chat.completion';
  readonly created: number;
  readonly model: string;
  readonly choices: readonly {
    readonly index: number;
    readonly message: OpenAIChatMessage;
    readonly finish_reason: string;
  }[];
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
  };
}

/** 小程序客户端发送给自有后端（或 Mock 引擎）的请求载荷 */
export interface AiAdvisorRequest {
  readonly season: SeasonKey;
  readonly messages: readonly OpenAIChatMessage[];
  readonly maxRecommendations?: number;
}

/** 结构化 AI 花艺顾问回复（推荐 ID 强绑定站内标准化花束库） */
export interface AiAdvisorReply {
  readonly replyText: string;
  readonly recommendedBouquetIds: readonly string[];
  readonly bouquetReasons: Readonly<Record<string, string>>;
  readonly greetingCard: string;
  readonly source: 'mock-matcher' | 'backend-proxy';
}

export interface AiQuickPrompt {
  readonly id: string;
  readonly label: string;
  readonly userMessage: string;
}

export interface AiConversationItem {
  readonly id: string;
  readonly role: 'bot' | 'user';
  readonly text: string;
  readonly bouquetIds?: readonly string[];
  readonly bouquetReasons?: Readonly<Record<string, string>>;
  readonly greetingCard?: string;
}
