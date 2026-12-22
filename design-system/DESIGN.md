---
name: 芙洛拉 Flora
category: E-Commerce & Mobile Lifestyle
surface: web
description: "纯白画廊 × 轻雾四季光晕 × 深紫墨黑锚点 × 芙洛拉柔粉点缀的移动端花束图鉴与植物内容设计系统（微信小程序首发，兼容 iOS / Android）。"
colors:
  background: "#FFFFFF"
  surface: "#FFFFFF"
  surface-subtle: "#F6F6F8"
  surface-blush: "#FFF2F6"
  border: "#E9E5EE"
  divider: "#EFEBF2"
  ink: "#0B051D"
  secondary: "#5E5868"
  muted: "#736D7E"
  brand-primary: "#FFB3C7"
  brand-pressed: "#F49CB4"
  cta-primary: "#0B051D"
  accent-iris: "#5B3FD9"
  highlight-lime: "#DAF79A"
  success: "#156B40"
  warning: "#875000"
  error: "#B51D38"
  wash-spring-start: "#CFC8EA"
  wash-spring-mid: "#F3C8DC"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Noto Sans SC, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: "34px"
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Noto Sans SC, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: "28px"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Noto Sans SC, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "23px"
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Hiragino Sans GB, Noto Sans SC, sans-serif"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: "16px"
rounded:
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  dock: "32px"
  pill: "9999px"
---

# 芙洛拉 Flora 移动端设计系统（DESIGN.md）

> Category: E-Commerce & Mobile Lifestyle

> 适用于 **OpenDesign / Claude Design** 导入，也作为微信小程序首发及后续 iOS / Android 开发的视觉语言单一事实来源。
> **边界声明**：本文件只定义色彩、字体、材质、间距、圆角、阴影、动效与通用原子控件规范，**不预设任何具体业务页面的信息架构或首屏布局**。导入设计工具后，再结合 [产品共识](../docs/product.md) 逐页按真实需求设计与迭代。

配套文件：[tokens.css](tokens.css)（OpenDesign 标准 CSS 变量）、[tokens.json](tokens.json)（结构化语义参数）、[USAGE.md](USAGE.md)（Agent 阅读路由）；双击离线打开 [preview.html](preview.html) 可直接核对色板、字号、四季光晕与原子控件样式。

---

## 1. Visual Theme & Atmosphere（视觉气质）

芙洛拉的界面气质是 **「纯白画廊 × 轻雾氛围 × 墨黑结构 × 柔和悬浮」**（视觉参考现代 Klarna iOS 的通透、克制与顺滑感，专为鲜花展示与本地精品花店场景优化）：

- **纯白画廊让花色唱主角**：主体画布使用纯白 `#FFFFFF`，图片容器使用纯中性浅灰 `#F6F6F8`，不给照片加粉色底板或统一滤镜，确保任何花色（正红、明黄、紫调、奶白）保持真实。
- **克制的淡雾粉紫光晕**：需要营造顶部氛围的区域（如探索类首屏顶栏），可使用一层极柔和的淡紫到樱粉大气渐变（`#CFC8EA → #F3C8DC → #FFFFFF`）自然融进纯白画布，配合半透明毛玻璃卡片与悬浮纯白胶囊控件。
- **墨黑锚点 + 柔粉点缀**：
  - 浅色模式下，全宽首要行动按钮采用**深紫墨黑 `#0B051D` 配纯白字**，利落高级且不与花束色彩冲突；
  - **芙洛拉柔粉 `#FFB3C7`** 用于品牌徽标、温暖强调与关键高亮（深色模式下升为主按钮色），且**柔粉上永远配深墨黑文字 `#0B051D`，绝不放白字**。
- **轻边线、软投影、慢滑行**：常规内容用极细暖灰边线 `#E9E5EE` 与留白分界，摒弃生硬的重线框感；悬浮底栏、毛玻璃卡与底部弹层使用带微弱紫调的低透明度弥散阴影，辅以 280–340ms 顺滑缓动。

---

## 2. Color Palette & Roles（色彩系统与语义角色）

所有文字与语义配对均通过 **WCAG 2.1 AA（≥ 4.5:1）** 实测，核心文本与按钮达到 **AAA（≥ 7:1）**。

### 2.1 浅色与深色语义色板

