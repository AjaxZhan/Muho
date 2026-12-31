---
version: v1.0
status: draft
implements: [FR-01, FR-04]
related_adrs: [0002, 0003, 0009, 0010, 0011, 0015]
diagram: ../diagrams/02-domain-class-er.html
---

# 01 · 领域模型、数据 Schema 与 `.muho/` 规范（v1.0）

## 1. 核心领域对象关系
规范定义见 [GLOSSARY.md](../GLOSSARY.md)：
- **`Mission` (1) → `Node` (0..N)**：扁平化节点集合，节点间通过 `parent_id` 构成跨机 **Node Tree（支持多根节点森林）**。
- **`Node` (1) → `HcCoordinate` (1)**：每个节点唯一对应一个 `hc` 坐标 `(machine, space, tag, address)`，不同机器各自拥有独立的 `space`。
- **`Node` (1) → `AgentBinding` (0..1)**：`agent !== null` 为智能体节点（与原生 `session_id` 严格 1:1 绑定）；`agent === null` 为纯 Terminal 节点（可选持久化 `cmd` 启动命令，重启/恢复时自动重跑）。
- **`Mission` (1) → `SharedSpace` (1)**：包含内置可定制 `shared/kanban/` 及用户自由组织的资料文件。
- **`Mission` (1) → `EventLedger` (1)**：只追加的事件审计流，覆盖全部通信、委托、看板、Reconcile 与批注记录。

## 2. `.muho/` 本地控制树与 `mission.yaml` 规范
```text
$MUHO_HOME/
├── muho.db                         # SQLite WAL 索引与账本主存
├── daemon.json                     # 运行期 PID / Port / Local Token (0600)
├── auth.json                       # Web UI 高熵 Session 密钥 (0600)
├── feishu.json                     # 可选的 Server 私有飞书绑定与应用密钥 (0600，ADR-0015)
├── openviking.json                 # 可选的个人记忆连接、密钥、采集与召回设置（0600）
├── overleaf/                       # 执行机本地私有目录（0700）
│   ├── credentials.json            # 按执行机、实例和账号隔离的凭据（0600）
│   └── projects/<mission-id>/<generation>/
│       ├── account                 # 校验过的账号指纹
│       ├── base.sha256             # 首次下载的文件路径与内容摘要，激活和重试时校验
│       ├── base/                   # 首次拉取、核验后原子发布的逐文件基线
│       └── installed               # 初次落盘完成标记，节点启动重试保留本地删除
├── identity.json                   # 本机/Server 规范身份 (server_id / machine_id / display_name, ADR-0010)
├── servers.yaml                    # 客户端 Server Profile 登记表（Desktop 与 CLI 共享, ADR-0010）
├── server-credentials.json         # 各远端 Server 可吊销 client_token 凭据库 (0600, ADR-0010)
├── tunnels.json                    # Desktop 活跃 SSH 隧道运行态（供 CLI 校验 PID 后复用, ADR-0010）
├── models.yaml                     # 全局模型能力目录（继承原生 Provider，标注 model_name + effort + 自然语言描述）
├── archives/                       # 跨 Mission 持久化会话归档镜像（删除 Mission 时转存）
├── .trash/                         # Mission 安全软删暂存区
├── bin/muho                        # 自动下发至远端节点的单文件薄客户端
├── AGENTS.md                       # 全局受管 Worker 静默协作准则（< 18 行，ADR-0011）
├── superagent/                     # 全局常驻 SuperAgent Router 专属控制空间（ADR-0011）
│   ├── AGENTS.md                   # Router 机动性边界与统筹规则（轻量只读秒回，重活异步派 Worker）
│   └── MEMORY.md                   # 跨 Mission 轻量长期记忆（配合 superagent_entries 按 ID 链式召回）
├── skills/                         # 全局精选 Skill 权威库（ADR-0009，单向同步至各设备与 Harness）
│   ├── registry.yaml               # 托管清单与元数据（source / enabled / tree_hash / target_machines）
│   ├── muho/SKILL.md               # 内置全局 Muho Skill（不可删除，可编辑）
│   └── <skill-id>/                 # 用户从 Git / 本机纯复制 / 手工新建导入的 Skill 完整目录包
└── missions/<mission-id>/
    ├── mission.yaml                # 期望拓扑声明（AST 保留注释写回）
    ├── AGENTS.md                   # 本 Mission 业务规则与沉淀经验
    ├── skills/                     # 本 Mission 专属 Skill
    ├── events.jsonl                # 脱敏后的不可变审计镜像
    ├── sessions/<session_id>.jsonl # 各节点原生会话按 line_offset 增量镜像
    ├── sessions/archives/*.yaml    # 会话级归档可读元数据镜像（ADR-0008）
    └── shared/
        ├── MEMORY.md               # 可选的 Mission 笔记（首次保存时创建）
        ├── kanban/                 # 内置 1-Card-1-File 看板（_schema.yaml + cards/*.yaml）
        └── ...                     # 其余资料由用户按项目自由组织
```

