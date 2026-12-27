# AGENTS.md — 芙洛拉 Flora 工程与设计最高守则

> 本文件是本仓库的唯一项目级工程与设计总守则；通用多模型协作纪律与熔断机制直接遵循全局 `~/.config/orca-collab/policy.md`（不在本文件重复抄写全局规则）。在修改任何代码、资产流水线或设计文档前，必须先遵循本守则，再查阅对应单一事实来源（SSOT）。

---

## 0. Flora 项目专属三模型分工矩阵（零 Opus）

在全局 `policy.md` 框架下，Flora 仓库按任务类型严格执行以下落点分工（严禁调用 Opus）：

| 执行层 | 绑定模型 / 工具 | Flora 专属承接范围 |
| --- | --- | --- |
| **确定性 0 Token 脚本层** | `tools/asset-pipeline/cli/*`、`npm run verify`、`node tools/asset-pipeline/tests/run.mjs` | 类型校验、工程卫生与路径/密钥守卫、ASPCA 养宠库审计、包体统计、核心流程测试、2×2 聚类预检、图片分辨率/色偏/去重预检、拼图渲染、无损店铺迁移与对账。脚本全绿即免二次 AI 复审。 |
| **主力开发与终验** | **AGY Gemini Neon**（`xhigh` 主聊协调 / `high` CLI 派单） | 小程序前后端业务开发、视觉定调与 UI 终验、`tools/asset-pipeline/` 核心引擎开发、单波 QA 复核、复杂 Bug 修复、文档治理与常规验证。 |
| **轻量高吞吐快跑** | **AGY Gemini Helium**（`high` / `medium`） | 大批量简单重复与结构化活：多帖素材分簇建档、作者文案转译、非红线模板微调、只读巡检；严禁承担毒理终裁、安全边界或底层契约改动。 |
| **红线与架构手术刀** | **Codex `gpt-6.3-astra`**（`high` / `xhigh`） | 仅用于三类硬仗：① 真红线（ASPCA 毒理与加工变体隔离、合规开关、鉴权边界、核心数据契约、无损迁移/不可逆操作）；② 底层大架构调研把关；③ 同验收项修复累计失败 2 次或拟放宽校验时的熔断接管。 |
| **限额替补** | **DeepSeek**（按量备用） | 仅在 AGY 额度告急/撞上限或主人点名做大批量非敏感纯文本/脚本文案任务时启用，严禁外发密钥、`.env` 或保密数据。 |

---

## 1. 单一事实来源（SSOT）阅读顺序

动手开发任何页面、工作台或资产流水线前，按以下顺序查阅对应依据：

1. **产品定位与范围边界**：[docs/product.md](docs/product.md)（见顶部 **v2.3 现状修订头**）
2. **视觉与交互设计系统**：[docs/design-system/DESIGN.md](docs/design-system/DESIGN.md)、[docs/design-system/tokens.css](docs/design-system/tokens.css)、[docs/design-system/tokens.json](docs/design-system/tokens.json)
3. **品牌视觉资产规范**：小程序运行期轻量资产位于 `miniprogram/assets/brand/`；高分原稿与透明去底源档统一归档于云盘 `Flora-Assets/media/brand-kit/originals/`
4. **工程架构与接口契约**：[docs/architecture.md](docs/architecture.md)（见顶部 **v2.3 现状修订头**）
5. **公共资产流水线 CLI 索引**：[tools/asset-pipeline/README.md](tools/asset-pipeline/README.md)（唯一资产生产、质检、养宠审计与无损迁移入口）
6. **历史归档参考（切勿当作当前规格）**：[docs/archive/codex-roadmap.md](docs/archive/codex-roadmap.md)（早期阶段任务卡归档）；`2025-12-07` 历史高保真原型已无损归档至云盘 `Flora-Assets/_archive/prototypes/`

---

## 2. 产品定位与 v1.0 不可突破的范围红线

