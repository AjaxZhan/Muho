---
status: accepted
date: 2026-12-13
version: v1.2
---

# ADR-0011: 全局常驻 SuperAgent 总控架构、静默优先通信与活体待办（Live Attention）

## 1. 背景与真实痛点复盘

在 Muho v1.0–v1.1 的日常高强度使用中，围绕「全局总控台（`OperatorWorkbench`）」、「跨节点发信栏」以及「Watchdog / Priority Inbox 通信机制」暴露出三大结构性问题：

1. **旧版总控台只是“另一个裸 CLI 终端”，割裂且易退化**：
   - 现有 `OperatorWorkbench` 本质是在 `$MUHO_HOME` 下启动了一个裸 `xterm.js` PTY 会话：它与下游节点事件、Priority Inbox 完全失联，既没有原生 Bot 对话流的清晰度，也无法承载内联状态追踪与审批卡片；
   - 若将单个常规 Coding Session 长期挂在全局并混杂代码检索、长日志阅读与多项目调度，上下文会迅速膨胀污染，退化为迟钝且易跑偏的普通长会话。
2. **跨节点输入动线错位，界面存在闲置冗余**：
   - `NodeTerminalPanel` 底部的【排队 / Steer】输入栏在真实体验中几乎从不被使用：当用户打开某个节点终端时，直接点击 PTY 键入最自然；而当用户希望以指挥官视角跨节点派活或纠偏时，根本不希望逐个寻找节点 Tab 再去底部发消息；
   - 现有工作台中「总控终端」、「右上角独立 Priority Inbox 抽屉」、「节点底部排队/Steer 栏」与「底部动态日志」分成四块互不通气的孤岛。
3. **催命式 Watchdog 与静态死信 Inbox 导致“话痨循环 + 幽灵审批”**：
   - **双向催报风暴**：`SubscriptionAndInboxService` 中的 `idle_unreported` 机制在任意委派子节点完成单轮 Turn 却未调 `muho send` 或改看板时，**同时向父节点与该子节点各塞一条 `system:watchdog` 消息**（强行把刚进入 `idle` 的子节点唤醒去发汇报，汇报又唤醒父节点），极易制造垃圾消息风暴与乒乓循环；
   - **零防抖与只建不消（幽灵 Block）**：`hc-core` 只要瞬态闪过 `blocked` 或 `error`（如 TUI 刷新、瞬时工具切换或用户已在终端顺手敲了回车），系统立即边缘触发创建 `blocked_dialog` / `error` Inbox 条目；而当节点 1 秒后自行恢复为 `working` 或 `idle` 时，**没有任何状态恢复自动消解（Auto-Resolve）与排队告警撤回逻辑**，导致过时的 `Node xxx blocked` 审批长期残留在原地；
   - **提示词鼓励过度通信**：全局 Operator 与普通受管 Worker 共用同一套鼓励频繁 `muho send` 汇报的协议文本，缺乏“先静默拉取（Pull），非必要不打扰（Push）”的克制边界。

---

## 2. 外部范式借鉴与方案比选

我们参考了 DeepSeek Harness 团队的 **SuperAgent（`dsh-superagent`）** 系统级 Router-Worker 架构（*“人类注意力是最稀缺预算：系统层门禁过滤 + Router 绝不亲自写业务代码 + 隔离 Worker 执行”*），以及 **OpenAI Dots / Meta Muse / xAI Grok Bot** 的常驻全局 Bot 会话流范式（*常驻侧栏原生 Chat Thread + `@` 角色协同 + 流内活体状态卡与审批卡*）。

