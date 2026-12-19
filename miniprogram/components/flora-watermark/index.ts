import { BRAND_ASSETS } from '../../config/media';

Component({
  properties: {
    /** 尺寸档位：sm 用于双列花束卡片，md 用于详情大图与花束卡 */
    size: {
      type: String,
      value: 'md',
    },
    /** 距容器底部像素偏移（花束详情头图需抬高至 32px 避开圆角上浮正文区） */
    offsetBottom: {
      type: Number,
      value: -1,
    },
    /** 距容器右侧像素偏移 */
    offsetRight: {
      type: Number,
      value: -1,
    },
  },
  data: {
    iconMono: BRAND_ASSETS.iconMono,
    wordmarkEn: BRAND_ASSETS.wordmarkEn,
  },
});
