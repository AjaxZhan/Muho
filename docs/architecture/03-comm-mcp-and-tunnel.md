---
version: v1.0
status: draft
implements: [FR-03, FR-04]
related_adrs: [0001, 0005, 0006, 0011, 0015]
diagram: ../diagrams/04-delivery-and-tunnel-sequence.html
---

# 03 · 统一 `muho` CLI 通信协议、状态感知投递与跨机隧道（v1.0）

> 依据 [ADR-0006](../adr/0006-unified-cli-over-mcp-in-v1.md)，v1.0 **不内置 MCP Server**，所有本地/远端执行节点、外部 Meta Agent 与人类均通过**唯一一套 `muho` CLI** 与中心 Muho Daemon REST API 通信，全链路 100% 鉴权与落盘审计。

## 1. 远端薄客户端自动下发与三模式跨机隧道（`TunnelManager`）

Windows 上的 Server 默认使用 TCP 反向转发。Windows 客户端的 OpenSSH 使用前台子进程维护连接，由 CLI 或 Desktop 管理生命周期。
1. **远端免手动安装（Auto-Pushed Thin Client）**：远端机器无需安装 Bun、Node 或 SQLite。首次连上远端机器或 `reconcile` 时，本机 Daemon 直接通过 `hc file.write` 将零依赖轻量薄客户端（如 POSIX `sh + curl` 脚本或预编译静态薄二进制）原子推送至远端 `~/.muho/bin/muho`，并在 `hc terminal.run` 启动受管节点时将 `~/.muho/bin` 拼入 `PATH`。
2. **三模式自适应回连中心 Daemon**（根据 `hc machine.list()` 自动选路）：
   - **Mode A (`direct`)**：Tailscale / 可达内网直连中心 Daemon URL（`MUHO_HUB_URL=http(s)://<tailnet-host>:3721`）。
   - **Mode B (`ssh-reverse`，SSH 机器默认)**：Daemon 为每台 SSH 机器监督一条独立反向隧道（强制附带 `ForwardAgent=no`、`ForwardX11=no`、`ClearAllForwardings=yes`、`PermitLocalCommand=no`、`RequestTTY=no`、`Tunnel=no`），支持 **Unix Domain Socket 转发**（默认优先使用 `$XDG_RUNTIME_DIR/muho-<tag>/h.sock` 或 `$HOME/.muho/r/<tag>/h.sock`，`umask 077` 校验目录属主与非软链且 fail-closed，严禁在公共 `/tmp` 建预测路径；配合 Codex `--add-dir` 可在不开 TCP 网络的情况下穿透严格禁网沙箱）或 **临时 TCP 端口转发**（`-R 127.0.0.1:0:127.0.0.1:3721` 由远端内核分配随机回环端口并解析 SSH stderr）。薄客户端通过私有 `0600` 临时配置文件与 `--data-binary @-` 向 `curl` 传递 `MUHO_NODE_TOKEN` 与载荷（不在进程参数中暴露令牌，禁用 URL globbing，白名单校验 `_hook` 种类并校验数字参数）。
   - **Mode C (`hc-relay`，兜底)**：面向 `--via` 非标准传输或禁转发机器，薄客户端借 `hc` `doc.set` + `events.subscribe(docs: ["muho.rpc.*"])` 中继请求。

SSH 执行机可由 Operator 手动关闭连接。Server 先保存执行机配置并禁止新隧道，通过 `machine.rm` 停止 hc-core 的设备连接和重试，同时取消反向隧道、重试计时器、在途 SSH 子进程及该执行机端口转发，并关闭 Muho 端口转发的 ControlMaster。清理成功并核实 hc 清单后标为已关闭。重启时核对关闭记录并重试未完成的清理。仅显式开启才用原名称、SSH 目标、远端 session 和 temporary 重新登记，节点保留原终端地址。

## 2. 统一 Agent CLI 命令面（均映射中心 `/api/agent/*` REST API）
受管节点由 `hc` 启动时注入 `MUHO_HUB_URL`（或 `MUHO_HUB_SOCK`）、`MUHO_MISSION`、`MUHO_NODE` 与节点级 Bearer Token `MUHO_NODE_TOKEN`。薄客户端自动附带 `Authorization: Bearer $MUHO_NODE_TOKEN`，Server 不可伪造地解析 `(mission_id, from_node)` 并写入审计账本；所有命令均返回紧凑 JSON（含结构化错误 `{error: {kind, message, hint}}` 与 1 行抗压缩 `[muho_state]` 提示）：

