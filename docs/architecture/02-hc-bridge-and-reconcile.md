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
1. **握手与帧复用**：Daemon 拉起 `hc connect` 子进程，发送 `hello({ framed: true, features: [...] })` 进入二进制帧复用模式（`DATA`、`RESIZE`、`FOCUS`、`FACTS`、`CREDIT`、`CLOSE`、`AUTOMATIC_INPUT`）。
2. **`CREDIT` 自动补给环**：`terminal.attach` 与 `events.subscribe` 返回 `channel: uint32` 并受 `CREDIT` 窗口控制。客户端为每个 channel 维护 `256 KiB` 窗口，消费达 50% 立即回发 `CREDIT`；浏览器 WebSocket 消费慢时暂停补给实施背压，防止 OOM 或流卡死。
3. **重连监督与 `seq` 去重**：`hc connect` 断连后指数退避重启并重新 `events.subscribe`（活跃 PTY 以 `resumed: true` 重连）；收到 `missed` 通知时用随附 snapshot 替换内存表并丢弃 `seq <= snapshot.seq` 的旧事件。

## 2. 受管节点启动契约与标签体系
- **核心启动参数**：`no_notify: true`（关闭裸父通知）、`outlive_parent: true`（父重启不杀子）、`keep: true`（OSC 7577 断线原地恢复）、`on: machine`（`local` 时省略）。
- **逻辑父节点真值**：`hc` 原生 `Terminal.parent` 仅在启动时写入不可变，故以 `muho.parent=<parent_node_id>` label（可经 `terminal.label` 热更新）+ SQLite/`mission.yaml` 为唯一真值。
- **标准 Labels**：`muho.managed=1`、`muho.mission=<id>`、`muho.node=<nid>`、`muho.parent=<pid>`、`muho.space=<space>`、`muho.tag=<tag>`、`where=<space> / <tag>:<nid>`。

## 3. Worktree 生命周期与子节点路径继承
- 节点开启 `isolation: git-worktree` 时，经 `hc machine.exec` 在 `<repo>/.muho-worktrees/<mission_id>/<node_id>` 创建独立 worktree（并登记 `.git/info/exclude` 防污染 `git status`），持久化为 **`effective_workspace_path`**。
- 纯 Terminal 子节点（如 `exp_runner_r2`）默认启用 `workspace.inherit_from: <parent_node_id>`，直接落在父节点的 `effective_workspace_path` 内运行训练，避免误跑未修改的主仓库。

## 4. 六态 Topology Reconciler 与 Machine Health
| 状态 | 判定条件 | 策略与动作 |
| :--- | :--- | :--- |
| **`synced`** | 声明与 `hc` 活终端坐标、标签一致 | 绿色已对齐 |
| **`missing`** | `mission.yaml` 有、`hc` 无 | 按拓扑先父后子调用 `terminal.run` 创建并回填 `hc.address` |
| **`stopped`** | 终端退出/丢失（且所在机器在线） | 提示漂移；一键对齐时原坐标重建并按 `session_id` `--resume` |
| **`drifted`** | 配置与运行态不一致 | **热变更**（`parent`/`tag`/`space`）调 `terminal.label` 零重启对齐；**冷变更**（`workspace`/`model`）需用户确认重启 |
| **`machine_offline`** | `hc machine.list()` 报告 `needs_login` / `unreachable` | **绝不标为 `stopped`**！暂停投递与镜像，向 Priority Inbox 推送 `hc machine login <m>` 卡片，机器恢复后自动重连隧道 |
| **`orphaned`** | `hc` 有带 `muho.mission` 标签的活终端但 yaml 已删 | 绝不静默误杀，提供【收编回 yaml】或【终止】 |

## 5. 捕获未跟踪文件的安全 Turn Diff 快照
`git stash create` 会丢弃新建未跟踪文件（如新建的 `rebuttal.md`）。Muho 改用**隔离临时索引 + 大文件过滤**：
- 在节点启动时记录 `refs/muho/<m>/<n>/base`；每次 `hc` 推送 `Terminal.turn` 递增时，经 `machine.exec` 以 `GIT_INDEX_FILE=/tmp/muho-idx-...` 执行 `git read-tree HEAD` + 排除 `*.pt / *.pth / *.ckpt / *.safetensors / >5MB` 的 `git add -A` + `git write-tree`，写入 `refs/muho/<m>/<n>/turn-<N>`。
- **Last Turn Diff**：`git diff turn-<N-1> turn-<N>`；**Task 全量 Diff**：`git diff base <live_temp_tree>`；非 Git 目录按需使用 `~/.muho-shadow/<m>/<n>.git` 轻量 Shadow Git。
- **Web PTY 实时查看**：调用 `terminal.attach({ terminal, cols, rows, history: 500, observe, resize_notifications: true })`（**`history` 为整数行数**）；多浏览器 Tab 默认 `observe: true` 只读观察，点击“接管输入”切换唯一控制权，杜绝多端 `RESIZE` 打架。
