import { BRAND_ASSETS, resolveMediaUrl } from '../config/media';
import type { BouquetRecipeCard } from '../types/bouquet';

/**
 * Canvas 2D 高清微信定制配方卡导出规格与骨架工具（供 M1-04 完整实现）
 *
 * 设计红线对齐（DESIGN.md & tiaohua.html S07 / wode.html S02）：
 * - 纯白卡片底 #FFFFFF，中性图底 #F6F6F8（绝不刷粉）
 * - 深紫墨黑文字 #0B051D（绝不用纯黑 #000000）
 * - 眉标带官方 flora-icon.png，落款带 flora-wordmark-cn.png + flora-wordmark-en.png
 */

export const RECIPE_CANVAS_SPEC = {
  logicalWidth: 375,
  logicalHeight: 660,
  pixelRatio: 2,
  colors: {
    canvas: '#FFFFFF',
    surfaceSubtle: '#F6F6F8',
    surfaceBlush: '#FFF2F6',
    inkPrimary: '#0B051D',
    inkSecondary: '#5E5868',
    inkTertiary: '#736D7E',
    borderCard: '#E9E5EE',
    borderHairline: '#EFEBF2',
    successBg: '#E7F6EE',
    successFg: '#156B40',
    warningBg: '#FFF3DC',
    warningFg: '#875000',
  },
  brandAssets: BRAND_ASSETS,
} as const;

export interface RecipeCanvasExportResult {
  readonly tempFilePath: string;
  readonly width: number;
  readonly height: number;
}

/**
 * 校验并整理用于 Canvas 2D 绘制的本地或远端图片路径清单
 */
export function getRecipeCardImageUrls(recipe: BouquetRecipeCard): {
  readonly coverUrl: string;
  readonly explodedUrl?: string;
  readonly brandIconUrl: string;
  readonly wordmarkCnUrl: string;
  readonly wordmarkEnUrl: string;
} {
  return {
    coverUrl: resolveMediaUrl(recipe.coverImageKey),
    explodedUrl: recipe.explodedImageKey ? resolveMediaUrl(recipe.explodedImageKey) : undefined,
    brandIconUrl: BRAND_ASSETS.icon,
    wordmarkCnUrl: BRAND_ASSETS.wordmarkCn,
    wordmarkEnUrl: BRAND_ASSETS.wordmarkEn,
  };
}

/**
 * 将配方卡转为可读纯文本（用于剪贴板快捷复制或极端低端机降级发送给花店）
 */
export function formatRecipePlainText(recipe: BouquetRecipeCard): string {
  const lines: string[] = [
    `【芙洛拉 Flora · 花束定制参考单】`,
    `款式：${recipe.name}（${recipe.sizeSpec}）`,
    `主花：${recipe.recipeSummary.main}`,
    `配花：${recipe.recipeSummary.secondary}`,
    `叶材：${recipe.recipeSummary.foliage}`,
    `包装：${recipe.recipeSummary.wrapping}`,
    `花期：${recipe.vaseLife}`,
  ];
  if (recipe.selectedPrefs.length > 0) {
    lines.push(`偏好：${recipe.selectedPrefs.join(' / ')}`);
  }
  if (recipe.customNote.trim()) {
    lines.push(`备注：${recipe.customNote.trim()}`);
  }
  if (recipe.greeting.trim()) {
    lines.push(`贺卡语：「${recipe.greeting.trim()}」`);
  }
  lines.push('灵感参考配方，实际花材可交由花店按当日鲜切微调 · 由 芙洛拉 Flora 生成');
  return lines.join('\n');
}