| 分组 | `muho` CLI 命令 | 语义 |
| :--- | :--- | :--- |
| **上下文** | `muho context` | 返回当前 Mission 背景、`knowledge`、实时节点树（含 `effective_workspace_path`）与自身定位，以及可选的本项目笔记和个人偏好摘要 |
| **通信** | `muho send <to> <text> [--urgent] [--expects-reply]` | 仅限 Agent 节点（`agent !== null`）：落盘审计 + 异步状态感知投递；默认 `expects_reply=false` 附加 `reply="none"` 防乒乓；纯终端节点会被拦截并引导使用 `muho terminal exec` |
| **人类介入** | **`muho ask-human --title ... --question ... [--options ...]`** | 补齐对话式人工确认（突破 OSC 7501 `blocked` 仅覆盖弹窗的限制），直推 Priority Inbox |
| **委托/终端** | `muho delegate <id> ...` / `muho spawn-terminal <id> ...` / `muho terminal read\|exec\|restart\|rm <id>` | 派发受管子节点 / 挂载纯终端 / 读取输出、向纯终端直接发送原始命令（不套 `<muho_msg>` 信封，落 `terminal.exec` 审计事件）、原地重启或移除纯终端 |
| **看板** | `muho kanban ls` / `muho kanban upsert ...` / `muho kanban schema ...` | 读写认领看板卡片及动态扩展字段 |
| **共享区** | `muho shared ls` / `muho shared read <p>` / `muho shared write <p>` / `muho shared stage <p>` | 远端沙箱读写 `shared/`，大文件按需经 `hc` 分片 `terminal.put_*` 投送 |
| **轨迹** | `muho session read <node_or_session> [--tail N]` | 从 Hub `sessions/` 镜像读取最近 N 轮结构化轨迹 |

## 3. 异步状态感知投递引擎（修复 `done` 状态死锁）
ADR-0015 的显式任务接管与投递共用每个目标的串行锁。接管成功后保留待发消息，暂停向该节点发起新写入，回交时重新核对目标及各条投递资格。

实测 `hc 0.1.23` 中 `terminal.send` 的 `if` 参数仅支持 `idle | working`，而 Codex 回合结束常停在 **`status.state = "done"`**：
1. **永不阻塞 CLI 调用**：`muho send` 写 SQLite 后立即返回 `{ message_id, status: "queued" | "delivering" }`，不阻塞等待 `hc` 的 `draft_wait=60s`。
2. **双态可投递**：每目标独立串行 FIFO Worker——目标为 `working`/`blocked` 保持 `queued`；目标为 `idle` 调 `terminal.send(t, batch, if: "idle")`；目标为 `done` 在 per-target 锁下复查 `terminal.get` 后调 `terminal.send(t, batch)`（不传 `if="idle"`）。
   - Agy 上报 `blocked/permission` 时，若没有其他权限说明，且屏幕末尾依次为 `N artifact(s) · /artifact to review`、分隔线、空输入符 `>`、分隔线和快捷键栏，Mission 快照、事件和 Bot 将其视为 `done`。发送前复查同一回合及输入框，两次读屏均匹配才允许对该提示使用 `force`。输入草稿、真实对话框和读屏失败均保留排队。
   - Agy 的状态事件可能先于输入框绘制到达。Agent 节点首次读屏无法确认上述提示时，Server 在 `blocked` 防抖结束时通过同一终端的串行事件处理路径重新检查。发现被动提示即取消本次告警并重试队列，仍受阻时按最新提示生成提醒。
   - 读屏后重新读取队列与目标地址。普通消息在发起发送前进入 `delivering`，明确拒收后恢复 `queued`。含 Router 委派的写入结果未知时进入 `unconfirmed`。撤回只适用于 `pending` 和 `queued`。
3. **回执核验、合并与未送达撤回（ADR-0011）**：检查 `SendResult.started`，若为 `false` 标 `unconfirmed` 并读最后 20 行屏幕排查弹窗；多条排队消息合并为单个 `<muho_inbox>` 块；尚未写入目标 PTY（`status ∈ {pending, queued}`）的消息支持由用户在 SuperAgent 投递追踪卡一键撤回（`cancelled`），且目标节点阻塞自愈时系统自动撤回排队的过时 `system:watchdog` 通知；除 `events.subscribe` 触发外设 15s 清扫兜底。
4. **防乒乓熔断与静默默认**：默认 `expects_reply=false`（`reply="none"`）；单边 `(from, to)` 5 分钟上限 6 条、无人类介入连续互发上限 4 轮，超限拦截并引导 `muho ask-human`。

