# Flora 养宠库与只读审计

从仓库根目录运行。使用项目的 Node.js 和 TypeScript 依赖，整个审计离线运行，无需启动 Studio。

```sh
npm run check:pet
node tools/asset-pipeline/cli/pet-db-audit.mjs --snapshot "$SNAPSHOT" --require-complete
node tools/asset-pipeline/cli/pet-db-audit.mjs --snapshot "$SNAPSHOT" --require-complete --json
```

`--tracked` 校验养宠库、Studio 词表、静态解析的 Mock 和去标识配方样本。样本只保留历史物种 ID 序列，包含天然白雪山 123 束、同学名喷色变体 2 束。该模式不读取运行数据。

## 快照范围

- 快照根必须包含 `jobs.json`（v2，`jobs` 数组）与 `species/species.json`（v1，`species` 数组）。`--require-complete` 拒绝空库。
- 待入库数据可放在 `batches/`、`pending/` 或 `species/batches/` 下。每份 JSON 为单花数组或含 `species` 数组的 v1 文件。根目录和 `species/` 下的 `species-*.json`、`batch-*.json`、`pending-species.json` 与 `new-species.json` 也纳入检查。
- 可选的 `dist-packages/` 与 `exports/` 检查花束、单花、新单花及 QA 报告的养宠字段。这里只检查快照内的文件，不会检索外部目录或修改历史包。批次和导出覆盖数分别见 `batches` 与 `exportFiles`。
- 退出码 0 表示所提供的范围通过，1 表示存在违例，2 表示输入或执行错误。使用 `--json` 读取完整字段差异。标准输出可保存到快照以外的审计目录。

## 修补清单

`repairs` 专列分卡布尔判定或友好状态错误的花束，含草稿标识、任务 ID、发布状态、分卡的零基下标、物种 ID、旧值与目标值。迁移前应核对同一快照、数据库摘要和全部旧值。其他标签、风险说明和 QA 差异在 `findings` 中独立列出，同样影响门禁。旧版 QA 缺少输入摘要时计入 `legacyQa`，导出必须重新预审。此命令没有写入模式。

`plantEvidence` 描述植物和证据范围，`processing` 描述商品处理方式。成品的猫、犬布尔值取决于各自动物证据和加工、机械风险。友好记录的 `reasonCode` 为 null。其余为 toxic、processing、mechanical、unknown，身份冲突在核对时返回 conflict。`legacy` 只追溯既有档案，未逐条复核原始文献，新增友好结论须补充可核对的依据。
