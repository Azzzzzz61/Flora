# 芙洛拉 Flora · 品牌核心视觉资产（v1 暂定稿）

本目录沉淀「芙洛拉 Flora」当前阶段定下的 **三件核心品牌视觉资产**（App 图标 / 微信小程序头像、中文「芙洛拉」艺术字、英文「Flora」艺术字），遵循 [../design-system/DESIGN.md](../design-system/DESIGN.md) 的纯白画廊 `#FFFFFF` × 深紫墨黑 `#0B051D` × 芙洛拉柔粉 `#FFB3C7` 视觉规范。

双击离线打开 **[preview.html](preview.html)** 可直接核对全套资产在 iOS 桌面图标、微信 32–60px 圆形头像、App 启动页、页面顶部轻品牌标及「微信定制配方卡」中的真实呈现效果。

## 资产清单（`assets/`）

| 文件 | 规格 | 用途说明 |
| --- | --- | --- |
| [flora-icon-square.jpg](assets/flora-icon-square.jpg) | `1024 × 1024` 纯白实底 | iOS 圆角方形桌面图标、微信小程序圆形头像原稿 |
| [flora-icon.png](assets/flora-icon.png) | `1024 × 1024` 透明底 PNG | 已去底并校准 `#0B051D` / `#FFB3C7`，可直接叠放于四季光晕、顶栏、启动页与卡片抬头 |
| [flora-wordmark-cn.png](assets/flora-wordmark-cn.png) | `814 × 285` 透明底精裁 PNG | 中文「芙洛拉」艺术字（校准 `#0B051D`，可直接用于中英组合与配方卡落款） |
| [flora-wordmark-cn.jpg](assets/flora-wordmark-cn.jpg) | `1024 × 576` 纯白底原稿 | 中文「芙洛拉」原始高清底稿 |
| [flora-wordmark-en.png](assets/flora-wordmark-en.png) | `751 × 306` 透明底精裁 PNG | 英文「Flora」法式花体艺术字（校准 `#0B051D`，可直接用于启动页、顶栏与配方卡落款） |
| [flora-wordmark-en.jpg](assets/flora-wordmark-en.jpg) | `1024 × 576` 纯白底原稿 | 英文「Flora」原始高清底稿 |

## 色彩与使用红线

- **底色优先纯白画廊 `#FFFFFF`**，也可直接以透明 PNG 叠放在浅色四季柔雾光晕（`#CFC8EA → #F3C8DC`）之上；
- **深紫墨黑 `#0B051D`** 承担全部字形与图标 80% 以上的主体轮廓，严禁替换为生硬纯黑 `#000000`；
- **芙洛拉柔粉 `#FFB3C7`** 仅用于图标内侧花心瓣实心点睛，严禁做白底孤立细粉线或在柔粉上放置白字。

## 后续 v2 精修备忘（待正式发版前迭代）

1. **品牌图标**：强化花瓣间白色负空间自然形成的隐含字母 **`F`** 轮廓，进一步理顺内侧两瓣弧线与 32px 微信圆头像的光学居中，并沉淀纯矢量 SVG 源文件。
2. **中英艺术字**：微调英文 `Flora` 中 `l` 左下方多余短尾与 `o → r` 细笔过渡，稳固 12px 配方卡落款的细笔下限，并将中英双字标统一转制为生产级矢量 SVG。