| 分类 | Token | 浅色模式 | 深色模式 | 使用角色 |
| --- | --- | --- | --- | --- |
| 画布与表面 | `canvas` | `#FFFFFF` | `#0B051D` | 主页面底色、内容画布 |
| | `surface-subtle` | `#F6F6F8` | `#161028` | **图片与媒体容器**、输入框默认底、骨架屏（中性无偏色） |
| | `surface-blush` | `#FFF2F6` | `#26182D` | 柔粉分组底、选中行浅洗色、轻提示区块 |
| | `surface-elevated` | `#FFFFFF` | `#1D1632` | 浮起卡片、底部弹层、悬浮搜索框 |
| | `surface-glass` | `rgba(255,255,255,0.78)` | `rgba(31,23,50,0.76)` | 顶部光晕区毛玻璃卡片，须配 `blur(16–18px)` 与 `border-glass` |
| | `surface-dark` | `#0B051D` | `#1D1632` | 深色锚点卡片、轻提示条底色 |
| 顶部光晕 | `wash-start / mid / end` | `#CFC8EA / #F3C8DC / #FFFFFF` | `#2C2050 / #45213D / #0B051D` | 可选的顶部大气光晕渐变，底部必须平滑融进 `canvas` |
| 文字层级 | `ink-primary` | `#0B051D` | `#F6F3FA` | 标题、正文、金额、核心结构（带微弱紫调的墨黑，非纯黑 `#000`） |
| | `ink-secondary` | `#5E5868` | `#C6BCD2` | 副标、辅助说明、元数据 |
| | `ink-tertiary` | `#736D7E` | `#9B91AA` | 占位符、时间戳、图注与免责说明 |
| | `ink-inverse` | `#FFFFFF` | `#0B051D` | 深色锚点或浅色墨黑按钮上的反白文字 |
| 品牌与操作 | `cta-primary-bg / fg` | `#0B051D` / `#FFFFFF` | `#FFB3C7` / `#0B051D` | 页面首要行动按钮 |
| | `cta-primary-pressed` | `#1E1636` | `#F49CB4` | 主按钮按下态 |
| | `brand-pink / pressed` | `#FFB3C7` / `#F49CB4` | `#FFB3C7` / `#F49CB4` | 品牌徽标、温暖强调按钮、高亮填充 |
| | `on-brand` | `#0B051D` | `#0B051D` | 芙洛拉柔粉上的文字（**固定墨黑，禁止白字**） |
| | `accent-iris / soft` | `#5B3FD9` / `#F2EEFF` | `#BBA9FF` / `#261E45` | 轻链接（「查看全部」）、极细步骤进度条、轻量人气角标 |
| | `disabled-bg / ink` | `#F2F0F5` / `#767080` | `#211B33` / `#8E849E` | 禁用按钮、不可选控件 |
| 边线与焦点 | `border-hairline` | `#EFEBF2` | `#28203B` | 列表分割线、卡片内部分割线、网格细线 |
| | `border-card` | `#E9E5EE` | `#332948` | 静息卡片、胶囊下拉筛选器轻描边 |
| | `border-control` | `#D4CEDC` | `#4D4266` | 浅色色点防融入白底的细边 |
| | `border-input` | `#8D8799` | `#7A6E94` | 表单输入框静息边，浅色模式下对白底和中性图底均达到 3:1 |
| | `border-focus` | `#0B051D` | `#FFB3C7` | 输入框聚焦环、色点双环外框、键盘焦点轮廓 |
| | `border-glass` | `rgba(255,255,255,0.90)` | `rgba(255,255,255,0.12)` | 毛玻璃卡片边缘高光细线 |
| 语义状态 | `success-fg / bg` | `#156B40` / `#E7F6EE` | `#8AE0AC` / `#143025` | 正向说明、可服务/已送达等绿字与浅绿底 |
| | `highlight-fg / bg` | `#1E3308` / `#DAF79A` | `#1A2B08` / `#D5F58E` | 招牌浅草绿优选徽章（如「今日可约」「优选」） |
| | `warning-fg / bg` | `#875000` / `#FFF3DC` | `#FFD58A` / `#362712` | 待确认提醒、需预约/花材待核实提示 |
| | `error-fg / bg` | `#B51D38` / `#FDECEF` | `#FF9FB3` / `#3B1826` | 错误提示、发送失败与表单校验报错 |
| 浮层与底栏 | `scrim` | `rgba(11,5,29,0.42)` | `rgba(5,2,14,0.68)` | 底部弹层与弹窗背景遮罩 |
| | `dock-bg` | `rgba(255,255,255,0.92)` | `rgba(26,20,44,0.90)` | 悬浮底栏半透明磨砂底 |
| | `dock-active-pill` | `#EFEFF4` | `#30274A` | 悬浮底栏当前激活项的内胶囊底 |