### 坐标与写回约束
- ADR-0015 的显式接管保存在 SQLite `nodes.delivery_hold`。旧记录默认为空。接管标识绑定当前终端、会话和工作区，跨 Server 重启生效，节点移除时随行清理。
- `hc.address` 为规范字段名（对应 `hc-core` 的 `t58` / `gpu-box/t1r`），YAML 解析器同时向后兼容 `hc.pane_id` 别名。
- `mission.yaml` 写回（如回填 `address`、`session_id` 或新增委托子节点）必须采用 **`eemeli/yaml` `parseDocument`（保留用户注释与排版）+ 原子 `rename` + 内存 `lastWrittenHash` 防 `fs.watch` 自触发回环**。

### 科研 Mission 的本机 Overleaf 绑定（KB-120）

`mission.yaml` 的 `mission.overleaf` 可缺省或为空。科研模板的创建和编辑请求在顶层传配置，省略保留当前绑定，传 `null` 解绑。Server 校验标准项目链接、执行机、独立授权、编辑权限、目录和节点归属，分配代次，并将下列字段随 Mission 快照返回。

| 字段 | 含义 |
| --- | --- |
| `projectUrl`、`machine`、`directory` | 标准化项目链接、执行机和独立论文目录的绝对路径。本机流程使用 `local` 和该实例的 `default` 账号。 |
| `nodeId`、`generation` | 引用普通 Agent Node 的稳定 ID（默认 `ol-maintainer`）与 Server 生成的代次。显式指定 ID 可复用相同目录内的普通受管 Agent。 |
| `intervalMinutes`、`autoSync` | 默认每 15 分钟检查，可选 5、30、60 或 0（手动）。定时发布默认关闭，打开后也需逐版批准。 |
| `state`、`error?` | `pending` 准备中、`ready` 可用、`error` 可重试或 `paused` 等待重新验证。错误仅记录失败步骤。 |
| `projectName?`、`rootDoc?` | 经核验的项目名和主文档相对路径。 |

同一项目串行处理。拉取阶段和维护节点启动阶段写入事件账本。仅接受项目清单匹配的 ZIP，限制为 5000 个条目和 128 MiB，拒绝软链、越界路径及重名文件。保留非空目录的已有稿件，以原子独占方式补齐缺失文件。基线核验、落盘和维护节点启动成功后才进入 `ready`。失败或中断后可提交相同配置继续，重用同代基线和节点。凭据隔离见 [08 · 运行时适配](08-overleaf-olcli-adapter.md)。

改绑生成新代次。维护节点更改工作区或被移除、Mission 暂停或归档时，绑定切换为 `paused` 并废止旧代次。恢复后须重新验证。切回通用模板或解绑时清除绑定，保留节点、稿件和各代基线。显示名、角色、模型和权限沿用节点编辑流程。

同一 Mission、项目、执行机、目录和账号重绑时，审批使用新代次，执行机上的 lineage 指针继续引用首次验证的内容目录。保留共同基线、待核对写入及历史，避免把归档期间的远端修改当作原稿。首次绑定已存在的不同内容标为无共同基线，须合并确认。Server 在 paper-schedules/ 按 Mission 与代次原子保存待办、版本、文件选择和下一次检查时间，执行机在内容目录的 sync/ 保存快照及日志。

## 3. SQLite 核心表结构（Drizzle Schema v1.0）
位于 `$MUHO_HOME/muho.db`（WAL 模式 + 外键开启）：

