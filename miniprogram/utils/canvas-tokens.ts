/**
 * Canvas 2D 统一色表 —— 与 miniprogram/styles/tokens.wxss 1:1 同步
 *
 * 凡 Canvas 导出（花束卡、个人花艺名片）均从此处取值，禁止散落硬编码色值：
 * - canvas          ↔ --bg / --surface (#FFFFFF)
 * - surfaceSubtle   ↔ --surface-warm (#F6F6F8)
 * - surfaceBlush    ↔ --flora-surface-blush (#FFF2F6)
 * - inkPrimary      ↔ --fg (#0B051D)
 * - inkSecondary    ↔ --fg-2 (#5E5868)
 * - inkTertiary     ↔ --meta (#736D7E)
 * - borderHairline  ↔ --border-soft (#EFEBF2)
 * - successBg/Fg    ↔ --flora-success-bg / --success
 * - warningBg/Fg    ↔ --flora-warning-bg / --warn
 * - errorBg/Fg      ↔ --flora-error-bg / --danger
 */

export const CANVAS_DPR = 3;

export const CANVAS_COLORS = {
  canvas: '#FFFFFF',
  surfaceSubtle: '#F6F6F8',
  surfaceBlush: '#FFF2F6',
  inkPrimary: '#0B051D',
  inkSecondary: '#5E5868',
  inkTertiary: '#736D7E',
  borderHairline: '#EFEBF2',
  successBg: '#E7F6EE',
  successFg: '#156B40',
  warningBg: '#FFF3DC',
  warningFg: '#875000',
  errorBg: '#FDECEF',
  errorFg: '#B51D38',
} as const;
