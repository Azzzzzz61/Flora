import type { BouquetForm, BouquetFormFilter } from '../types/bouquet';
import type { RecipientKey, ScenePickerOption, VibeKey } from '../types/scene-picker';

export const RECIPIENT_OPTIONS: readonly ScenePickerOption<RecipientKey>[] = [
  { key: 'lover', label: '恋人/伴侣' },
  { key: 'mom', label: '妈妈/长辈' },
  { key: 'friend', label: '闺蜜/朋友' },
  { key: 'male', label: '男生/同事' },
  { key: 'self', label: '送自己/居家' },
];

export const VIBE_OPTIONS: readonly ScenePickerOption<VibeKey>[] = [
  { key: 'fresh', label: '清透温柔' },
  { key: 'cool', label: '高级酷感' },
  { key: 'warm', label: '明媚热烈' },
  { key: 'mild', label: '淡雅低香' },
];

export const SCENE_FORM_OPTIONS: readonly ScenePickerOption<BouquetFormFilter>[] = [
  { key: 'all', label: '不限' },
  { key: 'bouquet', label: '手捧花' },
  { key: 'mini', label: '迷你束' },
  { key: 'table', label: '桌花' },
  { key: 'basket', label: '花篮' },
  { key: 'box', label: '花盒' },
  { key: 'bucket', label: '抱抱桶' },
];

export const FORM_LABEL_MAP: Readonly<Record<BouquetForm, string>> = {
  bouquet: '手捧花',
  mini: '迷你束',
  table: '桌花',
  basket: '花篮',
  box: '花盒',
  bucket: '抱抱桶',
};

/** 按送礼对象整理的推荐优先级映射（ID 严格对齐站内标准化花束库） */
export const RECIPIENT_AFFINITY: Readonly<Record<RecipientKey, readonly string[]>> = {
  lover: [
    'red-rose-wing-bucket',
    'red-rose-acrylic-box',
    'champagne-orchid-bouquet',
    'pink-rose-basket',
    'black-cone-red-rose',
    'white-rose-ribbon-box',
    'black-manta-bouquet',
    'pink-peony-basket',
    'ice-blue-rose-bouquet',
  ],
  mom: [
    'pink-orchid-pot',
    'white-orchid-vase',
    'pink-rose-basket',
    'pink-peony-basket',
    'champagne-orchid-bouquet',
    'noble-fir-bucket',
    'tulip-moss-box',
    'red-rose-acrylic-box',
  ],
  friend: [
    'tulip-moss-box',
    'bunny-sweetpea-box',
    'pink-peony-basket',
    'ice-blue-rose-bouquet',
    'blue-delphinium-basket',
    'pink-yellow-tulip-mini',
    'lavender-iris-mini',
    'pink-rose-basket',
    'pink-dandelion-preserved',
    'champagne-orchid-bouquet',
  ],
  male: [
    'calla-green-cascade',
    'calla-arc-bouquet',
    'white-rose-ribbon-box',
    'black-manta-bouquet',
    'burgundy-anthurium-table',
    'black-cone-red-rose',
    'white-orchid-vase',
    'noble-fir-bucket',
    'blue-delphinium-basket',
  ],
  self: [
    'marigold-sculpture',
    'pink-gerbera-leaf',
    'white-orchid-vase',
    'pink-yellow-tulip-mini',
    'lavender-iris-mini',
    'calla-arc-bouquet',
    'burgundy-anthurium-table',
    'manta-oat-bouquet',
    'pink-dandelion-preserved',
    'pink-orchid-pot',
    'pink-rose-basket',
  ],
};

/** 按氛围与香调整理的推荐优先级映射（mild 淡雅低香由真实花材气味实时校验） */
export const VIBE_AFFINITY: Readonly<Record<Exclude<VibeKey, 'mild'>, readonly string[]>> = {
  fresh: [
    'tulip-moss-box',
    'white-orchid-vase',
    'pink-rose-basket',
    'champagne-orchid-bouquet',
    'lavender-iris-mini',
    'ice-blue-rose-bouquet',
    'bunny-sweetpea-box',
    'pink-yellow-tulip-mini',
    'blue-delphinium-basket',
    'pink-dandelion-preserved',
    'pink-peony-basket',
    'pink-orchid-pot',
    'calla-arc-bouquet',
  ],
  cool: [
    'black-manta-bouquet',
    'white-rose-ribbon-box',
    'calla-green-cascade',
    'calla-arc-bouquet',
    'burgundy-anthurium-table',
    'black-cone-red-rose',
    'manta-oat-bouquet',
    'red-rose-acrylic-box',
    'red-rose-wing-bucket',
    'noble-fir-bucket',
  ],
  warm: [
    'marigold-sculpture',
    'red-rose-wing-bucket',
    'red-rose-acrylic-box',
    'black-cone-red-rose',
    'pink-yellow-tulip-mini',
    'pink-gerbera-leaf',
    'pink-peony-basket',
    'bunny-sweetpea-box',
    'tulip-moss-box',
    'blue-delphinium-basket',
  ],
};

/** 未筛选时的默认精选顺序（覆盖多形态与猫狗友好款） */
export const DEFAULT_PICKER_ORDER: readonly string[] = [
  'pink-rose-basket',
  'champagne-orchid-bouquet',
  'tulip-moss-box',
  'white-orchid-vase',
  'red-rose-acrylic-box',
  'pink-yellow-tulip-mini',
];

/** 静态精选手写贺卡短句库（按送礼对象分组，顺序轮换） */
export const SCENE_GREETINGS: Readonly<Record<RecipientKey | 'default', readonly string[]>> = {
  default: [
    '愿你手边有花，心里有光。',
    '寻常日子，也值得一束花。',
    '把好天气，留一份给你。',
    '愿此刻的欢喜，慢慢开。',
  ],
  lover: [
    '寻常的一天，因为是和你，就值得纪念。',
    '偏爱不用等节日，今天也想把花送给你。',
    '想把此刻的温柔和欢喜，都交到你手里。',
    '四季流转，你在身边便是好风景。',
  ],
  mom: [
    '愿花在案头慢慢开，愿您日日都有好心情。',
    '不用忙碌的日子里，请先好好照顾自己。',
    '把一份轻盈的好天气送给您，愿平安喜乐常伴。',
    '感谢您一直以来的温柔照料，愿岁岁安康。',
  ],
  friend: [
    '又是一年花开，愿你自在生长，事事明朗。',
    '带来一点晴天，陪你度过今天。',
    '愿你的小愿望，都有地方慢慢开花。',
    '和合拍的人分享一束花，心情也会变轻盈。',
  ],
  male: [
    '愿往后的日子，安静明亮，自在舒展。',
    '祝新程顺遂，忙碌之余也有松弛时刻。',
    '一束克制清爽的绿意与花影，祝今日好心情。',
    '愿生活有条不紊，案头常有新意。',
  ],
  self: [
    '一小束晴天，送给认真生活的自己。',
    '把喜欢的颜色摆在窗边，今天也要轻盈度过。',
    '不必等待特别的理由，今天本身就值得被犒赏。',
    '愿屋里有花香，心里有留白。',
  ],
};
