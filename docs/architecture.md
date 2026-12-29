> [!IMPORTANT]
> **v2.4 现状修订头（2026-12 · 与现行代码及资产流水线对齐，优先级高于下文历史 v1.0 正文）**
> - **三 Tab 单宿主 + 全屏画册浮层 + 分包异步化**：`miniprogram/pages/tiaohua/index` 为唯一主壳，承载 `tab-huajian / tab-tiaohua / tab-wode` 三大视图与 `floating-dock`（`284px × 60px` 液态玻璃悬浮底栏，内胶囊 `92px × 52px`，含 `dock.wxs` 60fps 拖拽），`pages/huajian/index` 与 `pages/wode/index` 仅保留轻量分享直达转跳；`overlay-host`（含 `overlay-drag.wxs` 满帧下拉手势）通过 `componentPlaceholder` 异步加载 `pkg-tiaohua` 6 大全屏浮层（`search / scene-picker / collection / bouquet-detail / species-detail / recipe-card`，共用 `pkg-tiaohua/utils/overlay-common.ts` 与 `pkg-tiaohua/styles/page-shell.wxss`）；非首屏 `settings-sheet` 与 `profile-action.ts` 已迁入 `pkg-wode` 并在主壳经 `componentPlaceholder` 异步按需挂载；历史 `components/mist-orb/`、`custom-tab-bar/`、`services/index.ts`、`types/index.ts`、`pkg-guanghua/` 均已清理（逛花仍受 `ENABLE_GUANGHUA = false` 控制留作 v1.1 能力）。
> - **跨端纯算法单源真源**：货架排序/主花聚类/打散/相似推荐收口于 `miniprogram/services/shelf-core.ts`，灵感挑花评分/放宽/近分交错收口于 `miniprogram/pkg-tiaohua/services/scene-core.ts`；工作台 `workbench/shared/catalog-algo.mjs` 与云函数构包链 `scripts/build-cloudfunctions.mjs` 直接复用这两份纯算法单源，严禁主包倒引 `pkg-tiaohua`，彻底杜绝三端手抄漂移。
> - **云端既定方向与构包 DCE**：生产后端统一对接 **微信云开发 CloudBase**（`flora-catalog` / `flora-catalog-publish` / `flora-user` 三函数物理隔离 + 只读静态快照 + 云存储 CDN），取代下文早期 Node/PostgreSQL/COS 草案；`scripts/build-cloud-pack.mjs` 生成扁平纯 JS 线上裁剪包并对关闭特性开关执行 AST 级编译期常量折叠（DCE）与 `check-mini-ui` 同口径验收。
> - **数据契约现行定稿**：全站已永久移除 **爆炸图（`explodedImageKey`）**、**包装/丝带独立文字字段** 与 **贺卡 / 祝福语 / 剪贴板复制**；花束配料严格执行 **纯品种零枝数**（零 `count / countText / quantity`）；挑花形态定稿为 **8 格小红书细形态**（`korean-bouquet / mini-bouquet / french-bouquet / hug-bucket / gift-box / table-vase / hand-basket / creative-bouquet`，兼容历史旧形态入参映射），配 **5 大水彩专题**（`daily / festival / season / cool / pet`）与纯点选 **灵感挑花**；全面落地 **三档材质（`fresh / dried-preserved / artificial`）** 与 **双层毒理（`plantEvidence` + `processing`）加工变体隔离**。
> - **统一资产流水线与 6 项全绿门禁**：所有素材生产、质检、养宠审计、云端发布与老店无损迁移统一收口至 [tools/asset-pipeline/](../tools/asset-pipeline/README.md)；提交准入以 6 项全绿门禁为准：`npm run verify`（5/5：`typecheck / check:guard / check:pet / check:size < 1800 KiB / check:flows`）、`node scripts/build-cloud-pack.mjs`、`npm run test:workbench`、`node tools/asset-pipeline/tests/run.mjs`、`npm run test:cloudbase`（48/48）与 `node scripts/sync-splash.mjs --check`，外加微信开发者工具真包实测。
> - **Studio 运行数据外置与打包隔离**：本地审核工作台运行数据默认外置于纯本机应用数据目录 `~/Library/Application Support/Flora-Studio/data`（非 macOS 为 `~/.flora-studio/data`，支持 `FLORA_STUDIO_DATA_DIR` / `--data-dir` 覆盖，迁移前自动兼容旧 `workbench/data/`），由 `workbench/server/paths.mjs` 统一解析，**严禁** 放入 Google Drive（`Flora-Assets`）等云盘同步目录；`project.config.json` 已在 `packOptions.ignore` 中显式忽略 `workbench`、`tools`、`docs`、`scripts` 非小程序顶层目录。