| 候选方案 | 架构评估 | 结论 |
| :--- | :--- | :--- |
| **方案 1：保留多 Tab 裸 Xterm 总控台，仅修补 Inbox 防抖** | 无法消除裸 CLI TUI 作为全局控台的粗糙感，无法统一收拢 `@` 跨节点调度与内联待办，亦未解决全局长 Session 上下文膨胀退化问题 | **否决** |
| **方案 2：Muho Server 内置独立 LLM API Agent Loop（自管 API Key）** | 虽易于定制前端流式卡片，但违背 [ADR-0004](./0004-codex-non-destructive-injection.md) 与 [ADR-0007](./0007-mission-kanban-dispatcher-and-recovery.md)「继承用户原生 CLI Harness 订阅额度与认证、不重复造 Provider 轮子」的原则，增加额外配钥成本 | **否决** |
| **方案 3（路线 A · 采纳）：复用本地 CLI Harness（`hc-core` 常驻托管）+ 实时会话流投影原生 Bot 舱 + 系统层 Router 三道防退化墙 + 静默通信与活体待办引擎** | 100% 兼容六大本地 Harness（`codex / claude / agy / pi / opencode / kimi`）与既有订阅认证，遵循 [ADR-0001](./0001-hc-core-native-no-acp.md)（零 ACP 侵入，保留 `>_` 一键查看底层 PTY 逃生舱），同时获得 Muse/Dots 级原生对话体验与 DeepSeek SuperAgent 级注意力保护 | **采纳** |

---

## 3. 核心设计决策

### D1. 路线 A 驱动底座：后台受管 `hc-core` Harness + 实时 Transcript 投影 + `>_` 引擎盖开关

1. **单一全局常驻主会话（Per-Server Singleton SuperAgent）**：
   - 每个 `Muho Server` 托管唯一一个全局常驻 **SuperAgent** 主逻辑会话，物理运行在本机 `hc-core` 的 `_muho-superagent` space 下，独立工作目录固定为 **`$MUHO_HOME/superagent/`**；
   - 启动时不注入 `MUHO_NODE_TOKEN`（运行于完整 Operator 模式，发送消息身份标识为 `operator:superagent`），默认继承用户在设置中选定的 Harness、`model` 与 `effort`（无缝兼容六大 Harness 及其原生 `--resume` 能力）。
2. **实时结构化对话流桥接（Transcript & Control Stream Bridge）**：
   - 前端**不再直接将裸 Xterm 作为主界面**；Server 在 SQLite 维护持久化连续时间线表 `superagent_entries`（记录用户消息、SuperAgent 回复文本、思考摘要、结构化 `muho` 工具动作卡片与关联投递回执）；
   - Server 复用并增量扩展 `HarnessAdapter` 的本地会话日志监听能力（文件尾增量监听 + OSC 7501 状态流），实时将底层 Harness JSONL 新增回合解析为结构化流事件，经 `WS /ws/superagent/stream` 推送至前端渲染为原生富交互气泡与折叠动作卡（如 *“已静默查看 `@developer` 最近 3 轮轨迹”*、*“已向 `@developer` 派发任务”*）。
3. **底层 PTY 引擎盖逃生舱（`>_` Escape Hatch）**：
   - 既然底层仍是标准 `hc-core` 终端，SuperAgent 侧栏顶部保留一个极轻量的 **`>_` 底层终端切换开关**；遇到 CLI 首次登录、版本升级提示或极端排障场景时，用户可一键切到 `WS /ws/superagent/terminal` 查看或键入原始 PTY，日常 99% 时间停留在清爽的原生 Bot 会话视图。

### D2. 全局常驻而不退化：系统层 Router 防膨胀三道墙

为防止全局唯一主会话在跨项目长期使用后退化为臃肿迟钝的普通 Session，在系统层与协议层建立三道刚性隔离：

1. **第一道墙 · 职责与工作区硬隔离（Router Never Edits Business Code）**：
   - `$MUHO_HOME/superagent/` 仅维护轻量跨项目长期记忆文件 **`MEMORY.md`**（活跃 Mission 定位、用户协作偏好、关键跨项目结论，类似 Meta Muse 的 Desk Files）；
   - SuperAgent 专属系统规则（`$MUHO_HOME/superagent/AGENTS.md`）立下铁律：**SuperAgent 是调度官（Router），严禁在自身会话中跨目录 `rg / cat / edit` 业务代码库大文件或亲自跑重型测试构建**；凡涉及具体代码排查、实现与验证，必须路由给目标 Mission 下的隔离 `Agent Node`（若尚无合适节点则按用户意图创建或复用节点）。主会话上下文中永远只保留「高层意图 + 轻量状态快照 + 凝练结论」。