**一句话定位**：
> 芙洛拉 Flora = **花鉴**（纯白单花标本百科与养宠安全查询） + **挑花**（100% 平台 PGC 标准化花束图鉴、AI 帮挑与一键微信定制配方卡） + **我的**（个人收藏与配方夹）；**逛花**（社区内容流）作为企业主体 v1.1 能力预留并由 `ENABLE_GUANGHUA` 特性开关控制。

### 绝对禁止在 v1 引入或恢复的功能
- **严禁恢复「爆炸图」**：全站（小程序、工作台、导出配方卡、资产流水线）已彻底移除爆炸图与包装/丝带独立文字字段。
- **严禁猜测、编造或录入枝数/数量**：花材配料永久只记纯品种与主花/配花/叶材角色，零 `count / countText / quantity` 键、零数字量词。
- **严禁引入「调色盘多色筛选」**：已明确移出 v1，避免挑花首屏交互过重。
- **严禁引入「同城」频道、「花店」入驻/认领、「消息」/站内 IM、站内交易与支付**：v1 坚持单边 C 端，通过「微信定制配方卡」自然衔接线下任意花店。
- **严禁启用深色模式 UI**：v1 仅交付浅色模式（`docs/design-system/` 中预留的深色变量保持不动，不给页面加暗黑主题开关）。
- **严禁污染花鉴与鲜花货架**：`materialType` 严格三分（`fresh` / `dried-preserved` / `artificial`），`artificial` 严禁写入花鉴单花母库或挂靠植物 `speciesId`，强制 `petSafe = false` 并在鲜花主列表隔离。
- **严禁混淆「喜欢」与「收藏」分工**：挑花花束核心沉淀为「收藏」（置顶进入「我的」并可直出微信定制配方卡）；逛花社区（v1.1 开启后）笔记互动为「点赞（喜欢）+ 评论」。

---

## 3. 设计语言硬性红线（零容忍）

所有 WXSS 必须优先引用 [miniprogram/styles/tokens.wxss](miniprogram/styles/tokens.wxss) 中与 `docs/design-system/tokens.css` 1:1 同步的 CSS 变量，严禁随手硬编码偏离规范的色值。

### 3.1 色彩、画廊影棚底色与对比度（WCAG 2.1 AA）
- **纯白画廊画布**：页面主底色固定 `#FFFFFF`（`--bg` / `--surface`）；编辑资料、发布表单等专注型表单页 **禁止** 叠加顶部氛围光晕，保持纯白画布。
- **中性无偏色花束影棚底 `#F6F6F8`**：所有花束实拍/2K 棚拍成品与照片容器统一锁定 **`#F6F6F8`**（`--surface-warm`），单花标本统一锁定纯白无影 `#FFFFFF`；**禁止** 刷成粉色底或偏黄暖底（如废弃的 `#F8F7F5`），**禁止** 给花束实拍叠加统一滤镜或暗色压暗层。
- **深紫墨黑锚点**：文字与结构主色统一 `#0B051D`（`--fg`），**禁止** 使用生硬纯黑 `#000000`；页面首要行动按钮（Primary CTA）浅色模式固定 `#0B051D` 底 + `#FFFFFF` 白字（按下态 `#1E1636` + `scale(0.98)`），高度 `>= 52px`，全圆角 `9999px`。
- **芙洛拉柔粉铁律**：`#FFB3C7`（`--accent`）**永远只能配深紫墨黑文字 `#0B051D`（`--accent-on`），严禁放白色文字**；由于柔粉在白底对比度仅 `1.71:1`，**严禁** 将 `#FFB3C7` 用作白底上的细边框、孤立细线图标或文字色。
- **语义与辅助色成对使用**：
  - 轻链接与进度条：鸢尾紫 `#5B3FD9`（`--flora-accent-iris`）配 `#F2EEFF`；
  - 优选/应季高亮徽章：浅草绿 `#DAF79A` 底配 `#1E3308` 字；
  - 正向/养宠友好：`#156B40` / `#E7F6EE`；警示/养宠高处摆放：`#875000` / `#FFF3DC`；错误校验：`#B51D38` / `#FDECEF`。