# 芙洛拉 Flora · 微信小程序工程架构与接口契约（v1.0 历史基线 · 现行变更见上方 v2.3 修订头）

> 本文档定义「芙洛拉 Flora」原生微信小程序（`WXML / WXSS + TypeScript`）的目录架构、分包与 2MB 体积治理、6 大核心领域模型、未来真实后端 REST 与 OpenAI 兼容 AI 接口契约，以及 `custom-tab-bar`（WXS 跟手）与 `Canvas 2D` 高清配方卡导出的核心技术方案。

---

## 1. 技术选型与渲染策略

| 维度 | 决策 | 工程考量 |
| --- | --- | --- |
| **前端技术栈** | 原生微信小程序 `WXML / WXSS + TypeScript` | 零框架编译包袱，开箱在微信开发者工具运行，直接掌控 `custom-tab-bar`、`WXS` 与 `Canvas 2D` |
| **编译方式** | 微信开发者工具内置 `useCompilerPlugins: ["typescript"]` + `es6: true` | 无 runtime npm 依赖，本地用 `tsc --noEmit` 做 CI/开发态强类型校验 |
| **渲染引擎** | 标准 WebView 渲染器（`"style": "v2"` + `"lazyCodeLoading": "requiredComponents"`） | 稳定支持液态玻璃 `backdrop-filter`、CSS Grid、CSS Custom Properties 与 `Canvas 2D`，避免 Skyline 的样式兼容坑 |
| **数据策略（v1）** | `USE_MOCK_DATA = true`（标准化异步 Promise 服务层） | UI 页面只依赖 `services/*`，后续切换 Node/TS + PostgreSQL + COS 真实后端无需改动页面层 |
| **主题策略（v1）** | 浅色优先 + 四季流雾换肤（仅换 2 Token） | 1:1 映射 `docs/design-system/tokens.css`，通过页面根容器类名 `.season-summer / .season-autumn / .season-winter` 切季 |

---

## 2. 目录结构与主包 / 分包规划

### 2.1 完整目录树