> **关键对比度规则**：浅色模式下，芙洛拉柔粉 `#FFB3C7` 在白底上对比度仅 `1.71:1`（低于非文本 3:1 标准）。因此柔粉只能用于**配墨字的大块面填充或顶部氛围光晕**，禁止单独用作白底上的细边框、孤立细线图标或文字色。

### 2.2 四季顶部光晕槽位（Seasonal Atmospheric Wash）

鲜花具有天然季节性，芙洛拉预留了一组**顶部光晕独立槽位**，支持随四季或节日花期轻盈换肤，毛玻璃浮卡（`surface-glass`）会自然透出当季色调：

- **替换边界（铁律）**：换季**只允许替换 `wash-start` 与 `wash-mid` 这 2 个 Token**，绝不改动纯白主画布 `#FFFFFF`、中性图底 `#F6F6F8`、深紫墨黑主按钮 `#0B051D`、芙洛拉品牌粉 `#FFB3C7` 及全部语义状态色。
- **明度与融合约束**：浅色模式光晕必须保持高明度、低饱和的淡雾粉彩（与 `#0B051D` 深色状态栏/正文文字保持高对比度），底部 `wash-end` 必须无缝融进 `canvas`。
- **出稿默认**：在 Claude Design / Open Design 中逐页出图时，默认统一采用 **「春 · 樱雾粉紫」**，确保多页评审风格稳定。

| 季节 | 名称 | 浅色 `wash-start → wash-mid` | 深色 `wash-start → wash-mid` | 花季氛围联想 |
| --- | --- | --- | --- | --- |
| `spring`（默认） | 春 · 樱雾粉紫 | `#CFC8EA` → `#F3C8DC` | `#2C2050` → `#45213D` | 荔枝玫瑰、郁金香、芍药 |
| `summer` | 夏 · 晴空薄荷 | `#C8E4EC` → `#D4ECDD` | `#193245` → `#1B3A32` | 绣球、荷花、洋桔梗、白绿色系 |
| `autumn` | 秋 · 桂影暖杏 | `#F3D5B8` → `#F2D0D6` | `#462E20` → `#452531` | 桂花、香槟/焦糖玫瑰、向日葵 |
| `winter` | 冬 · 初雪冷莓 | `#D5DCEF` → `#E7D4E8` | `#212946` → `#372342` | 冬青红果、白雪山、冷调花束 |

---

## 3. Typography Rules（字体与数字排版）

- **字体栈**：遵循设备原生无衬线字体（`-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Segoe UI", sans-serif`）。
- **中文排版**：自然字距（仅大标题与大金额用轻微负字距 `-0.2 ~ -0.4px`），正文保持舒展行高（`1.5x` 左右）。
- **等宽数字**：凡出现价格、距离、数量，强制开启 `font-variant-numeric: tabular-nums`，确保纵向位数与小数点整齐对齐。
- **动态大字**：标题、正文与金额允许跟随系统大字模式缩放，容器和按钮随内容自然增高；底部导航标签保持紧凑固定字号防截断。

| 角色 | Token | 字号 / 行高 (px) | 字重 | 字距 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 页面大标题 | `title-large` | 26 / 34 | 700 | -0.4 | 顶部主标题、引导页标题 |
| 重点金额 | `price-lg` | 24 / 30 | 700 | -0.3 | 详情或报价区重点数字，`tabular-nums` |
| 分组标题 | `section` | 20 / 28 | 700 | -0.2 | 页面内二级区块标题 |
| 次级标题 | `subheading` | 17 / 24 | 600 | -0.1 | 卡片重点标题、主体名称 |
| 条目主标题 | `item` | 16 / 23 | 600 | 0 | 列表项标题、作品/商品名称 |
| 列表金额 | `price-row` | 16 / 22 | 700 | 0 | 卡片或列表行右侧金额，`tabular-nums` |
| 按钮文字 | `button` | 15 / 20 | 600 | 0 | 主按钮、次按钮标签 |
| 正文 | `body` | 15 / 23 | 400 | 0 | 描述文本、输入框内容、说明文字 |
| 辅助信息 | `meta` | 13 / 19 | 400 | 0 | 副标题、距离、配送与花材补充 |
| 标签 / 徽章 | `label` | 12 / 16 | 600 | 0.1 | 状态胶囊、精选标签 |
| 导航标签 | `tab` | 11 / 14 | 600 | 0.1 | 底部导航中文名（固定不溢出） |
| 图注 / 补充说明 | `caption` | 11 / 16 | 400 | 0 | 图注、价格免责与轻提示 |

