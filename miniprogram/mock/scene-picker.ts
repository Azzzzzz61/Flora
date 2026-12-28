import type { RecipientKey, VibeKey } from '../types/scene-picker';
export { RECIPIENT_OPTIONS, VIBE_OPTIONS, SCENE_FORM_OPTIONS, FORM_LABEL_MAP } from '../config/catalog-constants';

const ELDER_AFFINITY: readonly string[] = [
  'pink-orchid-pot',
  'white-orchid-vase',
  'pink-rose-basket',
  'pink-peony-basket',
  'champagne-orchid-bouquet',
  'noble-fir-bucket',
  'tulip-moss-box',
  'red-rose-acrylic-box',
];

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
  mom: ELDER_AFFINITY,
  elder: ELDER_AFFINITY,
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
