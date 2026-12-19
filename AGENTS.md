# AGENTS.md — 芙洛拉 Flora 工程与设计最高守则

> 本文件是 **Antigravity / Codex / DeepSeek** 及所有协作开发 Agent 在本仓库工作的最高规范；多模型协作分工与熔断机制默认遵循全局 Orca 三模型协同规范（v1.3，当前 Ultra 周期由 Antigravity Neon `xhigh` 主力编码、Gemini Helium 快跑简单重复与批量活、Codex 守红线轻审、DeepSeek 暂缓常规编码派单）。在修改任何代码或设计文件前，必须先遵循本守则，再查阅对应的单一事实来源（SSOT）。

---

## 1. 单一事实来源（SSOT）阅读顺序

动手开发任何页面或模块前，按以下顺序阅读对应依据：

1. **产品定位与范围边界**：[docs/product.md](docs/product.md)（v2.2 单边 C 端双引擎共识）
2. **视觉与交互设计系统**：[design-system/DESIGN.md](design-system/DESIGN.md)、[design-system/tokens.css](design-system/tokens.css)、[design-system/tokens.json](design-system/tokens.json)
3. **品牌视觉资产规范**：[brand/README.md](brand/README.md)（官方图标与中英艺术字）
4. **微信小程序架构与接口契约**：[docs/architecture.md](docs/architecture.md)
5. **16 屏高保真原型参照**：[prototypes/README.md](prototypes/README.md) 及对应 HTML 画板（`guanghua.html` 5 屏、`tiaohua.html` 7 屏、`wode.html` 4 屏）
6. **任务卡与验收清单**：[docs/codex-roadmap.md](docs/codex-roadmap.md)

---

## 2. 产品定位与 v1 不可突破的范围红线

**一句话定位**：
> 芙洛拉 Flora = 爱花人的小红书（**逛花** · 花植美学与养护内容） + 花束的宜家白底图鉴库（**挑花** · 100% 平台 PGC 标准化花束与全花材百科） + **我的**（个人灵感与配方夹）

### 绝对禁止在 v1 引入或恢复的功能
- **严禁引入「调色盘多色筛选」**：已明确移出 v1，避免挑花首屏交互过重（保留四季动态热门花材快选条与全花材目录）。
- **严禁引入「同城」频道**：「逛花」顶栏仅保留居中二项 `关注 ｜ 推荐`。
- **严禁引入「花店」入驻 / 门店主页 / 认领流程**：v1 坚持单边 C 端，通过「微信定制配方卡」自然衔接线下任意花店。
- **严禁引入「消息」/ 站内 IM / 站内交易与支付**：不设交易下单、不设商家端。
- **严禁启用深色模式 UI**：v1 仅交付浅色模式（`design-system/` 中预留的深色变量保持不动，不给页面加暗黑主题开关）。
- **严禁混淆「喜欢」与「收藏」分工**：
  - 「逛花」笔记底部互动为 **点赞（喜欢）+ 评论**，点赞记录进入「我的 · 喜欢」；
  - 「挑花」花束核心沉淀为 **收藏**，收藏记录置顶进入「我的 · 收藏」（作为默认首栏）并可直出微信定制配方卡。

---

## 3. 设计语言硬性红线（零容忍）

所有 WXSS 必须优先引用 [miniprogram/styles/tokens.wxss](miniprogram/styles/tokens.wxss) 中与 `design-system/tokens.css` 1:1 同步的 CSS 变量，严禁随手硬编码偏离规范的色值。