```text
Flora/
├── AGENTS.md                         # Codex 最高工程与设计守则
├── package.json                      # devDependencies（typescript, miniprogram-api-typings）与自检脚本
├── tsconfig.json                     # 严格 TypeScript 编译配置
├── project.config.json               # 微信开发者工具配置（touristappid 占位）
├── docs/
│   ├── product.md                    # 产品共识
│   ├── architecture.md               # 本文档：工程架构与接口契约
│   ├── design-system/                # 设计系统令牌与规范（DESIGN.md / tokens.css / tokens.json）
│   └── archive/codex-roadmap.md      # 早期 10 张里程碑任务卡历史归档
└── miniprogram/                      # 小程序源码根目录（miniprogramRoot）
    ├── app.json                      # 路由、custom-tab-bar、subpackages、preloadRule
    ├── app.ts                        # 全局状态（季节、胶囊安全区、登录态初始化）
    ├── app.wxss                      # 全局画布、排版辅助类与安全区工具类
    ├── sitemap.json                  # 索引配置
    ├── styles/
    │   └── tokens.wxss               # 1:1 映射 docs/design-system/tokens.css
    ├── config/
    │   ├── features.ts               # 特性开关（USE_MOCK_DATA / ENABLE_UGC_POSTING / ENABLE_PHONE_AUTH）
    │   ├── seasons.ts                # 四季配置（流雾双色、热门花材、搜索占位词、AI 光球色）
    │   └── media.ts                  # 本地 Mock 图 vs 腾讯 COS CDN URL 统一解析器
    ├── types/                        # 6 大领域严格 TypeScript 类型
    │   ├── species.ts
    │   ├── bouquet.ts
    │   ├── post.ts
    │   ├── user.ts
    │   ├── ai.ts
    │   └── index.ts
    ├── mock/                         # 真实种子数据（严禁页面直接引用，仅 services/* 消费）
    │   ├── species.ts                # 12 种纯白单花标本百科 + 5 组花束爆炸拆解单材
    │   ├── bouquets.ts               # 14 款标准化花束图鉴 + 8 种形态目录 + 4 项默认配方偏好
    │   ├── posts.ts                  # 逛花 6 频道 16 篇精选笔记（含正文、花材联动与评论）
    │   ├── user.ts                   # 默认用户资料、4 款默认收藏花束、作品/喜欢列表
    │   └── ai.ts                     # AI 帮挑预设场景、推荐理由与手写贺卡语库
    ├── services/                     # 统一 Promise 异步服务层（Mock/API 双通）
    │   ├── request.ts                # wx.request 封装（标准响应信封、错误码、Token 注入）
    │   ├── species.ts                # 花材目录、单花百科、当季热门花材、爆炸拆解单材
    │   ├── bouquet.ts                # 花束列表、形态筛选、单花反查、详情、配方卡数据
    │   ├── post.ts                   # 逛花推荐/关注流、六频道筛选、详情、点赞与 UGC 守卫
    │   ├── user.ts                   # 登录态、个人主体/企业主体双模登录、资料编辑、收藏夹管理
    │   ├── ai-advisor.ts             # OpenAI 兼容协议适配层 + Mock 结构化匹配引擎
    │   └── index.ts
    ├── utils/
    │   ├── nav.ts                    # 动态计算微信状态栏与胶囊避让高度
    │   ├── storage.ts                # 类型安全本地持久化（季节偏好、会话缓存）
    │   └── recipe-canvas.ts          # Canvas 2D 高清配方卡绘制尺寸、令牌与导出服务骨架
    ├── custom-tab-bar/               # 296×64 液态玻璃三项悬浮底栏（预留 WXS 跟手）
    ├── components/
    │   ├── top-nav/                  # 胶囊安全区避让顶栏组件
    │   └── mist-orb/                 # 芙洛拉三色流雾光球组件
    ├── pages/                        # 【主包】仅 3 个核心 Tab 页
    │   ├── guanghua/                 # Tab 0：逛花（推荐｜关注 + 六频道瀑布流）
    │   ├── tiaohua/                  # Tab 1：挑花（方案 1B：搜索+AI 帮挑+形态+四季花材+双列货架）
    │   └── wode/                     # Tab 2：我的（收藏｜作品｜喜欢三栏 + 设置弹层）
    ├── pkg-tiaohua/                  # 【分包 A】挑花核心闭环（6 页）
    │   └── pages/
    │       ├── form-category/        # S02 形态分类页 + 全部形态抽屉
    │       ├── ai-advisor/           # S03 智能挑花 AI 花艺顾问
    │       ├── bouquet-detail/       # S04 花束详情与纯白爆炸拆解
    │       ├── species-directory/    # S05 全花材纯白标本目录（12 种）
    │       ├── species-detail/       # S06 单花百科详情
    │       └── recipe-card/          # S07 / 我的 S02 统一微信定制配方卡（含 Canvas 2D 导出）
    ├── pkg-guanghua/                 # 【分包 B】逛花社区二级页（3 页）
    │   └── pages/
    │       ├── post-detail/          # S03 / S04 笔记详情（只读/UGC 开关控制）
    │       ├── search/               # 问答 + 美学双导向搜索页
    │       └── compose/              # S05 发布晒花笔记（ENABLE_UGC_POSTING=false 路由级守卫）
    ├── pkg-wode/                     # 【分包 C】我的二级页（3 页）
    │   └── pages/
    │       ├── profile-edit/         # S03 个人花艺名片 & 编辑资料
    │       ├── login/                # S04 访客合规模态登录（双模切换）
    │       └── legal/                # 《用户协议》与《隐私政策》页
    └── assets/
        ├── brand/                    # 官方透明底图标与中英艺术字
        ├── dock/                     # 底栏 3 枚细线图标 + 12 枚四季水晶立体图标（@3x 轻量 PNG）
        └── mock/                     # v1 本地离线 Mock 压缩图（生产切 COS 后整体删除）
```

