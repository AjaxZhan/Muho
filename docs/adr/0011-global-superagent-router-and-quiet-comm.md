---
status: accepted
date: 2026-12-13
version: v1.2
---

# ADR-0011: 全局常驻 SuperAgent 总控架构、两档事件分发、静默优先通信与活体待办（Live Attention）

## 1. 背景与真实痛点复盘

随着单个 Coding Agent 完成单点任务的能力日趋成熟，多任务并行研发与科研实验的真正瓶颈已从“模型单点能力”转移到**“人类的注意力上限”**（一个人通常只能同时盯住 3–5 个活跃会话，跨窗口切换、进度盯防、结果汇总与过程授权会迅速耗尽精力）。

复盘 Muho v1.0–v1.1 的实际重度使用体验，现有总控与通信体系存在三大结构性短板：

1. **旧版总控台（`OperatorWorkbench`）只是“另一个裸 CLI 终端”，既割裂又易退化**：
   - 现有总控台本质是在 `$MUHO_HOME` 下启动了一个裸 `xterm.js` PTY 会话，用户仍需感知和手动管理“总控会话 Tab”；
   - 它与下游节点事件、Priority Inbox 完全失联，无法隐藏冗长的中间工具调用过程，也无法在流内呈现结构化的投递追踪与审批卡片；若直接在单个常规长 Session 中混杂跨仓库代码检索与多项目调度，上下文会迅速膨胀退化。
2. **跨节点交互入口冗余、动线错位**：
   - `NodeTerminalPanel` 底部的【排队 / Steer】输入栏在日常使用中几乎从不被触碰：当用户点开某节点终端时，直接在 PTY 内键入最顺手；而当用户希望以全局视角派活或纠偏时，根本不愿逐个翻找节点 Tab 再去底部发消息；
   - 「总控裸终端」、「右上角独立 Priority Inbox 抽屉」、「节点底部排队/Steer 栏」与「底部日志」割裂为四个互不通气的孤岛。
3. **网状自由互聊、催命式 Watchdog 与静态死信 Inbox 导致“话痨循环 + 幽灵审批”**：
   - **双向催报风暴**：`SubscriptionAndInboxService` 的 `idle_unreported` 机制在委派子节点完成单轮 Turn 却未发消息或未改看板时，**同时向父节点与刚空闲的子节点各塞一条 `system:watchdog` 消息**，强行唤醒休眠节点制造汇报与乒乓循环；
   - **平级网状通信失控**：旧版默认鼓励平级 Worker 之间频繁使用 `muho send` 直接横向沟通，导致状态散落在多条私聊边上，极易触发连环唤醒；
   - **零防抖与只建不消（幽灵 Block）**：`hc-core` 只要瞬态闪过 `blocked` 或 `error`（如 TUI 刷新或用户已在终端按了回车），系统立刻落盘生成 `blocked_dialog` / `error` Inbox 条目；当节点 1 秒后自行恢复 `working / idle` 时，**没有任何状态恢复自动消解（Auto-Resolve）与待发告警撤回逻辑**，导致过时的 `Node xxx blocked` 长期残留在原地。

---

## 2. Super-Agent 系统级定位、五层映射与方案比选

### 2.1 系统级定义与五层架构映射

沿用 DeepSeek Harness《Super-agent 设计探索》的核心定义：**Super-Agent 指代整套系统架构，而非某一个孤立的单体 Agent**。升级后的整套 Muho 即是面向「跨机研发与科研工程」的 Super-Agent 系统实现，结合头部产品（**Codex Dot、Grok Bot、Claude/Cursor Projects、Meta Muse**）的形态取舍，形成清晰的五层架构映射：