---

## 4. Layout, Radius, Borders & Elevation（间距、圆角、边线与投影）

- **间距体系（4px 基数）**：`4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 56 / 72`。
  - 页面常规左右边距：`20px`（`375px` 窄屏密集列表页可收至 `16px`）；
  - 卡片内边距：`16–20px`；区块垂直间距：`24px`；网格间距：`12px`。
- **圆角阶梯（整体偏柔和饱满）**：
  - `xs (8px)`：状态小徽标、微色块
  - `sm (12px)`：方形圆角头像/商标、品牌小徽标
  - `md (16px)`：多行文本输入框、媒体圆角图块
  - `lg (20px)`：内容卡片、毛玻璃卡片、列表信息卡
  - `xl (24px)`：底部弹层顶角、深色锚点卡
  - `dock (32px)`：底部悬浮胶囊导航外框
  - `pill (999px)`：主/次按钮、悬浮搜索栏、下拉筛选胶囊、底栏激活内胶囊
- **阴影哲学（边线优先，柔紫弥散阴影只做轻抬升）**：

| 层级 | 浅色阴影 | 深色阴影 | 适用组件 |
| --- | --- | --- | --- |
| Flat (`none`) | 无，仅 `1px border-hairline` | 同左 | 网格分割、普通列表行 |
| Card (`card`) | `0 2px 10px rgba(11,5,29,0.04)` | `0 2px 12px rgba(0,0,0,0.28)` | 独立白底卡片（配 `1px border-card`） |
| Glass (`glass`) | `0 8px 24px rgba(11,5,29,0.07)` | `0 8px 28px rgba(0,0,0,0.36)` | 顶部光晕上的毛玻璃卡、悬浮白搜索栏 |
| Dock (`dock`) | `0 10px 30px rgba(11,5,29,0.11)` | `0 12px 34px rgba(0,0,0,0.48)` | 底部悬浮毛玻璃导航 |
| Sheet (`sheet`) | `0 -12px 36px rgba(11,5,29,0.16)` | `0 -14px 40px rgba(0,0,0,0.56)` | 底部滑出弹层 |

---

## 5. Atomic Component Specs（通用原子控件规范）

以下仅规定**单个控件的外观与状态**，具体页面按需组合：

### 5.1 按钮体系（Buttons）
- **Primary CTA（主按钮）**：高度 `≥ 52px`，全圆角 `999px`；浅色为 `#0B051D` 底 + `#FFFFFF` 字（按下 `#1E1636`），深色为 `#FFB3C7` 底 + `#0B051D` 字（按下 `#F49CB4`）。按下缩放 `0.98`（`160ms`）。
- **Brand Pink CTA（柔粉强调按钮）**：高度 `≥ 52px`，全圆角 `999px`，`#FFB3C7` 底 + `#0B051D` 粗体字（按下 `#F49CB4`）。适用于需要柔和品牌感或次级主强调的场景。
- **Outline Button（描边次按钮）**：高度 `≥ 52px`，全圆角 `999px`，透明底 + `1.5px solid border-focus` + `ink-primary` 字，按下填充 `surface-blush`。
- **Text Link（轻量文字链）**：`13–15px / 600`，颜色 `accent-iris`（如「查看全部」），触控热区不小于 `44 × 44` 或自然扩展内边距。
- **Icon Button（图标按钮）**：图标 `20–24px`，点击热区固定 `≥ 44 × 44`，须配中文读屏名称。
- **Disabled / Loading（禁用与加载态）**：统一使用 `disabled-bg` + `disabled-ink`，取消按压缩放；发送类动作切为「正在发送…」并防重复提交；失败必须保留用户输入并提供重试。

### 5.2 输入框与搜索栏（Inputs & Search）
- **Floating Search Pill（悬浮搜索胶囊）**：高度 `46px`，全圆角 `999px`，背景 `surface-elevated`，配 `elevation.glass` 与 `1px border-glass`；左侧放大镜，右侧可放清除钮（点击清除后保留输入焦点）或辅助图标按钮；聚焦切 `1.5px border-focus`。
- **Filled Text Field（表单输入框）**：高度 `≥ 48px`（多行不限高），圆角 `16px`，背景 `surface-subtle`，静息 `1px border-input`；聚焦切 `canvas` 底 + `1.5px border-focus`；错误态切 `error-bg` 底 + `error-fg` 边框，错误与补救说明紧贴输入框下方。

