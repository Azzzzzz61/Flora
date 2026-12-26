import { FEATURES } from '../config/features';
import type { UserProfile } from '../types/user';

export const CITY_OPTIONS: readonly string[] = [
  '上海 · 静安',
  '上海 · 长宁',
  '杭州 · 西湖',
  '北京 · 朝阳',
  '成都 · 锦江',
  '不展示',
];

/**
 * 新建本机个人资料时的干净初始模板（无预设姓名、无预设收藏）
 */
export function createEmptyLocalProfile(): UserProfile {
  return {
    id: 'local-profile',
    nickname: '',
    avatarKey: '',
    city: '不展示',
    bio: '',
    authMode: FEATURES.ENABLE_PHONE_AUTH ? 'phone' : 'openid_profile',
  };
}