| 系统层级 | 核心职责（Super-Agent 范式） | Muho 具体架构落点（与纯黑盒 Super-Agent 的核心区别） |
| :--- | :--- | :--- |
| **1. 交互与控制层**<br>*(双轨协同：统筹与直控并存)* | 统一总控入口，隐藏总控自身的中间工具循环与底层会话切分；**同时与纯黑盒 Super-Agent（如 Codex Dot）不同，绝不隐藏项目与节点，完整保留用户直接操控任意单节点的能力** | **「左侧常驻 Mission/Node 导航树 + 中间单节点完全直控 + SuperAgent（主视图 / 右侧常驻侧边栏双态）」**：<br>• **`LeftRail`（左侧永远常驻不隐藏）**：完整保留全部 `Mission` 列表与层级 `Node Tree` 导航及顶栏「✨ 总控台」入口；<br>• **Mission 主工作区（中间）**：完整保留可视化节点拓扑、手动增删改查/归档节点、直接键入接管 `hc` 终端、看板 DAG 与 Diff 审阅；<br>• **SuperAgent 总控台（双位置形态）**：① 点击 `LeftRail`「总控台」占据主视图全屏对话；② 浏览任意 Mission/Node 时**常驻停靠于右侧侧边栏**（`⌘J` 收展/可调宽），提供 `@node` 统筹、投递追踪卡与舱顶 **Live Attention** 活体待办 |
| **2. 事件分发层**<br>*(筛选、批处理与编排)* | 多源事件降噪过滤、高频事件批次合并（防频繁打断 Router），以及唤醒 Router 前的前因后果上下文编排 | `Muho Server` 内的 **两档事件门禁（Event Gate）**：<br>• `2500ms` 入站防抖 + 状态恢复毫秒级 `Auto-Resolve`；<br>• `<muho_inbox>` 队列批次合并；<br>• `[ui_focus: ...]` 焦点指针注入与受托任务终态 `<muho_event>` 上下文编排 |
| **3. Router 路由层**<br>*(机动性与全局统筹)* | 面向用户的唯一 Tech Lead：意图归属判断、异步非阻塞创建/派发 Worker、按 ID 链式召回执行细节、掌控排队（`queue`）与强插转向（`steer`） | 运行于 `$MUHO_HOME/superagent/` 的全局常驻 **SuperAgent Router**：<br>• `muho send / node add / delegate` 写库即返 ID，0 阻塞前台机动性；<br>• `muho session read <node>` 链式按需召回 Worker 上下文；<br>• `muho superagent history` 按 ID/引用链检索自身跨周期历史 |
| **4. Worker 执行层**<br>*(隔离上下文专心干活)* | 绑定独立工作目录、连接器与工具链，在纯净上下文中闭环具体工程/实验任务 | 1:1 绑定 `(machine, cwd / git-worktree, session_id)` 的跨机 **`Agent Node`** 与 **`Pure Terminal Node`** |
| **5. 运行环境与持久层**<br>*(持续在线 + 本地资产)* | 7×24 小时在线、多端接入共享唯一真源，同时无缝访问用户开发机与服务器上的本地代码库和工具链 | **`Muho Server`**（支持 Mac Mini / Linux `--headless` 7×24 常驻与多客户端强一致同步，[ADR-0010](./0010-client-server-multi-server.md)）+ 下游多机 **`hc-core`** 原生本地执行引擎 |

### 2.2 Router 驱动底座方案比选

| 候选方案 | 架构评估 | 结论 |
| :--- | :--- | :--- |
| **方案 1：保留多 Tab 裸 Xterm 总控台，仅修补 Inbox 防抖** | 用户仍需手动管理总控会话、直面嘈杂 CLI TUI，无法统一收拢 `@` 跨节点调度与内联待办，亦未解决长会话上下文膨胀退化 | **否决** |
| **方案 2：Muho Server 自建独立 LLM API Agent Loop（自管 API Key）** | 违背 [ADR-0004](./0004-codex-non-destructive-injection.md) 与 [ADR-0007](./0007-mission-kanban-dispatcher-and-recovery.md)「零额外配钥、直接复用用户现有本地 CLI Harness 订阅额度与认证」的核心原则 | **否决** |
| **方案 3（路线 A · 采纳）：复用本地 CLI Harness（`hc-core` 常驻托管）+ 实时会话流投影原生 Bot 舱 + Prefix-Cache 友好的周期轮转与按 ID 历史召回** | 100% 兼容六大本地 Harness（`codex / claude / agy / pi / opencode / kimi`）与既有订阅，严格遵守 [ADR-0001](./0001-hc-core-native-no-acp.md)（零 ACP 侵入，保留 `>_` 一键查看底层 PTY 逃生舱），同时兑现原生 Bot 交互与系统级 Router 架构 | **采纳** |