### 3.1 色彩与对比度（WCAG 2.1 AA）
- **纯白画廊画布**：页面主底色固定 `#FFFFFF`（`--bg` / `--surface`）；编辑资料、发布表单等专注型表单页 **禁止** 叠加顶部氛围光晕，保持纯白画布。
- **中性无偏色图底**：所有花束、单花、笔记照片容器统一 `#F6F6F8`（`--surface-warm`），**禁止** 刷成粉色底，**禁止** 给花束实拍叠加统一滤镜或暗色压暗层。
- **深紫墨黑锚点**：文字与结构主色统一 `#0B051D`（`--fg`），**禁止** 使用生硬纯黑 `#000000`；页面首要行动按钮（Primary CTA）浅色模式固定 `#0B051D` 底 + `#FFFFFF` 白字（按下态 `#1E1636` + `scale(0.98)`），高度 `>= 52px`，全圆角 `9999px`。
- **芙洛拉柔粉铁律**：`#FFB3C7`（`--accent`）**永远只能配深紫墨黑文字 `#0B051D`（`--accent-on`），严禁放白色文字**；由于柔粉在白底对比度仅 `1.71:1`，**严禁** 将 `#FFB3C7` 用作白底上的细边框、孤立细线图标或文字色。
- **语义与辅助色成对使用**：
  - 轻链接与进度条：鸢尾紫 `#5B3FD9`（`--flora-accent-iris`）配 `#F2EEFF`；
  - 优选/应季高亮徽章：浅草绿 `#DAF79A` 底配 `#1E3308` 字；
  - 正向/养宠友好：`#156B40` / `#E7F6EE`；警示/养宠高处摆放：`#875000` / `#FFF3DC`；错误校验：`#B51D38` / `#FDECEF`。
- **WCAG 2.1 AA 硬指标**：正文与标签文本对比度必须 `>= 4.5:1`，图标/控件非文本对比度 `>= 3:1`；压图角标或文字必须带足够对比度的深色磨砂底或实色胶囊。

### 3.2 四季顶部流雾光晕铁律
- 仅限需要氛围的探索类页面顶部使用流雾光晕（`逛花` 首屏、`挑花` 首屏、`我的` 主页与名片头），底部必须平滑融进 `#FFFFFF`。
- **换季只能替换 2 个 Token**（`--flora-wash-start` 与 `--flora-wash-mid`）：
  - `spring`（默认 · 春 · 樱雾粉紫）：`#CFC8EA` → `#F3C8DC`
  - `summer`（夏 · 晴空薄荷）：`#C8E4EC` → `#D4ECDD`
  - `autumn`（秋 · 桂影暖杏）：`#F3D5B8` → `#F2D0D6`
  - `winter`（冬 · 初雪冷莓）：`#D5DCEF` → `#E7D4E8`
- **绝对禁止** 换季时改动纯白画布、中性图底、墨黑 CTA、品牌柔粉或语义状态色。

### 3.3 排版、触控热区、动效与微信小程序单位
- **等宽数字**：凡价格、尺寸、数量、统计计数、倒计时，必须加 `.tabular`（`font-variant-numeric: tabular-nums`）。
- **最小触控热区**：所有独立可点击图标按钮、返回键、复选框、清除钮的点击热区必须 `>= 44px × 44px`（视觉可小，热区必须通过 padding 或伪元素撑够），并配置 `aria-label`。
- **微信小程序单位纪律**：字体、图标、顶部微信胶囊避让区、固定 `custom-tab-bar` 尺寸一律使用 **`px`**（避免大屏设备字号与导航栏失控）；流式卡片宽与内容网格留白可使用 `rpx` 或百分比。
- **顶部安全区避让**：所有自定义顶栏页面必须通过 [miniprogram/utils/nav.ts](miniprogram/utils/nav.ts) 动态读取 `wx.getMenuButtonBoundingClientRect()` 与状态栏高度，严禁写死 `44px` / `88px`。
- **液态玻璃底栏规范（`custom-tab-bar`）**：
  - v1.0 个人主体开放三项核心入口：**`花鉴`**（`pages/huajian/index`）｜**`挑花`**（`pages/tiaohua/index`，默认首页/居中）｜**`我的`**（`pages/wode/index`）；`逛花` 保留代码与分包作为企业主体 v1.1 能力（受 `ENABLE_GUANGHUA = false` 控制）；
  - 居中悬浮 **`284px × 60px`** 全圆角液态玻璃胶囊（对齐 Apple iOS 26 / 支付宝 iOS 26 标准：底部 `bottom: max(14px, calc(env(safe-area-inset-bottom) - 14px))`，全面屏 iPhone 精准距底 `20px`，安卓距底 `14px`，并配底部轻白雾防穿帮渐隐，列表滚动预留 `calc(88px + env(safe-area-inset-bottom))`）；
  - 未激活项为 `22px` 细线图标 + `10.5px` 中文名；激活项由 `92px × 52px` 液态内胶囊包裹，标签柔和收起并居中绽放 `42px` 当季水晶立体图标。