Windows 本机 Codex 的普通投递及 Router 批次若收到 `started: false`，在同一回合、同一进程、同一会话仍处于原 `idle` 或 `done` 状态时，间隔 200 ms 两次核对最后一个输入框与本次完整文本。若投递仍有效，补一次右方向键和 Enter，使 Codex 结束粘贴并提交。仅在观察到 `working` 或回合递增时确认送达。Steer、审批弹窗、草稿变化、折叠占位和读屏失败等情况保留待核实状态。

### 主会话切换期间的投递

带有 `idle_released_at` 的节点保留旧终端坐标供恢复使用。投递引擎在读取该地址前进入按需恢复流程，实际工作排队等待新终端就绪。单独的拓扑通知继续等待。

重建终端、归档和旧绑定核验期间延迟投递。目标存在会话占用冲突、绑定了子会话或正查看子线程时，普通消息及紧急消息继续排队。读取 PTY 后再检查地址和绑定版本。收到主会话确认后重新尝试。空白新会话允许首条任务进入，防止未产生第一条消息就等待日志的死锁。

## 4. 消息线协议（`<muho_msg>` / `<muho_inbox>`）与防坑规范

虽然跨窗口消息底层经 `hc` `terminal.send` 以文本形式投递，但 Muho 定义统一的轻量 XML 信封（借鉴 `hc` 原生 `<hc from="..." reach="...">` 风格），让接收方准确区分发送方权威边界与是否需要回复：

受管节点直达消息在人工 Operator 入口用原始消息 ID 对用户输入去重。Router 委派、任务验收、通知和转录中的投递副本不作为新用户输入。个人记忆的采集和召回见 [Harness 与记忆](04-harness-and-muho-skill.md)。

### 4.1 单条消息信封（`<muho_msg>`）
```xml
<muho_msg id="M-019" mission="icse27-rebuttal" from="exp_manager" relation="peer" kind="report" reply="none">
R2 消融实验已通过 exp_verifier 核验，结论见 shared/r2_results.md，看板 KB-02 已更新，可以开始起草 Section 4.3。
</muho_msg>
```
- **`id`**：审计账本消息 ID（`messages.id`），便于引用与回溯。
- **`mission`**：所属 Mission ID，防跨项目混淆。
- **`from`**：发送方逻辑身份（节点 ID 如 `exp_manager`，或外部控制面 `operator:superagent` / `operator:cli` / `user:web` / `system:watchdog`）。
- **`relation`**：发送方相对接收方的关系——`user` | `operator` | `parent` | `child` | `peer` | `system`（用于权威边界区分：`child` 视为报告而非用户指令，须核实产物后再采信）。
- **`kind`**：消息意图——`task`（委托）| `report`（进度/完工）| `request`（请示/提问）| `review`（Diff 批注）| `steer`（紧急纠偏）| `notice`（系统事件如 `AGENTS.md` 更新）。
- **`reply`**：`none`（单向通知/汇报，明确禁止回复“收到/谢谢”）或具体回复指引（如 `muho send exp_manager "<reply>"`）。关联文件路径直接在正文中提及即可，不额外冗余属性。

单个节点被删除或归档时，Server 向每个直接子 Agent 排队发送一条 `from="system:topology" relation="system" kind="notice" reply="none"` 通知，说明原父节点去向、新父节点 ID 或根节点身份，并明确无需操作或回复。连续提升只保留最新的待发通知。单独的身份通知不会拉起已停止的 Agent。纯终端只调整层级。整项 Mission 删除前的批量归档跳过通知。

### 4.2 多条排队合并投递（`<muho_inbox>`）
当目标节点处于 `working` / `blocked` 导致多条消息排队时，在目标进入 `idle` / `done` 瞬间合并为**单次 `terminal.send`** 一次性投递，避免多次唤醒空转：
```xml
<muho_inbox mission="icse27-rebuttal" count="2">
<muho_msg id="M-019" from="exp_manager" relation="peer" kind="report" reply="none">
R2 消融已核验通过（见 shared/r2_results.md），可开始写 Section 4.3。
</muho_msg>
<muho_msg id="M-020" from="user:web" relation="user" kind="review" reply="none">
[Diff Review] rebuttal.md:42 > \draft{We further evaluate...}
批注: 补上 R2 表 2 的具体提升百分比。
</muho_msg>
</muho_inbox>
```

