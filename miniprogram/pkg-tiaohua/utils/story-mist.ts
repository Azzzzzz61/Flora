/**
 * 单花详情页「花语诗笺」动态花雾背景纯函数模块（方案 1 · 三色 1:1:1 均衡花雾）
 *
 * 设计约束：
 * - 基于单花 3 色 orb 推导三团等权柔和花雾、微沾花色的边框与短横线；
 * - 纯白/极浅花走独立暖奶杏 + 护瓣微露 + 叶脉淡青方案，避免纯白雾团失效；
 * - 全部颜料经真实 WCAG 相对亮度兜底（二分向暖纸 #FAF8F6 混白），确保 63 款花材
 *   在最深双团交叠处仍满足 WCAG 2.1 AA（眉标/正文 >= 4.5，宋体金句 >= 7.0）；
 * - 直接输出微信 WebView 全端兼容的行内 style 字符串，不把 CSS 变量放进 radial-gradient()。
 */

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface StoryMistContrast {
  readonly eyebrow: number;
  readonly body: number;
  readonly quote: number;
}

export interface StoryMistStyle {
  readonly cardStyle: string;
  readonly ruleStyle: string;
  readonly blobAStyle: string;
  readonly blobBStyle: string;
  readonly blobCStyle: string;
  readonly pigments: readonly [string, string, string];
  readonly alphas: readonly [number, number, number];
  readonly borderColor: string;
  readonly ruleColor: string;
  readonly isWhiteFlower: boolean;
  readonly worstCaseContrast: StoryMistContrast;
}

export const FALLBACK_ORB = ['#FFB3C7', '#FCE6ED', '#79AE7A'] as const;
export const PAPER_HEX = '#FAF8F6';
export const BORDER_BASE_HEX = '#EFEBF2';
export const RULE_BASE_HEX = '#D6CFD9';
export const EYEBROW_TEXT_HEX = '#5E5868';
export const QUOTE_TEXT_HEX = '#0B051D';
export const BODY_TEXT_HEX = '#4F4959';

const HEX_6_RE = /^#[0-9A-Fa-f]{6}$/;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function roundRgb(rgb: Rgb): Rgb {
  return {
    r: clamp(Math.round(rgb.r), 0, 255),
    g: clamp(Math.round(rgb.g), 0, 255),
    b: clamp(Math.round(rgb.b), 0, 255),
  };
}

export function parseHex(hex: string): Rgb | null {
  if (typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  if (!HEX_6_RE.test(trimmed)) return null;
  return {
    r: parseInt(trimmed.slice(1, 3), 16),
    g: parseInt(trimmed.slice(3, 5), 16),
    b: parseInt(trimmed.slice(5, 7), 16),
  };
}

function mustParseHex(hex: string): Rgb {
  const parsed = parseHex(hex);
  if (!parsed) throw new Error('Invalid static hex: ' + hex);
  return parsed;
}

const PAPER_RGB = mustParseHex(PAPER_HEX);
const BORDER_BASE_RGB = mustParseHex(BORDER_BASE_HEX);
const RULE_BASE_RGB = mustParseHex(RULE_BASE_HEX);
const WHITE_PIG_A_RGB = mustParseHex('#ECDDC4');
const WHITE_PIG_B_FALLBACK_RGB = mustParseHex('#DCE4DF');
const EYEBROW_TEXT_RGB = mustParseHex(EYEBROW_TEXT_HEX);
const QUOTE_TEXT_RGB = mustParseHex(QUOTE_TEXT_HEX);
const BODY_TEXT_RGB = mustParseHex(BODY_TEXT_HEX);
const FALLBACK_RGBS: readonly [Rgb, Rgb, Rgb] = [
  mustParseHex(FALLBACK_ORB[0]),
  mustParseHex(FALLBACK_ORB[1]),
  mustParseHex(FALLBACK_ORB[2]),
];

export function rgbToHex(rgb: Rgb): string {
  const c = roundRgb(rgb);
  const toPart = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
  return '#' + toPart(c.r) + toPart(c.g) + toPart(c.b);
}

function channelLum(c255: number): number {
  const s = clamp(c255, 0, 255) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** WCAG 2.1 相对亮度（0..1） */
export function relLum(rgb: Rgb): number {
  return 0.2126 * channelLum(rgb.r) + 0.7152 * channelLum(rgb.g) + 0.0722 * channelLum(rgb.b);
}

/** WCAG 2.1 对比度（1..21） */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function rgbToHsl(rgb: Rgb): { readonly h: number; readonly s: number; readonly l: number } {
  const r = clamp(rgb.r, 0, 255) / 255;
  const g = clamp(rgb.g, 0, 255) / 255;
  const b = clamp(rgb.b, 0, 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / d + 2) * 60;
    } else {
      h = ((r - g) / d + 4) * 60;
    }
  }
  return { h, s, l };
}

