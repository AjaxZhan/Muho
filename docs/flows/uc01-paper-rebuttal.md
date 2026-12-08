---
id: uc01-paper-rebuttal
version: v1.0
status: approved
related_prd: [FR-01, FR-02, FR-03, FR-04, FR-05, FR-06]
diagram: ../diagrams/06-uc01-rebuttal-swimlane.html
---

# UC-01：ICSE 2027 论文 Rebuttal 端到端协作流

本文档将 [PRD v1.0](../prd/v1.0-mvp.md) 第 6 节基准验收场景细化为角色用例矩阵与 6 阶段可验证泳道步骤。

## 1. 参与角色与节点树

| 参与者 / 节点 | 所在机器 | 类型 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **User（用户）** | Web 工作台 / 外部 CLI | 外部操作者（`need_human` 响应方） | 初始化 Mission、下发实验目标、审阅 Diff、拍板实验口径、验收写作结果（**不抽象为拓扑节点**） |
| **`writer`** | `local` | Agent Node（根节点 1） | 专注论文修订（`\draft{}` → `\major{}`）与 `rebuttal.md` 撰写，上下文与实验隔离 |
| **`exp_manager`** | `local` | Agent Node（根节点 2） | 对接 `shared/kanban/` 实验卡、派发并行执行器与验证者、制定迭代策略、完成后通知 `writer` |
| **`exp_executor_r2`** | `gpu1.tailnet` | Agent Node（`parent: exp_manager`） | 负责 R2 核心消融实验代码修改与运行（按需 `git-worktree`） |
| **`exp_runner_r2`** | `gpu1.tailnet` | Pure Terminal（`parent: exp_executor_r2`） | 继承 `exp_executor_r2` 的 `effective_workspace_path`，挂起训练与实时看 GPU 日志 |
| **`exp_executor_r3`** | `gpu1.tailnet` | Agent Node（`parent: exp_manager`） | 负责 R3 长序列推理延迟与显存评测（按需 `git-worktree`） |
| **`exp_verifier`** | `gpu1.tailnet` | Agent Node（`parent: exp_manager`） | 独立核验执行器改动、运行日志与 `sessions/` 镜像，输出可信结论或指导 |

## 2. 六阶段 E2E 泳道验证步骤

1. **阶段 1 — 初始化与看板就绪**：用户经外部 Agent 调 `muho` CLI（或 Web 向导）生成 `.muho/missions/icse27-rebuttal/mission.yaml`，放入审稿意见至 `shared/`，`hc-core` 对齐创建 `writer` 与 `exp_manager` 并捕获 `session_id`；看板建卡完成，此时实验未启动。
2. **阶段 2 — 并行派发与纯终端挂载**：用户向 `exp_manager` 下发实验 → `exp_manager` 调 `muho delegate` 并发拉起 `exp_executor_r2` 与 `exp_executor_r3`（Daemon 自动向 `gpu1.tailnet` 下发 `muho` 薄客户端与反向隧道）→ `exp_executor_r2` 调 `muho spawn-terminal` 挂载 `exp_runner_r2`（自动继承 worktree 路径）→ Web 拓扑树实时呈现双树结构。
3. **阶段 3 — 进度回传与 Verifier 独立验证**：执行节点在里程碑调 `muho send exp_manager ...`（默认 `reply="none"`）回传进度；`exp_manager` 派发 `exp_verifier` 核查改动与 `muho session read` 轨迹，确认数据无误。
4. **阶段 4 — 异常迭代与 `need_human` 拍板**：`exp_executor_r3` 在 `batch=64` 触发 CUDA OOM 并向 `exp_manager` 上报 → `exp_manager` 评估需变更实验口径，调用 `muho ask-human` 冒泡至用户 Priority Inbox → 用户在 Web 审阅 `exp_executor_r3` 单窗口 Diff 并批注同意改 `batch=32` 且写入项目 `AGENTS.md` → 规则推送并继续迭代。
5. **阶段 5 — 实验收口、横向通知写作与用户验收**：实验满意后 `exp_manager` 调 `muho kanban upsert` 与 `muho shared write` 落盘结论，并调 `muho send writer ...` 横向通知（若 `writer` 正在 `working` 则安全排队，待 `idle/done` 合并 `<muho_inbox>` 自动投递）→ `writer` 调 `muho ask-human` 确认编写方案 → 用户同意后 `writer` 编写并待用户验收后更新看板。
6. **阶段 6 — 断线复活与全链路审计**：模拟关闭 `exp_executor_r2` 窗口 → Web 一键 Reconcile 按原 `(machine, space, tag)` 坐标重建并 `codex --no-daemon resume <session_id>` 恢复对话；审计时间线完整回放全部纵向/横向通信与单窗口代码 Diff。
