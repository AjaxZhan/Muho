---
version: v1.0
status: draft
implements: [FR-01, FR-05]
related_adrs: [0001, 0003]
diagram: ../diagrams/03-reconcile-state-machine.html
---

# 02 · `hc-core` 桥接、Reconcile 状态机与安全 Turn Diff（v1.0）

本模块基于实机 **`hc 0.1.23`（OpenRPC 1.3.2，36 个原生方法）** 制定。

## 1. Framed 长连接与 `CREDIT` 流控（`packages/hc-client`）
1. **握手与帧复用**：Daemon 拉起 `hc connect` 子进程，先以行分隔 JSON-RPC 发送 `hello({ framed: true, generation: 1, features: [...] })` 进入二进制帧复用模式。每帧采用 **9 字节小端帧头** `[channel: u32 LE][kind: u8][len: u32 LE]` + `payload`：
   - `kind = 0 (DATA)`：`channel 0` 为单帧完整 JSON-RPC 2.0 消息（不含末尾 `\n`）；`events.subscribe` 通道为 `\n` 分隔 JSON-RPC 通知行；`terminal.attach` 通道为原始 PTY 字节流。
   - `kind = 1 (CREDIT)`：`u32 LE` 已消费字节数；`kind = 2 (CLOSE)`：关闭通道（core 下行可携带 JSON reason）；`kind = 3 (RESIZE)`：`u16 LE cols + u16 LE rows`；`kind = 4 (FOCUS)`：`u8 (0 | 1)`；`kind = 5 (FACTS)`：JSON 显示属性；`kind = 6 (AUTOMATIC_INPUT)`：终端自动应答字节（仅当 `AttachResult.automatic_input === true` 时使用，否则回退 `DATA`）。
2. **`CREDIT` 自动补给环**：`terminal.attach` 与 `events.subscribe` 返回 `channel: uint32` 并受 `CREDIT` 窗口控制。客户端为每个 channel 维护 `256 KiB` 窗口，消费达 50% 立即回发 `CREDIT`；浏览器 WebSocket 消费慢时暂停补给实施背压，防止 OOM 或流卡死。
3. **重连监督与 `seq` 去重**：`hc connect` 断连后指数退避重启并重新 `events.subscribe`（活跃 PTY 以 `resumed: true` 重连）；收到 `missed` 通知时用随附 snapshot 替换内存表并丢弃 `seq <= snapshot.seq` 的旧事件。
   - 恢复订阅或 PTY 时 RPC 超时会关闭本轮连接，按退避计划重试仍在使用的句柄。明确的永久拒绝只关闭对应流，主动关闭后终止重连。
4. **实机线协议对齐**：`file.write` 底层 `data` 必须为 base64（TypeScript 客户端层默认接受 UTF-8 字符串或 `Uint8Array` 并透明编码）；`terminal.run` 初始尺寸序列化为 `size: { cols, rows }` 且 `on === "local"` 时省略 `on`；`terminal.send` 省略 `caller` 且其返回的 `SendResult.status` 为状态词字符串（`HcNodeStatus | null`）；所有结构化错误通过 `HcRpcError.kind`（映射 `error.data.kind`）暴露。
5. **Windows 上的 Codex 补交**：在投递引擎确认原草稿后，通过同一条连接调用一次 `terminal.keys({ terminal, keys: ["right", "enter"] })`。按键回执仅表示写入，启动结果另由 `terminal.get` 核验。

