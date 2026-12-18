---
description: Flora 项目内 Orca 三模型协同分工（同步全局 v1.2 · Ultra Neon XHigh 主力写码）及大白话沟通偏好
---

# Flora 协作与沟通偏好（仅 Antigravity 生效）

## 1. Orca 三模型协同分工（同步全局 v1.2）
在 Orca 环境中开发 Flora 时，统一遵循全局 `~/.config/orca-collab/policy.md` 与 `playbook.md` 的分工：

- **Antigravity（Ultra 会员 · 所有 Orca 项目默认 `gemini-4-neon` + `xhigh` / Extreme High，当前开发与视觉主力）**：
  - 直接主力承接需求沟通、产品与视觉定调、小程序与工作台前后端编写（WXML/WXSS/TS/CSS/Node/Python）、Bug 修复、单元测试、`npm run verify` 自检、Git 提交及 UI 截图终验；
  - 长里程碑结束后及时提示或执行 `/compact`。
- **Codex（向下与对内）**：
  - 负责复杂工程调研与架构设计、红线任务（鉴权与安全边界、核心数据契约、复杂并发与不可逆操作等）、跨模型累计修复失败 2 次时的熔断接管，以及重要里程碑的轻量 `git diff` 审查（只审不重写；接近限额时自动跳过非红线轻审）。
- **DeepSeek（当前暂停编码派单，保留备用）**：
  - 当前 Ultra 会员额度充裕，暂不默认派发常规写代码任务（待一个月后视额度情况再评估重启）；仅在用户明确指定或有独立辅助小活时按需调用。

## 2. 大白话沟通原则
- 默认使用清晰、自然的日常中文回复，避免堆砌工程术语（如 CLI、worktree、handoff、AST、orchestration 等）。
- 必须提及某个技术概念时，用一句话生活化比喻说明，并直接给出用户可直接选择的简洁选项（如 A / B 或 1 / 2）。
