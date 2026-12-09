---
status: accepted
date: 2026-12-09
version: v1.0+
diagram: ../diagrams/07-kanban-dispatcher-architecture.html
---

# ADR-0007: Mission 级看板自动调度、常驻 `dispatcher_node`、全局模型目录与断网恢复机制

## 1. 背景与目标

当前 Muho v1.0 的 `shared/kanban/` 是被动式共享任务板（1-Card-1-File + SQLite 乐观锁），仅支持人类与已有 Agent 主动认领和推进卡片，尚未支持“用户空闲时把任务放进 `todo` → 系统自动感知负载与任务复杂度 → 路由合适模型并自动创建/复用节点 → 分级验收并回收临时节点”的无人值守闭环。

同时，检查现有状态定义发现一处真实运行缺口：`hc-core` 原生 `hc_status`（`idle | working | done | blocked | error`）与六态 `ReconcileState`（含 `machine_offline`）在**用户本机断网或电脑休眠**导致 Agent API 流中断时，终端进程本身不会退出，往往停在笼统的 `error` 或未汇报的 `idle/done` 状态，无法在网络恢复后自动唤醒续跑，迫使用户逐个窗口手动发送“继续”。

本草案在**不破坏既有 ADR（ADR-0001 ~ ADR-0006）与 `GLOSSARY.md` 红线**（不修改原生 Harness、不引入 MCP、不自造平行 `hc_status` 状态机、所有写操作经 Daemon 鉴权审计）的前提下，确立 Mission 级看板自动调度与恢复体系。

---

## 2. 核心设计决策

### D1. Mission 级配置解耦：`scheduler`（看板调度）与 `recovery`（断网/休眠自愈）分离

- **作用域简化与职责解耦**：暂不引入 `global_max_nodes` 跨 Mission 全局并发门禁，由每个 Mission 在 `mission.yaml` 中独立配置，并将**看板自动调度（`scheduler`）**与**基础设施自愈（`recovery`）**拆分为两个平级配置段（这样即使未开启自动调度、纯手动运行节点，也依然能独立享受断网/休眠自动续跑）：
  ```yaml
  scheduler:
    enabled: false                    # 看板自动调度开关（默认关闭）
    dispatcher_node: dispatcher       # 常驻调度节点 ID（根节点，parent: null）
    max_concurrent_nodes: 3           # 本 Mission 并发执行上限（不含 dispatcher_node）
    max_rework_rounds: 2              # 自动验收打回最大返工轮次，超限升级 ask-human

  recovery:
    auto_resume: false                # 断网/休眠恢复后自动续跑开关（默认关闭；独立于 scheduler 生效）
    max_attempts: 3                   # 单节点单次中断自动续跑最大次数，超限升级 Priority Inbox
  ```
- **并发统计口径（防自锁与重复占位）**：
  - 仅统计本 Mission 下**正在执行看板任务**的 Agent Node（`hc_status ∈ {working, blocked}` 且绑定了 `running` 卡片）。
  - **明确排除三类节点**：
    1. `dispatcher_node` 自身（常驻管家不占执行名额）；
    2. `Pure Terminal Node`（`agent: null`，作为执行节点挂载的附属训练/日志终端，避免重复占双份名额）；
    3. 独立验收节点（`acceptance_type: review_agent` 派生的 Review Agent，防止并发满额时已完工任务无法派生 Review Agent 造成死锁）。

### D2. 全局模型能力目录（默认继承用户原生 Provider）

- **全局统一维护**：在 `$MUHO_HOME/models.yaml` 维护全局模型清单，并在 Web 工作台“设置”页面提供可视化增删改。
- **严禁接管 Provider（呼应 ADR-0004）**：默认继承用户各 CLI Harness（Codex / Claude / AGY / Pi）已配置的原生 Provider、认证与 Base URL，**仅记录 `client`、`model_name`、`effort` 与一句用户编写的自然语言描述**：
  ```yaml
  version: 1
  models:
    - id: codex-fast
      client: codex
      model_name: gpt-5-mini
      effort: low
      description: "适合文档小修、补单测、局部脚本修改等改动面小且明确的轻量任务"
    - id: codex-std
      client: codex
      model_name: gpt-5-codex
      effort: medium
      description: "适合常规功能实现、多文件重构与常规 Bug 修复"
    - id: codex-deep
      client: codex
      model_name: gpt-5-codex
      effort: high
      description: "适合大型新功能设计、跨模块架构改动、疑难排障与核心实验"
  ```