### 5.3 卡片与媒体容器（Cards & Media Frames）
- **Glass Card（毛玻璃浮卡）**：圆角 `20px`，内边距 `16–20px`，背景 `surface-glass` + `backdrop-filter: blur(18px)` + `1px border-glass` + `elevation.glass`；仅用于顶部渐变光晕之上。
- **Bordered Content Card（轻边内容卡）**：圆角 `20px`，纯色 `surface-elevated` 底 + `1px border-card` + `elevation.card`；内部需要分层时用一条 `1px solid border-hairline` 横线自然分隔上下信息区。
- **Media Frame（图片容器）**：圆角 `16px` 或 `20px`，底色统一为纯中性 `surface-subtle`（`#F6F6F8` / `#161028`）；深色模式不对实拍照片叠加压暗蒙层；裁切会损失主体轮廓时改用完整适配留白；缺图时在中性底上展示轻提示。

### 5.4 选择器与状态标签（Selection & Badges）
- **Dropdown Filter Pill（下拉筛选胶囊）**：高度 `40px`，全圆角 `999px`，`canvas` 底 + `1px border-card`，左侧当前选项文字，右侧 `14px` 下拉箭头。
- **Toggle Chip（轻胶囊筛选标签）**：高度 `≥ 34px`（含热区），全圆角 `999px`；未选中为 `canvas` 底 + `1px border-card`；选中切 `brand-pink` 底 + `on-brand` 墨字（或 `cta-primary-bg/fg`），无多余重边框。
- **Double-Ring Color Swatch（双环圆形色点）**：色点视觉 `32 × 32`（扩展点击热区至 `≥ 44 × 44`）；选中态为「色点 + `2px` 画布留白内缝 + `2px border-focus` 外环」；极浅色（如奶白）静息态加 `1px inset border-control` 防融入白底；**色点筛选必须同时呈现中文色名，保证色弱无障碍**。
- **Status Pills（语义状态胶囊）**：圆角 `8px`（`xs`）或全圆角，字号 `12px / 600`，成对使用背景与前景 token（如招牌浅草绿高亮 `highlight-bg/fg`、绿色正向 `success-bg/fg`、淡紫点缀 `accent-iris-soft/accent-iris`、琥珀待确认 `warning-bg/fg`、浅红错误 `error-bg/fg`）。

### 5.5 导航与弹层外壳（Chrome & Overlay）
- **Top Progress Track（顶部极细进度条）**：高度 `3px`，全圆角，轨道 `border-hairline`，进度条 `accent-iris`。
- **Floating Pill Dock（悬浮胶囊底部导航）**：v1 高保真原型定稿为 `296 × 64px` 居中悬浮的 **Alipay iOS 26 液态玻璃（Liquid Glass）** 全圆角胶囊（`999px` / `dock: 32px`），悬浮于底部安全区上方 `18px`，背景为 `dock-bg` + `blur(20px)` 液态柔光棱镜质感 + `elevation.dock` + `1px border-hairline`。适配 v1 顾客端三个核心入口（**逛花｜挑花｜我的**），支持点按、横向拖拽跟随（含边缘阻尼）及键盘方向键切换：激活项由液态内胶囊平滑包裹，中文标签柔和收起，居中绽放当季 `44px` 四季水晶立体图标；未激活项保留细线图标与 `ink-secondary` 紧凑中文标签。在原生端或微信小程序 `custom-tab-bar` 轻量实现中，可平滑映射为标准 `62–64px` 磨砂悬浮胶囊 + `dock-active-pill` 内胶囊（配实心/加粗图标与 `ink-primary` 标签），在 `375–390px` 屏宽下留白充裕，并兼容未来平滑扩展。
- **Bottom Sheet Shell（底部弹层外壳）**：顶部圆角 `24px`，顶部居中 `38 × 4` 拖拽条（`border-control`），背景 `surface-elevated`，配 `elevation.sheet` 与 `scrim` 遮罩，`340ms` 顺滑上滑进入。

---

## 6. Motion & Accessibility（动效与无障碍）

- **缓动曲线**：全局 UI 动效统一使用 `cubic-bezier(0.22, 1, 0.36, 1)`，避免生硬瞬切：
  - 按压反馈：`160ms`，缩放 `0.98`；
  - 胶囊/色环/标签切换：`280ms`；
  - 底部弹层滑入滑出：`340ms`；
  - **唯一批准的微动效特例（液态玻璃悬浮底栏）**：仅允许在悬浮底栏内胶囊弹性滑行与 `640ms` 四季水晶图标多层绽放微动效中使用 `cubic-bezier(0.32, 1.28, 0.52, 1)`；该特例必须严格遵循 `prefers-reduced-motion: reduce`（开启后取消位移动效、弹性过冲与缩放），其他页面组件一律维持全局标准缓动。