2. **第二道墙 · UI 焦点指针自动注入（Focus-Aware Envelope）**：
   - 虽然全局共享同一条连续主对话，但当用户在右侧主舞台浏览某个 Mission 或选中某个节点时，前端在 `POST /api/ui/superagent/messages` 请求中自动携带 `{ focusMissionId, focusNodeId, mentions }`；
   - Server 在投递给底层 SuperAgent Harness 时，仅在当轮输入头部注入单行极简元数据指针：
     ```text
     [ui_focus: mission=Muho-Dev active_node=developer]
     ```
   - 由此，用户直接输入 `@developer 看下刚才的报错`，SuperAgent 无需额外调命令猜测上下文即可精准锁定 `Muho-Dev/developer`；同时用户也可随时输入 `@icse27-rebuttal/writer` 进行跨 Mission 调度。
3. **第三道墙 · 系统层 Event Gate + 无感会话轮转（Seamless Session Compaction）**：
   - **Event Gate（听得广、喂得窄）**：下游节点的日常状态跳变（`working ↔ idle/done`）、常规看板状态更新、瞬态已自愈的异常**全部由 Muho Server 在确定性代码层（0 Token）消化并直接更新 UI 卡片**，绝不无脑塞入 SuperAgent 的 LLM 上下文触发无效回合；
   - **无感会话轮转**：前端聊天历史永久保存在 SQLite `superagent_entries` 中连续滚动；当底层 Harness Session 达到轮数/体积阈值（默认如 40 轮，或用户点击「整理记忆轮转」）时，SuperAgent 将近期关键状态增量提炼写入 `$MUHO_HOME/superagent/MEMORY.md`，Server 随即无缝切入全新底层 Harness `session_id`（旧会话自动留档可查）。用户体感是**同一条永不断流的全局 Bot 对话**，而底层模型上下文始终保持轻盈敏锐。

### D3. `@` 语法统一调度与界面做减法（移除节点底部【排队 / Steer】栏）

1. **SuperAgent 全托管理解 `@` 意图（单一心智，不设繁琐模式开关）**：
   - SuperAgent 底部输入框支持敲击 `@` 弹出实时节点补全菜单（优先展示当前焦点 Mission 节点，支持跨 Mission 过滤，实时显示 `idle / working / blocked` 状态圆点与 Harness 类型）；
   - 包含 `@node` 的自然语言统一交由 SuperAgent 理解并按**最克制路径**执行：
     - **观察/询问意图**（如 *“`@developer` 现在进展如何？”*）：SuperAgent 优先调用只读命令（`muho status`、`muho session read`、`muho terminal read`、`muho kanban ls`）**静默拉取并直接回复用户**，绝不向 `@developer` 发送消息造成打断或多余唤醒；
     - **指派/纠偏意图**（如 *“让 `@developer` 把重试上限改成 3 次”*）：SuperAgent 以 `operator:superagent` 身份调用 `muho send` 精准投递（默认状态感知不打断，`expects_reply=false`；仅在用户明确要求“立刻打断/停下重来”时传 `--urgent` Steer）。
2. **流内投递追踪卡与一键撤回**：
   - 每当 SuperAgent（或用户快捷操作）向某节点入队一条 `muho send` 消息，对话流内自动关联渲染一张**实时投递追踪卡**（状态随 `messages.status` 实时跳变：`排队中` → `已送达` → `目标执行中 / 已完成`）；
   - 当消息尚处于 `pending / queued`（例如目标节点仍在忙碌尚未实际写入 PTY）时，卡片提供 **`[撤回]`** 按钮（调用新增 `POST /api/ui/messages/:id/cancel`），允许随时反悔或改写指令。
3. **砍掉闲置 UI 冗余**：
   - 直接移除右侧 `NodeTerminalPanel` 中 **Agent 节点底部的【排队 / Steer】输入栏**，将宝贵的纵向屏幕空间完全归还给终端画布（`Pure Terminal Node` 保留精简的「只读/输入」切换与快捷命令条）；
   - 原独立全屏/右侧抽屉形态的裸终端 `OperatorWorkbench` 与右上角独立 `PriorityInboxDrawer` 统一由左侧常驻 **SuperAgent 会话舱**收拢替代。

### D4. 静默优先（Silence-by-Default）通信重构与双层 Skill 解耦

彻底治理系统“爱乱发消息、乒乓死循环”的根源：