### 2.2 分包预加载与 2MB 主包体积治理策略

微信规定 **主包上限 2MB、总包上限 20MB**，且主包 Tab 页仅能直接引用主包内本地静态图片。治理策略如下：

1. **严格路由隔离**：主包 `pages/` 永远只保留 3 个 Tab 页 + `custom-tab-bar` + 轻量公共层；所有二级业务页与重型 Canvas / AI / 富文本组件均下沉至 `pkg-tiaohua`、`pkg-guanghua`、`pkg-wode`。
2. **分包预加载（`preloadRule`）**：
   - 进入 `pages/tiaohua/index` 时在 `all` 网络预加载 `pkg-tiaohua`（保障核心花束拆解、单花百科与配方卡秒开）；
   - 进入 `pages/guanghua/index` 时在 `wifi` 下预加载 `pkg-guanghua`；
   - 进入 `pages/wode/index` 时在 `wifi` 下预加载 `pkg-wode`。
3. **媒体资产两阶段策略（通过 `miniprogram/config/media.ts` 零改动切换）**：
   - **Stage 1（v1 Mock 联调期，`USE_MOCK_DATA = true`）**：
     - `assets/brand/`：3 张官方透明 PNG（`<= 150KB`）；
     - `assets/dock/`：3 张细线（72×72 `@3x`）+ 12 张四季水晶（132×132 `@3x`），总计 `<= 320KB`；
     - `assets/mock/`：31 张 540px/480px 压缩 JPEG Mock 缩略图，总计 `<= 950KB`；
     - **整个 `miniprogram/` 主包控制在 ~1.3–1.5MB**，留出充足代码增长空间，且可在微信开发者工具无外网离线流畅跑通所有页面与 Canvas 2D 配方卡导出。
   - **Stage 2（接入腾讯 COS CDN 生产发版期，`USE_MOCK_DATA = false`）**：
     - 全量花束图、爆炸拆解图、单花高清标本、逛花笔记图迁移至腾讯云 COS（配置微信 `downloadFile` 合法域名供 `Canvas 2D` 加载绘制），支持 COS 数据万象 `?imageMogr2/format/webp/thumbnail/750x` 自适应裁剪；
     - 删除 `miniprogram/assets/mock/`，主包静态资源常驻控制在 **400KB 以内**；
     - `assets/brand/` 与 `assets/dock/` 保留在主包内确保底栏切换与配方卡水印 0ms 无闪烁加载。

---

## 3. 个人主体合规开关设计（`miniprogram/config/features.ts`）

```ts
export const FEATURE_FLAGS = {
  /** true = 走本地标准 Mock 层；false = 请求真实 Node/TS 后端与 COS CDN */
  USE_MOCK_DATA: true,
  /** v1.0 个人主体必须为 false：逛花作官方精选只读流，隐藏发布与评论提交 */
  ENABLE_UGC_POSTING: false,
  /** v1.0 个人主体必须为 false：走 OpenID + 头像昵称填写；拿主体后改为 true 开启微信手机号登录 */
  ENABLE_PHONE_AUTH: false,
  /** 默认季节（可由用户或服务端配置覆盖） */
  DEFAULT_SEASON: 'spring' as const,
} as const;
```

