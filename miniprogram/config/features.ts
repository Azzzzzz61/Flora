/**
 * 芙洛拉 Flora · 全局特性开关与个人主体合规配置（单一事实来源）
 *
 * 严格约束（见仓库根目录 AGENTS.md）：
 * 1. v1.0 个人主体上线时，ENABLE_GUANGHUA / ENABLE_UGC_POSTING / ENABLE_PHONE_AUTH 必须保持 false；
 * 2. 默认保持 USE_MOCK_DATA = true 离线可运行；切 false 前必须填写合法的 CloudBase 配置；
 * 3. 严禁在此文件或任何前端文件中存放大模型 API Key、COS SecretKey 或微信 AppSecret。
 */

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter';

export interface WxCloudRuntime {
  init(options: { env: string; traceUser?: boolean }): void;
  callFunction(options: {
    name: string;
    data?: Record<string, unknown>;
    success?: (res: { result?: unknown }) => void;
    fail?: (err: unknown) => void;
  }): void;
  downloadFile(options: {
    fileID: string;
    success?: (res: { tempFilePath?: string; statusCode?: number }) => void;
    fail?: (err: unknown) => void;
  }): void;
  uploadFile(options: {
    cloudPath: string;
    filePath: string;
    success?: (res: { fileID?: string; statusCode?: number }) => void;
    fail?: (err: unknown) => void;
  }): void;
}

export function getWxCloud(): WxCloudRuntime | undefined {
  return typeof wx !== 'undefined' ? (wx as unknown as { cloud?: WxCloudRuntime }).cloud : undefined;
}

let initializedCloudEnvId = '';

export function resetCloudInitStateForTest(): void {
  initializedCloudEnvId = '';
}

/**
 * 仅当 USE_MOCK_DATA === false 且配置合法时单次初始化 wx.cloud。
 * USE_MOCK_DATA === true 绝不调用 wx.cloud.init()。
 */
export function ensureCloudInit(): { readonly ok: boolean; readonly error: string } {
  if (FEATURES.USE_MOCK_DATA) {
    return { ok: false, error: '' };
  }
  const check = validateCloudBaseConfig(FEATURES);
  if (!check.ok) {
    return { ok: false, error: check.message };
  }
  const env = FEATURES.CLOUDBASE_ENV_ID.trim();
  if (initializedCloudEnvId === env) {
    return { ok: true, error: '' };
  }
  const cloud = getWxCloud();
  if (!cloud || typeof cloud.init !== 'function') {
    return { ok: false, error: '当前微信基础库不支持云能力，请升级微信后重试' };
  }
  try {
    cloud.init({ env, traceUser: false });
    initializedCloudEnvId = env;
    return { ok: true, error: '' };
  } catch {
    return { ok: false, error: '云服务初始化失败，请稍后重试' };
  }
}

export interface FloraFeatureFlags {
  /**
   * 数据源开关（构建期开关）：
   * - true：离线 Mock 模式，services/* 走本地 Mock，绝不初始化 wx.cloud
   * - false：CloudBase 生产模式，走静态版本化快照 + flora-catalog / flora-user 云函数
   */
  USE_MOCK_DATA: boolean;

  /** v1.0 个人主体仅上线「花鉴｜挑花｜我的」。升级企业/个体户后设为 true，并更新导航配置。 */
  readonly ENABLE_GUANGHUA: boolean;

  /**
   * 个人主体合规开关 — UGC 社区发帖与评论提交：
   * - false（v1.0 默认）：仅展示平台 PGC 图鉴，不包含社区发帖与评论能力；
   * - true（拿企业/个体户主体后）：按需接入 UGC 与微信内容安全审核。
   */
  readonly ENABLE_UGC_POSTING: boolean;

  /**
   * 个人主体合规开关 — 微信授权绑定手机号登录：
   * - false（v1.0 默认）：个人主体仅使用本机资料或微信 OpenID + 头像昵称填写；
   * - true（取得相应资质后）：需另行接入手机号授权界面并验收服务端流程。
   */
  readonly ENABLE_PHONE_AUTH: boolean;

  /** 默认季节光晕（仅替换 --flora-wash-start / --flora-wash-mid 2 个 Token） */
  readonly DEFAULT_SEASON: SeasonKey;

  /** CloudBase 环境 ID（USE_MOCK_DATA = false 必填，绝非密钥） */
  CLOUDBASE_ENV_ID: string;

