import { FEATURES } from '../config/features';
import type { UserProfile } from '../types/user';

export { CITY_OPTIONS } from '../config/catalog-constants';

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