- **双列花束货架卡片等高规范**：
  - 挑花与我的双列卡片必须强制同行等高（`:host` 与 `.bouquet-card` 满高 + `.bouquet-foot` `margin-top: auto` 贴底对齐），货架卡片标题统一单行精炼展示（使用 `shortName`，避免长名折行产生孤字与高低错位，完整全称展示在详情页与配方卡）。
- **动效纪律**：
  - 全局标准缓动统一 `cubic-bezier(0.22, 1, 0.36, 1)`（按压 `160ms` / 切换 `280ms` / 底部弹层 `340ms`）；
  - 弹性曲线 `cubic-bezier(0.32, 1.28, 0.52, 1)` **仅允许** 用于 `custom-tab-bar` 内胶囊滑行与四季水晶图标绽放；
  - 必须兼容减少动态效果（`@media (prefers-reduced-motion: reduce)` 自动取消位移/缩放/弹性过冲）。

---

## 4. 个人主体合规特性开关纪律

所有合规与数据切换开关集中定义在 [miniprogram/config/features.ts](miniprogram/config/features.ts)，**严禁** 在业务页面中绕过开关直接暴露受限能力：

| 开关 | v1.0 个人主体默认值 | `false` 时的强制行为 | 升级企业/个体户主体改为 `true` 后 |
| --- | --- | --- | --- |
| `USE_MOCK_DATA` | `true` | 全部 `services/*` 返回本地结构化 Mock 数据；图片走 `/assets/mock/` | 切换真实 Node/TS 后端 REST API + 腾讯 COS CDN（同时移除 `assets/mock/`） |
| `ENABLE_GUANGHUA` | `false` | 1. v1.0 仅上线「花鉴｜挑花｜我的」三 Tab，默认首页为居中「挑花」，彻底规避社区/资讯类目提审风险；<br>2. 单花百科隐藏页底「去逛花」跳转卡；<br>3. 搜索页仅检索标准化花束与单花百科；<br>4. 「我的」页聚焦收藏花束与微信配方卡，隐藏「作品/喜欢」社区空壳 | 将 `pages/guanghua/index` 恢复挂载至 `app.json` 并纳入底部导航首位，开启逛花双引擎与单花百科双向闭环 |
| `ENABLE_UGC_POSTING` | `false` | 1. 逛花首屏隐藏发布 `+` 入口；<br>2. 笔记详情隐藏评论输入框与提交按钮（仅只读展示官方精选评论或精选标签）；<br>3. `pkg-guanghua/pages/compose` 路由级守卫拦截并提示只读模式；<br>4. 「我的」页弱化或隐藏发布草稿入口 | 一键开启 UGC 发帖与评论；**必须** 同时经后端接入微信内容安全审核 `msgSecCheck`（文本）与 `mediaCheckAsync`（图片/视频），未过审严禁入库或展示 |
| `ENABLE_PHONE_AUTH` | `false` | 个人主体不可调用 `getPhoneNumber`；登录页走 `wx.login` 获取 OpenID + 微信头像昵称填写能力（`open-type="chooseAvatar"` + `<input type="nickname">`），且保留《用户协议》与《隐私政策》显式勾选框 | 切换为 `button open-type="getPhoneNumber"` 微信一键绑定手机号多端通用账号 |

### 访客边界纪律
- 未登录用户可自由浏览「逛花」内容与「挑花」全图鉴、花束拆解、单花百科；
- 触发 **喜欢、收藏花束、编辑资料、保存/同步个性化配方备注** 前需引导登录，不做未登录本地匿名暂存；
- 登录按钮点击前必须校验用户已主动勾选同意《用户协议》与《隐私政策》（默认**不可**静默跳过校验）。

