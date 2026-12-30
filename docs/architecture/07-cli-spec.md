---
version: v1.0
status: draft
implements: [FR-01, FR-02, FR-03, FR-04, FR-06]
related_adrs: [0001, 0005, 0006, 0009, 0010, 0011, 0014, 0015]
---

# 07 · 统一 `muho` CLI 语法与协议规范（v1.0）

> 依据 [ADR-0006](../adr/0006-unified-cli-over-mcp-in-v1.md)，`muho` CLI 是人类、打开在 Mission `root_path` 的 Meta Agent、以及所有本地/远端受管节点的**唯一统一命令行接口**；所有写操作均经中心 Muho Daemon REST API 执行并强制落盘审计。

---

## 1. 双运行模式与上下文自动推断

Windows 使用 `%USERPROFILE%\.muho` 或 `MUHO_HOME` 保存本机配置。独立版的 `web-dist` 与 `muho.exe` 同目录。Windows 下 `muho server install-service --write` 写入当前用户的 `register-muho-server.ps1`，按输出指引执行脚本后在用户登录时启动 Server。Windows OpenSSH 的 CLI 转发随调用进程退出而关闭。

CLI 启动时自动判定调用身份，避免每次重复传参：

| 模式 | 判定条件 | 鉴权与目标端点 | 权限范围 |
| :--- | :--- | :--- | :--- |
| **Node 模式（受管节点）** | 存在环境变量 `MUHO_NODE_TOKEN`，或非受管环境显式传入 `--as <mission>/<node>` 加载 `$MUHO_HOME/node-env/<mission>/<node>.env`（已有 `MUHO_NODE_TOKEN` 时禁止 `--as` 冒充其他节点） | `Authorization: Bearer $MUHO_NODE_TOKEN` → `/api/agent/*` | 仅限所属 `MUHO_MISSION` 的协作原语（Group B + `muho node archive`）；`muho --help` 自动隐藏 Group A 管理命令，调用运维管理命令返回退出码 `4 (forbidden)` |
| **Operator 模式（人类 / 全局 SuperAgent / Meta Agent）** | 无 `MUHO_NODE_TOKEN` | 读取 `$MUHO_HOME/daemon.json` Local Token（或 `servers.yaml` `client_token`）→ `/api/ui/*` | 全量 Mission/拓扑运维（Group A）+ 跨节点协作（Group B），发送消息时 `from="operator:superagent"`（SuperAgent 会话内）或 `from="operator:cli"` |

- **子命令级 `--help`**：任意命令均支持 `muho <command> [--help|-h]` 与 `muho <command> <subcommand> --help`（如 `muho delegate --help`、`muho kanban upsert --help`、`muho spawn-terminal --help`），直接输出完整参数与合法枚举值，避免试错调用产生副作用。

### Mission ID 自动推断顺序（Operator 模式）
1. 显式参数 `-m, --mission <id>`；
2. 环境变量 `MUHO_MISSION`；
3. **当前工作目录自动识别**：若 `cwd` 位于 `.muho/missions/<id>/` 及其子目录内（向上找到 `mission.yaml`），自动锁定该 `<id>`——打开在 Mission `root_path` 的 Meta Agent 敲命令**全程免写 `-m`**。

### Hub / Server 连接解析优先级
- **Node 模式（`MUHO_NODE_TOKEN` 存在）**：严格忽略 `--server`、`MUHO_SERVER` 与 `servers.yaml`，仅按 `MUHO_HUB_SOCK` → `MUHO_HUB_URL` → `daemon.json` → `hc-relay` 回连所属控制面。
- **Operator 模式（ADR-0010）**：`--server / -S <id>` → `MUHO_SERVER` → `$MUHO_HOME/servers.yaml` 的 `active_server`（`ssh-tunnel` 优先复用经 PID 探活校验的 `$MUHO_HOME/tunnels.json`，否则按需建立 `ControlMaster` 转发；`direct` 直连并带 `client_token`）→ 本机 `$MUHO_HOME/daemon.json`。

---

## 2. 输入管道、输出格式与错误契约

- **双态输出**：输出到 TTY 时打印简洁人类可读摘要/表格；被管道捕获或传 `--json` 时输出单行/紧凑 JSON（与 `hc` 习惯一致）。
- **长文本标准输入 `-`**：凡接受 `<message | ->`、`<content | ->`、`<task | ->` 的命令，传入 `-` 即从 `stdin` 读取全文，彻底避免 Shell 引号转义出错。
- **统一错误格式（`stderr`）**：
  ```json
  { "error": { "kind": "rate_limited", "message": "edge exp_manager->writer exceeded 6 msgs/5m", "hint": "Consolidate updates or call `muho ask-human`" } }
  ```