| 表名 | 核心字段 | 职责与索引 |
| :--- | :--- | :--- |
| **`disabled_machines`** | `name (PK)`, `target`, `session`, `temporary`, `confirmed` | Server 级 SSH 执行机关闭记录。保留重新登记所需参数，关闭确认位默认 0，独立于 Mission 和节点数量。 |
| **`missions`** | `id (PK)`, `name`, `template` (`general\|research`), `root_path`, `status`, `archived_at`, `created_at`, `updated_at` | Mission 顶层元数据。`template` 默认为 `general`（旧库与缺少 `mission.template` 的旧 `mission.yaml` 只读按 `general` 读取，不自动重写磁盘文件）。`archived_at` 为归档时间（毫秒），旧库迁移和未归档记录默认为 NULL。归档保留 ID、原有 active/paused 状态、所有关联行及控制目录。 |
| **`nodes`** | `id`, `mission_id`, `name`, `parent_id`, `description`, `hc_machine`, `hc_space`, `hc_tag`, `hc_address`, `workspace_path`, `effective_workspace_path`, `isolation`, `inherit_from`, `client`, `config_json`, `session_id`, `rollout_path`, `reconcile_state`, `hc_status` (`idle\|working\|done\|blocked\|error`), `last_turn`, `base_tree_ref`, `last_turn_tree_ref`, `node_role` (`normal\|dispatcher\|review`), `lifecycle` (`normal\|ephemeral`), `ownership` (`managed\|adopted`), `interrupt_reason`, `interrupted_at`, `auto_resume_attempts`, `completion_id`, `seen_completion_id` | 唯一约束 `(mission_id, id)`；可选可读显示名 `name`（Web 工作台优先展示，未设置时回退 `id`）；缓存拓扑、`hc-core` 原生状态、所有权（自建或无损接入已有终端）、Diff 快照 ref、断网/休眠中断观测字段；`completion_id` / `seen_completion_id` 持久化每轮真实 live `done` 完成身份与人工已读水位（真实 live `working` 或新进程重置清空，业务 `hc_status` 保持原值） |
| **`schema_meta`** | `key (PK)`, `value` | 幂等数据迁移标记（如历史 `done` 节点首次回填短随机 `completion_id` 的 `done_completion_migrated_v1`） |
| **`messages`** | `id (PK)`, `mission_id`, `from_node`, `to_node`, `content`, `delivery_mode` (`queued\|steer`), `expects_reply`, `status` (`pending\|queued\|delivering\|delivered\|cancelled\|unconfirmed\|failed`), `target_turn`, `created_at`, `delivered_at` | 索引 `(mission_id, to_node, status)` 支撑 FIFO 队列投递、预投递守卫及未送达前一键撤回（`cancelled`，ADR-0011） |
| **`subscriptions`** | `id (PK)`, `mission_id`, `parent_node`, `child_node`, `events_json`, `active`, `created_at` | 支撑 `muho delegate` 父节点自动订阅 `finished\|blocked\|error` 事件（ADR-0011 已废除 `idle_unreported` 双向催报） |
| **`events`** | `id (PK)`, `mission_id`, `ts`, `actor_node`, `target_node`, `kind`, `payload_json` | Append-Only 全局审计账本（脱敏后双写 `events.jsonl`） |
| **`activity_hourly`** | `bucket_ts`, `mission_id`, `busy_ms`, `runs`, `retries`, `errors`, `events` | 复合主键 `(bucket_ts, mission_id)`；按 UTC 小时累加节点真实活跃时长（`hcStatus = 'working'` 跨整点切片）、执行/消息轮次与重试/错误计数，驱动 LeftRail 底部「LAST 24 HOURS」活跃度面板（`_global` 记录 SuperAgent / Operator） |
| **`inbox_items`** | `id (PK)`, `mission_id`, `node_id`, `kind` (`need_human\|blocked_dialog\|error\|machine_offline\|drift`), `title`, `summary`, `question`, `options_json`, `status` (`open\|resolved`), `auto_resolved`, `resolution_text`, `created_at`, `resolved_at` | **Live Attention（活体待办，ADR-0011）** 驱动源：`need_human` 为显式决策请示；其余状态型条目经 `2500ms` 入站防抖创建，并在目标节点恢复 `working\|idle\|done` 或重连后自动置为 `resolved`（`auto_resolved = 1`） |
| **`kanban_cards`** | `id`, `mission_id`, `title`, `status`, `priority`, `assignee_node`, `complexity`, `t_machine`, `t_workspace`, `depends_on_json`, `acceptance_type`, `acceptance_criteria`, `lifecycle`, `rework_count`, `requirement_json`, `fields_json`, `artifacts_json`, `version`, `updated_at` | 乐观锁 `version` 索引 `shared/kanban/cards/*.yaml`，内置 ADR-0007 调度字段。ADR-0015 的可空 `requirement_json` 仅由 Server 写入 SQLite，保存独立修订号、来源、审核与授权历史、当前认领、答复和暂停原因。升级时旧卡按待审核加载，调度关联保存在 `messages.content.check` |
| **`session_mirrors`** | `mission_id`, `node_id`, `machine`, `remote_path`, `session_id`, `line_offset`, `last_synced_at` | 追踪 1-based `line_offset` 断点续传镜像 |
| **`archived_sessions`** | `archive_id (PK)`, `mission_id`, `origin_mission_deleted`, `title`, `summary`, `tags_json`, `origin_node_id`, `kanban_card_id`, `client`, `session_id`, `rollout_path`, `mirror_path`, `machine`, `workspace_path`, `effective_workspace_path`, `isolation`, `worktree_preserved`, `model`, `effort`, `resume_mode`, `archived_at` | ADR-0008 会话级归档中心索引（支持跨 Mission 全局搜索与多 Harness 原生 Resume / 降级恢复） |
| **`superagent_entries`** | `id (PK)`, `reply_to_id`, `epoch_session_id`, `role` (`user\|assistant\|action\|event`), `kind`, `visibility` (`visible\|folded`), `content`, `focus_mission_id`, `focus_node_id`, `linked_message_id`, `meta_json`, `created_at` | ADR-0011 全局常驻 SuperAgent 类 IM 消息与动作时间线：支持引用链 `reply_to_id`、中间工具循环/静默回调 `[SILENT_ACK]` 折叠（`visibility='folded'`）以及跨 Epoch 按 ID 检索召回（`muho superagent history`） |
| **`superagent_prompts`** | `entry_id (PK → superagent_entries.id)`, `source`, `dedupe_key`, `request_hash`, `origin_entry_ids`, `prompt`, `status`, `attempts`, `batch_id`, `session_id`, `target_turn`, `covered`, `error`, `created_at` | ADR-0015 逐条保存脱敏提示与来源。唯一键 `(source, dedupe_key)`。按状态和时间取队列，按批次恢复 Router 回执。每个回调对应独立事件条目 |
| **`superagent_tracks`** | `id (PK)`, `mission_id`, `node_id`, `origin_entry_id`, `origin_entry_ids`, `session_id`, `action_key (UNIQUE)`, `request_hash`, `linked_message_id`, `baseline_turn`, `status` (`watching\|settled\|cancelled`), `created_at`, `settled_at` | ADR-0015 兼容单来源字段，旧行按 `origin_entry_id` 还原。记录由 SuperAgent 派发或显式盯防的后台节点任务，驱动两档事件门禁在目标节点回合完成/持续异常时编排 `<muho_event>` 回调 Router 验收汇总 |
| **`feishu_inbound`** | `scope`, `message_id`, `source`, `chat_id`, `entry_id`, `inbox_id` | 租户与应用的摘要和平台消息 ID 组成主键。来源摘要另含操作者 Open ID。首条有效输入固定私聊。普通消息关联唯一输入，引用请示关联对应 Inbox 条目 |
| **`feishu_outbox`** | `uuid (PK)`, `source`, `dedupe_key`, `parent_id`, `entry_id`, `inbox_id`, `version`, `kind`, `body`, `status`, `attempts`, `first_attempt`, `retry_at`, `message_id` | 同事务保存脱敏回报和原消息引用。来源内分别按事件键、已确认的平台消息 ID 唯一。请示版本摘要覆盖条目 ID、创建时间、Mission、Node、Session、类型、标题、摘要、问题和选项 |
| **`operator_sessions`** | `id (PK)`, `title`, `client`, `model`, `effort`, `cwd`, `hc_space`, `hc_tag`, `hc_address`, `hc_status`, `session_id`, `pause_id`, `epoch_turns`, `created_at`, `updated_at` | 全局总控进程运行态（ADR-0011）。SuperAgent 显式停止后持久化本次 `pause_id`，恢复时校验并清空。旧库迁移的暂停标识默认为 NULL。前台会话计数 `epoch_turns` 随批次处理结果持久化，旧库从 0 起计。 |
| **`glossary_items`** | `id (PK)`, `mission_id`, `term`, `normalized_term`, `status` (`queued\|explaining\|done\|error`), `context_snippet`, `source_node_id`, `source_client`, `source_workspace`, `user_note`, `summary`, `context_meaning`, `example`, `tags_json`, `aliases_json`, `explained_by_client`, `explained_by_model`, `error_message`, `user_edited`, `created_at`, `updated_at`, `explained_at` | 终端长按修饰键划词收集的待解释清单与用户可修订词库（`mission_id` 为 `null` 表示全局个人词库，非空表示项目词库并自动同步至 `shared/glossary.md` 供同 Mission Agent 检索）；默认解释模型/快捷键配置持久化于 `$MUHO_HOME/models.yaml` 的 `glossary_defaults` |
| **`client_tokens`** | `id (PK)`, `name`, `client_machine_id`, `token_hash (UNIQUE)`, `created_at`, `last_used_at`, `revoked_at` | ADR-0010 多客户端可吊销 Bearer 令牌索引（32 字节随机令牌仅存 SHA-256 哈希；吊销后立即以 `4001` 断开该令牌名下全部活跃 WS） |