1. **彻底废除 `idle_unreported` 自动催报 Watchdog**：
   - 从 `DEFAULT_DELEGATE_SUBSCRIPTION_EVENTS`、`SubscriptionAndInboxService.handleNodeTransition` 及各 Harness `Stop` Hook 中**移除 `idle_unreported` 事件及双向提醒投递**；
   - 节点回合结束变为 `idle` 或 `done` 由 `hc-core` 状态流与看板/会话镜像自然体现，系统绝不再因为“某轮没发消息”而主动向子节点或父节点注入催报文本。
2. **拆分「SuperAgent 专属 Skill」与「静默 Worker Skill」**：
   - **受管 Worker 节点协议（精简 `GLOBAL_AGENTS_MD` 与 `GLOBAL_MUHO_SKILL_MD`）**：
     - 确立 **Artifact & Kanban First（产物与看板优先，少发消息）**：日常开发推进直接落盘代码/文档并更新 `shared/kanban/`，回合结束直接静默停下待命；
     - 仅在三种确有必要时发声：① 遇到模糊产品/实验分叉调用 `muho ask-human`；② 收到明确要求回复（`reply != "none"`）的提问；③ 无看板卡片追踪的一次性委派子任务在最终全部完成时向 `parent` 发送单条结果摘要；
     - 严禁一切礼貌性确认、严禁无实质产物的过程刷屏。
   - **SuperAgent 专属协议（`$MUHO_HOME/superagent/AGENTS.md` + 专属引导块）**：
     - **Pull Before Push**：能用 `muho status` / `muho session read` / `muho terminal read` / `muho kanban ls` 查清的事实，绝对不调 `muho send` 去问节点；
     - **One-Shot Minimal Action**：严格按用户当轮指令行事，不擅自脑补多步连环群发，默认所有下发指令均带 `reply="none"`，不制造回信链条。

### D5. 防抖 + 状态绑定自动消解的活体待办（Live Attention，终结幽灵审批）

将原有的静态死信 Inbox 升级为**生命周期严格绑定实时状态**的 **Live Attention** 引擎：

| 关注项类别 | `inbox_items.kind` | 触发机制与防抖（Debounce） | 解除条件（Resolution Lifecycle） |
| :--- | :--- | :--- | :--- |
| **语义决策请示** | `need_human`（来自 `muho ask-human`） | 节点显式调用，立即生效（同节点同标题可去重） | 需用户在 Live Attention 卡片点选/回复，或对 SuperAgent 口头拍板由其调 `muho inbox resolve`（若节点已被删除/归档则自动关闭） |
| **运行时状态阻塞 / 异常** | `blocked_dialog` · `error` · `machine_offline` · `drift` | **强制入站防抖（默认 `2500ms`）**：首次观测到 `blocked` / 瞬态 `error` 时仅在内存挂起计时器；`2500ms` 到期复核该节点**仍处于同一阻塞/异常态**才落盘生成 `open` 记录、发系统通知及父节点订阅通知；期间若已恢复则 **0 记录、0 打扰** | **状态恢复毫秒级自动消解（Auto-Resolve）**：一旦观测到节点状态回到 `working \| idle \| done`（例如瞬态弹窗结束，或用户已在终端按回车放行）、机器恢复 `connected` 或漂移已对齐，Server **立即将该节点关联的 `open` 状态型条目置为 `resolved`（`auto_resolved = 1`）**，**同步调用 `delivery.cancelPendingFrom('system:watchdog')` 撤回尚未送达的过时告警消息**，并通过 WS 实时通知前端收起卡片 |

### D6. 工作台布局重塑：「左常驻 SuperAgent 舱 + 右主舞台」