- **个人主体过审（v1.0）**：`ENABLE_UGC_POSTING = false` + `ENABLE_PHONE_AUTH = false`，避免触发微信「社交-社区/论坛」类目与「获取手机号」企业主体权限拦截；
- **升级企业/个体户主体（v1.1+）**：
  1. 改 `ENABLE_UGC_POSTING = true`，启用 `pkg-guanghua/pages/compose` 与详情评论框，并在后端 `POST /v1/posts`、`POST /v1/posts/:id/comments` 接入微信 `security.msgSecCheck`（场景 2/3）及上传回调 `security.mediaCheckAsync`；
  2. 改 `ENABLE_PHONE_AUTH = true`，`pkg-wode/pages/login` 自动切换为 `<button open-type="getPhoneNumber">` 换取多端统一手机号账号。

---

## 4. 六大核心领域模型（对应 `miniprogram/types/` 与未来 PostgreSQL 表）

### 4.1 单花标本与单材百科（`types/species.ts` → 表 `flower_species` / `bouquet_stems`）
- **`FlowerSpecies`**：`id`, `name`, `latin`, `vibe`, `imageKey`, `orb: [string, string, string]`, `season`, `vaseLife`, `scent`, `petSafe`, `petLabel`, `tags: SpeciesMoodTag[]`, `meaning`, `careSteps: string[]`, `alternatives: SpeciesAlt[]`, `relatedBouquetIds: string[]`。
- **`StemSpec`**：花束爆炸拆解中的单个组成部分（主花/配花/叶材/包装丝带），含 `id`, `speciesId?`, `stepIndex`（`①`–`④`）, `role`（`main | secondary | foliage | wrapping`）, `roleLabel`, `name`, `latin`, `quantity`, `imageKey`, `orb`, `season`, `vaseLife`, `scent`, `petSafe?`, `petLabel?`, `meaning`, `altText`, `alternatives`, `careSteps`, `relatedBouquetIds`。

### 4.2 标准化花束与微信定制配方卡（`types/bouquet.ts` → 表 `bouquets` / `bouquet_recipes`）
- **`BouquetForm`**：`'bouquet' | 'bucket' | 'basket' | 'cake' | 'box' | 'bag' | 'table' | 'mini'`（严格对应 8 种花束形态，单形态分类不静默混排）。
- **`BouquetItem`**：`id`, `shortName`, `name`, `stemsSummary`, `form`, `coverImageKey`, `explodedImageKey?`, `speciesIds`, `subFilters`, `orb: [string, string, string]`, `toneLabel`, `badgeText`, `badgeTone: 'lime' | 'blush' | 'iris' | 'soft'`, `sizeSpec`, `vaseLife`, `recipeSummary`（主花/配花/叶材/包装 4 行）, `defaultGreeting`, `aiReason`, `stems: StemSpec[]`。
- **`BouquetRecipeCard`**：用于 `pkg-tiaohua/pages/recipe-card` 与 `Canvas 2D` 导出的标准单据结构，含花束基础信息、成品图与拆解图（可选）、已勾选偏好标签 `selectedPrefs: RecipePrefTag[]`（`允许当日同色系微调` / `不要百合/浓香` / `养宠安全优先` / `包装选雾面奶白`）、给花店备注 `customNote`、附手写贺卡语 `greeting`。

### 4.3 逛花内容流与评论（`types/post.ts` → 表 `posts` / `post_comments`）
- **`GuanghuaChannel`**：`'all' | 'life' | 'vase' | 'plant' | 'care' | 'gift'`（MECE 六大频道：全部 / 鲜花生活 / 插瓶美学 / 盆栽绿植 / 养护攻略 / 送花灵感）。
- **`FeedPost`**：`id`, `feedBucket: 'recommend' | 'follow'`, `channels`, `title`, `content`, `coverImageKey`, `galleryImageKeys`, `mediaRatio: '3:4' | '4:5' | '1:1'`, `isVideo`, `author: PostAuthor`, `likeCount`, `commentCount`, `likedByMe`, `publishedAtText`, `locationLabel`, `hashtags`, `linkedSpeciesIds`, `linkedBouquetId?`, `comments: PostComment[]`。
- **`PostDraft`**：UGC 开启后的发帖草稿（标题、正文、媒体、频道、关联花束 ID、位置）。