### 主会话绑定与迁移

`nodes.idle_released_at` 是可空的毫秒时间戳。旧库迁移后为 NULL。回收时保留主会话、工作区和上次终端坐标，用于恢复时替换原 Herdr 标签页。重新绑定运行中的终端或更换会话配置时清空时间戳。

`nodes` 新增可空的 `session_launch_id` 和 `session_binding_state`，以及初值为 0 的 `binding_version`、`session_sequence`、`session_yaml_pending`。旧节点保留原 ID。一个节点在任意时刻至多有一个主会话，原生子代理由 Harness 持有。选择变化同步提交当前 ID、路径、镜像指针和 `session.binding` 审计事件，事件复用现有账本，记录前后 ID、原因、状态、启动标识与版本。SQLite 提交后按最新版本原子更新 YAML，失败时通过待写标记在后续刷新或启动时重试。新 ID 缺失路径时清理旧指针。镜像读取按代次、路径和游标核对，切换期间的旧结果作废。

### 个人记忆与项目笔记

`openviking.json` 使用 `mode: "personal"`，含 `enabled, capture, recall, filter, endpoint, apiKey, id, revision, since`。默认关闭。文件原子替换，权限 0600。旧版配置保留地址和密钥，等待用户明确开启后才开始个人同步。解析失败、并发修改或过期修订会阻止覆盖。旧 `openviking_queue` 保持休眠，其内容不导入个人空间。

`nodes.memory_launch_at` 为受管进程启动毫秒时间，旧进程及失效启动为 NULL。`personal_memory_queue` 存储去重 ID、连接、来源、内容指纹、脱敏候选、时间和重试回执（`session/task/due/attempts/completed`）。服务端按来源组批，完成后清除候选正文。暂停同步保留队列，切换地址或密钥分配新连接 ID，避免旧连接的记录跨账号重放。

### Bot 任务与轮次（ADR-0015）

`superagent_rounds` 用 `(mission_id, card_id)` 关联唯一看板任务。每轮保存需求修订号、原始输入集合、认领 ID、执行者与工作区快照、选择理由、消息、回执、M1 跟踪项和验收结果。执行回合由消息的 target_turn 和回执的 turn 对照。用户输入与分工键生成唯一 action_key，request_hash 识别同键异参。最近一轮派生任务视图，旧轮留存。Mission 删除时级联清理轮次。

`superagent_pending_refs` 随引用输入收件同事务写入。优先用被引用的 round_id 定位原卡，引用用户输入时按来源集合召回，也能识别委派之前已收到的补充。Router 确认上下文或完成新委派后清理对应待处理项。