### 4.3 三条工程防坑约束
1. **不传 `hc` `caller`**：Daemon 调用 `hc` `terminal.send` 时**省略 `caller`**，避免 `hc` 自动在 `<muho_msg>` 外再嵌套一层 `<hc from="...">...</hc>`。
2. **正文闭合标签转义**：序列化前若正文包含 `</muho_msg>` 或 `</muho_inbox>` 字面量，自动转义为 `&lt;/muho_msg&gt;` / `&lt;/muho_inbox&gt;`，防止正文提前闭合信封导致提示词注入。
3. **长消息自动溢写**：普通正文超过 2 KiB 时写入 `shared/.messages/<id>.md`，队列保存前 500 字符摘要和文件路径。带版本检查的消息在队列中保存全文。Windows 本机 Codex 投递时，溢写内容用 `muho shared read .messages/<id>.md` 引用，其余超过 512 字节的正文用 `muho context --delivery <id>` 引用。单条单行正文使用单行信封，保留发送者、关系、意图和回复指引。

## 5. 星状拓扑收敛、两档事件分发、活体待办（Live Attention）与安全首条投递（ADR-0011）
- **星状统筹为主（Hub-and-Spoke First）与废除 `idle_unreported` 催报**：
  - `muho delegate` 仅订阅 `["finished", "blocked", "error"]`，彻底移除 `idle_unreported` 双向催报；
  - 默认协作拓扑收敛为「用户 ↔ SuperAgent Router（或 Mission `dispatcher_node`）→ 隔离 Worker」星状结构，平级 Worker 之间统一以 `shared/` 文件与 `shared/kanban/` `depends_on` 依赖链交接，默认不引导平级 Worker 私下网状互聊。
- **先拉后推（Pull Before Push）与两档事件分发（Tracked Delegation Callback）**：
  - Router 处理进度询问时优先静默调用 `muho status`、`muho session read`、`muho terminal read` 与 `muho kanban ls` 链式读取事实，非下达新指令不调 `muho send` 打扰节点；
  - **档位 1（过程与瞬态噪声）** 由 Server 0-Token 确定性消化；**档位 2（`superagent_tracks` 登记的受托任务到达完工/持续异常终态）** 由 Server 批次合并后以 `<muho_event>` 信封唤醒 Router 静默核验——若需向用户汇总交付或请示则输出简明卡片，若无需打扰则仅回复 `[SILENT_ACK]` 由系统静默折叠。
  - Bot 派发指令时通过带单引号结束标记的 here-document 从标准输入传递正文。投递卡可展开查看脱敏后的实际消息正文，溢写时包含共享文件路径。关联消息送达且回合超过派发基线并达到 `target_turn` 后，才可以标记 `completed`（节点回合结束）。`unconfirmed` 单独显示，由用户核对执行情况。
- **防抖 + 状态绑定自动消解（Live Attention）**：
  - 节点进入 `blocked` 或瞬态 `error` 时先经过 **`2500ms` 入站防抖确认**，仅当持续处于异常态才落盘创建关注项并发出订阅通知，彻底过滤 TUI 瞬态闪烁；根节点/无父节点的纯进程退出（`finished`）仅通过节点列表 `stopped` 状态与 SuperAgent 档位 2 呈现，**绝不**升级为 Priority Inbox「待拍板」条目（有父 Agent 的子节点退出仍通过 `[Child Watchdog]` 通知父节点）；
  - 一旦目标节点恢复为 `working | idle | done`，或纯终端/节点由 `finished` 恢复/重启为 `live`（以及离线设备重连、漂移对齐），Server **立即将该节点名下 `open` 的状态绑定型条目（`blocked_dialog | error | machine_offline | drift`）自动置为 `resolved`（`auto_resolved = 1`）**，并同步 `cancel` 队列中尚未送达的 `system:watchdog` 告警，终结“幽灵审批残留”；唯独显式 `muho ask-human`（`need_human`）保持打开直至人工或 SuperAgent 授权答复。
- **安全首条投递**：新建 Agent 时通过启动 Prompt 或等待 `SessionStart` / 首个 `idle|done` 事件再投递首条任务，防止启动期丢消息；强制校验 `max_nodes_per_mission`（默认 16）与 `max_tree_depth`（默认 4）。
  - 支持 OSC 7501 的 Harness（`codex` / `claude` / `agy`）在终端 `status === null` 的冷启动窗口内，`DeliveryEngine` 与 `SuperAgentService` 必须延后投递（含 `--urgent`），直至收到首个 OSC 7501 状态后再注入；无 OSC 7501 的 Harness（`pi` / `opencode` / `kimi`）在启动后等待短暂稳定窗口（默认 3s）再投递。
  - 节点被归档或删除时，同步取消该节点名下所有未投递的 `pending`/`queued`/`delivering` 入站消息，避免同名恢复/重建后误投递历史遗留消息。

