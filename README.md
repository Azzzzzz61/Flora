# 芙洛拉 Flora

**「芙洛拉 Flora = 爱花人的小红书（逛花 · UGC 花植美学与养护社区） + 花束的宜家白底图鉴库（挑花 · 100% 平台 PGC 标准化花束与全花材百科） + 我的（个人灵感与配方夹）」**

用户可以在 **逛花** 刷到真实的鲜花生活、居家插瓶美学、阳台多肉与室内盆栽绿植、送花灵感，并通过搜索查到实用养花养护攻略；在 **挑花** 浏览 100% 平台标准化棚拍重制的热门花束，借助 **智能挑花 AI 顾问、花束爆炸拆解图、全花材图鉴与单花百科、一键微信定制配方卡** 四大核心能力完成选花，直接把配方卡发给任意本地花店按图制作（不强求站内下单），并打通 **逛花 ↔ 挑花** 单花百科与真实晒花笔记的轻量双向闭环。

**设计与发布**　按独立移动 App 定义视觉气质、导航和选花体验；首发优先微信小程序，天然契合微信转发花束配方卡给花店与好友。

**当前进度（v2.2 共识 · 小程序工程骨架已落地）**　坚持单边 C 端切入：v1 不做商家入驻、不做站内交易与 IM，底部三个核心入口固定为 **逛花｜挑花｜我的**（`花店`、`消息`、`同城` 均移入二期演进；`调色盘多色筛选` 暂不纳入 v1，列为后续可评估演进方向）。

- **Codex 工程与设计守则**：[AGENTS.md](AGENTS.md)（最高红线、个人主体合规开关纪律、提交前检查命令）。
- **产品共识与架构文档**：[产品共识](docs/product.md)、[工程架构与接口契约](docs/architecture.md)、[Codex 分里程碑任务卡](docs/codex-roadmap.md)。
- **原生微信小程序 TS 工程**：`miniprogram/`（使用微信开发者工具直接导入本仓库根目录，开箱运行；本地执行 `npm install && npm run verify` 运行类型检查、守卫与 2MB 包体检查）。
- **设计系统（OpenDesign / Claude Design 原生适配）**：[DESIGN.md](design-system/DESIGN.md)、[tokens.css](design-system/tokens.css)、[tokens.json](design-system/tokens.json) 与 [USAGE.md](design-system/USAGE.md)，仅定义配色、字体、四季光晕材质与通用原子控件，不预设具体页面布局。
- **品牌核心视觉（v1 暂定稿）**：[brand/README.md](brand/README.md) 存放品牌图标及「芙洛拉 / Flora」中英艺术字原稿与透明去底 PNG，双击打开 [brand/preview.html](brand/preview.html) 可离线预览五大真实场景效果。
- **离线元件样张板**：双击打开 [design-system/preview.html](design-system/preview.html)，可离线核对浅/深双主题色板、字号、四季毛玻璃光晕材质及原子控件状态。
- **逐页高保真原型**：见 [prototypes/README.md](prototypes/README.md)。