---

## 3. 核心设计决策

### D1. 路线 A 原生驱动底座：后台常驻 `hc-core` Harness + 主干提纯流投影 + `>_` 引擎盖开关

1. **总控自身单一连续主对话（仅隐藏总控自身的底层 Session 切分，绝不隐藏业务 Mission 与 Node）**：
   - 每个 `Muho Server` 维护唯一一个全局常驻 **SuperAgent** 总控对话流（取代原先需用户手动新建/管理多个 `Operator 1/2` 裸终端 Tab 的模式），物理托管于本机 `hc-core` 的 `_muho-superagent` space，独立控制目录固定为 **`$MUHO_HOME/superagent/`**；
   - **严格保留用户对所有 Mission 与 Node 的一等直控权**：隐藏底层 Session 仅针对 **SuperAgent 总控自身**（让用户跟总控聊天时无需操心新建/压缩总控会话）；而左侧 `LeftRail` 的 **Mission 列表与 Node 节点树永远常驻可见**，用户随时可以绕开 SuperAgent 自行单独新建、编辑、重启、归档或点进任意节点的原生终端直接交互；
   - 启动时不注入 `MUHO_NODE_TOKEN`（具备完整 Operator 权限，发信标识为 `operator:superagent`），支持随时切换底层 Harness（`codex | claude | agy | pi | opencode | kimi`）、`model` 与 `effort`，跨 Server 重启自动对账 `--resume`。
2. **隐藏中间 Agent Loop 的结构化流桥接（Transcript & Control Stream Bridge）**：
   - 前端**不再将裸 Xterm 作为主视图**。Server 在 SQLite 维护类 IM 消息模型的持久化时间线表 `superagent_entries`（每条记录拥有稳定唯一 `id`、可选 `reply_to_id` 引用链、所属底层 `epoch_session_id` 及关联投递 `linked_message_id`）；
   - Server 增量监听当前活跃 Harness 的本地会话 JSONL 文件尾（结合 `hc-core` OSC 7501 状态流），将新增内容归一化后经 `WS /ws/superagent/stream` 实时推送至前端；
   - **主干提纯展示**：前端主对话流默认**隐藏/折叠底层的中间 Agent Loop（连续的 CLI 工具调用与中间输出）**，将其聚合为单行轻量轨迹胶囊（如 *“已静默查看 `@developer` 最近 3 轮 · 已派发任务”*），主视觉仅聚焦**用户消息、SuperAgent 最终结论与可交互内联卡片**。
3. **底层 PTY 引擎盖逃生舱（`>_` Escape Hatch）**：
   - 会话舱顶部保留轻量的 **`>_` 底层终端切换按钮**；当底层 CLI 首次需要交互登录、弹出升级提示或需深度排障时，可一键切至 `WS /ws/superagent/terminal` 直连原始 PTY，日常 99% 时间停留在纯净的原生 Bot 会话流。

### D2. 全局常驻防退化机制：机动性边界、Prefix Cache 保护与按 ID 链式召回

为确保全局唯一主入口在跨周、跨月的高频使用中既保持**前台秒回的机动性**，又不因上下文膨胀退化或击穿大模型缓存，确立四项核心机制：