  /** 公开只读目录清单与分片 HTTPS 源站（仅 HTTPS 精确主机，不含尾部斜杠） */
  CLOUDBASE_MANIFEST_ORIGIN: string;

  /** 公开只读媒体对象 HTTPS 源站（仅 HTTPS 精确主机，不含尾部斜杠） */
  CLOUDBASE_MEDIA_ORIGIN: string;

  /** 当前环境允许访问的 CloudBase 存储桶白名单（如公开桶与私有头像桶） */
  CLOUDBASE_ALLOWED_BUCKETS: readonly string[];

  /** 静态 bootstrap 指针路径（以 / 开头，默认 /catalog/bootstrap.json） */
  CLOUDBASE_BOOTSTRAP_PATH: string;

  /** 是否启用静态 bootstrap 快路径（仅在确认 CDN 支持短 TTL 再验证时设为 true） */
  CLOUDBASE_STATIC_FAST_PATH: boolean;

  /** Mock 异步请求模拟延迟（ms），用于联调加载态与骨架态 */
  MOCK_LATENCY_MS: number;
}

export const FEATURES: FloraFeatureFlags = {
  USE_MOCK_DATA: true,
  ENABLE_GUANGHUA: false,
  ENABLE_UGC_POSTING: false,
  ENABLE_PHONE_AUTH: false,
  DEFAULT_SEASON: 'spring',
  CLOUDBASE_ENV_ID: '',
  CLOUDBASE_MANIFEST_ORIGIN: '',
  CLOUDBASE_MEDIA_ORIGIN: '',
  CLOUDBASE_ALLOWED_BUCKETS: [],
  CLOUDBASE_BOOTSTRAP_PATH: '/catalog/bootstrap.json',
  CLOUDBASE_STATIC_FAST_PATH: false,
  MOCK_LATENCY_MS: 80,
};

const SAFE_ENV_REGEX = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SAFE_BUCKET_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HTTPS_ORIGIN_REGEX = /^https:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(\/[a-z0-9._/-]*)?$/i;
const PLACEHOLDER_HOST_PATTERN = /(?:^|\.)(?:flora\.example\.com|example\.com|localhost|127\.0\.0\.1)$/i;

export interface CloudBaseConfigValidation {
  readonly ok: boolean;
  readonly missing: readonly string[];
  readonly message: string;
}

export function isValidHttpsOrigin(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.includes('@') || trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }
  const match = HTTPS_ORIGIN_REGEX.exec(trimmed);
  if (!match) return false;
  const host = match[1].toLowerCase();
  if (!host.includes('.') || PLACEHOLDER_HOST_PATTERN.test(host)) return false;
  return true;
}

export function validateCloudBaseConfig(flags: FloraFeatureFlags = FEATURES): CloudBaseConfigValidation {
  const missing: string[] = [];
  if (!SAFE_ENV_REGEX.test(flags.CLOUDBASE_ENV_ID.trim())) {
    missing.push('CLOUDBASE_ENV_ID');
  }
  if (!isValidHttpsOrigin(flags.CLOUDBASE_MANIFEST_ORIGIN)) {
    missing.push('CLOUDBASE_MANIFEST_ORIGIN');
  }
  if (!isValidHttpsOrigin(flags.CLOUDBASE_MEDIA_ORIGIN)) {
    missing.push('CLOUDBASE_MEDIA_ORIGIN');
  }
  if (
    !Array.isArray(flags.CLOUDBASE_ALLOWED_BUCKETS) ||
    flags.CLOUDBASE_ALLOWED_BUCKETS.length === 0 ||
    !flags.CLOUDBASE_ALLOWED_BUCKETS.every((b) => typeof b === 'string' && SAFE_BUCKET_REGEX.test(b.trim()))
  ) {
    missing.push('CLOUDBASE_ALLOWED_BUCKETS');
  }
  const bootstrapPath = typeof flags.CLOUDBASE_BOOTSTRAP_PATH === 'string' ? flags.CLOUDBASE_BOOTSTRAP_PATH.trim() : '';
  if (
    !bootstrapPath.startsWith('/') ||
    bootstrapPath.includes('..') ||
    bootstrapPath.includes('\\') ||
    bootstrapPath.includes('?') ||
    bootstrapPath.includes('#')
  ) {
    missing.push('CLOUDBASE_BOOTSTRAP_PATH');
  }
  if (missing.length > 0) {
    return {
      ok: false,
      missing,
      message: `云服务配置未就绪（缺少或无效：${missing.join('、')}）`,
    };
  }
  return { ok: true, missing: [], message: '' };
}