### 4.4 用户资料、会话与收藏配方夹（`types/user.ts` → 表 `users` / `user_saved_bouquets`）
- **`UserProfile`**：`id`, `nickname`, `avatarKey`, `city`, `bio`, `maskedPhone?`, `authMode: 'openid_profile' | 'phone'`。
- **`UserSession`**：`isLoggedIn`, `accessToken?`, `profile: UserProfile | null`, `policyAgreed`, `updatedAt`。
- **`SavedBouquetRecord`**：`bouquetId`, `savedAt`, `selectedPrefs: RecipePrefTag[]`, `customNote`, `customGreeting?`（支撑「我的 · 收藏」随时改备注并直出配方卡）。

### 4.5 AI 花艺顾问会话与推荐（`types/ai.ts` → 表 `ai_advisor_sessions`）
- 标准 OpenAI 兼容消息结构（`OpenAIChatMessage` / `OpenAIChatCompletionRequest` / `OpenAIChatCompletionResponse`）与芙洛拉结构化输出协议 `AiAdvisorReply`（`replyText`, `recommendedBouquetIds`, `bouquetReasons`, `greetingCard`, `providerTag`）。

---

## 5. 未来真实后端 REST 与 OpenAI 兼容协议契约

### 5.1 统一响应信封与鉴权
- **Base URL**：由 `miniprogram/config/features.ts` 中 `API_BASE_URL` 统一配置（HTTPS + 微信合法域名）。
- **请求头**：`Authorization: Bearer <accessToken>`、`X-Flora-Season: spring|summer|autumn|winter`、`X-Client-Version: 1.0.0`。
- **响应结构**：
```json
{
  "code": 0,
  "message": "ok",
  "requestId": "req_20261208_abc123",
  "data": {}
}
```
错误码约定：`0` 成功、`40100` 登录过期、`40301` 内容安全审核未通过、`40302` 特性开关未启用、`42900` AI 频控限流、`50000` 服务异常。

### 5.2 核心 REST API 端点一览

| 模块 | 方法与路径 | 说明 |
| --- | --- | --- |
| **花材图鉴** | `GET /v1/species?filter=all\|seasonal\|romantic\|elder\|minimal\|petSafe&season=spring` | 获取 12+ 单花纯白标本目录 |
| | `GET /v1/species/:id` | 单花百科详情（含养护 3 步、平替、关联花束） |
| **花束图鉴** | `GET /v1/bouquets?form=&sub=&speciesId=&q=` | 标准化花束筛选与搜索 |
| | `GET /v1/bouquets/:id` | 花束详情 + 爆炸拆解图 + 单材分卡列表 |
| | `GET /v1/bouquets/:id/recipe-card` | 获取标准配方卡模板 |
| **逛花内容** | `GET /v1/posts?tab=recommend\|follow&channel=all&q=&cursor=` | 推荐/关注流与六频道分页 |
| | `GET /v1/posts/:id` | 笔记详情（含关联单花、花束桥接与评论列表） |
| | `POST /v1/posts/:id/like` / `DELETE /v1/posts/:id/like` | 点赞/取消点赞（同步「我的 · 喜欢」） |
| | `POST /v1/posts` & `POST /v1/posts/:id/comments` | （需 `ENABLE_UGC_POSTING=true` + 微信 `msgSecCheck`/`mediaCheckAsync`） |
| **用户与收藏** | `POST /v1/auth/wechat/openid` | 个人主体登录：`wx.login` `code` + 头像昵称 |
| | `POST /v1/auth/wechat/phone` | 企业主体登录：`wx.login` `code` + `getPhoneNumber` `phoneCode` |
| | `GET /v1/me` / `PATCH /v1/me` | 获取与更新个人资料（昵称/头像/简介/城市） |
| | `GET /v1/me/saved-bouquets` / `PUT /v1/me/saved-bouquets/:bouquetId` / `DELETE ...` | 收藏花束及自定义偏好标签与备注持久化 |
| **媒体上传** | `POST /v1/media/cos-sts` | 签发临时 COS 上传凭证（用于头像与 UGC 图片） |
| **AI 帮挑** | `POST /v1/ai/advisor/chat` | 后端代理 OpenAI 兼容对话，返回结构化推荐花束 ID 与手写贺卡语 |

