# Flora 公共资产流水线 CLI 套件（`tools/asset-pipeline/`）

本目录是芙洛拉 Flora 的唯一资产生产、审片、质检、工作台导入、老店无损迁移与 ASPCA 养宠审计公共 CLI 套件，用于彻底取代各店铺目录分散复制的脚本。全部脚本遵循**零本机路径硬编码**、**零密钥**与**全量离线可单测**纪律。

---

## 环境变量与路径解析（`lib/paths.mjs`）

所有路径统一通过环境变量 + `fs.realpathSync` 解析，禁止硬编码本机用户目录：

| 环境变量 | 作用 | 默认推导 |
| --- | --- | --- |
| `FLORA_REPO_ROOT` | Flora 主代码仓根目录 | 由本脚本相对路径自动推导 |
| `FLORA_ASSETS_ROOT` | 资产根目录（含 `shops/`、`species/`、`registry/`） | `$HOME/Projects/Flora-Assets` |
| `FLORA_MEDIA_ROOT` | 独立媒体输出/归档根目录 | `$FLORA_ASSETS_ROOT/media` |
| `FLORA_STUDIO_DATA_DIR` | Flora Studio 本机运行数据目录（兼容别名 `FLORA_WORKBENCH_DATA_DIR`；**严禁设为云盘同步目录**） | macOS 默认 `~/Library/Application Support/Flora-Studio/data`（其他平台 `~/.flora-studio/data`）；未迁移前若旧 `<repo>/workbench/data` 已存在则平滑回退 |
| `ORCA_CLI_COMMAND` | Orca 浏览器 CLI 可执行文件路径 | macOS 应用包内 `orca` 或 `PATH` 中的 `orca` |
| `FLORA_STUDIO_URL` | Flora Studio 本地 HTTP 基址（导入客户端用） | `http://127.0.0.1:4321` |

---

## 目录索引

### 1. 共享底层库 `lib/`
- `paths.mjs`：环境变量路径解析、`safeRealpath` 与根目录越界校验 `assertWithinRoot`。
- `orca.mjs`：Orca CLI 受控超时、瞬时输入法/焦点错误重试与 JSON 响应解析。
- `flow-driver.mjs`：Google Flow 统一 2K / 1K 驱动内核（锁 Nano Banana 3 + 1:1 + 2K/1K + 高思考 + x1、中英双语 `aria-label` 兜底、自动关闭非素材弹窗、IME 安全 `inserttext` 兜底、窄视口 6 层祖先链 composer chip 过滤、`#F6F6F8` 花束棚拍与 `#FFFFFF` 单花无影提示词拼装）。
- `jsonl-log.mjs`：`logs/run-2k.jsonl` / `logs/run-1k.jsonl` 结构体事件追加写、原子 JSON 写入与 `progress.json` 派生重算。
- `img-check.mjs`：0 Token 图像预检（`2048×2048` / `1024×1024` / `960×960`、全局 SHA-256 去重、四角冷暖色偏 `|R-B|` 与边缘裁切异常 `autoSuspects[]`）。
- `cluster-dedupe.mjs`：2×2 花材 × 包装防疲劳聚类与优先级打分引擎。
- `schema-validator.mjs`：零外部依赖 JSON Schema 校验器 + 递归 `count/countText/quantity` 禁键与 `artificial` 隔离检查。
- `board-render.py`：共享 Pillow 拼图渲染器（所有输出严格 `<= 1.5 MB`）。
- `pet-audit.mjs` / `avalanche.mjs` / `read-mock.mjs`（Phase 0 养宠只读审计核心库）。

### 2. Schema 契约 `schema/`
- `shop.schema.json`：店铺配置（强制 `studioBackdropHex: "#F6F6F8"`、`brandEraseTerms[]`、`waveDefs[]`）。
- `draft.schema.json`：单束草稿契约（零 `count/countText/quantity`、三档 `materialType`、`plushiePlacement`）。
- `wave-done.schema.json`：单波生图完成清单（`runId / wave / attempt / ids[] / sha256{} / autoSuspects[] / quotaStats`）。
- `wave-qa.schema.json`：单波视觉 QA 签核单（`runId / wave / pass[] / retake[{id, reason, promptPatch}] / boards[]`）。
- `shop-registry.schema.json`：解绑式店铺总索引（`slug ↔ igHandle ↔ blogger ↔ draftPrefix ↔ status ↔ flowProjects ↔ speciesBatch`）。

### 3. 统一 CLI 工具 `cli/`（全部支持 `--help`）

