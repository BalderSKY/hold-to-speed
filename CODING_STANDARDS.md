---
level: L1
budget: 80
status: active
---

# CODING_STANDARDS.md

本文件供 **Reviewer Agent** 在审查任务产物时执行。Implementation agent 保持最小上下文，不常驻此文件。

## 机械规则（优先由测试与守门脚本拦截）

1. **端口纯洁度**：纯类型端口文件（如 `org/ports/*.port.ts`）严禁值依赖与运行时副作用 import；审查时按此语义人工判定，或用项目自带的 checker（若该项目提供了 `verify-ports-pure` 类脚本，以该脚本所在仓库为准——母港未内置此脚本，2026-10-01 的引用仅指历史项目 `ai-org-mvp`）。
2. **单一实现禁令**：在第二个实现出现前，禁止添加端口开关与多余配置项。
3. **敏感信息拦截**：禁止将任何 API 密钥（如 `sk-...`）提交或写入代码（母港 `check.sh` [4/6] 已机械拦截暂存区，其他仓库按各自守门为准）。

## Reviewer 专属裁决面（Judgement Calls）

Reviewer 进行代码审查时，必须针对 `TaskEnvelope` 的 `expectedArtifact.acceptance` 逐条判定，输出结构符合：

1. **逐字同序对应**：每个判定项的标题与验收条目 1:1 逐字同序对应，禁止合并、调序或省略。
2. **行号证据（Line-level Evidence）**：
   - 判定为 `Passed` 时，必须给出具体产物路径与行号区间作为证据（如 `src/auth/login.ts:15-32`）。
   - 拒绝猜测或“大概已实现”的抽象判断。
3. **真实产物存在性**：
   - 检查提交的 `ArtifactRef` 对应的物理文件是否真实落盘。
   - 杜绝假写入（仅在对话/注释中宣称完成，磁盘为空或不存在）。
4. **越权通道自守**：
   - 凡涉及未经授权的工具调用或外部出站，必须如实记录并在判定中指明，不得静默跳过。