## 2. 受管节点启动契约与标签体系
- **核心启动参数**：`no_notify: true`（关闭裸父通知）、`outlive_parent: true`（父重启不杀子）、`keep: true`（OSC 7577 断线原地恢复）、`on: machine`（`local` 时省略）。
- **逻辑父节点真值**：`hc` 原生 `Terminal.parent` 仅在启动时写入不可变且仅支持同机目标（`terminal.run` 仅当父节点在同一机器且存活时传入剥离 `<machine>/` 前缀后的原生 `parent`，跨机时省略原生 `parent` 避免远端 `hc-core` 报 `not_found`），故以 `muho.parent=<parent_node_id>` label（可经 `terminal.label` 热更新；根节点在 `terminal.run` 时省略，热更新为根节点时传 `muho.parent=""` 触发删除）+ SQLite/`mission.yaml` 为唯一真值，跨机父/祖先节点始终保有完整的子树管理权限（`spawn-terminal --replace` / `terminal restart|rm` / `node archive`）。
- **标准 Labels**：`muho.managed=1`、`muho.mission=<id>`、`muho.node=<nid>`、`muho.parent=<pid>`（非根时）、`muho.space=<space>`、`muho.tag=<tag>`、`where=<space> / <tag>:<nid>`。
- **Herdr App 原生 Space/Tab 双向同步（`doc.get` / `doc.set` `"herdr-app"`）**：Herdr 桌面端通过各机器 `hc-core` 内的 `"herdr-app"` 文档驱动侧边栏 Spaces/Tabs 列表，而不仅扫描裸终端。Muho 在派生/重启受管节点与全局总控终端时，通过 `HerdrSpaceSyncService` 以乐观锁 CAS 写入对应机器的 `"herdr-app"` 文档（复用同名 Space 或自动新建命名 Space，重启时原地替换终端地址避免遗留死标签，删除并终止终端时同步清理空 Tab/Space）并同步 `herdr.space` / `herdr.tab` / `herdr.seen` 标签；Daemon 启动时自动补录已运行但尚未写入文档的受管终端。
- **已有终端无损接入（`ownership: adopted`）**：接入现存 `hc` 终端（含 Herdr Space 中已运行的 Codex / Claude / Agy / Pi / OpenCode / Kimi Agent 会话或 `bun` / `npm run dev` / `uvicorn` 普通终端）时，自动根据 `status.app` 与 `foreground` 识别运行中的 Agent 客户端及真实 `foreground.cwd`，支持按父子拓扑顺序原子批量接入；仅经 `terminal.label` 叠加 `muho.*` + `muho.ownership=adopted`，**绝不覆写已有的 `herdr.space` / `herdr.tab` / `herdr.seen` / `where`**。对已接入的 Agent 会话，Daemon 自动落盘受限权限的 `$MUHO_HOME/node-env/<mission>/<node>.env`（配合 `muho --as <mission>/<node>` 与可选 `--bootstrap` 非打断通知，无需重启原进程即可按受管 Node 身份协作）；解绑、归档或删除 Mission 时默认仅剥离 `muho.*` 标签（保留原进程继续运行），且 Reconciler 拒绝跨 Mission 抢占已归属其他 Mission 的活终端。

## 3. Worktree 生命周期与子节点路径继承
- 新开、恢复和 Reconcile 重建节点时，按当前 `workspace.path`、隔离方式和继承关系解析启动目录。本机展开 `~` 和相对路径。启动成功后将传入 `terminal.run.cwd` 的路径回写到 `effective_workspace_path`，同一轮启动的子节点可直接继承该路径。
- 节点开启 `isolation: git-worktree` 时，经 `hc machine.exec` 在 `<repo>/.muho-worktrees/<mission_id>/<node_id>` 创建独立 worktree（并登记 `.git/info/exclude` 防污染 `git status`），持久化为 **`effective_workspace_path`**。
- 纯 Terminal 子节点（如 `exp_runner_r2`）默认启用 `workspace.inherit_from: <parent_node_id>`，直接落在父节点的 `effective_workspace_path` 内运行训练，避免误跑未修改的主仓库。

