import { SEASON_CONFIG } from '../../config/seasons';

/** 默认光球色系对齐春季流雾与品牌柔粉令牌（--accent / --flora-wash-mid / --flora-wash-start） */
const DEFAULT_ORB_COLORS = ['#FFB3C7', SEASON_CONFIG.spring.washMid, SEASON_CONFIG.spring.washStart];

Component({
  properties: {
    colors: {
      type: Array,
      value: DEFAULT_ORB_COLORS,
    },
    size: {
      type: String,
      value: 'sm',
    },
  },
});