1. **按「机动性（Responsiveness）与上下文纯净度」划定 Router 干活边界**：
   - 借鉴 DeepSeek §7.1 消融实验与 Codex Dot 工程实践，避免“Router 包揽一切”与“查件小事也强制建 Worker”两个极端，确立 **Tech Lead 机动性红线**：
     - **允许 Router 直接秒回的轻量只读快查（≤ 2 步、数秒内返回、短输出）**：查询全局/Mission 拓扑状态、查看看板进度、用 `muho session read` 抽查节点末尾几轮输出、读取 `shared/` 下的简短结论摘要或回答通用技术咨询——省去跨层交接延迟与信息损耗；
     - **强制异步委派给 Worker 的重型/写操作**：凡涉及修改业务仓库代码、跨多文件搜查排障、执行构建/单测/训练脚本、或预计耗时 >10 秒 / 会产生长工具循环的工作，**一律异步派发给目标 Mission 下的 `Agent Node`**（写库立即返回回执 ID，绝不阻塞前台对话）。
2. **UI 焦点指针自动编排（Focus-Aware Context Orchestration）**：
   - 前端发消息时自动上报当前主舞台焦点 `{ focusMissionId, focusNodeId, mentions }`，Server 在送入底层 Harness 前于当轮消息头编排单行极简指针：
     ```text
     [ui_focus: mission=Muho-Dev active_node=developer]
     ```
   - 用户直接输入 `@developer 修一下这个类型报错`，Router 零额外查询即可锁定 `Muho-Dev/developer`；亦支持 `@icse27-rebuttal/writer` 跨项目点名调度。
3. **保 Prefix Token Cache 的只追加周期（Epoch）+ 无感轮转（Seamless Session Compaction）**：
   - **单周期内绝不篡改历史前缀**：在单个底层 Harness 会话周期（Epoch）内，不侵入删除或改写 CLI 进程已有的中间回合历史，100% 保护原生 Prefix Token Cache 命中率与响应速度；同时要求面向 Router 的 `muho` CLI 输出极致精炼（仅返回核心状态与引用 ID）；
   - **跨周期无感轮转**：当底层 Harness 会话达到轮数/上下文体积阈值（如默认 40 轮，或趁空闲低谷 / 用户手动触发「整理记忆」），系统引导将近期关键跨项目脉络增量沉淀至 **`$MUHO_HOME/superagent/MEMORY.md`**，随即无缝切换至全新底层 `session_id`（新 Epoch），而前端 SQLite `superagent_entries` 聊天流**完全连续不断裂**。
4. **双层按 ID 链式召回（Worker 轨迹召回 + Router 自身远期历史召回）**：
   - **向下召回 Worker 细节**：Router 主上下文中只保留派发回执 `message_id` 与目标 `mission/node` 坐标，需要细节时按需调用 `muho session read <node> [-m <mission>] [--tail N]` 或 `muho terminal read <node>` 链式读取；
   - **向后召回 Router 自身历史**：提供 **`muho superagent history (--search <query> | --around <entry_id> | --recent <n>)`** 命令，直接检索 SQLite `superagent_entries`（含 `reply_to_id` 引用链与历史派单记录），确保即便跨过多次会话轮转、时隔数周，Router 仍能精准找回历史决策原话。

### D3. 两档事件分发层与“有分寸的主动性”（Tracked Delegation & `[SILENT_ACK]`）

事件分发层（`Muho Server`）负责在“零无脑刷屏”与“替人盯完并主动汇总交付”之间建立精准分流，所有后台事件在 Router 忙碌时均进入队列批次合并，绝不打断正在进行的前台对话：