## 4. 六态 Topology Reconciler 与 Machine Health
| 状态 | 判定条件 | 策略与动作 |
| :--- | :--- | :--- |
| **`synced`** | 声明与 `hc` 活终端坐标、标签一致 | 绿色已对齐 |
| **`missing`** | `mission.yaml` 有、`hc` 无 | 按拓扑先父后子启动。已绑定节点按 SQLite 当前主会话恢复，尚无 ID 时新建，回填 `hc.address` |
| **`stopped`** | 终端退出/丢失，或 **Agent Node 的 `keep: true` 终端重启后退化为裸 Shell**（`status === null` 且 `foreground` 为交互式 Shell，避开启动宽限期） | 诚实标为 `stopped`（`agent_lost_reason: shell_fallback`），绝不假报 `idle / 已对齐`；点击进入 Agent Node、后台 `DeliveryEngine` 投递前或一键对齐时，销毁旧裸 Shell 并原坐标重建 `--resume`（含失败熔断与 Pure Terminal 免疫） |
| **`drifted`** | 配置与运行态不一致 | **热变更**（`parent`/`tag`/`space`）调 `terminal.label` 零重启对齐；**冷变更**（`workspace`/`model`）需用户确认重启 |
| **`machine_offline`** | `hc machine.list()` 报告 `needs_login` / `unreachable` | **绝不标为 `stopped`**！暂停投递与镜像，向 Priority Inbox 推送 `hc machine login <m>` 卡片，机器恢复后自动重连隧道 |
| **`orphaned`** | `hc` 有带 `muho.mission` 标签的活终端但 yaml 已删 | 绝不静默误杀，提供【收编回 yaml】或【终止】 |

### 4.1 空闲进程回收

Server 每分钟检查活跃 Mission 中由 Muho 启动、支持原生恢复且可靠上报 OSC 7501 的 Agent（Codex、AGY、Claude）。自首次观察到终端没有 Muho PTY 连接且原生状态为 `idle` 或 `done` 开始计时。出现工作、阻塞、终端接入、回合变化或会话切换时重新计时。Server 重启后重新观察尚在运行的节点。

满两小时后在会话锁中核验原生主会话、地址、标签、应用、回合和状态。跳过常驻 Dispatcher、接管、中断、活动任务、未决 Inbox、排队消息和待核实投递。核验失败时保留进程。回收成功记录 `node.idle_released`，节点沿用 `stopped`，常规 Reconcile 和新增节点都跳过已回收的进程。打开节点或投递实际工作时通过 `ensure-alive` 按原会话恢复，并发恢复共用一次启动。

## 5. 捕获未跟踪文件的安全 Turn Diff 快照
`git stash create` 会丢弃新建未跟踪文件（如新建的 `rebuttal.md`）。Muho 改用**隔离临时索引 + 大文件过滤**：
- 在节点启动时记录 `refs/muho/<m>/<n>/base`；每次 `hc` 推送 `Terminal.turn` 递增时，经 `machine.exec` 以 `GIT_INDEX_FILE=/tmp/muho-idx-...` 执行 `git read-tree HEAD` + 排除 `*.pt / *.pth / *.ckpt / *.safetensors / >5MB` 的 `git add -A` + `git write-tree`，写入 `refs/muho/<m>/<n>/turn-<N>`。
- **Last Turn Diff**：`git diff turn-<N-1> turn-<N>`；**Task 全量 Diff**：`git diff base <live_temp_tree>`；非 Git 目录按需使用 `~/.muho-shadow/<m>/<n>.git` 轻量 Shadow Git。
- **Web PTY 实时查看**：调用 `terminal.attach({ terminal, cols, rows, history: 500, observe, resize_notifications: true })`（**`history` 为整数行数**）；多浏览器 Tab 默认 `observe: true` 只读观察，点击“接管输入”切换唯一控制权，杜绝多端 `RESIZE` 打架。

## 6. 断网与电脑休眠中断观测（ADR-0007，不造平行状态机）
- 严守 `GLOSSARY.md` 不修改 `hc-core` 原生 5 态 `hc_status`；Daemon 通过 `Connectivity & Sleep Monitor`（5s 单调时钟跳变 >30s 判 `system.wake` + `hc machine.list()` 恢复 + 连通性探活）识别瞬态中断。
- 当节点处于活跃执行回合且出现瞬态断流/限流错误（`ECONNRESET` / `ETIMEDOUT` / `stream disconnected` / `502` / `503` / `429`）或休眠窗口停滞时，在 `nodes` 辅助字段记录 `interrupt_reason = 'network_or_sleep'` 与 `auto_resume_attempts`。
- 若 Mission 开启 `recovery.auto_resume: true`（独立于 `scheduler` 生效），网络恢复后按是否启用 `dispatcher_node` 路由至 `dispatcher_node` 或由 Daemon 直发 `<muho_msg from="system:recovery">`，超限升级 Priority Inbox。
