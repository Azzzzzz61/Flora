import type { RecipePrefTag } from './bouquet';

/**
 * 领域模型 4 & 5：用户资料、合规会话态与个人花束收藏夹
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

/** 服务端签发的不透明 base64url 分页游标（客户端透传，严禁拼装或解析内部字段） */
export type SavedPageCursor = string;

export interface SavedBouquetPage {
  readonly rev: number;
  readonly savedTotal: number;
  readonly items: readonly SavedBouquetRecord[];
  readonly nextCursor: SavedPageCursor | null;
}

/**
 * 用户会话态：
 * - identityReady：云端可信微信身份是否已就绪（静默身份，不等同已同意协议或已设置名片）
 * - hasProfile：用户是否主动设置了个人花艺名片资料
 * - isLoggedIn：兼容旧界面名片态（与 hasProfile 同口径）
 */
export interface UserSession {
  readonly isLoggedIn: boolean;
  readonly identityReady?: boolean;
  readonly hasProfile?: boolean;
  readonly rev?: number;
  readonly savedTotal?: number;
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