```text
┌───────┬──────────────────────────┬────────────────────────────────────────────────┐
│ Left  │  Global SuperAgent 舱    │  Mission 主舞台（当前选中 Mission）             │
│ Rail  │  (常驻可调宽 / ⌘J 收展)   │                                                │
│       ├──────────────────────────┤  ┌──────────────────────────────────────────┐  │
│ [Srv] │ 🔔 Live Attention (0~N)  │  │ Header: Mission 切换 / 拓扑 / 看板 / Diff│  │
│       │  [活体审批/阻塞卡·自动消解]│  ├──────────────────────────────────────────┤  │
│ [M1]● ├──────────────────────────┤  │                                          │  │
│ [M2]  │ 💬 连续富交互对话流       │  │   节点拓扑画布 / 纯净节点终端（无底部排队栏）│  │
│       │  • 用户 & SuperAgent 气泡 │  │   / 看板 DAG / Diff 审阅 / 审计账本        │  │
│ [设备]│  • 折叠只读巡检轨迹       │  │                                          │  │
│ [归档]│  • 投递追踪卡 [排队|撤回] │  │                                          │  │
│ [设置]├──────────────────────────┤  └──────────────────────────────────────────┘  │
│       │ [@节点 补全输入框] [发送] │  (右上角保留 `>_` 可随时查看 SuperAgent 底层 PTY)│
└───────┴──────────────────────────┴────────────────────────────────────────────────┘
```

- **响应式与空态安全红线（遵循 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §1.1）**：
  - 宽屏桌面默认常驻展开（支持拖拽宽度与 `⌘J` 折叠隐藏），窄窗口自动切换为左侧滑出抽屉；
  - 在 `0 Mission`、`0 Node`、SuperAgent 尚未首次启动或底层 Harness 恢复中等所有边界空态下，必须保证零未检查下标访问并通过 `emptyStateRender.test.tsx` SSR 冒烟测试。

---

## 4. 分阶段实施路线与同步清单

### 4.1 三阶段演进（每阶段独立可测、原子提交）

1. **Phase 1 · 通信降噪与 Live Attention 止血（`packages/core` + `packages/shared` + `packages/cli`）**：
   - 移除 `idle_unreported` 双向催报逻辑与 `Stop` Hook 催报注入；
   - 实现 `2500ms` 入站防抖器、状态恢复 `Auto-Resolve`（`inbox_items.auto_resolved` 字段或元数据标识）及待发 `system:watchdog` 队列消息联动撤回；
   - 新增单条排队消息撤回能力（`delivery.cancelMessage(id)`、`POST /api/ui/messages/:id/cancel` 与 `muho message cancel <id>`）；
   - 精简重构 `GLOBAL_AGENTS_MD` 与 `GLOBAL_MUHO_SKILL_MD` 为“产物与看板优先、静默优先”范式。
2. **Phase 2 · SuperAgent 后端运行时、流桥接与记忆轮转（`packages/core` + `packages/cli`）**：
   - 建立 `$MUHO_HOME/superagent/{AGENTS.md, MEMORY.md}`、专属 SuperAgent 调度规范与 SQLite `superagent_state` / `superagent_entries` 表；
   - 基于现有六大 `HarnessAdapter` 实现活跃会话 JSONL 增量流桥接、`[ui_focus: ...]` 焦点指针注入与无感会话轮转（Compaction / Rotate）；
   - 暴露 `/api/ui/superagent/{state,entries,messages,rotate,restart,config}` 与 `WS /ws/superagent/{stream,terminal}`（及 CLI `muho superagent status|send|rotate`）。
3. **Phase 3 · 左侧常驻 SuperAgent 会话舱与界面减法（`apps/web`）**：
   - 实现常驻 `SuperAgentPanel`（舱顶跨 Mission `LiveAttentionBar`、中部富交互对话流与投递追踪/撤回卡片、底部 `@node` / `@mission/node` 智能补全输入框、右上角模型配置/记忆轮转/`>_` 底层终端视图）；
   - 移除 `NodeTerminalPanel` 中 Agent 节点底部的【排队 / Steer】输入栏，收拢替代旧独立 `OperatorWorkbench` 与 `PriorityInboxDrawer`；
   - 更新 `apps/web/src/emptyStateRender.test.tsx` 与 `daemonClient.test.ts` 覆盖全空态及未知枚举兜底。

### 4.2 强制同步的活架构文档（遵循 `AGENTS.md`）
- [GLOSSARY.md](../../GLOSSARY.md)：规范定义 `SuperAgent` 与 `Live Attention`；
- [docs/README.md](../README.md)：登记 `ADR-0011`；
- `docs/architecture/`：同步更新 `00-system-overview.md`、`01-domain-and-data.md`、`03-comm-mcp-and-tunnel.md`、`04-harness-and-muho-skill.md`、`06-web-api-and-security.md`、`07-cli-spec.md`。