### 5.3 AI 帮挑 OpenAI 兼容协议层设计

> **安全红线**：**生产环境绝对禁止把任何大模型 API Key 打包进小程序前端代码或配置文件。** 小程序端只向自有后端发起业务请求，由后端按标准 OpenAI `/v1/chat/completions` 协议自由路由至国内直连模型：
> - **DeepSeek**：`https://api.deepseek.com/v1/chat/completions`（`deepseek-chat`）
> - **通义千问 DashScope**：`https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`（`qwen-plus`）
> - **豆包火山方舟 Ark**：`https://ark.cn-beijing.volces.com/api/v3/chat/completions`（接入点 ID）

**客户端 → 后端代理请求体（`AiAdvisorRequest`）**：
```json
{
  "season": "spring",
  "messages": [
    { "role": "user", "content": "闺蜜下周 26 岁生日，穿衣简约干净，不太喜欢太甜腻的大红大粉" }
  ],
  "maxRecommendations": 2
}
```

**后端代理对大模型的约束与返回（`AiAdvisorReply`）**：
- 后端将站内标准化花束目录摘要注入 System Prompt，并启用 `response_format: { type: "json_object" }`；
- 后端对模型输出的 `recommendedBouquetIds` 做白名单校验（剔除幻觉 ID），兜底返回真实存在的 1–2 款站内花束 ID；
- **Mock 阶段（`USE_MOCK_DATA = true`）**：`services/ai-advisor.ts` 在本地按关键词/送礼对象/氛围/花束形态/忌口（如「妈妈/长辈」「闺蜜/生日」「蛋糕花」「清冷/简约」「贺卡」）打分匹配真实 `mock/bouquets.ts` 数据，返回完全一致的 `AiAdvisorReply` 结构。

---

## 6. `custom-tab-bar` + WXS 跟手拖拽方案

### 6.1 视觉与交互规格（v1.0 双 Tab · 对齐 Apple iOS 26 / 支付宝 iOS 26）
- 容器尺寸：`216px × 60px`，居中悬浮于距底部物理边缘约 `20px`（`bottom: max(14px, calc(env(safe-area-inset-bottom) - 14px))`：全面屏 iPhone 落 `20px`，距小黑条约 `7px`；安卓落 `14px`），并配一层轻白雾底部防穿帮渐隐遮罩；
- 两项入口等宽分布（`挑花｜我的`）：`padding: 4px`，每格宽度 `unit = (216 - 8) / 2 = 104px`；
- 液态内胶囊（`.dock-slider`）：宽 `104px`，高 `52px`，`top: 4px`，半透明高光柔光棱镜材质；
- 图标规范：未选中态显示 `22px` 细线 PNG + `10.5px` 标签；选中态标签淡出收起，居中放大显示 `42px` 四季水晶立体 PNG（随 `app.globalData.season` 自动切换 `spring / summer / autumn / winter`）。
- 升级企业/个体户主体开启 `ENABLE_GUANGHUA = true` 后，平滑恢复 `296px × 64px` 三项底栏（`逛花｜挑花｜我的`）。

### 6.2 页面状态同步机制
微信小程序中每个 Tab 页各自持有一个 `custom-tab-bar` 组件实例，因此在 3 个主 Tab 页的 `onShow()` 中统一调用：
```ts
const tabBar = this.getTabBar?.();
tabBar?.syncState?.(TAB_INDEX, app.globalData.season);
```
避免切换 Tab 时出现激活态闪烁或错位。