export function hslSat(rgb: Rgb): number {
  return rgbToHsl(rgb).s;
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return roundRgb({
    r: (r + m) * 255,
    g: (g + m) * 255,
    b: (b + m) * 255,
  });
}

/** 线性混色：t=0 返回 a，t=1 返回 b */
export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const ratio = clamp(t, 0, 1);
  return {
    r: a.r * (1 - ratio) + b.r * ratio,
    g: a.g * (1 - ratio) + b.g * ratio,
    b: a.b * (1 - ratio) + b.b * ratio,
  };
}

/** Porter-Duff source-over：将半透明前景色叠在底色上 */
function compositeOver(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return mixRgb(bg, fg, clamp(alpha, 0, 1));
}

/**
 * 真实 WCAG 相对亮度兜底：
 * 若 rgb 的相对亮度低于 minRelLum，二分向暖纸 #FAF8F6 线性混白直到 8-bit 舍入后 relLum >= minRelLum。
 */
export function ensureMinLum(rgb: Rgb, minRelLum: number): Rgb {
  const base = roundRgb(rgb);
  if (minRelLum <= 0 || relLum(base) >= minRelLum) return base;
  if (relLum(PAPER_RGB) < minRelLum) return PAPER_RGB;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const cand = roundRgb(mixRgb(base, PAPER_RGB, mid));
    if (relLum(cand) >= minRelLum) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return roundRgb(mixRgb(base, PAPER_RGB, hi));
}

export function normalizePigment(
  rgb: Rgb,
  minL: number,
  maxL: number,
  maxS: number,
  minS = 0,
  minRelLum = 0,
): Rgb {
  const { h, s, l } = rgbToHsl(rgb);
  const nextL = clamp(l, minL, maxL);
  const nextS = clamp(s, minS, maxS);
  const adjusted = hslToRgb(h, nextS, nextL);
  return minRelLum > 0 ? ensureMinLum(adjusted, minRelLum) : adjusted;
}

function resolveOrbRgbs(orb?: readonly string[] | null): readonly [Rgb, Rgb, Rgb] {
  if (!orb || orb.length < 3) return FALLBACK_RGBS;
  const c0 = parseHex(orb[0]);
  const c1 = parseHex(orb[1]);
  const c2 = parseHex(orb[2]);
  if (!c0 || !c1 || !c2) return FALLBACK_RGBS;
  return [c0, c1, c2];
}

function formatAlpha(alpha: number): string {
  return String(Number(clamp(alpha, 0, 1).toFixed(4)));
}

function buildBlobStyle(rgb: Rgb, alpha: number): string {
  const c = roundRgb(rgb);
  const a0 = formatAlpha(alpha);
  const a1 = formatAlpha(alpha * 0.58);
  const a2 = formatAlpha(alpha * 0.20);
  const prefix = `rgba(${c.r}, ${c.g}, ${c.b}, `;
  return `background:radial-gradient(closest-side, ${prefix}${a0}) 0%, ${prefix}${a1}) 44%, ${prefix}${a2}) 74%, ${prefix}0) 100%);`;
}

