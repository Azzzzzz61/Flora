import type { RecipePrefTag } from './bouquet';

/**
 * 领域模型 4 & 5：用户资料、合规会话态与个人花束配方收藏夹
 * 对照：prototypes/wode.html（S01–S04）
 */

/**
 * 登录模式：
 * - openid_profile：v1.0 个人主体（ENABLE_PHONE_AUTH = false）微信 OpenID + 头像昵称填写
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

/** 「我的 · 收藏」单条记录（含随时可改的偏好标签与给花店备注） */
export interface SavedBouquetRecord {
  readonly bouquetId: string;
  readonly savedAt: string;
  readonly selectedPrefs: readonly RecipePrefTag[];
  readonly customNote: string;
  readonly customGreeting?: string;
  readonly budget?: string;
  readonly pickupTime?: string;
}

/** 「我的 · 作品 / 喜欢」3 列柔圆图格展示项 */
export interface ProfileNoteTile {
  readonly postId: string;
  readonly title: string;
  readonly shortLabel: string;
  readonly coverImageKey: string;
  readonly likeCount: number;
  readonly isVideo: boolean;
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