- **减少动态效果**：严格遵循 `prefers-reduced-motion: reduce`（及系统设置），开启后取消位移、缩放与弹性回弹（含悬浮底栏滑行与四季水晶图标绽放），仅保留极快透明度过渡。
- **触控与读屏**：独立操作热区 `≥ 44 × 44`；所有纯图标按钮提供明确中文读屏标签；关键报价说明或错误提示不依赖短暂消失的 Toast 单独承载。

---

## 7. Do's & Don'ts（视觉红线）

### Do（坚持）
- 保持大面积纯白画布 `#FFFFFF` 与中性图底 `#F6F6F8`，把色彩让给真实花束。
- 浅色主行动按钮用深紫墨黑 `#0B051D` 配白字；芙洛拉柔粉 `#FFB3C7` 永远配墨黑字 `#0B051D`。
- 卡片优先用极细暖灰边线 `#E9E5EE` 与留白分界，只在浮层、毛玻璃与悬浮底栏使用低透明度柔紫阴影。
- 金额、距离、数量一律开启 `tabular-nums` 等宽数字，保持价格参考说明透明。
- 保留克制的中文微文案语气：像懂花的朋友一样说话，先讲能做什么，再补一句实在提醒。

### Don't（禁止）
- **禁止**在芙洛拉柔粉 `#FFB3C7` 上放白色文字，也**禁止**拿柔粉当白底上的细边框或孤立图标。
- **禁止**给所有控件套深灰重边框（破坏柔和通透感），也**禁止**使用生硬纯黑 `#000000` 文字或高饱和硬阴影。
- **禁止**把图片容器底色刷成粉色或给花束实拍套统一滤镜。
- **禁止**大面积滥用顶部粉紫光晕（仅限少数需要氛围的页面顶部并平滑融回纯白）。
- **禁止**在设计系统阶段把未定稿的页面布局写死，应按逐页需求在设计工具内自由组合本套控件。

---

## 8. 多端适配（微信小程序首发 + 独立 App）

- **单位映射**：微信小程序内，字体、图标、顶部对齐微信胶囊区域以及固定底栏高度使用 `px`（防止大屏机字体失控放大）；流式卡片宽与容器留白可按 `375px` 基准换算 `rpx`（`1px = 2rpx`）。
- **安全区与胶囊避让**：顶栏动态读取 `wx.getMenuButtonBoundingClientRect()`；底部悬浮底栏与弹层统一叠加 `safe-area-inset-bottom`。
- **底栏实现选择**：微信原生 `tabBar` 支持 2–5 项（覆盖当前 3 项入口）但无法实现悬浮毛玻璃胶囊；若追求本规范的悬浮底栏形态，使用 `custom-tab-bar` 并给滚动内容底部预留 `calc(88px + env(safe-area-inset-bottom))`。

---

## 9. Claude Design / Open Design 导入与使用指南

将本文件 [DESIGN.md](DESIGN.md)（可附带 [tokens.json](tokens.json)）导入 **Claude Design** 或 **Open Design** 的设计系统 / 项目知识库后，生成任意页面时直接描述该页的功能需求，并提醒工具严格遵循以下三条即可：

1. **视觉基调**：纯白画布 `#FFFFFF`、中性图底 `#F6F6F8`、极细轻边 `#E9E5EE`；仅在需要氛围的首页顶部使用独立光晕槽位（默认春季樱雾粉紫 `#CFC8EA → #F3C8DC → #FFFFFF`，支持后续按季节仅换 2 个 Token）与毛玻璃浮卡。
2. **颜色分工**：结构与主 CTA 用深紫墨黑 `#0B051D`（反白字），品牌亮点用芙洛拉柔粉 `#FFB3C7`（固定配 `#0B051D` 墨字），轻链接/进度条用鸢尾紫 `#5B3FD9`，优选状态标签用浅草绿 `#DAF79A` 配 `#1E3308`。
3. **组件语言**：全圆角饱满胶囊按钮（`52px`）、悬浮毛玻璃三项底栏（`逛花｜挑花｜我的`，带浅灰激活内胶囊）、轻边分层卡片、双环色点选择器与 `24px` 上圆角底部弹层。