## 6. Router 逐条关联与重启恢复（ADR-0015 §4.1）

投递用户消息时可以在批次标识与当前输入之间插入 `<muho_history>`。这一段只在实际发送时从同来源已处理记录重建，保留原请求 ID 供查询。幂等键、当前批次覆盖范围和投递正文账本均以原始输入为准。

操作员可以直接停止 Router。Server 先持久化暂停标识，将已交给 Router 的 `sending / active` 批次记为 `interrupted`，再核对当前总控终端的身份并结束进程。暂停期间保留尚未处理的输入、节点回调及 Bot 待发委派。轮询、服务重启、迟到回执和状态跳变均不能解除暂停。手动恢复后使用新会话处理排队项，中断的批次留在历史中。已经在执行的 Agent Node 独立运行。

结算回调可以核验进度、验收和报告，禁止通过普通 `send` 生成新委派再唤醒自己。实际误派退回仍走受控的原卡改派路径。

- Server 在同一 SQLite 事务内保存用户条目与待发提示。用户输入先于回调分批投递，每批至多 32 条。写入终端前持久化 `sending` 和 `[muho_batch id=…]`，确认启动后记录 `active` 与目标回合。转录以原批次标记及回答中的 `[reply_to=…]` 关联，多条来源保存在 `meta.origin_entry_ids`。单条活动提示可省略回答标签。委派和回答分别与对应提示的覆盖标记一起提交。
- 回合结束后，已覆盖的提示转为 `processed`。未覆盖项与明确拒收项重新排队，累计三次后转为 `failed` 并在时间线说明原因。重启恢复排队项并核对活动批次。写入中断、回执不明或 `started=false` 的提示进入 `unconfirmed`，通过 Router 转录的批次标记核对。节点侧按绑定 Session 的用户信封与 `message_id` 核对，缺少证据时保留待核实状态。
- AGY Router 新会话按本机转录中用户输入的批次标记绑定，恢复时按已绑定的 Session 查找。终端进入 `done` 或 `idle` 后，Server 最多再等约 2.5 秒核对转录。若仍缺少该批次的回答，未覆盖的提示进入 `unconfirmed`，避免重复执行。迟到的回答按原批次和输入 ID 回填对话流。仅含思考内容的步骤不计为回答。
- 有批次标记的转录以每次用户输入划分归属。手动终端输入结束前一批次的关联。工具旁白与面向回调的 `[SILENT_ACK]` 均不能单独确认用户请求。用户直接引用已退出队列且仍待分类的补充要求时，同一事务将待判定记录转给这次追问，保留原任务的验收限制。
- 每项委派对应独立 track。消息送达、Session 匹配、回合越过基线且满足 `target_turn` 后，Server 在同一事务内更新投递卡、结算跟踪、保存事件和待发回调。按 track、原因和回合去重。`blocked_confirmed` 只产生等待提醒，跟踪仍为 `watching`。关闭主动回调时继续记录回合结束。
- 每个 `<muho_event>` 项携带 `event_id`、全部输入 ID、track、消息、Session 和回合信息。Server 入队和发出前分别查找引用原输入或回执的后续要求。Router 逐项核验，未覆盖新增要求时只报告进展。回调重试只重发对应事件。投递卡的 `completed` 表示节点回合已结束，任务验收由后续轮次处理。

## 7. 版本绑定投递（ADR-0015 §3）

Server 将 `check` 与消息正文一同持久化，只从内部调用取得该字段。审核通知绑定卡、版本、审核请求和会话。调度唤醒与移交绑定具体候选集合和 Dispatcher 会话。派单绑定认领 ID、目标节点及会话。受控消息正文保存在队列，避免可编辑的 Shared Space 改写授权内容。每次 `terminal.send` 前，在目标锁内完成状态重读后逐条复核，淘汰过期项并记录取消原因。同批其他有效消息继续投递。

`needs_human` 创建带卡号的 `need_human`。原版记录绑定 Inbox ID。答复仅在同一审核会话有效，第一次有效答复回到原卡并产生新的审核请求，旧请求失效。授权由 Operator 另行确认。Dispatcher 的自由发送与带任务的审核节点派生受限，自动工作通过看板认领。直接用户委托由 Router 校验原始输入后使用 Server 内部认领入口。