- **标准退出码**：
  `0` 成功 · `2` 参数错误 · `3` 资源不存在 · `4` 权限/作用域拒绝 · `5` 版本/并发冲突 · `6` 频控/熔断触发 · `7` Daemon 不可达 · `8` 远端 `hc` 机器离线（`machine_offline`）。
- **抗压缩状态页脚（Node 模式）**：JSON 响应附带 `_state: { mission, node, parent, open_cards }`；文本模式末行打印 `[muho_state: mission=... node=... parent=... open_cards=...]`。

---

## 3. Group A：Daemon、Mission 与拓扑管理（Operator 模式）

```text
# 守护进程、多 Server 上下文与系统更新（Operator-Only，全局支持 --server / -S <id>）
muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--web-dist <dir>] [--headless] [--allow-insecure-bind] [--allow-insecure-http] [--display-name <name>]
muho server ls | use <id> | rm <id>              # 查看 / 切换 / 移除 Server Profile（$MUHO_HOME/servers.yaml）
muho server add <id> (--ssh-host <host> [--remote-port 3721] | --pair <muho-pair://...> | --url <url> --token <tok>) [--name <n>] [--use]
muho server info | pair [--public-url <url>] [--tls-sha256 <hex>] | install-service [--write]
muho server token ls | create --name <name> [--client-machine-id <m>] | revoke <token_id>
muho port listening|ls [--machine <m>] [--json]  # 扫描目标 Server 或下游执行机的回环监听端口（ADR-0014）
muho port forward <remote_port> [--local <p>] [--machine <m>] [--json] # 前台将远端 Server（Layer 2）或下游执行机（Layer 3）回环端口转发至本机 http://localhost:<p>
muho daemon status | restart                     # 查看 Daemon 状态 / 无感重启（不中断 hc 终端）
muho update [--check] [--force] [--restart]      # 检测或从 AjaxZhan/muho GitHub Releases 校验安装更新
muho version                                     # 查看 CLI / Daemon / hc-core 版本信息

# Mission 生命周期
muho mission create <id> [--name <name>] [--template general|research] [--bg <text | ->]
muho mission create --from-file <mission.yaml>    # 从文件读取 mission.template，缺省 general。与 --template 互斥
muho mission ls [--archived]                     # 默认列出未归档 Mission，--archived 仅列出归档
muho mission archive <id>                       # 人工 Operator，保留节点和运行中终端，暂停调度与自动续跑
muho mission restore <id>                       # 人工 Operator，恢复原状态与配置
muho mission show [-m <id>]
muho mission edit [-m <id>] [--name <name>] [--template general|research] [--bg <text | ->] [--scheduler-enabled true|false] \
  [--max-concurrent <n>] [--recovery-auto-resume true|false] [--max-resume-attempts <n>] [--notify-nodes]
muho mission rm <id> [--keep-terminals] [--no-archive-sessions] [--purge-files]

# 全局模型目录（继承用户原生 Provider）
muho models ls
muho models add <id> --client codex|claude|agy|pi|opencode|kimi|omp|mcode --model <model_name> --effort low|medium|high --desc <text>
muho models rm <id>

# 顶层设备管理与全局 Skill 精选同步（ADR-0009）
muho machine ls [--refresh]                      # 查看所有 hc 设备在线态、已安装 Harness 与 Skill 同步摘要
muho machine add [target] [--via <cmd>] [--name <n>] [--session <s>] [--temp] [--install] [--no-sync]
muho machine connect <machine>                   # 重连远端 hc 设备
muho machine rename <machine> <new_name> [--no-update-refs]
muho machine update-hc <machine>                 # 将本机 hc 推送并重启远端 hc（已有终端不断开）
muho machine rm <machine> [--force]              # 从 hc 清单移除设备（不终止远端终端；有节点引用时需 --force）
muho machine info <machine> [--refresh] [--limit <n>] # 查看设备实时硬件、GPU 与进程遥测
muho skill ls [--refresh]                        # 列出托管全局 Skill 与各设备同步状态
muho skill add <git-url-or-local-path> [--subpath <dir>] [--ref <branch>] [--name <id>] [--overwrite] [--no-sync]
muho skill update [skill_id] [--no-sync]         # 从上游 Git 拉取更新并增量重推
muho skill sync [--machine <m>] [--skill <id>] [--force]
muho skill rm <skill_id> [--no-sync]             # 移除托管 Skill 并安全清理各设备缓存与软链接

# 会话级归档与多 Harness 恢复（ADR-0008）
muho node archive <node_id> [-m <id>] [--title <title>] [--summary <text>] [--tag <t>]... [--drop-worktree]
muho archive ls [-m <id> | --all] [--q <keyword>] [--client codex|claude|agy|pi|opencode|kimi|omp|mcode] [--tag <t>]
muho archive show <archive_id> [--tail 20]
muho archive restore <archive_id> [--mission <id>] [--node-id <new_id>] [--parent <pid>] \
  [--machine <m>] [--workspace <path>] [--client <c>] [--fallback-bootstrap]

# 动态节点树管理（所有变更原子写回 mission.yaml 并保留注释）
muho node add <node_id> [-m <id>] \
  --machine <hc_machine> --workspace <path> \
  [--name <display_name>] [--parent <parent_node_id>] [--space <hc_space>] [--tag <hc_tag>] \
  [--client codex|claude|agy|pi|opencode|kimi|omp|mcode|none] [--model <model>] [--effort low|medium|high] \
  [--worktree] [--inherit-workspace] [--role <role>] [--desc <desc>] [--spawn-machines self|all|m1,m2]

muho node ls [-m <id>]
muho node edit <node_id> [-m <id>] [--name <display_name|none>] [--parent <pid|none>] [--role <role>] [--desc <desc>] [--space <s>] [--tag <t>] [--workspace <path>] [--restart]
muho node adopt <hc_address> [node_id] [-m <id>] [--parent <pid>] [--client auto|codex|claude|agy|pi|opencode|kimi|omp|mcode|none] [--role <role>] [--node-role normal|dispatcher|review] [--workspace <path>] [--space <s>] [--tag <t>] [--desc <desc>] [--bootstrap]
muho node adopt --plan <file | -> [-m <id>] [--bootstrap]             # 按 JSON 拓扑规划原子批量无损接入多个 Herdr/hc 终端（自动拓扑排序父子节点）
muho node adopt --space <space> [--machine <m>] [--tag <query>]... [-m <id>] [--parent <pid>] [--client auto|...|none] [--bootstrap]
muho node rm <node_id> [-m <id>] [--kill-terminal]
muho node resume <node_id> [-m <id>]              # 原坐标重建并 --resume 复活
muho node attach <node_id> [-m <id>] [--observe] # 本地终端直连 hc attach
muho hc ls [--machine <m>] [--space <s>] [--tag <query>] [--unmanaged] # 发现可接入的现有活跃 hc 终端（含自动识别的 Agent 客户端与前景 cwd）
muho hc check-update [--force] | update [--version <X.Y.Z>] [--sync-remotes] | restart # 检测/更新/重启本机与远端 hc-core（运行中终端不中断）

# 拓扑对齐、同步与全局状态
muho reconcile [-m <id>] [--dry-run]             # 默认 --dry-run 预览；或 --apply 执行对齐
muho sync [-m <id>] [--push-cli]                 # 差量同步薄客户端、全局 Skill 与 AGENTS.md
muho status [-m <id>]                            # 节点树实时状态、排队数、漂移与 Inbox 概览

# Live Attention / Inbox 处理与排队消息撤回（ADR-0011）
muho inbox ls [-m <id> | --all-missions] [--all]
muho inbox resolve <item_id> <reply | -> [-m <id>]
muho message cancel <message_id> [-m <id>]       # 撤回尚处于 pending/queued 未写入目标 PTY 的消息

# 全局常驻 SuperAgent 控制与历史按 ID 链式召回（Operator-Only，ADR-0011）
muho superagent status                           # 查看 SuperAgent 底层 Harness、活跃 session_id、当前 Epoch 轮数与跟进中任务数
muho superagent send <message | -> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>]
muho superagent history [--search <query>] [--around <entry_id>] [--recent <n>]  # 跨 Epoch 按 ID/引用链检索自身历史对话与派单上下文
muho superagent rotate [--summary <text | ->]    # 空闲时提前切换会话，只有显式传入 --summary 才追加 MEMORY.md，历史自动接续
```