- `dispatcher_node` 通过 `muho models ls`（或在 `muho context` 中自动附带）读取该目录，结合自然语言描述与任务 `complexity` 选择最合适的 `(client, model_name, effort)`。

### D3. 双层架构：Daemon 确定性事件守门（0 Token）+ 常驻 `dispatcher_node`（按需唤醒）

- **确定性守门层（Muho Core Daemon）**：
  - 监听看板文件/API 变更、前置依赖 `done` 事件、`hc events.subscribe` 状态流与连通性恢复事件。
  - **绝不让常驻 Agent 轮询烧 Token**：仅当 `scheduler.enabled === true`、当前并发 `< max_concurrent_nodes` 且存在依赖已全部满足的 `todo` 卡片（或存在待验收 / 待恢复事件）时，通过既有 `State-Aware Delivery` 向 `dispatcher_node` 投递 `<muho_msg from="system:scheduler" kind="notice">`。
  - 在 `muho delegate` 写路径做**SQLite 事务级并发配额校验**，防止并发竞态超配。
- **语义大脑层（Mission 级常驻 `dispatcher_node`）**：
  - 形态为本 Mission Node Tree 中的一个标准根节点（`parent: null`），1:1 绑定可 `--resume` 的原生 Agent Session，闲时停在 `idle/done` 不耗资源。
  - 唤醒后按需完成：评估缺省 `complexity` → 查全局模型目录选 `(model_name, effort)` → 带 `--version` 乐观锁将卡片置为 `running` → 复用上游节点或调 `muho delegate` 建新节点 → 借由 `muho delegate` 自动注册的 `subscriptions` 接收子节点完工/阻塞/报错事件并驱动验收闭环。
- **防“写一半被抢跑”**：看板默认列扩展为 `backlog | todo | running | review | done`。草稿或待补充任务放在 `backlog`（不触发自动调度），确认可执行后移入 `todo` 即进入自动调度队列。

### D4. 任务卡片扩展 Schema、依赖链复用与 `ephemeral` 生命周期

在 `shared/kanban/cards/<id>.yaml`（及 `_schema.yaml` / `kanban_cards` 索引）内置以下一等调度字段：

| 字段 | 类型 / 枚举 | 必填 | 语义与约束 |
| :--- | :--- | :--- | :--- |
| **`complexity`** | `low \| medium \| high`（可空由 Agent 补填） | 否 | 任务强度评估。评估标准：**是否涉及较大改动、是否涉及非常大的新功能增加** |
| **`t_machine`** | `string`（`hc` 机器名，如 `local` / `gpu1.tailnet`） | 否 | 目标执行机器；缺省时由 `dispatcher` 按 Mission 默认配置或上下文推断 |
| **`t_workspace`** | `string`（路径） | 否 | 目标工作区路径；缺省时按 Mission 上下文/知识库推断 |
| **`depends_on`** | `string[]`（卡片 ID 列表） | 否 | 前置依赖卡片；**所有前置卡片均为 `done` 才解锁调度**。写入时 Daemon 强制执行 DAG 环检测 |
| **`acceptance_type`** | `review_agent \| ask_human \| dispatcher_quick` | 是（默认 `dispatcher_quick`） | 验收路由策略（详见下方三种模式） |
| **`acceptance_criteria`** | `string \| string[]` | 否 | 验收标准清单，直接作为 Review Agent / Dispatcher / 人类核对基准 |
| **`lifecycle`** | `ephemeral \| normal` | 是（默认 `ephemeral`） | `ephemeral` 临时任务节点验收后自动归档会话并移出活跃节点树（联动 ADR-0008）；`normal` 节点验收后保留在拓扑树中 |

#### 关键协同规则：依赖链节点复用 vs `ephemeral` 自动清理
1. **依赖链复用（节约节点与冷启动成本）**：
   - 当下游卡片 `B` 声明 `depends_on: [A]`，且 `A` 刚验收通过、两者 `t_machine` 与 `t_workspace` 兼容时，`dispatcher` 优先通过 `muho send` **复用承载 `A` 的节点及其 worktree/上下文继续完成 `B`**（仅当 `B.complexity` 明显高于当前节点模型档位时，才由 `dispatcher` 决策新开高档位节点并继承/切出分支）。
