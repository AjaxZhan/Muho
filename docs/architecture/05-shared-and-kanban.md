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

可选 `shared/MEMORY.md` 由「设置 → 记忆 → Mission 笔记」或已有共享文件命令维护。首次创建使用 create_only，修改携带读取时的 sha256，冲突时保留草稿。普通 `muho context` 返回当前 Mission 笔记的脱敏摘录，完整笔记用 `muho shared read MEMORY.md` 查看。笔记文件不参与 OpenViking 自动上传。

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
- Mission 归档时沿用调度暂停流程，撤销未执行的自动派单、唤醒和自动续跑消息。归档期间暂停 Dispatcher 唤醒、新派单、临时节点自动归档及自动续跑。恢复后按原状态和配置参加后续调度，已撤销的自动派单按原流程重新送审。
- **默认列扩展**：默认列为 `backlog | todo | running | review | done`（草稿停留在 `backlog` 不触发自动调度，移入 `todo` 表达计划，自动开工条件见下节）。
- **一等调度字段**：卡片内置 `complexity`（`low | medium | high`，按改动规模与是否新增大型功能评估）、`t_machine`、`t_workspace`、`depends_on`（写入强制 DAG 环检测）、`acceptance_type`（`review_agent | ask_human | dispatcher_quick`）、`acceptance_criteria` 与 `lifecycle`（`ephemeral | normal`）。
- **0 Token 守门与常驻 `dispatcher_node`**：Daemon 根据 `mission.yaml` 中的 `scheduler` 段实时统计本 Mission 活跃并发（**排除 `dispatcher_node`、纯终端节点及独立 Review Agent**），本版经独立审核和授权且满足并发与依赖条件时唤醒常驻 `dispatcher_node` 结合全局 `$MUHO_HOME/models.yaml` 选型并派发或复用节点。
- **依赖链移交与 `ephemeral` 自动归档**：`ephemeral` 卡片验收通过后先检查是否存在可复用上游工作区且已核准、依赖就绪的 `depends_on` 下游卡片；有则移交节点继续复用，无则联动 [ADR-0008](../adr/0008-session-centric-archiving-and-harness-resume.md) 自动归档会话并移除活跃节点。
  - 自动归档严格受安全护栏约束：仅当 Mission `scheduler.enabled === true`、节点自身 `lifecycle === 'ephemeral'`、`ownership !== 'adopted'`、非节点自身调用 `upsert --status done` 且该节点名下无其他未完成卡片时才触发，绝不误伤常驻 `normal` 节点或打断正在执行的命令链。
- **独立 `recovery` 自愈段**：`mission.yaml` 中的 `recovery.{auto_resume, max_attempts}` 独立于 `scheduler` 生效，网络/休眠恢复后自动续跑带 `interrupt_reason = 'network_or_sleep'` 的停滞节点。

## 4. 需求审核、授权与派发（ADR-0015 §3）

1. 自动调度默认关闭。Agent 建议默认进入 backlog。普通 upsert、拖列、手改 YAML 和升级旧卡都不能签发资格。卡片详情显示待审核原因、独立审核节点、问题及结论。Operator 发起送审，在线受管审核节点须独立于提案者、Dispatcher、指定执行者。审核节点只读核实依据、范围、依赖、工作区和验收，提交通过、待补充、待用户决定或驳回。请示答复回到原版，Operator 对通过的具体审核请求确认授权。执行后的 review 列和 acceptance_type 单独生效。
2. 卡片 `version` 用于乐观锁。Server 另发不可复用的 `revision`，按标题、执行坐标、依赖、验收、生命周期和自定义约束核对。进度 `progress`、显示名 `display_name`、验证记录 `validation`、优先级、复杂度、附件及已登记执行者回填进展可保留资格。重新分配、退回草稿、重新开工和外部 YAML 导入触发复核。投递前还比对磁盘摘要，覆盖文件监听防抖窗口。
3. Server 仅向有效 Dispatcher 展示调度已开启、依赖满足、配额可用且本版已审核授权、无未决问题及既有认领的 Todo。启动新节点前与复用已有节点时在 SQLite IMMEDIATE 事务认领，排队中的认领占用配额。每轮一个派发者和一个目标。委派按认领 ID 复用消息 ID，过期项退出队列。未投递可撤回，已经执行时先核实结果再由 Operator 结束旧委派并重新送审。暂停撤销未执行的自动派单。
4. 依赖移交仅提示已就绪的下游，实际复用仍走认领。返工核实上一轮已送达、执行者和版本有效，按原配额和依赖重新认领，超过上限交给用户决定。网络恢复由 Server 对仍在运行且已送达的唯一委派复核后定向续跑。调度关闭且无卡片关联的手动工作沿用独立的 recovery 开关。
5. Router 使用 `scheduler.claimDirect({missionId,cardId,revision,entryId,targetNode})` 认领明确的用户委托，须先核实输入覆盖范围。新节点在派生前另传 `spawn: {machine,workspace}` 绑定执行坐标。Server 复核 user 来源并与自动派发共用当前认领。通过 `deliverClaim(missionId,cardId,claimId,content)` 发送，`cancelClaim(missionId,cardId,claimId,reason)` 处理改向或撤回。三者都是内部方法。

## 5. 用户直接委托（ADR-0015）

Router 传入当前批次的用户 entryId，并提供目标、验收条件和项目。Server 校验结构化提及与任务归属，页面焦点只供参考。独立项目可按动作键新建。新卡与直接认领同事务登记。若当前版本已由 Dispatcher 派发且范围相同，关联已有消息。直接路径同样检查前置依赖、待决问题、撤回、会话和工作区。每张子卡有独立的认领。

选人先检查原任务上下文，随后考虑 Router 推荐、角色和工作区。自动复用须满足在线、空闲、无接管、无其他认领或排队和未决事项。写入冲突时，新节点使用独立 Git worktree，无法隔离则停止并提示串行。误派可由当前执行者退回，重新指派沿用来源。卡片 artifacts 继续可空。明确约定的文件须位于本 Mission 的 shared 目录，验收时检查真实路径及文件类型。