| 命令 | 用途 |
| --- | --- |
| `cli/shop-new.mjs` | 初始化新店标准目录骨架与 `shop.json`，同步登记至 `registry/shops-registry.json` |
| `cli/ig-crawl.mjs` | 礼貌 IG 采集（强制 `--page`、1440×900@2x 视口自动复位、HTTP 429 连续 3 次熔断落盘断点） |
| `cli/overview.mjs` | 生成原始帖子总览拼图 `boards/overview/`（`<= 1.5 MB`） |
| `cli/boards.mjs` | 生成入围/超额/淘汰审定拼图 `boards/review/`（`<= 1.5 MB`） |
| `cli/qa-board.mjs` | 生成 ORIG vs 2K 对比板 `boards/qa/`（`<= 1.5 MB`），读取 `waves/W<n>.done.json` 并产出 `waves/W<n>.qa.json` 骨架 |
| `cli/compare.mjs` | 生成单花三列对照板（真花参考｜本店裁切｜960 标本，`<= 1.5 MB`） |
| `cli/stage1-build.mjs` | 读取 `drafts/*.json` + `shop.json`，派生字段、拼 `#F6F6F8` 提示词、跑 2×2 去重与暂存 |
| `cli/stage1-verify.mjs` | Stage-1 0 错误确定性验证门禁（拦截枝数键、数字量词、非法材质、广告法与店名泄露等） |
| `cli/run-2k.mjs` | 单波原生 2K 生图（锁 `#F6F6F8`，唯一写者原子落盘 `waves/W<n>.done.json` 与 `logs/run-2k.jsonl`） |
| `cli/run-1k.mjs` | 单花批次原生 1K 生图（硬锁 `1K`、`2K=0`、`non1kDetected=0`、纯白 `#FFFFFF` 无影、`cc-safe` 版权门禁） |
| `cli/fetch-refs.mjs` | 单花真花参考下载 + 本地 SHA-256 缓存去重 + `licenseTier`（`cc-safe` vs `commercial-ref-only`）版权守卫 |
| `cli/import-workbench.mjs` | Flora Studio 导入客户端（检查 `.studio.lock`、带幂等键请求 `POST /api/imports/batch`，支持 `--offline` 离线校验） |
| `cli/migrate-shop.mjs` | 老店无损迁移 7 步引擎（`--dry-run --plan-out` → `--apply --plan-sha256` 隔离新代 + 多重集合对账 + 双读 crosswalk → `--rollback`） |
| `cli/pet-db-audit.mjs` | ASPCA 养宠库与加工变体隔离只读审计（详见下文） |

### 4. Google Flow 统一退出码契约
- `0`：成功完成
- `42`：触发 Google Flow 用量/频率上限（**零重试即停**）
- `43`：登录态失效（`AUTH_EXPIRED`）
- `44`：DOM 失配或分辨率锁定失败（`DOM_MISMATCH` / `ABORT_NOT_2K` / `ABORT_NOT_1K`）
- `45`：触发人机验证（`CAPTCHA`）
- `46`：连续 3 次非限额失败（`CONSECUTIVE_FAILS`）

### 5. 离线自动化单测

```sh
node tools/asset-pipeline/tests/run.mjs
```

全量离线执行（零浏览器、零网络、零 `4321` 端口依赖），覆盖全部 CLI `--help`、5 份 Schema、路径零硬编码、Flow 退出码与提示词锁定、JSONL 派生、0 Token 图像预检、Stage-1 构建与红线拦截、`cc-safe` 版权拦截、工作台导入与 `migrate-shop.mjs` 完整闭环。

---

## Flora 养宠库与只读审计（`cli/pet-db-audit.mjs`）

从仓库根目录运行。使用项目的 Node.js 和 TypeScript 依赖，整个审计离线运行，无需启动 Studio。

```sh
npm run check:pet
node tools/asset-pipeline/cli/pet-db-audit.mjs --snapshot "$SNAPSHOT" --require-complete
node tools/asset-pipeline/cli/pet-db-audit.mjs --snapshot "$SNAPSHOT" --require-complete --json
```

`--tracked` 校验养宠库、Studio 词表、静态解析的 Mock 和去标识配方样本。样本只保留历史物种 ID 序列，包含天然白雪山 123 束、同学名喷色变体 2 束。该模式不读取运行数据。

### 快照范围

- 快照根必须包含 `jobs.json`（v2，`jobs` 数组）与 `species/species.json`（v1，`species` 数组）。`--require-complete` 拒绝空库。
- 待入库数据可放在 `batches/`、`pending/` 或 `species/batches/` 下。每份 JSON 为单花数组或含 `species` 数组的 v1 文件。根目录和 `species/` 下的 `species-*.json`、`batch-*.json`、`pending-species.json` 与 `new-species.json` 也纳入检查。
- 可选的 `dist-packages/` 与 `exports/` 检查花束、单花、新单花及 QA 报告的养宠字段。这里只检查快照内的文件，不会检索外部目录或修改历史包。批次和导出覆盖数分别见 `batches` 与 `exportFiles`。
- 退出码 0 表示所提供的范围通过，1 表示存在违例，2 表示输入或执行错误。使用 `--json` 读取完整字段差异。标准输出可保存到快照以外的审计目录。

### 修补清单

`repairs` 专列分卡布尔判定或友好状态错误的花束，含草稿标识、任务 ID、发布状态、分卡的零基下标、物种 ID、旧值与目标值。迁移前应核对同一快照、数据库摘要和全部旧值。其他标签、风险说明和 QA 差异在 `findings` 中独立列出，同样影响门禁。旧版 QA 缺少输入摘要时计入 `legacyQa`，导出必须重新预审。此命令没有写入模式。

`plantEvidence` 描述植物和证据范围，`processing` 描述商品处理方式。成品的猫、犬布尔值取决于各自动物证据和加工、机械风险。友好记录的 `reasonCode` 为 null。其余为 toxic、processing、mechanical、unknown，身份冲突在核对时返回 conflict。`legacy` 只追溯既有档案，未逐条复核原始文献，新增友好结论须补充可核对的依据。