2. **`ephemeral` 延迟归档清理防误删**：
   - 当 `lifecycle: ephemeral` 的卡片验收通过进入 `done` 时，**先检查看板中是否存在未完成且 `depends_on` 指向本卡的可复用下游卡片**：
     - 若存在 → 暂不清理节点，将该节点**移交（Handover）**给下游卡片；
     - 若无下游复用 → 联动 [ADR-0008](./0008-session-centric-archiving-and-harness-resume.md) 自动执行**会话归档**：刷盘最新镜像写入 `archived_sessions`、终止对应 `hc` PTY、按策略清理临时 `git-worktree` 并从活跃 `mission.yaml` 节点树移除（保留完整会话轨迹与一键复活能力）。

#### 三种验收模式（`acceptance_type`）
1. **`review_agent`（独立 Review Agent 节点验收）**：
   - `dispatcher` 派生临时 Review Agent（`lifecycle: ephemeral`，不占执行并发位），读取执行节点的 Last Turn / Full Diff、`shared/` 产物、`acceptance_criteria` 与 `muho session read` 轨迹进行独立交叉审查，并将审查结论回报 `dispatcher`。
2. **`ask_human`（人类 Priority Inbox 验收）**：
   - `dispatcher` 汇总 Diff 概览、产物路径与 `acceptance_criteria` 自检结果，将卡片移至 `review` 并调用 `muho ask-human` 推入 Priority Inbox，等待用户一键通过或提出修改意见。
3. **`dispatcher_quick`（Dispatcher 快速判定）**：
   - `dispatcher` 直接抽查 Diff、产出文件或测试结果，对照 `acceptance_criteria` 快速判定通过或打回。
- **统一返工熔断**：任意模式验收不通过时，保留执行节点上下文并通过 `muho send` 精准指出缺陷要求返工；超过 `max_rework_rounds`（默认 2 轮）后停止自动打回，统一升级至 `muho ask-human`。

### D5. 网络中断 / 电脑休眠检测与可选自动 Resume

- **现状缺口复核**：
  - `hc_status` 仅有 5 态（`idle | working | done | blocked | error`），`ReconcileState` 仅有远端失联时的 `machine_offline`；
  - 当用户本机休眠或网络抖动导致 Codex / Claude / AGY 的模型 API 流断开时，终端进程未死，状态会落入笼统的 `error`（携带断流/超时文案）或未汇报的 `idle/done`，系统既未识别其为瞬态中断，也不会在恢复后自动触发续跑。
- **非侵入设计（不自造平行 `hc_status` 状态机）**：
  1. **Daemon 连通性与休眠监控（`Connectivity & Sleep Monitor`）**：
     - **休眠唤醒检测**：通过 5s 心跳的单调时钟跳变（实际间隔 > 30s）发出 `system.wake` 事件；
     - **网络/机器恢复检测**：监听 `hc machine.list()` 由 `unreachable → connected`，以及本机轻量网络连通性探活由离线 → 在线，发出 `network.restored` 事件。
  2. **节点中断标记（SQLite `nodes` 辅助元数据，不改 `hc_status`）**：
     - 新增轻量观测字段：`interrupt_reason`（`null | 'network_or_sleep'`）、`interrupted_at`、`auto_resume_attempts`。
     - 当某节点关联了 `running` 卡片（或处于活跃回合）并出现以下任一信号时，自动打标 `interrupt_reason = 'network_or_sleep'`：
       - `hc_status` 转入 `error` 且 `status.msg` 或终端末 20 行命中瞬态网络/断流/限流特征（如 `ECONNRESET`、`ETIMEDOUT`、`stream disconnected`、`network error`、`502/503/429`）；
       - 刚好落入 `system.wake` 唤醒窗口内中断停滞；
       - 远端节点经历 `machine_offline → synced` 恢复但当前卡片仍为 `running` 且节点处于停滞态。
  3. **可配置的自动续跑（`recovery.auto_resume`，独立于 `scheduler` 生效）**：
     - 开启 `recovery.auto_resume: true` 后，一旦触发 `network.restored` / `system.wake` 且连通性确认恢复，针对所有带 `interrupt_reason = 'network_or_sleep'` 且 `auto_resume_attempts < recovery.max_attempts` 的节点分两条路径恢复：
       - **若已启用 `scheduler` 且存在 `dispatcher_node`**：由 Daemon 通知 `dispatcher_node`，结合看板卡片状态核对未完工后通过 `muho send` 下发带上下文的续跑指令；
       - **若未启用 `scheduler`（纯手动节点模式）**：由 Daemon 直接通过既有 `State-Aware Delivery` 向停滞节点投递受审计的 `<muho_msg from="system:recovery" relation="system" kind="notice">` 续跑消息（提示检查当前进度并继续未完成工作），递增重试计数；
     - 若超过 `recovery.max_attempts` 仍失败，停止自动重试并升级 Priority Inbox。

