---
level: L1
budget: 80
status: active
---
# AGENTS.md

本文件是 agents 在此工程工作时的行为约定入口。

## 目录索引（先查这里，别全仓翻）

| 路径 | 放什么 |
|---|---|
| `src/` | 业务源码 |
| `extension/` | 浏览器扩展源码：`manifest.json` + `src/`（状态机、适配层、popup） |
| `docs/superpowers/specs/` | **设计规格**：功能设计、接口契约（批准后才写实现） |
| `docs/superpowers/plans/` | **实施计划**：分步执行方案 |
| `docs/adr/` | **架构决策记录**：为什么这样选，一条决策一个文件 |
| `scripts/` | 本工程的执行脚本（`check.sh` 门禁在此） |
| `scripts/guards/` | 防偷懒守门器（从母港注入，勿手改） |
| `tests/` | 测试 |
| `3_standards/workflows/` | 从母港同步的工作流契约 |

> 结构索引：本工程尚未建 `normify-<slug>/`。文件多起来后按
> `~/code/base/3_standards/workflows/12-上下文分层与索引策略.md` 的 L2 建议生成，
> 不要手写"哪个文件做什么"的清单（会腐坏）。

## 工具选择

| 场景 | 用什么 | 不要用 |
|---|---|---|
| 读文件某段 | `read`（带行号范围） | `cat` / `head` / `tail` |
| 按内容找 | `grep` | 管道 `\| grep` |
| 按文件名找 | `glob` | `find -name` / `ls **/*` |
| 不知道在哪 | `find`（描述行为） | 猜路径 |
| 改一处 | `edit` | `sed -i` |
| 新建/整覆盖 | `write` | `echo >` / heredoc |
| 概念搜索（词不达意） | `node ~/code/base/2_harness/scripts/semantic-search.mjs "…"` | 反复换关键词 grep |
| 跑测试/构建/校验和 | `bash` | 上述专用工具 |

## 编排（可用专科 agent）

本机全局已部署以下 task agent，`task` 工具可直接按名派发，**无需在本仓复制定义**：

| agent | 用途 | 约束 |
|---|---|---|
| `scout` | 只读探查、大范围检索 | 不改文件 |
| `worker` | 原子施工（有明确验收标准的单点改动） | 不分解任务、不派子 agent |
| `reviewer` | 代码质量与安全评审 | 只读 |
| `researcher` | 联网外部取证与方案比对 | 不改文件，产物由派发方落盘 |
| `metrics` | 度量历史账本（越权率/污染速率） | 只读，不写仓内文件 |

**不要在本仓建 `.omp/agents/`**：项目级定义会覆盖同名全局 agent，模板一过期就会
静默运行旧版本。要定制某个 agent，改全局真相源（`omp-forge` 仓）后重新部署。

派发纪律：主控只做拆解与验收，写码交给 `worker`，大范围探查交给 `scout`；
每个任务书必须自足（子 agent 看不到你的对话历史）。

## 架构原则与规范
- **运行环境**：Linux (WSL2 Ubuntu 原生 ext4 空间)
- **规约母港**：`~/code/base` (通用大项目母港)
- **工作流规约**：母港 AI-First 六阶段按特征触发，默认轻流程（minor-until-flagged）：日常改动直进实现，`bash scripts/check.sh` 把关；涉及契约/ports/公共 API 的新特性先读 `~/code/base/3_standards/workflows/09-AI-First大项目工作流改良推进方案.md` §3.2，`mb start --major` 阶段性启用 G1/G3 门
- **评审标准**：`CODING_STANDARDS.md`
- **端口规划**：BASE_PORT=4000 (服务: 4000, 数据库: 4032)

## 常用命令
- 统一自动化守门：`bash scripts/check.sh`