## 8. 飞书私聊（ADR-0015 §5）

在飞书自建应用中启用机器人，申请单聊接收 `im:message.p2p_msg:readonly` 和应用发送 `im:message:send_as_bot`。选择长连接事件订阅，在连接建立后保存 `im.message.receive_v1` 订阅并发布到指定操作者。一个应用由一个 Muho Server 接收。

在运行 Server 的主机上准备 `$MUHO_HOME/feishu.json`，文件属于运行 Server 的用户，权限为 `0600`。用该应用下操作者的 Open ID、对应租户和应用凭据替换占位符。保存在同目录私有临时文件后原子改名，重启 Server 生效。配置只由 Server 读取，避免把凭据放入命令行、环境变量或 Mission 文件。

```json
{
  "enabled": true,
  "app_id": "cli_REPLACE",
  "tenant_key": "REPLACE",
  "open_id": "ou_REPLACE",
  "app_secret": "<App Secret>"
}
```

文件缺失或 `enabled: false` 时关闭。文件损坏、软链、属主或权限不符时显示配置错误。设置 → SuperAgent 路由 → 飞书私聊可查看和刷新连接状态。异步核验依赖「委派收敛主动汇报」开启。

1. Server 启动单个官方 SDK `WSClient`，由 SDK 重连，关闭时中止请求并释放连接。核对事件、应用、租户、发送者租户、用户 Open ID、私聊范围、消息类型及 JSON 文本后，首条有效输入固定 `chat_id`。群聊、机器人、越界来源和无法定位的引用丢弃。
2. 以 `feishu:<绑定摘要>` 为 `source`、平台 `message_id` 为 `idempotencyKey`，将原消息、派发回执或核验结果的引用解析为 `replyToId`。优先使用 `parent_id`，缺失时使用 `root_id`。调用同一个 `sendUserMessage`，映射与待处理提示提交后即可确认平台事件。引用请示直接进入 Inbox 决议路径。
3. 派发回执只包含 Mission 与 Node 定位信息。普通回答要求转录中存在批次标记和显式回答标签。任务结论由 Server 在 `task verify` 验收事务中创建并登记待发记录，按轮次去重。发送前复查验收条目、当前轮次和需求版本。遇到待分类的补充时暂缓该条，版本过期则撤回。所有来源都须属于同一绑定，续办时只引用本轮发起消息。工具、旁白、静默确认、受阻回调和混合来源回答留在工作台。使用 `im.message.reply` 引用原消息，确认返回私聊和平台 ID 后记录映射。超长内容引导到工作台。
4. `ask-human` 必须来自已认证节点，且能唯一定位当前 Session 中有投递凭证的单来源委派。混合投递、已接管或缺少证据时在工作台处理。外发标题、问题和选项，引用答复时复核当前条目版本，以 `user:feishu` 调用 `resolveInboxItem`。工作台与飞书先提交者生效，关闭结果回到原私聊。原生弹窗仅发送终端引导，节点恢复后解除。
5. 外发状态为 `queued`、`sent`、`cancelled` 或 `unconfirmed`。发出前持久化平台 UUID 和下次尝试时间。重启按同一绑定继续队列，仅重试回报。首次尝试后 55 分钟内复用同一 UUID 退避重试，超窗或时钟回退时转待核实，操作者可对照工作台与飞书记录。换绑隔离旧队列。

## 9. 任务级回报与续办（ADR-0015）

直接委托由 Server 复用 Scheduler 的认领和受控投递，在同一 SQLite 事务登记消息、任务轮次的投递关联和 Router 跟踪项。引用待判定时暂缓该任务的排队消息，其他任务可继续。改向前核实已送达的进度，未送达的旧消息撤回。点名忙节点经普通 FIFO 排队。支持 `muho kanban return` 由本次执行者附原因和已做操作退回，回调携带轮次供重新分配。

M1 回调携带 roundId、cardId 和要求，实际发送时追加 latest_task。完成回调只触发核验，其自由文本回复折叠。Router 核实卡片、会话、最新补充和验证结果后，verify 在卡片事务中持久化结论与可见的 assistant 条目，并按原始来源发布。progress 记录进度，下一回合继续跟踪。可唯一归属的 Inbox 答复按实际投递回合继续检查，多任务同节点时请在请示标题写明卡号。