### D6. 全局 Muho Skill 扩充《任务卡片编写规范》

在 `templates/muho-global/skills/muho/SKILL.md` 新增**任务卡片编写规范**，用户用自然语言向任意 Agent（如打开在 Mission `root_path` 的 Meta Agent 或本 Mission 节点）提出“帮我加任务到看板”时，Agent 必须遵循：
1. **字段完备性**：明确 `title`、任务描述/上下文路径、`t_machine`、`t_workspace`、`acceptance_type`、`lifecycle`；
2. **复杂度评估准则（`complexity`）**：显式依据**改动规模**与**是否引入大型新功能**划分 `low / medium / high`，不留模糊描述；
3. **依赖最小化拆分（`depends_on`）**：存在强上下文先后关系的子任务通过 `depends_on` 串联，提示调度器可复用同一节点；相互独立任务并行拆卡；
4. **可验证验收标准（`acceptance_criteria`）**：写明可检查的产出文件、命令验证或行为预期；
5. **安全入列**：默认先写入 `backlog` 或在向用户确认摘要后调用 `muho kanban upsert --status todo` 触发调度，避免草稿被抢跑。

### D7. Web 工作台全局设置界面（Orca 风格独立视图）

为承载全局模型目录（D2）、Harness 能力探测、调度默认策略及跨 Mission 会话归档检索（ADR-0008），在 `apps/web/` 新增独立全屏设置视图（参考 Orca Settings 布局）：

- **入口与切换**：
  - 在 `LeftRail` 左下角固定新增设置齿轮图标（展开与收起态均可见）；
  - 点击后将主视图 `activeView` 切换为 `'settings'`（顶栏提供 `← 返回应用` 与右上角 `×` 按钮 / `Esc` 返回先前页面）。
- **双栏信息架构**：
  - **左侧设置二级导航（含 `搜索设置 ⌘F` 实时过滤）**：
    - **AI 能力**：`模型目录`（维护 `$MUHO_HOME/models.yaml`，原生继承 Provider + `model_name` + `effort` + 一句话描述）、`代理与 Harness`（Codex / Claude / AGY / Pi 探活、Resume CLI 能力与 Hook 门控状态、一键重推 Thin CLI & Skill）、`调度与自愈`（Mission 默认并发模板、断网/休眠监测状态与默认续跑策略）；
    - **通用设置**：`外观与主题`（5 套主题切换）、`机器与跨机隧道`（`hc machine.list()` 与 `Direct / SSH -R / hc-relay` 状态及重连检查）、`工作区与清理`（`ephemeral` worktree 清理与归档保留策略）；
    - **工作流程**：`会话归档搜索`（跨 Mission 检索所有 `archived_sessions` 并一键恢复为节点，联动 ADR-0008）、`全局 Skill 与规则`（在线查看/编辑 `$MUHO_HOME/AGENTS.md` 与 `skills/muho/SKILL.md`）。
  - **右侧详情画布**：顶部面包屑 `设置 / <当前分类>`，正文采用分组圆角设置卡片 + 状态徽章（`就绪` / `原生继承` / `已安装`）+ 行内操作按钮。

### D8. Mission 编辑与安全删除（补齐 Mission 生命周期闭环）

检查现有实现（`packages/core/src/daemon/server.ts`）发现：`PATCH /api/ui/missions/:id` 仅更新 SQLite 的 `name/status`（未回写 `mission.yaml` 且不支持编辑 `background`/`knowledge`/`scheduler`），而 `DELETE /api/ui/missions/:id` 与 Web 端编辑/删除入口完全缺失。本次一并补齐：

