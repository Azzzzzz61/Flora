import type { RecipePrefTag } from './bouquet';

/**
 * 领域模型 4 & 5：用户资料、合规会话态与个人花束收藏夹
 */

/**
 * 登录模式：
 * - openid_profile：v1.0 个人主体（ENABLE_PHONE_AUTH = false）本机资料设置 / 微信 OpenID + 头像昵称填写
 * - phone：企业/个体户主体（ENABLE_PHONE_AUTH = true）微信一键绑定手机号多端通用账号
 */
export type AuthMode = 'openid_profile' | 'phone';

export interface UserProfile {
  readonly id: string;
  readonly nickname: string;
  readonly avatarKey: string;
  readonly city: string;
  readonly bio: string;
  readonly authMode: AuthMode;
  /** 仅 authMode === 'phone' 时存在（脱敏展示如 138****6682） */
  readonly maskedPhone?: string;
}

export interface ProfileDraft {
  nickname: string;
  avatarKey: string;
  city: string;
  bio: string;
}

/** 「我的 · 收藏」单条记录 */
export interface SavedBouquetRecord {
  readonly bouquetId: string;
  readonly savedAt: string;
  readonly selectedPrefs: readonly RecipePrefTag[];
  readonly customNote: string;
  readonly customGreeting?: string;
  readonly budget?: string;
  readonly pickupTime?: string;
}

export interface UserSession {
  readonly isLoggedIn: boolean;
  readonly accessToken?: string;
  readonly profile: UserProfile | null;
  readonly policyAgreed: boolean;
  readonly updatedAt: string;
}

export interface WeChatOpenIdLoginInput {
  readonly nickname: string;
  readonly avatarKey: string;
  readonly policyAgreed: boolean;
}

export interface WeChatPhoneLoginInput {
  readonly phoneCode: string;
  readonly policyAgreed: boolean;
}
