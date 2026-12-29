import { FEATURES } from '../../config/features';

export async function confirmProfileAction(): Promise<boolean> {
  const local = FEATURES.USE_MOCK_DATA;
  const result = await wx.showModal({
    title: local ? '退出资料状态？' : '清除个人资料',
    content: local
      ? '退出后仍可浏览图鉴并保留本机收藏，重新填写头像昵称即可恢复个人花艺名片。'
      : '将清除昵称、简介与云端头像，已收藏的花束会继续保留在云端。',
    confirmText: local ? '确认退出' : '确认清除',
  }).catch(() => null);
  return result?.confirm === true;
}