- **WCAG 2.1 AA 硬指标**：正文与标签文本对比度必须 `>= 4.5:1`，图标/控件非文本对比度 `>= 3:1`；压图角标或文字必须带足够对比度的深色磨砂底或实色胶囊。

### 3.2 四季顶部流雾光晕铁律
- 仅限需要氛围的探索类页面顶部使用流雾光晕（`挑花` 首屏、`花鉴` 首屏、`我的` 主页与名片头，以及开启后的 `逛花` 首屏），底部必须平滑融进 `#FFFFFF`。
- **换季只能替换 2 个 Token**（`--flora-wash-start` 与 `--flora-wash-mid`），绝对禁止换季时改动纯白画布、中性图底、墨黑 CTA、品牌柔粉或语义状态色。

### 3.3 排版、触控热区、动效与微信小程序单位
- **等宽数字**：凡价格、尺寸、数量、统计计数、倒计时，必须加 `.tabular`（`font-variant-numeric: tabular-nums`）。
- **最小触控热区**：所有独立可点击图标按钮、返回键、复选框、清除钮的点击热区必须 `>= 44px × 44px`，并配置 `aria-label`。
- **微信小程序单位纪律**：字体、图标、顶部微信胶囊避让区、固定 `custom-tab-bar` 尺寸一律使用 **`px`**；流式卡片宽与内容网格留白可使用 `rpx` 或百分比。
- **顶部安全区避让**：所有自定义顶栏页面必须通过 [miniprogram/utils/nav.ts](miniprogram/utils/nav.ts) 动态读取 `wx.getMenuButtonBoundingClientRect()` 与状态栏高度，严禁写死 `44px` / `88px`。
- **液态玻璃底栏规范（`custom-tab-bar`）**：
  - v1.0 个人主体正式三项核心入口：**`花鉴`**（`pages/huajian/index`）｜**`挑花`**（`pages/tiaohua/index`，默认首页/居中）｜**`我的`**（`pages/wode/index`）；`逛花` 保留分包能力供企业主体 v1.1 启用（受 `ENABLE_GUANGHUA = false` 控制）；
  - 居中悬浮 **`284px × 60px`** 全圆角液态玻璃胶囊（`bottom: max(14px, calc(env(safe-area-inset-bottom) - 14px))`，列表滚动预留 `calc(88px + env(safe-area-inset-bottom))`）；
  - 未激活项为 `22px` 细线图标 + `10.5px` 中文名；激活项由 `92px × 52px` 液态内胶囊包裹，标签柔和收起并居中绽放 `42px` 当季水晶立体图标。
- **双列花束货架卡片等高规范**：
  - 挑花与我的双列卡片必须强制同行等高（`:host` 与 `.bouquet-card` 满高 + `.bouquet-foot` `margin-top: auto` 贴底对齐），货架卡片标题统一单行精炼展示（使用 `shortName`，完整全称展示在详情页与配方卡）。
- **动效纪律**：
  - 全局标准缓动统一 `cubic-bezier(0.22, 1, 0.36, 1)`（按压 `160ms` / 切换 `280ms` / 底部弹层 `340ms`）；
  - 弹性曲线 `cubic-bezier(0.32, 1.28, 0.52, 1)` **仅允许** 用于 `custom-tab-bar` 内胶囊滑行与四季水晶图标绽放；
  - 必须兼容 `@media (prefers-reduced-motion: reduce)`。

---

## 4. 个人主体合规特性开关纪律

所有合规与数据切换开关集中定义在 [miniprogram/config/features.ts](miniprogram/config/features.ts)，**严禁** 在业务页面中绕过开关直接暴露受限能力：