### 6.3 M1 阶段 WXS 60fps 跟手拖拽架构
为避免频繁 `setData` 跨逻辑层与视图层通信导致掉帧，M1-01 任务卡将在 `miniprogram/custom-tab-bar/dock.wxs` 中直接操作 `ownerInstance.selectComponent('.dock-slider').setStyle(...)`：
1. `touchstart`：记录 `startX` 与当前滑块基准位 `baseX = PAD + activeIndex * unit`；
2. `touchmove`：位移超过 `6px` 进入拖拽态（关闭 transition），计算 `x = baseX + dx`，越界时施加与原型一致的边缘阻尼：`x < min ? min - Math.sqrt(min - x) * 2 : x > max ? max + Math.sqrt(x - max) * 2 : x`，实时写入 `transform: translateX(x + 'px')`，并按 `Math.round((x - PAD) / unit)` 实时反馈高亮预览项；
3. `touchend` / `touchcancel`：计算目标索引 `nextIdx`，恢复弹性曲线 `cubic-bezier(0.32, 1.28, 0.52, 1)` 吸附到 `PAD + nextIdx * unit`，并通过 `ownerInstance.callMethod('onDragCommit', { index: nextIdx })` 触发 `wx.switchTab`。

---

## 7. `Canvas 2D` 高清微信定制配方卡导出方案

配方卡是芙洛拉 v1 的核心增长载体，「挑花 S07」与「我的 S02」共用同一组件和同一套 `Canvas 2D` 导出引擎（[miniprogram/utils/recipe-canvas.ts](miniprogram/utils/recipe-canvas.ts)）：

1. **离屏高清画布规格**：
   - 在配方卡页放置隐藏 `<canvas id="recipeExportCanvas" type="2d" style="width:375px;height:660px;position:fixed;left:-9999px;top:0" />`；
   - 按设备 DPR 或固定 `pixelRatio = 2`（导出分辨率 `750 × 1320px` 以上，高度随备注与贺卡语换行动态计算），确保发给花店主放大看清每一行配花数量不模糊。
2. **与 UI 1:1 对应的 6 层绘制结构**：
   - **眉标带**：左侧 `flora-icon.png` + `芙洛拉 · 花束定制参考单`，右侧尺寸规格（如 `中号 · 约 30×38cm`）；
   - **视觉双图区**：若存在 `explodedImageKey`，绘制「成品参考 + 花材拆解」1:1 双格（中性 `#F6F6F8` 底 + 圆角裁剪 + 角标）；无拆解图时绘制单张横向居中成品图；
   - **名称与三色流雾徽章**：花束名 + 三色圆形光球（`orb[0..2]` 径向渐变模拟）；
   - **4 行标准配方单**：`主花 / 配花 / 叶材 / 包装` 结构化对齐排版（`tabular-nums`）；
   - **花期、勾选偏好与花店备注**：绿色花期胶囊 + 墨黑/浅绿勾选偏好胶囊 + 琥珀色自定义备注行；
   - **附手写贺卡语 + 底部落款**：浅粉柔雾底贺卡框 + 左侧免责提示「灵感参考配方 · 可按当日鲜切微调」 + 右侧官方 `由 [芙洛拉] [Flora] 生成` 艺术字落款。
3. **图片预加载与导出链路**：
   - Mock 本地图片直接通过 `canvas.createImage()` 加载；生产 COS 图片先经 `wx.getImageInfo` 落本地临时路径再绘入 Canvas（避免跨域污染）；
   - 绘制完成后调用 `wx.canvasToTempFilePath({ canvas, fileType: 'png', quality: 1 })`；
   - **存相册**：调用 `wx.saveImageToPhotosAlbum`（若用户曾拒绝相册权限，弹窗引导 `wx.openSetting`）；
   - **发给微信花店**：优先调用微信官方 `wx.showShareImageMenu({ path: tempFilePath })` 直接唤起微信系统图片转发面板，支持一键发给花店微信好友或保存。
