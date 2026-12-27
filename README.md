# 芙洛拉 Flora

**「芙洛拉 Flora = 爱花人的小红书（逛花 · UGC 花植美学与养护社区） + 花束的宜家白底图鉴库（挑花 · 100% 平台 PGC 标准化花束与全花材百科） + 我的（个人灵感与配方夹）」**

用户可以在 **逛花** 刷到真实的鲜花生活、居家插瓶美学、阳台多肉与室内盆栽绿植、送花灵感，并通过搜索查到实用养花养护攻略；在 **挑花** 浏览 100% 平台标准化棚拍重制的热门花束，借助 **智能挑花 AI 顾问、花束爆炸拆解图、全花材图鉴与单花百科、一键微信定制配方卡** 四大核心能力完成选花，直接把配方卡发给任意本地花店按图制作（不强求站内下单），并打通 **逛花 ↔ 挑花** 单花百科与真实晒花笔记的轻量双向闭环。

**设计与发布**　按独立移动 App 定义视觉气质、导航和选花体验；首发优先微信小程序，天然契合微信转发花束配方卡给花店与好友。

**当前进度（v2.2 共识 · 小程序工程骨架已落地）**　坚持单边 C 端切入：v1 不做商家入驻、不做站内交易与 IM，底部三个核心入口固定为 **逛花｜挑花｜我的**（`花店`、`消息`、`同城` 均移入二期演进；`调色盘多色筛选` 暂不纳入 v1，列为后续可评估演进方向）。

- **工程与设计最高守则**：[AGENTS.md](AGENTS.md)（最高红线、个人主体合规开关纪律、提交前检查命令）。
- **产品共识与架构文档**：[产品共识](docs/product.md)、[工程架构与接口契约](docs/architecture.md)、[历史里程碑任务卡归档](docs/archive/codex-roadmap.md)。
- **原生微信小程序 TS 工程**：`miniprogram/`（使用微信开发者工具直接导入本仓库根目录，开箱运行；本地执行 `npm install && npm run verify` 运行类型检查、守卫、养宠审计、2MB 包体与核心流程回归）。
- **设计系统（OpenDesign / Claude Design 原生适配）**：收拢于 `docs/design-system/`，含 [DESIGN.md](docs/design-system/DESIGN.md)、[tokens.css](docs/design-system/tokens.css)、[tokens.json](docs/design-system/tokens.json)、[USAGE.md](docs/design-system/USAGE.md) 与离线元件样张板 [preview.html](docs/design-system/preview.html)（仅定义配色、字体、四季光晕材质与通用原子控件，不预设具体页面布局）。
- **资产流水线与工作台**：公共资产流水线统一收口于 [tools/asset-pipeline/README.md](tools/asset-pipeline/README.md)；本地审核工作台位于 `workbench/`（`npm run studio` 启动，`npm run studio:launcher` 生成 `/Applications/Flora Studio.app` 双击启动器）。Studio 运行数据目录默认外置于纯本机目录 `~/Library/Application Support/Flora-Studio/data`（其他平台 `~/.flora-studio/data`，支持通过 `FLORA_STUDIO_DATA_DIR` 覆盖，迁移前自动兼容旧 `workbench/data/`），**严禁** 放入 Google Drive / `Flora-Assets` 等云盘同步目录。
- **云盘归档与媒体资产（`Flora-Assets`）**：品牌高分原稿与透明去底源档、短视频素材及四季开屏透明源图统一归档于云盘 `Flora-Assets/media/`（其中品牌原稿位于 `Flora-Assets/media/brand-kit/originals/`，开屏源图可用 `node scripts/sync-splash.mjs --check` 校验）；历史高保真原型、UI 参考与评审记录已无损归档于云盘 `Flora-Assets/_archive/prototypes/`、`Flora-Assets/_archive/ui-refs/` 与 `Flora-Assets/_archive/impeccable/`。