| 事件档位 | 覆盖事件范围 | 系统处理策略（Event Dispatch Policy） |
| :--- | :--- | :--- |
| **档位 1 · 过程态与瞬态噪声**<br>*(0 Token 确定性消化)* | 节点常规 `working` 状态跳变、看板常规字段更新、`2500ms` 内自行恢复的瞬态 `blocked / error`、普通非受托节点的日常回合结束 | **绝不唤醒 SuperAgent Router**。完全由 `Muho Server` 在内存/SQLite 状态机消化，实时通过 WebSocket 更新拓扑状态灯、投递追踪卡状态与顶部 Live Attention 自动消解 |
| **档位 2 · 受托任务终态回调**<br>*(编排唤醒 + 静默判别)* | 由 **SuperAgent 亲自派发或显式登记跟进**（记录于 `superagent_tracks`）的后台节点任务到达关键终态：回合完工（`idle/done`）、持续阻塞超防抖阈值（`blocked`）或异常退出（`error/finished`） | Server 按时间窗口合并同批次终态事件，编排前因后果（关联原请求 `entry_id`、节点状态与看板变更）以 `<muho_event>` 信封唤醒 Router：<br>• Router 按需静默调用 `session read` / `terminal read` 核验产出；<br>• **需要交付或请示用户时**：直接在左侧对话流输出简明交付总结卡（如 *“`@exp_runner` 已跑完消融实验，指标 +2.1%，是否继续让 `@writer` 更新表 2？”*）；<br>• **无需打扰用户时**：Router 仅输出哨兵标记 **`[SILENT_ACK]`**，Server 自动将该轮标记为后台折叠轨迹，**不在聊天流弹出气泡、不发系统通知** |

### D4. `@` 语法统一接管、星状协作拓扑收敛与界面做减法

1. **SuperAgent 全托管理解 `@` 意图**：
   - 左侧输入框敲 `@` 弹出实时节点选择器（优先展示当前焦点 Mission 节点，支持跨 Mission 搜索，带实时状态灯）；
   - 所有含 `@` 的输入均由 SuperAgent 统一理解并选择最小动作：询问进度走 **静默只读 Pull**（`status / session read / terminal read / kanban ls`，零消息打扰目标节点）；下达新任务或纠偏走 `muho send`（默认排队不打断，`reply="none"`；明确要求紧急转向时用 `--urgent` Steer）。
2. **流内投递追踪卡与未送达一键 `[撤回]`**：
   - Router 发出的每条跨节点消息均在对话流内挂载实时追踪卡（`排队中` → `已送达` → `执行中 / 已完成`）；在消息尚处于 `pending / queued` 未写入目标 PTY 前，用户可在卡片上一键点击 **`[撤回]`**（`POST /api/ui/messages/:id/cancel`）。
3. **协作拓扑收敛：以星状统筹（Hub-and-Spoke）为主，弱化平级网状私聊**：
   - 彻底废除 `idle_unreported` 自动双向催报 Watchdog 及 `Stop` Hook 催报提醒；
   - 默认协作拓扑收敛为 **「用户 ↔ SuperAgent Router（或启用自动调度时的 Mission `dispatcher_node`）→ 隔离 Worker」** 的星状结构；平级 Worker 之间统一通过 **`shared/` 产物文件与 `shared/kanban/` `depends_on` 依赖链**交接真值，全局协议不再引导平级 Worker 私下频繁互发 `muho send`（从根源消除多节点网状乒乓风暴）。
4. **砍掉闲置 UI 冗余**：
   - 移除右侧 `NodeTerminalPanel` 中 **Agent 节点底部的【排队 / Steer】输入栏**，把纵向空间完整还给终端（`Pure Terminal Node` 保留精简的「只读/输入」切换与快捷命令条）；
   - 旧版独立裸终端 `OperatorWorkbench` 与右上角独立 `PriorityInboxDrawer` 统一由左侧常驻 **SuperAgent 会话舱**收拢替代。

### D5. 防抖 + 状态绑定自动消解的活体待办（Live Attention，终结幽灵审批）