---

## 5. 技术栈、分层与安全红线

### 5.1 工程技术栈与分层约束
- **纯原生微信小程序**：`WXML / WXSS + TypeScript`，零外部框架编译层，不引入 Vant / Taro / UniApp 等重型框架。
- **渲染引擎**：保持标准 WebView 渲染器（`app.json` 使用 `"style": "v2"` + `"lazyCodeLoading": "requiredComponents"`），不要擅自开启 Skyline 渲染器，确保 `backdrop-filter` 液态玻璃、CSS Grid、CSS 变量与 `Canvas 2D` 表现一致。
- **严格分层（禁止跨层耦合）**：
  - `pages/` 与 `pkg-*/pages/`、`components/` **只能调用 `miniprogram/services/*`**，**严禁** 直接 `import` `miniprogram/mock/*`；
  - 所有媒体 URL **必须** 经 `miniprogram/config/media.ts` 的 `resolveMediaUrl()` 解析，禁止在业务页面拼接裸路径或硬编码临时图床域名；
  - 所有网络请求（真实后端阶段）统一走 `miniprogram/services/request.ts`。
- **2MB 主包红线**：
  - 主包 `pages/` 只放 3 个 Tab 页面（`guanghua`、`tiaohua`、`wode`），所有二级页必须放入对应分包（`pkg-tiaohua` / `pkg-guanghua` / `pkg-wode`）；
  - 主包总体积控制在 `1.8MB` 以内（微信硬限制 `2MB`）；切真实后端与 COS CDN 后立即删除 `miniprogram/assets/mock/`。

### 5.2 AI 协议层与安全绝对红线
- **严禁在微信小程序前端存放任何大模型 API Key**（包括但不限于 OpenAI / DeepSeek / 通义千问 / 豆包 / 腾讯云 SecretKey / 微信 AppSecret），严禁将 Key 写入 `features.ts`、`.env` 或任何提交到 Git 的文件。
- 智能挑花 AI 顾问统一通过 [miniprogram/services/ai-advisor.ts](miniprogram/services/ai-advisor.ts) 对接标准 **OpenAI 兼容协议**；生产环境下小程序仅携带用户会话 Token 请求自有后端代理接口（如 `POST /v1/ai/advisor/chat`），由后端完成鉴权、限流、敏感词审计、站内花束库 RAG 校验及模型路由。

### 5.3 TypeScript 严格类型纪律
- `tsconfig.json` 开启 `strict: true`、`noImplicitAny: true`、`noUnusedLocals: true`、`noUnusedParameters: true`、`strictNullChecks: true`。
- 禁止随意使用 `any`、`as any`、`@ts-ignore`；所有页面 `data`、组件 `properties`、服务入参与返回值均须引用 `miniprogram/types/` 中的严格定义。

---

## 6. 每次提交前的强制自检命令

执行者（DeepSeek / Codex）完成任一任务卡后，**必须** 在仓库根目录运行以下全部检查（或直接执行 `npm run verify`）并确保零错误后方可提交：

```bash
# 一键全量自检（依次执行 typecheck / check:guard / check:size / check:flows）
npm run verify

# 或分项执行：
# 1. TypeScript 严格类型检查（必须零错误）
npm run typecheck

# 2. 工程卫生与红线检查（禁直引 mock、禁硬编码 API Key、禁杂文件）
npm run check:guard

# 3. 微信小程序主包与总包体积检查（主包必须 < 2MB）
npm run check:size

# 4. 核心业务流程模拟检查
npm run check:flows
```

### Git 提交纪律
- 提交前检查 `git status`，确保绝不提交 `.DS_Store`、`.impeccable/`、`node_modules/`、`project.private.config.json` 或调试临时截图。
- 提交信息遵循 Conventional Commits：`feat(tiaohua): ...`、`fix(tabbar): ...`、`docs(arch): ...`、`chore(config): ...`。
- 单个任务卡保持小步、聚焦变更，不顺手重构与当前任务卡无关的目录或原型文件。
