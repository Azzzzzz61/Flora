import { FEATURES } from '../config/features';
import type { ProfileNoteTile, SavedBouquetRecord, UserProfile } from '../types/user';

export const CITY_OPTIONS: readonly string[] = [
  '上海 · 静安',
  '上海 · 长宁',
  '杭州 · 西湖',
  '北京 · 朝阳',
  '成都 · 锦江',
  '不展示',
];

/** 默认用户资料（1:1 整理自 prototypes/wode.html，自动按 ENABLE_PHONE_AUTH 适配 authMode） */
export const MOCK_DEFAULT_PROFILE: UserProfile = {
  id: 'usr-lintingwan',
  nickname: '林听晚',
  avatarKey: 'tiaohua/bouquet-pink-rose-basket.jpg',
  city: '上海 · 静安',
  bio: '记录收到的每一束花，偏爱自然温柔色',
  authMode: FEATURES.ENABLE_PHONE_AUTH ? 'phone' : 'openid_profile',
  maskedPhone: FEATURES.ENABLE_PHONE_AUTH ? '138****6682' : undefined,
};

/** 默认收藏的 4 款标准化花束配方（对应 prototypes/wode.html INITIAL_SAVED_BOUQUETS） */
export const MOCK_INITIAL_SAVED_BOUQUETS: readonly SavedBouquetRecord[] = [
  {
    bouquetId: 'marigold-sculpture',
    savedAt: '2026-12-06T10:20:00+08:00',
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '周六下午 3 点取，保留错落雕塑感层次',
    customGreeting: '把一团跃动如阳光的暖橘花云，摆在最显眼的窗边。',
  },
  {
    bouquetId: 'tulip-moss-box',
    savedAt: '2026-12-05T15:10:00+08:00',
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '',
    customGreeting: '愿你像这盒春日小花园，天天明媚舒展又轻盈。',
  },
  {
    bouquetId: 'pink-rose-basket',
    savedAt: '2026-12-04T18:45:00+08:00',
    selectedPrefs: ['允许当日同色系微调', '养宠安全优先'],
    customNote: '养猫家庭自留，保持全玫瑰安全配方',
    customGreeting: '把满满一篮温柔细致的偏爱送给你，愿每天都有花开好心情。',
  },
  {
    bouquetId: 'champagne-orchid-bouquet',
    savedAt: '2026-12-03T11:30:00+08:00',
    selectedPrefs: ['允许当日同色系微调'],
    customNote: '生日当天上午送达，包装选燕麦哑光纸',
    customGreeting: '把这份像焦糖布丁般软糯温柔的心意，双手稳稳送到你面前。',
  },
];

/** 「我的 · 作品」示例图格（ENABLE_UGC_POSTING=true 时展示完整晒花作品与草稿） */
export const MOCK_MY_WORKS: readonly ProfileNoteTile[] = [
  {
    postId: 'post-received-tulip',
    title: '拆开朋友寄来的春日郁金香',
    shortLabel: '春日郁金香',
    coverImageKey: '/pkg-guanghua/assets/mock/customer-received-tulip.jpg',
    likeCount: 286,
    isVideo: false,
  },
  {
    postId: 'post-succulent-balcony',
    title: '南阳台粗陶盆多肉露养两周记录',
    shortLabel: '南阳台多肉',
    coverImageKey: '/pkg-guanghua/assets/mock/potted-succulent-balcony.jpg',
    likeCount: 189,
    isVideo: false,
  },
  {
    postId: 'post-care-shears',
    title: '周末醒花小记：雪柳斜剪十字口',
    shortLabel: '周末醒花小记',
    coverImageKey: '/pkg-guanghua/assets/mock/care-floral-shears.jpg',
    likeCount: 94,
    isVideo: true,
  },
];

/** 「我的 · 喜欢」示例图格（专放逛花点赞笔记） */
export const MOCK_MY_LIKES: readonly ProfileNoteTile[] = [
  {
    postId: 'post-peony-iris',
    title: '落日珊瑚芍药配鸢尾太温柔了',
    shortLabel: '珊瑚芍药',
    coverImageKey: '/pkg-guanghua/assets/mock/bouquet-peony-iris.jpg',
    likeCount: 539,
    isVideo: false,
  },
  {
    postId: 'post-monstera-sunlight',
    title: '客厅南窗龟背竹终于裂出开背叶',
    shortLabel: '南窗龟背竹',
    coverImageKey: '/pkg-guanghua/assets/mock/potted-monstera-sunlight.jpg',
    likeCount: 468,
    isVideo: false,
  },
  {
    postId: 'post-hydrangea-vase',
    title: '一枝马醉木配浅蓝绣球插瓶',
    shortLabel: '雾蓝绣球插瓶',
    coverImageKey: '/pkg-guanghua/assets/mock/vase-hydrangea-branch.jpg',
    likeCount: 194,
    isVideo: true,
  },
  {
    postId: 'post-lychee-bouquet',
    title: '荔枝玫瑰搭雪柳的春日手捧配色',
    shortLabel: '荔枝玫瑰手捧',
    coverImageKey: '/pkg-guanghua/assets/mock/bouquet-lychee-rose.jpg',
    likeCount: 412,
    isVideo: false,
  },
  {
    postId: 'post-white-green',
    title: '白绿马蹄莲配蝴蝶兰干净高级',
    shortLabel: '极简白绿',
    coverImageKey: '/pkg-guanghua/assets/mock/bouquet-white-green.jpg',
    likeCount: 298,
    isVideo: false,
  },
  {
    postId: 'post-daisy-cafe',
    title: '下班顺手买一小束洋甘菊配咖啡',
    shortLabel: '洋甘菊小束',
    coverImageKey: '/pkg-guanghua/assets/mock/customer-daisy-cafe.jpg',
    likeCount: 215,
    isVideo: false,
  },
];