| 开关 | v1.0 个人主体默认值 | `false` 时的强制行为 | 升级云端 / 企业主体改为 `true` 后 |
| --- | --- | --- | --- |
| `USE_MOCK_DATA` | `true` | 全部 `services/*` 返回本地结构化 Mock 数据；图片走 `/assets/mock/` | 切换 **微信云开发 CloudBase** 云函数 / 云数据库 / 云存储 CDN（同时移除 `miniprogram/assets/mock/`） |
| `ENABLE_GUANGHUA` | `false` | 1. v1.0 仅上线「花鉴｜挑花｜我的」三 Tab，默认首页为居中「挑花」，规避社区/资讯类目提审风险；<br>2. 单花百科隐藏页底「去逛花」跳转卡；<br>3. 搜索页仅检索标准化花束与单花百科；<br>4. 「我的」页聚焦收藏花束与微信配方卡，隐藏社区空壳 | 开启逛花能力与单花百科双向闭环 |
| `ENABLE_UGC_POSTING` | `false` | 隐藏发帖 `+` 与评论提交框，`pkg-guanghua/pages/compose` 路由级守卫拦截 | 一键开启 UGC 发帖与评论；**必须** 同时接入微信内容安全审核 `msgSecCheck` 与 `mediaCheckAsync`，未过审严禁入库或展示 |
| `ENABLE_PHONE_AUTH` | `false` | 个人主体不可调用 `getPhoneNumber`；登录页走 `wx.login` OpenID + 头像昵称填写，且保留《用户协议》与《隐私政策》显式勾选框 | 切换为 `button open-type="getPhoneNumber"` 微信一键绑定手机号多端通用账号 |

### 访客边界纪律
- 未登录用户可自由浏览「花鉴」与「挑花」全图鉴、花束详情、单花百科；
- 触发 **收藏花束、编辑资料、保存/同步个性化配方备注** 前需引导登录，不做未登录本地匿名暂存；
- 登录按钮点击前必须校验用户已主动勾选同意《用户协议》与《隐私政策》。

---

## 5. 技术栈、分层、资产流水线与安全红线

### 5.1 工程技术栈、包体门禁与云端方向
- **纯原生微信小程序**：`WXML / WXSS + TypeScript`，零外部框架编译层，保持标准 WebView 渲染器（`"style": "v2"` + `"lazyCodeLoading": "requiredComponents"`）。
- **云端既定方向（CloudBase）**：后续由本地 Mock 切换生产后端时，统一对接 **微信云开发 CloudBase**（云数据库 + 云函数 + 云存储静态加速），`pages/` 与 `components/` 仅依赖 `miniprogram/services/*` 与 `miniprogram/config/media.ts` 的 `resolveMediaUrl()`，严禁跨层直引 `miniprogram/mock/*`。
- **主包体积门禁唯一口径**：
  - 微信硬限制为主包 `<= 2 MB`、单分包 `<= 2 MB`、总包 `<= 20 MB`；
  - 本仓唯一自动化体积门禁以 **`npm run check:size`**（主包严格 `< 1800 KiB`）与**微信开发者工具真实构建包体实测**为准，严禁另行口算或放宽阈值；
  - 主包 `pages/` 仅放 3 个核心 Tab 页（`tiaohua`、`huajian`、`wode`），全部二级页归入对应分包（`pkg-tiaohua` / `pkg-guanghua` / `pkg-wode`）；切换 CloudBase 云存储后立即移除 `miniprogram/assets/mock/`。