---

`muho node rm`、`muho terminal rm` 和 `muho node archive` 将直接子节点提升到被移除节点所在层级。每个直接子 Agent 收到一条免操作、免回复的身份通知。移除根节点时，直接子节点各自成为根节点。

### Router 关联参数（ADR-0015）

Operator 使用 `muho superagent status --json` 可查看 `feishu.state`、待回传与待核实数量。绑定由 [Muho Server 本地配置](03-comm-mcp-and-tunnel.md#8-飞书私聊adr-0015-5) 管理。受管节点通过 `muho ask-human` 请求决定，标题、问题与选项可能回到原飞书私聊，应省略工具轨迹与凭据。Server 统一处理引用和单次决议。

`muho superagent send` 的 `--reply-to` 引用原条目，重试同一输入时复用 `--idempotency-key`。回执提供稳定的 `entry_id` 与 `prompt_status`。Router 在 `MUHO_SUPERAGENT=1` 的 Operator 环境下对每个动作重复传入 `--origin-entry-id <entry_id>`，例如：

```sh
muho send dev - -m demo --origin-entry-id SAE-A --origin-entry-id SAE-C --idempotency-key check-layout <<'MUHO_TASK'
验证 50 个节点及窄窗口场景。
MUHO_TASK
```

派发时可在唯一活动输入下省略来源。重试同一动作时复用相同的来源集合和动作键。省略动作键时按目标、正文和发送选项去重。若确需重复同一条指令，使用新的动作键。受管 Node 模式拒绝这些 Router 参数。

## 4. Group B：跨节点协作原语（Operator / Meta Agent 与受管 Node 通用）

```text
# 1. 上下文对齐
muho context [-m <id>]
muho context --delivery <message_id> [--json]  # 仅接收节点，按信封引用读取本条消息
muho models ls

# 术语词库（同 Mission 受管节点可只读检索；Operator 另支持 add / explain）
muho glossary search <query> [-m <id>] [--mission-only] [--limit <n>]
muho glossary ls [-m <id>] [--scope all|mission|global] [--status done|basket|all]
muho glossary get <term> [-m <id>]
muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>] [--meaning <m>] [--example <e>] [--tag <t>]...
muho glossary explain [-m <id>] [--id <item_id>]... [--client <c>] [--model <m>] [--effort <lvl>]
muho context [-m <id>]
# 返回: mission.background, knowledge[], nodes[](含 effective_workspace_path 与 hc_status), self{id, parent, role}

# 2. 状态感知发消息（仅限 Agent 节点，默认不打断：idle/done 直达，working/blocked 排队合并 <muho_inbox>；纯终端请用 `muho terminal exec`）
muho send <to_node> <message | -> [-m <id>] \
  [--urgent]                                     # 紧急 Steer，跳过队列直接注入
  [--expects-reply]                              # 缺省 false -> 接收方信封带 reply="none" 防乒乓
  [--kind report|request|task|review|steer]      # 默认按双方关系自动推断

# 3. 显式触发人类拍板/验收（直推 Priority Inbox）
muho ask-human --title <title> --question <question> \
  [--summary <summary>] [--option <opt>]...      # --option 可重复多次提供快捷选项

# 4. 节点级委托（自动设 parent=当前节点、写回 mission.yaml、注册父节点订阅并等待就绪投递首条任务）
muho delegate <node_id> \
  --machine <hc_machine> --workspace <path> \
  --role <role> --task <prompt | -> \
  [--client codex|claude|agy|pi|opencode|kimi|omp|mcode] [--tag <hc_tag>] [--space <hc_space>] \
  [--worktree] [--model <model>] [--effort low|medium|high]

# 5. 挂载/管理纯 Terminal 子节点（agent: null，默认继承父节点 effective_workspace_path；--cmd 会持久化至 mission.yaml）
muho spawn-terminal <node_id> \
  [--machine <hc_machine>] [--workspace <path> | --inherit-workspace] \
  [--tag <hc_tag>] [--cmd <shell_command>] [--replace]

# 6. 内置 shared/kanban/（1-Card-1-File + 乐观锁 + ADR-0007 调度字段）
muho kanban ls [-m <id>] [--status <s>] [--assignee <nid>] [--field k=v]...
muho kanban upsert [card_id] [-m <id>] \
  [--title <title>] [--status backlog|todo|running|review|done] [--priority P0|P1|P2] \
  [--assignee <nid>] [--complexity low|medium|high] [--t-machine <m>] [--t-workspace <path>] \
  [--depends-on KB-01,KB-02] [--acceptance-type review_agent|ask_human|dispatcher_quick] \
  [--acceptance-criteria <text>] [--lifecycle ephemeral|normal] \
  [--field k=v]... [--artifact <path>]... [--version <int>]
muho kanban schema show [-m <id>]
muho kanban schema add-field <name> --type text|enum [--values a,b,c] [-m <id>]

# 7. 跨机沙箱访问 shared/（远端节点零 FUSE 读写）
muho shared ls [subdir] [-m <id>]
muho shared read <rel_path> [-m <id>] [--offset <line>] [--limit <lines>]
muho shared write <rel_path> <content | -> [-m <id>] \
  [--mode overwrite|append|create_only] [--sha256 <expected_hex>]
muho shared stage <rel_path> [--dest <remote_dir>] [-m <id>]   # 大文件经 hc 分片投送至本机目录

# 8. 跨机会话镜像与纯终端输出/执行/重启/清理（exec 仅限纯终端且直接发送原始命令不套 XML 信封；Node 模式下 restart/rm 仅限本节点子树内的 Pure Terminal 子/孙节点或 dispatcher）
muho session read <node_or_session_id> [-m <id>] [--tail 10]
muho terminal read <node_id> [-m <id>] [--lines 80]
muho terminal exec <node_id> <shell_command | -> [-m <id>]
muho terminal restart <node_id> [-m <id>] [--cmd <shell_command>] [--workspace <path>]
muho terminal rm <node_id> [-m <id>] [--keep-terminal]
```

Node 模式下，`muho context --delivery M-…` 通过 `POST /api/agent/context` 读取本节点的消息正文。仅限 `delivering / delivered / unconfirmed`，有版本检查的消息需通过只读复核。普通节点 `muho context` 还可带有 `personal_memory` 和 `mission_notes` 参考字段。后者只取当前 Mission 的 shared/MEMORY.md，文件超过 256 KiB 时跳过，其他文件最多展示 4000 字符。完整笔记使用 `muho shared read MEMORY.md`。

---

## 5. 常用实战示例（ICSE 2027 Rebuttal）

```sh
# 1) 打开在 ~/.muho/missions/icse27-rebuttal 的 Meta Agent 直接查看全局并新增节点（免写 -m）
muho status
muho node add exp_verifier --machine gpu1.tailnet --workspace /data/work/icse27-code \
  --parent exp_manager --tag verify --client codex --role "核验实验改动与结果"
muho reconcile --apply

# 2) exp_manager 并行委托远端消融实验，并传长任务说明
muho delegate exp_executor_r2 --machine gpu1.tailnet --workspace /data/work/icse27-code \
  --worktree --tag exp-r2 --role "R2 核心消融实验" --task - <<'EOF'
去掉 Module-X 复现 Table 2 主指标，结果写入 shared/r2_results.md 并在完成后汇报。
EOF

# 3) exp_executor_r2 挂载纯 Terminal 跑训练（自动继承自己的 worktree 路径）
muho spawn-terminal exp_runner_r2 --inherit-workspace --cmd "conda activate pt24 && python train.py --ablate module_x"

# 4) exp_manager 遇口径决策，向用户推送结构化 Inbox 卡片
muho ask-human \
  --title "R3 评测 batch=64 触发 CUDA OOM" \
  --summary "80GB A100 在 seq=8192 下显存溢出，降为 batch=32 预计峰值 53GB" \
  --question "是否同意改用 batch=32 重跑并将该限制写入项目 AGENTS.md？" \
  --option "批准改 batch=32 并写入 AGENTS.md" \
  --option "保持 batch=64 改用梯度累积"

# 5) 实验验证通过后，更新看板并横向不打断通知 writer
muho kanban upsert KB-02 --status done --artifact shared/r2_results.md
muho send writer "R2 消融已通过 exp_verifier 核验，结论见 shared/r2_results.md，可以开始起草 Section 4.3。"
```

---

## 6. 远端 Thin Client（`~/.muho/bin/muho`）实现约束
- **零外部运行时依赖**：优先编译极小单文件静态薄客户端，同时提供零依赖 POSIX `sh + curl` 兜底脚本；只负责解析 Group B 参数、拼装 JSON 并携带 `Authorization: Bearer $MUHO_NODE_TOKEN` 经 `MUHO_HUB_SOCK` 或 `MUHO_HUB_URL` 发起请求。
- **自动热更新**：本机 Daemon 在 `prepareRemoteAssets` / `muho sync` 中对比 SHA-256，仅当版本变化时通过 `hc file.write` 原子覆盖远端 `~/.muho/bin/muho`（`chmod +x`），用户全程零手工维护。

### 内部会话回调

本地 CLI 和远端薄客户端的 `_hook session-start` 继续从 stdin 读取原生 JSON。它们分别将 `MUHO_LAUNCH_ID`、`MUHO_HOOK_CLIENT` 传给 `X-Muho-Launch-Id`、`X-Muho-Hook-Client`。前台扩展也可在 JSON 中标明客户端。回调使用现有 Node 鉴权，用户命令和权限边界沿用原约定。

## 7. 自动派发前的独立需求审核（ADR-0015）

先用 `muho kanban ls --json` 查看卡片的 `requirement.revision`、`request`、审核历史、`claim.id`。审核版本和卡片乐观锁 `--version` 独立。以下 Operator 命令均支持 `-m <mission>`。

```sh
muho kanban request ID --revision REV --reviewer NODE
muho kanban authorize ID --revision REV --request REQUEST
muho kanban withdraw ID --revision REV
muho kanban release ID --revision REV --claim CLAIM --verification TEXT
```

受管节点按身份操作。本机与远端薄客户端共享以下语法。

```sh
muho kanban review ID --revision REV --request REQUEST --verdict approved|needs_info|needs_human|rejected --evidence TEXT [--scope TEXT] [--acceptance TEXT] [--question TEXT]
muho kanban dispatch ID --revision REV --to NODE
muho delegate NODE --machine MACHINE --workspace PATH --role ROLE --card ID --revision REV [--worktree]
```

审核节点只能提交指定版本和请求。approved 要求范围与验收，needs_human 用 question 触发单次关联请示。用户核对本版后授权。Dispatcher 使用 dispatch 复用，或带版本 delegate 创建，Server 按核准内容投递。调度开启后禁止用普通 send 下发开发任务、由其他 Agent 派生开发节点或由 Dispatcher 经纯终端开工。允许 Dispatcher 创建空 review 节点。调度关闭时，普通受管节点仍可手动委派，Operator 可直接下达指令。

## 8. Bot 直接委托、续办与验收（ADR-0015）

Router 仅能在活动用户请求内用 `muho send` 新派单。结算回调期间可以按原幂等键读取已有回执，新增派单会返回冲突。工作台显式停止 Bot 后，当前批次状态变为 `interrupted`，手动恢复时跳过该批次。引用已中断的补充要求可继续核对原任务。

用户可继续使用原工作台对话或 `muho superagent send`。Router 使用下列 Operator 命令，作用域与当前用户 entryId 关联。list 和 cancel 也可由用户操作。

```sh
muho superagent task list
muho superagent task route - <<'TASK'
{"entryId":"SAE-A","project":"设计调研","goal":"列出两种方案","acceptance":"分别说明成本和限制"}
TASK
muho superagent task context '{"entryId":"SAE-C"}'
muho superagent task progress '{"roundId":"R","conclusion":"完成初测","evidence":"用例 A 通过"}'
muho superagent task verify '{"roundId":"R","conclusion":"复测通过","evidence":"用例 A 和 B 均通过","coveredEntryIds":["SAE-A"]}'
muho superagent task cancel '{"roundId":"R"}'
```

- route 使用已有 missionId 或新项目名 project。引用本任务的原始输入、投递卡或结果可自动定位，亦可显式给出 missionId 与 cardId。新交付物引用前序内容时设置 separate，等待前置卡完成用 dependsOn。普通引用的查询用 context 确认。
- 可选参数包括推荐高相关空闲节点 preferredNode、点名排队 nodeId、清洁会话 fresh、client、machine、workspace、写入标记 write、约定共享文件列表 artifacts 和分工键 key。写仓库显式指定 write 为 true 并核对工作区。相同输入同一动作重试保持参数和 key 一致。拆分独立子任务时分别指定 key。
- 受管节点使用 `muho kanban return ID --claim CLAIM --reason TEXT` 退回误派并说明已做操作。本机和远端薄客户端共用语法。Router 核对退回原因后以原始 entryId、同卡、同范围和新 key 重派。