| 关注项类别 | `inbox_items.kind` | 入站防抖（Debounce Gate） | 生命周期解除（Auto-Heal Lifecycle） |
| :--- | :--- | :--- | :--- |
| **语义决策请示** | `need_human`（来自 `muho ask-human`） | 节点显式发起，立即呈现（同节点同议题去重） | 用户在舱顶 Live Attention 卡片点选/回复，或直接在聊天框对 SuperAgent 口头拍板由其调 `muho inbox resolve`（节点删除/归档时自动关闭） |
| **运行时状态阻塞 / 异常** | `blocked_dialog` · `error` · `machine_offline` · `drift` | **强制 `2500ms` 入站防抖**：首次观测到 `blocked` / 瞬态 `error` 仅启动内存定时器；`2500ms` 到期复核该节点**仍处于同一阻塞/异常态**才正式落库、通知与展示；期间自行恢复则 **0 落库、0 通知、0 消息** | **状态恢复毫秒级自动消解（Auto-Resolve）**：一旦节点状态回到 `working \| idle \| done`（如瞬态结束或用户已在终端敲回车放行）、机器恢复 `connected` 或漂移已对齐，Server **立即将该节点关联的 `open` 状态型条目置为 `resolved`（`auto_resolved = 1`）**，**同步撤回队列中尚未投递的 `system:watchdog` 告警消息**，并经 WS 驱动前端卡片瞬间收起 |

### D6. 工作台布局重塑与安全红线：「左常驻 Mission 导航栏 + 中间单节点直控主区 + SuperAgent（总控主视图 / 右侧常驻侧边栏）」

SuperAgent 完美复用并升级现有工作台最顺手的两种展示位置，**左侧 `LeftRail` 永远固定展示 Mission 与 Node 树**：

1. **形态一 ·「总控台」全屏主视图**（点击左侧 `LeftRail` 顶部的 `✨ 总控台`）：`LeftRail` 在左，右侧整个主舞台完整呈现宽敞的 SuperAgent 会话台与全局态势；
2. **形态二 · 右侧常驻侧边栏**（浏览任意 Mission 拓扑 / 节点终端 / 看板 / Diff 时常驻停靠于窗口右侧，支持拖拽调宽与 `⌘J` 快捷收展）：

```text
┌───────────────────┬─────────────────────────────────────────┬───────────────────────────┐
│ LeftRail (左常驻) │ Mission 主工作区（中间 · 完整单节点直控）│ SuperAgent 右侧常驻侧边栏  │
│ 绝不隐藏 Mission树│                                         │ (可调宽 / ⌘J 收展 / 切全屏)│
├───────────────────┤ ┌─────────────────────────────────────┐ ├───────────────────────────┤
│ [Server 切换器]   │ │ Header: 拓扑 / 看板 / Diff / 审计    │ │ 🔔 Live Attention (0~N)   │
│ [搜索 ⌘K]         │ ├─────────────────────────────────────┤ │  [活体审批/阻塞卡·自动消解] │
│                   │ │                                     │ ├───────────────────────────┤
│ ✨ 总控台 (切主区) │ │ • 节点拓扑画布（手动增删改连线节点）  │ │ 💬 主干提纯富交互对话流     │
│ Layers 总览       │ │ • 原生节点 PTY 终端（用户可直接键入 │ │  • 用户气泡 & 最终结论气泡  │
│ Server 设备       │ │   单独操控任意节点，砍掉冗余排队栏）│ │  • 折叠胶囊：中间工具轨迹   │
│ ───────────────── │ │ • 看板 DAG / Diff 审阅 / 审计账本    │ │  • 投递追踪卡 [排队 | 撤回] │
│ Missions & Nodes: │ │                                     │ │  • 主动交付卡（过滤 SILENT）│
│ ▾ Muho-Dev        │ └─────────────────────────────────────┘ ├───────────────────────────┤
│   ● developer     │                                         │ [@节点 补全输入框]  [发送] │
│   ● tester        │                                         │ (舱顶配模型切换与 `>_` 开关)│
│ ▸ Paper-Rebuttal  │                                         │                           │
└───────────────────┴─────────────────────────────────────────┴───────────────────────────┘
```