1. **Mission 编辑（`PATCH /api/ui/missions/:id` & `muho mission edit` & Web 弹窗）**：
   - **可编辑范围**：
     - 基础信息：`name`、`background`、`knowledge[]`、`status`（`active | paused`）；
     - 调度配置（D1）：`scheduler.{enabled, dispatcher_node, max_concurrent_nodes, max_rework_rounds}`；
     - 断网/休眠自愈配置（D1/D5）：`recovery.{auto_resume, max_attempts}`。
   - **主键不可变**：`mission.id` 保持不可变（避免破坏 `hc` labels `muho.mission=<id>`、SQLite 外键与控制树路径；改显示名统一改 `name`）。
   - **原子落盘与通知**：通过 `eemeli/yaml` `parseDocument` 保留注释原子写回 `mission.yaml`（记录 `lastWrittenHash` 防回环），事务同步 SQLite 与 `events` 账本并广播 WS；修改 `background`/`knowledge` 时可选 `notify_nodes: true` 向活跃节点投递 `<muho_msg kind="notice">` 提示刷新 `muho context`。
   - **Web 入口**：`LeftRail` Mission 悬停操作、`MissionOverview` 卡片菜单与 `ConsoleHeader` 顶栏编辑按钮，统一打开 **Edit Mission Modal**（含“基础信息与知识库”与“自动调度与恢复”两个页签）。

2. **Mission 安全删除（`DELETE /api/ui/missions/:id` & `muho mission rm` & Web 二次确认）**：
   - **不可妥协红线**：**绝不删除用户的业务源码目录或工作区文件**，仅处置 Muho 托管的控制面资源。
   - **删除选项（默认安全优先）**：
     - `kill_terminals`（默认 `true`）：终止属于本 Mission 的全部 `hc` 活终端；若设为 `false` 则仅解除 Muho 纳管标签。
     - `archive_sessions`（默认 `true`，联动 [ADR-0008](./0008-session-centric-archiving-and-harness-resume.md)）：删除前先把本 Mission 下带 `session_id` 的活跃 Agent Node 刷盘镜像转存至全局 `$MUHO_HOME/archives/` 并记入 `archived_sessions`（标记原 Mission 已删），确保重要会话仍可跨 Mission 找回复活。
     - `purge_files`（默认 `false`）：默认将 `.muho/missions/<id>/` 移入 `$MUHO_HOME/.trash/<id>-<ts>/` 并级联清理 SQLite 记录；仅在用户显式勾选彻底清除时物理删除 `.muho/missions/<id>/` 及 Muho 创建的受管 `.muho-worktrees/<id>/`。
   - **防误删护栏**：Web 删除弹窗列出当前活终端数量（若有 `working` 节点高亮警示并要求输入 `mission.id` 二次确认）；删除当前正在浏览的 Mission 后自动切回 `overview` 视图。

---

## 3. Considered Options（备选方案对比）

- **方案 A：全硬编码 Daemon 调度器（无 `dispatcher_node`）**
  - 无法阅读自然语言卡片与 `shared/` 背景，难以判断任务是否涉及大型改动、难以决定节点复用或执行 `dispatcher_quick` 语义验收。
- **方案 B：全局唯一跨 Mission Meta-Dispatcher + 全局并发配额**
  - 配置复杂，且跨项目上下文混杂在同一 Session 容易污染压缩后的记忆；v1.0+ 优先保持单 Mission 边界清晰。
- **方案 C：Daemon 确定性门禁 + Mission 级常驻 `dispatcher_node` + 全局只读模型目录（采纳）**
  - 零轮询 Token 消耗、天然复用 `Agent Node` / `subscriptions` / `State-Aware Delivery`、配置极简且严格遵守所有既有 ADR。

---

## 4. Consequences & 后续落盘清单（草案确认后同步）

本草案评审通过后，需按 `AGENTS.md` 同步更新以下活文档与模块：
1. `docs/architecture/01-domain-and-data.md`：补充 `$MUHO_HOME/models.yaml`、`mission.yaml` 的 `scheduler` / `recovery` 段、`nodes` 中断观测字段及 `kanban_cards` 扩展列；
2. `docs/architecture/02-hc-bridge-and-reconcile.md`：补充 `Connectivity & Sleep Monitor` 与 `interrupt_reason` 标注逻辑；
3. `docs/architecture/04-harness-and-muho-skill.md` & `templates/muho-global/skills/muho/SKILL.md`：新增《任务卡片编写规范》与 `dispatcher_node` 协议指引；
4. `docs/architecture/05-shared-and-kanban.md`：补充 `backlog` 列、DAG 环检测、依赖复用与 `ephemeral` 延迟清理规则；
5. `docs/architecture/06-web-api-and-security.md` & `07-cli-spec.md`：补充全局模型设置 API / `muho models ls`、`muho kanban upsert` 新增调度参数、以及 `PATCH/DELETE /api/ui/missions/:id` 与 `muho mission edit / rm` 契约；
6. `docs/README.md`：登记 `ADR-0007` 与 `07-kanban-dispatcher-architecture.html`。