### 5.2 资产流水线统一入口与单波契约（`tools/asset-pipeline/`）
- 所有店铺建档、IG 采集、拼图审片、Google Flow 2K/1K 生图、真花参考抓取、工作台导入、老店无损迁移与 ASPCA 养宠审计，**必须统一通过 [tools/asset-pipeline/cli/](tools/asset-pipeline/cli/)** 执行，严禁在各店铺目录下复制粘贴新的独立脚本。
- **零本机路径硬编码**：`tools/asset-pipeline/` 全部脚本必须经 `lib/paths.mjs` 环境变量（`FLORA_REPO_ROOT`、`FLORA_ASSETS_ROOT`、`FLORA_MEDIA_ROOT`、`FLORA_STUDIO_DATA_DIR`、`ORCA_CLI_COMMAND`、`HOME`）解析路径，严禁出现本机用户绝对路径或会话标识（由 `npm run check:guard` 强制拦截）。
- **Studio 运行数据目录外置规范**：Flora Studio 运行数据目录统一由 `workbench/server/paths.mjs` 的 `resolveDefaultStudioDataDir()` 解析（优先级：`--data-dir`/显式参数 > `FLORA_STUDIO_DATA_DIR` / `FLORA_WORKBENCH_DATA_DIR` > 本机外部默认目录 > 迁移前旧 `workbench/data` 回退 > 全新环境默认外部目录），macOS 默认外置于纯本机 APFS 目录 `~/Library/Application Support/Flora-Studio/data`（其他平台 `~/.flora-studio/data`），以隔离微信开发者工具监听并避免 `EMFILE`；**严禁** 将其放入 Google Drive（`Flora-Assets`）等任何云盘同步目录（`.studio.lock` 独占锁与硬链接原子提交依赖纯本机磁盘）。
- **单波流水线契约**：2K 生图按单波执行，唯一写者原子落盘 `waves/W<n>.done.json`（含 `sha256{}` 与 `img-check` 0 Token `autoSuspects[]`）及 `logs/run-2k.jsonl`，随后由 `qa-board.mjs` 生成 `<= 1.5 MB` 对比板并产出 `waves/W<n>.qa.json` 骨架供人工签核或精准补拍。
- **养宠双层毒理契约**：植物安全严格区分 `plantEvidence`（物种本体证据）与 `processing`（染色/漂白/永生/喷色等加工处理）；任何加工变体不得借用天然物种的 `petSafe = true`（由 `npm run check:pet` 强制守卫）。

### 5.3 AI 协议层与安全绝对红线
- **严禁在微信小程序前端、工作台源码或资产流水线源码中硬编码任何大模型 API Key / 凭证**（包括 OpenAI / DeepSeek / 通义千问 / 豆包 / 云开发或 COS SecretKey / 微信 AppSecret）。
- 智能挑花 AI 顾问统一经 [miniprogram/services/ai-advisor.ts](miniprogram/services/ai-advisor.ts) 对接标准 **OpenAI 兼容协议**，生产环境下由云函数/自有后端完成鉴权、限流、内容安全审计与站内花束库 RAG 白名单校验。

### 5.4 TypeScript 严格类型纪律
- `tsconfig.json` 开启 `strict: true`、`noImplicitAny: true`、`noUnusedLocals: true`、`noUnusedParameters: true`、`strictNullChecks: true`，禁止随意使用 `any`、`as any`、`@ts-ignore`。

---

## 6. 每次提交前的强制自检命令

完成任一任务后，**必须** 在仓库根目录运行以下检查并确保全绿后方可提交：

```bash
# 一键 5 项全量自检（依次执行 typecheck / check:guard / check:pet / check:size / check:flows）
npm run verify

# 若修改了 tools/asset-pipeline/，同时必须通过全量离线单测：
node tools/asset-pipeline/tests/run.mjs

# 若修改了 workbench/，同时必须通过工作台测试：
npm run test:workbench
```

分项说明：
1. `npm run typecheck`：TypeScript 严格类型检查（零错误）；
2. `npm run check:guard`：分层守卫 + 零密钥 + 手机号开关检查 + `workbench/` 与 `tools/asset-pipeline/` 路径/凭证安全扫描；
3. `npm run check:pet`：ASPCA 养宠库、Studio 词表、Mock 与加工变体隔离只读审计；
4. `npm run check:size`：小程序主包（`< 1800 KiB`）、单分包（`<= 2 MB`）与总包（`<= 20 MB`）体积门禁；
5. `npm run check:flows`：核心业务流程与视觉对比度回归测试。

### Git 提交纪律
- 提交前检查 `git status`，确保绝不提交 `.DS_Store`、`.impeccable/`、`node_modules/`、`project.private.config.json`、`参考ui/` 或调试临时截图。
- 提交信息遵循 Conventional Commits：`feat(pipeline): ...`、`fix(tabbar): ...`、`docs(sop): ...`、`chore(config): ...`。
- 单个任务保持小步、聚焦变更，不顺手重构与当前任务无关的目录或历史归档文件。
