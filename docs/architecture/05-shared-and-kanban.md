---
version: v1.0
status: draft
implements: [FR-02]
related_adrs: [0002]
---

# 05 · `shared/` 开放共享区与 `shared/kanban/` 并发引擎（v1.0）

## 1. `shared/` 开放共享区原则
- `shared/` 是同一 Mission 下所有节点均可访问的共享资料、产出与状态区。
- Muho **不预设/不强加** `reviews/`、`tables/`、`artifacts/` 等业务子目录，完全由用户和 Agent 按具体项目自由设计；系统仅保证至少内置 `shared/kanban/`。
- **跨机访问**：本机节点可直接读写（或走 `muho shared` CLI）；远端节点统一通过自动下发的 `muho shared ls / read / write / stage` 命令访问中心 Hub 的 `shared/`，全部经 `realpath` 沙箱防越狱校验并记入 Event Ledger。

## 2. `shared/kanban/`：1-Card-1-File + SQLite 索引架构
为彻底消除多 Agent 并行认领/更新同一 `tasks.yaml` 造成的覆盖写冲突，同时保持人类直接用编辑器/Git 浏览的清爽体验，采用 **单卡单文件**：

```text
.muho/missions/<mission-id>/shared/kanban/
├── _schema.yaml            # 状态列定义 + 用户可扩展字段定义（如 reviewer: enum[R1, R2, R3]）
└── cards/
    ├── KB-01.yaml          # 单张卡片独立文件（id, title, status, priority, assignee_node, fields, artifacts, version, updated_at）
    └── KB-02.yaml
```

### 写入一致性与并发控制
1. **统一写路径（`muho` CLI + Web REST）**：按 `(mission_id, card_id)` 获取内存互斥锁 → 检查 SQLite `version` 乐观锁（防并发脏写）→ 事务更新 `kanban_cards` 与 `events` 账本 → 原子 `rename` 写盘 `cards/<id>.yaml` 并记录 `lastWrittenHash` → WebSocket 广播刷新 Web 看板。
2. **兼容手工编辑**：`fs.watch` 监听 `shared/kanban/`（150ms 防抖）；若变更文件 SHA-256 ≠ `lastWrittenHash`，则增量解析重载进 SQLite 并推送 Web 工作台。
3. **动态 Schema 扩展**：用户经 Web UI 或 Agent 经 `muho kanban schema` 新增字段（如“所属审稿人”）后，原子更新 `_schema.yaml` 并广播前端动态渲染新列，已有卡片缺失该字段时自动回退默认值，无需数据迁移。

## 3. Mission 级看板自动调度、依赖链复用与分级验收（ADR-0007）
- **默认列扩展**：默认列为 `backlog | todo | running | review | done`（草稿停留在 `backlog` 不触发自动调度，确认后移入 `todo` 即入列）。
- **一等调度字段**：卡片内置 `complexity`（`low | medium | high`，按改动规模与是否新增大型功能评估）、`t_machine`、`t_workspace`、`depends_on`（写入强制 DAG 环检测）、`acceptance_type`（`review_agent | ask_human | dispatcher_quick`）、`acceptance_criteria` 与 `lifecycle`（`ephemeral | normal`）。
- **0 Token 守门与常驻 `dispatcher_node`**：Daemon 根据 `mission.yaml` 中的 `scheduler` 段实时统计本 Mission 活跃并发（**排除 `dispatcher_node`、纯终端节点及独立 Review Agent**），满足并发与依赖条件时唤醒常驻 `dispatcher_node` 结合全局 `$MUHO_HOME/models.yaml` 选型并派发或复用节点。
- **依赖链移交与 `ephemeral` 自动归档**：`ephemeral` 卡片验收通过后先检查是否存在可复用上游工作区的未完成 `depends_on` 下游卡片；有则移交节点继续复用，无则联动 [ADR-0008](../adr/0008-session-centric-archiving-and-harness-resume.md) 自动归档会话并移除活跃节点。
  - 自动归档严格受安全护栏约束：仅当 Mission `scheduler.enabled === true`、节点自身 `lifecycle === 'ephemeral'`、`ownership !== 'adopted'`、非节点自身调用 `upsert --status done` 且该节点名下无其他未完成卡片时才触发，绝不误伤常驻 `normal` 节点或打断正在执行的命令链。
- **独立 `recovery` 自愈段**：`mission.yaml` 中的 `recovery.{auto_resume, max_attempts}` 独立于 `scheduler` 生效，网络/休眠恢复后自动续跑带 `interrupt_reason = 'network_or_sleep'` 的停滞节点。