function computeWorstCaseContrast(
  pigs: readonly [Rgb, Rgb, Rgb],
  alphas: readonly [number, number, number],
): StoryMistContrast {
  const surfaces: Rgb[] = [PAPER_RGB];
  for (let i = 0; i < 3; i++) {
    const single = compositeOver(pigs[i], PAPER_RGB, alphas[i]);
    surfaces.push(single);
    for (let j = 0; j < 3; j++) {
      if (i === j) continue;
      surfaces.push(compositeOver(pigs[j], single, alphas[j]));
    }
  }
  let eyebrow = Infinity;
  let body = Infinity;
  let quote = Infinity;
  for (const surface of surfaces) {
    eyebrow = Math.min(eyebrow, contrastRatio(EYEBROW_TEXT_RGB, surface));
    body = Math.min(body, contrastRatio(BODY_TEXT_RGB, surface));
    quote = Math.min(quote, contrastRatio(QUOTE_TEXT_RGB, surface));
  }
  return { eyebrow, body, quote };
}

export function buildStoryMistStyle(orb?: readonly string[] | null): StoryMistStyle {
  const [c0, c1, c2] = resolveOrbRgbs(orb);
  const isWhiteFlower = relLum(c0) >= 0.85 && hslSat(c0) <= 0.45;

  let pigA: Rgb;
  let pigB: Rgb;
  let pigC: Rgb;
  let accent: Rgb;
  let aAlpha: number;
  let bAlpha: number;
  let cAlpha: number;

  if (isWhiteFlower) {
    pigA = WHITE_PIG_A_RGB;
    pigB = relLum(c1) < 0.91 && hslSat(c1) > 0.12
      ? normalizePigment(c1, 0.72, 0.82, 0.46, 0.24, 0.58)
      : WHITE_PIG_B_FALLBACK_RGB;
    pigC = normalizePigment(c2, 0.66, 0.78, 0.46, 0.24, 0.56);
    accent = normalizePigment(c2, 0.56, 0.68, 0.36, 0, 0);
    aAlpha = 0.40;
    bAlpha = 0.39;
    cAlpha = 0.38;
  } else {
    const isDark = relLum(c0) < 0.20;
    pigA = normalizePigment(c0, isDark ? 0.68 : 0.65, 0.80, 0.74, 0.16, 0.56);
    pigB = relLum(c1) > 0.94
      ? normalizePigment(c0, 0.76, 0.84, 0.58, 0.16, 0.60)
      : normalizePigment(c1, 0.68, 0.82, 0.72, 0.16, 0.58);
    pigC = normalizePigment(c2, 0.66, 0.78, 0.56, 0.18, 0.56);
    accent = normalizePigment(c0, 0.52, 0.68, 0.56, 0, 0);
    aAlpha = 0.31;
    bAlpha = 0.30;
    cAlpha = 0.30;
  }

  const borderColor = rgbToHex(mixRgb(accent, BORDER_BASE_RGB, 0.76));
  const ruleColor = rgbToHex(mixRgb(accent, RULE_BASE_RGB, 0.50));
  const pigs: readonly [Rgb, Rgb, Rgb] = [pigA, pigB, pigC];
  const alphas: readonly [number, number, number] = [aAlpha, bAlpha, cAlpha];

  return {
    cardStyle: `border-color:${borderColor};`,
    ruleStyle: `background-color:${ruleColor};`,
    blobAStyle: buildBlobStyle(pigA, aAlpha),
    blobBStyle: buildBlobStyle(pigB, bAlpha),
    blobCStyle: buildBlobStyle(pigC, cAlpha),
    pigments: [rgbToHex(pigA), rgbToHex(pigB), rgbToHex(pigC)],
    alphas,
    borderColor,
    ruleColor,
    isWhiteFlower,
    worstCaseContrast: computeWorstCaseContrast(pigs, alphas),
  };
}
