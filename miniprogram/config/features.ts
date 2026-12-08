/**
 * 芙洛拉 Flora · 全局特性开关与个人主体合规配置（单一事实来源）
 *
 * 严格约束（见仓库根目录 AGENTS.md）：
 * 1. v1.0 个人主体上线时，ENABLE_UGC_POSTING 与 ENABLE_PHONE_AUTH 必须保持 false；
 * 2. 严禁在此文件或任何前端文件中存放大模型 API Key、COS SecretKey 或微信 AppSecret。
 */

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter';

export interface FloraFeatureFlags {
  /**
   * 数据源开关：
   * - true：v1 前端开发阶段，services/* 统一走标准化本地 Mock 数据层（异步 Promise）
   * - false：切换真实后端（Node/TS REST API + PostgreSQL + 腾讯 COS）
   */
  readonly USE_MOCK_DATA: boolean;

  /** v1.0 个人主体仅上线「挑花｜我的」。升级企业/个体户后设为 true，并恢复三项导航配置。 */
  readonly ENABLE_GUANGHUA: boolean;

  /**
   * 个人主体合规开关 — UGC 社区发帖与评论提交：
   * - false（v1.0 默认）：启用「逛花」后仅展示官方精选只读内容，
   *   隐藏发布入口与评论提交框，并拦截 pkg-guanghua/pages/compose 路由；
   * - true（拿企业/个体户主体后）：一键开启 UGC，并强制接入微信内容安全审核
   *   （msgSecCheck / mediaCheckAsync）。
   */
  readonly ENABLE_UGC_POSTING: boolean;

  /**
   * 个人主体合规开关 — 微信授权绑定手机号登录：
   * - false（v1.0 默认）：个人主体无法调用 getPhoneNumber，走微信 OpenID +
   *   头像昵称填写（chooseAvatar + nickname）登录；
   * - true（拿企业/个体户主体后）：一键切回微信绑定手机号多端通用账号。
   */
  readonly ENABLE_PHONE_AUTH: boolean;

  /** 默认季节光晕（仅替换 --flora-wash-start / --flora-wash-mid 2 个 Token） */
  readonly DEFAULT_SEASON: SeasonKey;

  /** 真实后端 API 基址（仅 USE_MOCK_DATA = false 时生效，须在微信公众平台配置合法域名） */
  readonly API_BASE_URL: string;

  /** 真实生产媒体 CDN 基址（腾讯 COS，仅 USE_MOCK_DATA = false 时生效） */
  readonly COS_CDN_BASE_URL: string;

  /**
   * AI 帮挑后端代理路径（OpenAI 兼容协议封装在自有服务端）：
   * 绝对红线：生产环境绝不把 DeepSeek / 通义千问 / 豆包等 API Key 打包进小程序前端。
   */
  readonly AI_ADVISOR_ENDPOINT: string;

  /** Mock 异步请求模拟延迟（ms），用于联调加载态与骨架态 */
  readonly MOCK_LATENCY_MS: number;
}

export const FEATURES: FloraFeatureFlags = {
  USE_MOCK_DATA: true,
  ENABLE_GUANGHUA: false,
  ENABLE_UGC_POSTING: false,
  ENABLE_PHONE_AUTH: false,
  DEFAULT_SEASON: 'spring',
  API_BASE_URL: 'https://api.flora.example.com',
  COS_CDN_BASE_URL: 'https://cdn.flora.example.com',
  AI_ADVISOR_ENDPOINT: '/v1/ai/advisor/chat',
  MOCK_LATENCY_MS: 80,
};