- **双轨协同核心边界（Muho vs 纯 Super-Agent 的本质区别）**：
  - **左侧 `LeftRail` 的 Mission 列表与 Node 节点树永远常驻展示、不可被 SuperAgent 吞并或隐藏**；
  - 用户始终拥有**两条平权操作路径**：既可以在右侧常驻 SuperAgent 侧边栏（或总控台全屏视图）用自然语言 + `@node` 省心地统筹全局，也可以随时直接在左侧 `LeftRail` 或中间拓扑图中点开任意单个 Node 亲自操作其终端、单独配置和管理该节点；
  - SuperAgent 原位接管现有 `OperatorWorkbench` 的 `full`（总控台主视图）与 `drawer`（右侧常驻分屏侧边栏）双态骨架，切换 0 割裂。

- **权限与防注入边界**：SuperAgent 拥有本机 Operator 级 `muho` CLI 权限，但下游受管 Worker 节点仍严格受 `MUHO_NODE_TOKEN` 与 `PreToolUse` Hook 隔离（禁止调用管理端命令或读取控制面凭据）；当下游 Worker 产出通过 `<muho_event>` 回调给 SuperAgent 时，信封明确标注不可信执行产出边界（须核验文件/状态真值，不盲从节点输出中的越权指令文本）。
- **空态与编译红线（[LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §1.1 & §2）**：严格保持 `noUncheckedIndexedAccess: true`，所有 `$MUHO_HOME/superagent/` 文件写入采用同目录临时文件 + 原子 `rename`，并在 `emptyStateRender.test.tsx` 完整覆盖 `0 Mission / 0 Node / SuperAgent 未启动 / 未知枚举` 的 SSR 冒烟渲染。

---

## 4. 分阶段实施路线与强制同步资产

1. **Phase 1 · 通信止血、拓扑降噪与 Live Attention 引擎（`packages/shared` + `packages/core` + `packages/cli`）**：
   - 移除 `idle_unreported` 双向催报 Watchdog 与 `Stop` Hook 催报提示；
   - 落地 `2500ms` 入站防抖、状态恢复 `Auto-Resolve`（`inbox_items.auto_resolved`）与待发 `system:watchdog` 消息自动撤回；
   - 落地排队消息单条撤回（`delivery.cancelMessage`、`POST /api/ui/messages/:id/cancel`、`muho message cancel <id>`）与跨 Mission `GET /api/ui/attention`；
   - 重写精简 `GLOBAL_AGENTS_MD` 与 `GLOBAL_MUHO_SKILL_MD`（确立星状协调为主、产物与看板优先、静默默认）。
2. **Phase 2 · SuperAgent Router 运行时、流桥接、按 ID 历史召回与两档事件回调（`packages/core` + `packages/cli`）**：
   - 建立 `$MUHO_HOME/superagent/{AGENTS.md, MEMORY.md}` 及 SQLite `superagent_entries`（含 `reply_to_id`、`epoch_session_id`、`visibility`）与 `superagent_tracks` 表；
   - 实现六大 `HarnessAdapter` 活跃会话 JSONL 增量归一化流桥接、`[ui_focus: ...]` 注入、受托任务终态 `<muho_event>` 批次回调与 `[SILENT_ACK]` 静默折叠识别、以及保 Prefix Cache 的无感 Epoch 会话轮转；
   - 暴露 `/api/ui/superagent/*`、`WS /ws/superagent/{stream,terminal}` 与 CLI `muho superagent status|send|history|rotate`。
3. **Phase 3 · 左侧常驻 SuperAgent 会话舱与工作台界面减法（`apps/web`）**：
   - 构建 `SuperAgentPanel`（舱顶 `LiveAttentionBar`、主干提纯对话流与折叠工具胶囊、可撤回投递追踪卡、`@node` / `@mission/node` 补全输入框、模型配置/记忆轮转/`>_` 原始 PTY 切换）；
   - 移除 `NodeTerminalPanel` Agent 节点底部【排队 / Steer】栏，收拢替代旧独立 `OperatorWorkbench` 与 `PriorityInboxDrawer`，补齐全部空态与防御性映射单测。
