# 芙洛拉 Flora v1.0 个人主体提审核查清单

**当前状态：全仓 6 大自动化门禁全绿、CloudBase 生产裁剪包构建验通，待最终真机手测后提审。**
主壳 `pages/tiaohua/index` 统一承载 **`花鉴｜挑花｜我的`** 三 Tab（默认居中进入「挑花」，`floating-dock` 284×60 液态玻璃底栏 0ms 切换），挑花货架提供 **8 格小红书细形态**、**5 大清透水彩专题**、纯点选 **灵感挑花** 与 **去贺卡 1:1 高清花束卡**；全站无 `mist-orb`、无爆炸图、无贺卡/剪贴板、无 `pkg-guanghua`（逛花社区与发帖留作企业主体 v1.1 能力，由 `ENABLE_GUANGHUA = false` / `ENABLE_UGC_POSTING = false` 控制）。

## 一、自动化六绿门禁

在仓库根目录执行以下 6 项检查，全部退出码 `0` 方可进入真机预览与提审：

- [x] `npm run verify`（5/5 PASS）：
  - `typecheck`：TypeScript 严格类型检查零报错；
  - `check:guard`：分层守卫、零前端 API Key、零手机号授权接口（`getPhoneNumber` 0 处）、工作台/资产链/云函数路径与凭据安全扫描；
  - `check:pet`：ASPCA 308 条养宠安全库、加工变体隔离与仿真隔离审计；
  - `check:size`：Mock 主包严格 `< 1800 KiB`、单分包 `<= 2 MB`、总包 `<= 20 MB`、本地 `.webp` 为 `0`；
  - `check:flows`：Mock 离线全流程 + 独立子进程 CloudBase 双模式安全契约回归（含 `overlayTransitionsStage2`、`check-mini-ui` 界面红线与 `componentPlaceholder` 异步分包守卫）。
- [x] `node scripts/build-cloud-pack.mjs`：构建扁平纯 JS 线上 CloudBase 裁剪包（移除 `assets/mock/` 与 `mock/*.ts`，执行特性开关编译期常量折叠 DCE，通过 `node --check`、依赖闭环、`check-mini-ui` 与 Cloud 流程复检，确认 `USE_MOCK_DATA: false`、0 `.ts`、0 `.map`、0 `.webp`、0 贺卡、0 残余 Mock 导入）。
- [x] `npm run test:workbench`：Flora Studio 全流程服务端、导出、自动质检、养宠毒理与网格前端回归全通过。
- [x] `node tools/asset-pipeline/tests/run.mjs`：资产流水线离线单测全通过（27/27）。
- [x] `npm run test:cloudbase`：云函数双引擎 DAL、三函数物理隔离、鉴权/限流/分片续传/原子封版与 V2 ZIP 独立加载回归全通过（48/48）。
- [x] `node scripts/sync-splash.mjs --check` + `pet-db-audit.mjs --snapshot ... --require-complete`：4 张四季开屏 384×384 透明 PNG8 SHA-256 100% 一致，真实库养宠审计 0 冲突。

## 二、正式提审前待办项

### 1. CloudBase 正式环境与账号

- [ ] 使用 `node scripts/build-cloud-pack.mjs --out /private/tmp/flora-mp-cloud ...` 按正式 `appid`、`env`、静态快照桶与 CDN 域名重建纯 JS 云端预览包，确认 `project.config.json`、`config/features.js` 与 `config/media.js` 参数逐项准确。
- [ ] 核对微信公众平台 `downloadFile` 合法域名覆盖 CloudBase 公开 CDN 域名（保障花束卡与名片 Canvas 2D 高清绘制导出），且三云函数（`flora-catalog` / `flora-catalog-publish` / `flora-user`）已部署并完成最新快照原子封版。
- [ ] 验证 `wx.login` OpenID + 头像昵称登录：重新登录可恢复云端收藏，清除个人资料保留云端收藏且不泄露前账号资料；`settings-sheet` 经 `pkg-wode` 异步分包加载，点击设置齿轮零白闪顺滑弹出。

### 2. 微信公众平台和个人主体合规

- [ ] 核对 AppID、个人主体与实际服务类目；按实际使用的头像、昵称、相册保存填写小程序隐私保护指引，与 `pkg-wode/pages/legal`《用户协议》《隐私政策》逐项一致。
- [ ] 确认 `ENABLE_GUANGHUA`、`ENABLE_UGC_POSTING`、`ENABLE_PHONE_AUTH` 均为 `false`。搜索仅返回标准化花束与单花百科，单花百科无社区跳转，「我的」聚焦收藏花束与花束卡，无发帖、评论、手机号授权、站内交易或支付入口。
- [ ] 验证访客边界：未登录可浏览挑花、花鉴、5 大专题、灵感挑花、花束详情与单花百科；触发收藏、编辑资料前引导登录；协议默认未勾选，未勾选直接点登录拦截提示，空昵称拦截提示。

### 3. 真机视觉与全流程手测

- [ ] 在 iOS、Android 覆盖 375px / 390px / 430px 屏宽，核验顶部微信胶囊避让、底部安全区、四季流雾切换、减弱动效、可读性对比度与 `>= 44×44px` 触控热区，确认所有横滑 `scroll-view` 文字锐利清晰（零 `mask-image` 糊字）。
- [ ] 验证底栏 `花鉴｜挑花｜我的` 点按与 WXS 60fps 拖拽切换；挑花页 8 格小红书细形态切换、5 大清透水彩专题（`日常见面 / 节日限定 / 当季花信 / 冷感酷黑 / 养宠友好`）全屏浮层开合与独立分享。
- [ ] 验证纯点选「灵感挑花」（对象 / 花色 / 形态 + 猫狗友好 / 淡雅低香 / 耐放硬筛选 + 换序 + 一键放宽锁养宠）及 6 类全屏浮层 WXS 下拉返回、滚动位置恢复与独立分享页直达回退。
- [ ] 验证花束详情（主图与圆角白卡片无缝衔接、纯品种零枝数清单、单花跳转）与「花束卡」（1:1 零裁切封面、养宠提示、零贺卡/零祝福语、Canvas 2D「存相册」权限引导与「发给微信花店」系统图片转发）。

### 4. 提审验收记录

| 验收日期 / 版本 | 机型 / 微信版本 | Cloud 主包 / 总包 | 结果与遗留问题 | 验收人 |
| --- | --- | --- | --- | --- |
| 待填写 | 待填写 | 待复核 | 待实测 | 待填写 |
