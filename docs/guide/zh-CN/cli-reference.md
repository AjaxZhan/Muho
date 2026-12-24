# CLI 命令参考

`muho` 是人类、Muho Bot（SuperAgent）、Meta Agent 以及所有本机/远端受管节点的唯一统一命令行接口。任意命令与子命令均支持 `--help`（如 `muho delegate --help`、`muho kanban upsert --help`）查看完整参数与合法枚举值。

## 双运行模式与通用约定

| 运行模式 | 判定条件 | 权限范围 |
| :--- | :--- | :--- |
| **Operator 模式** | 环境中无 `MUHO_NODE_TOKEN` | 全量管理权限：Group A（Server / Mission / 设备 / 节点运维）+ Group B（跨节点协作）。全局支持 `--server` / `-S <id>` 切换目标 Muho Server。 |
| **受管 Node 模式** | 由 `hc-core` 自动注入 `MUHO_NODE_TOKEN`（或在非受管 Shell 中传 `--as <mission>/<node>`） | 严格限定在所属 `MUHO_MISSION` 内：仅开放 Group B 协作命令 + `muho node archive`。`--help` 自动隐藏 Operator 命令，越权调用返回退出码 `4`（`forbidden`）。 |

### 实用约定
- **Mission 自动推断（Operator 模式）**：`-m / --mission <id>` → `MUHO_MISSION` 环境变量 → 当前工作目录位于 `.muho/missions/<id>/` 下时自动锁定。
- **双态输出**：输出到 TTY 时打印紧凑易读的摘要/表格；被管道捕获或传 `--json` 时输出紧凑 JSON。
- **长文本标准输入（`-`）**：凡接收 `<message|->`、`<content|->`、`<task|->` 的参数，传入 `-` 即从 `stdin` 原样读取，彻底避免引号转义问题。
- **标准退出码**：`0` 成功 · `2` 参数错误 · `3` 资源不存在 · `4` 权限拒绝 · `5` 版本冲突 · `6` 频控熔断 · `7` Server 不可达 · `8` 远端 `hc` 机器离线。

---

## Operator 运维命令（Group A）

### Server、多端配置与端口转发
```sh
muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--headless] [--display-name <name>]
muho server ls | use <id> | rm <id>
muho server add <id> (--ssh-host <host> [--remote-port 3721] | --pair <muho-pair://...> | --url <url> --token <tok>) [--name <n>] [--use]
muho server info | pair [--public-url <url>] | install-service [--write]
muho server token ls | create --name <name> | revoke <token_id>
muho port listening [--machine <m>] [--json]
muho port forward <remote_port> [--local <p>] [--machine <m>]
muho daemon status | restart
muho update [--check] [--force] [--restart]
muho version
```

### Mission 生命周期与全局模型目录
```sh
muho mission create <id> [--name <name>] [--bg <text|->] [--from-file <mission.yaml>]
muho mission ls
muho mission show [-m <id>]
muho mission edit [-m <id>] [--name <name>] [--bg <text|->] \
  [--scheduler-enabled true|false] [--max-concurrent <n>] \
  [--recovery-auto-resume true|false] [--max-resume-attempts <n>] [--notify-nodes]
muho mission rm <id> [--keep-terminals] [--no-archive-sessions] [--purge-files]

muho models ls
muho models add <id> --client codex|claude|agy|pi --model <name> --effort low|medium|high --desc <text>
muho models rm <id>
```

### 执行机与全局 Skill 同步
```sh
muho machine ls [--refresh]
muho machine add [target] [--via <cmd>] [--name <n>] [--install] [--no-sync]
muho machine connect <machine>
muho machine rename <machine> <new_name> [--no-update-refs]
muho machine update-hc <machine>
muho machine rm <machine> [--force]
muho machine info <machine> [--refresh] [--limit <n>]

muho skill ls [--refresh]
muho skill add <git-url|local-path> [--subpath <dir>] [--ref <branch>] [--name <id>] [--overwrite] [--no-sync]
muho skill update [skill_id] [--no-sync]
muho skill sync [--machine <m>] [--skill <id>] [--force]
muho skill rm <skill_id> [--no-sync]
```

### 节点树、收编、会话归档、Herdr 与 Reconcile
```sh
muho node add <node_id> [-m <id>] --machine <m> --workspace <path> \
  [--name <display>] [--parent <pid>] [--space <s>] [--tag <t>] \
  [--client codex|claude|pi|agy|opencode|kimi|none] [--model <m>] [--effort low|medium|high] \
  [--worktree] [--inherit-workspace] [--role <role>] [--desc <desc>]
muho node ls [-m <id>]
muho node edit <node_id> [-m <id>] [--name <display|none>] [--parent <pid|none>] [--role <r>] [--desc <d>] [--space <s>] [--tag <t>] [--workspace <p>] [--restart]
muho node adopt <hc_address> [node_id] [-m <id>] [--parent <pid>] [--client auto|...] [--bootstrap]
muho node adopt --plan <file|-> [-m <id>] [--bootstrap]
muho node adopt --space <space> [--machine <m>] [--tag <query>]... [-m <id>] [--bootstrap]
muho node rm <node_id> [-m <id>] [--kill-terminal]
muho node resume <node_id> [-m <id>]
muho node attach <node_id> [-m <id>] [--observe]
muho node archive <node_id> [-m <id>] [--title <t>] [--summary <s>] [--tag <tag>]... [--drop-worktree]

muho archive ls [-m <id> | --all] [--q <keyword>] [--client <c>] [--tag <t>]
muho archive show <archive_id> [--tail 20]
muho archive restore <archive_id> [--mission <id>] [--node-id <new_id>] [--parent <pid>] [--machine <m>] [--workspace <path>] [--client <c>] [--fallback-bootstrap]

muho hc ls [--machine <m>] [--space <s>] [--tag <query>] [--unmanaged]
muho hc check-update [--force] | update [--version <X.Y.Z>] [--sync-remotes] | restart
muho reconcile [-m <id>] [--dry-run | --apply] [--respawn-stopped]
muho sync [-m <id>] [--push-cli]
muho status [-m <id>]
```

### Inbox、消息撤回与 Muho Bot（SuperAgent）
```sh
muho inbox ls [-m <id> | --all-missions] [--all]
muho inbox resolve <item_id> <reply|-> [-m <id>]
muho message cancel <message_id> [-m <id>]

muho superagent status [--json]
muho superagent send <message|-> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>]
muho superagent history [--search <query>] [--around <entry_id>] [--recent <n>]
muho superagent rotate [--summary <text|->]
muho superagent task list | route|context|progress|verify|cancel <JSON|->
```

---

## 受管节点与协作命令（Group B）

Operator 与受管节点通用（受管节点自动绑定 `MUHO_MISSION`，无需传 `-m`）：

### 上下文与消息通信
```sh
muho context [-m <id>]
muho send <to_node> <message|-> [-m <id>] [--urgent] [--expects-reply] [--kind report|request|task|review|steer]
muho ask-human --title <title> --question <question> [--summary <summary>] [--option <opt>]...
```

### 任务委托与纯终端管理
```sh
muho delegate <node_id> --machine <m> --workspace <path> --role <role> --task <prompt|-> \
  [--client codex|claude|pi|agy|opencode|kimi] [--tag <t>] [--space <s>] [--worktree] [--model <m>] [--effort low|medium|high]

muho spawn-terminal <node_id> [--machine <m>] [--workspace <path> | --inherit-workspace] [--tag <t>] [--cmd <shell_cmd>] [--replace]
muho terminal read <node_id> [-m <id>] [--lines 80]
muho terminal exec <node_id> <shell_command|-> [-m <id>]
muho terminal restart <node_id> [-m <id>] [--cmd <shell_cmd>] [--workspace <path>]
muho terminal rm <node_id> [-m <id>] [--keep-terminal]
```

### 看板（`shared/kanban/`）
```sh
muho kanban ls [-m <id>] [--status <s>] [--assignee <nid>] [--field k=v]...
muho kanban upsert [card_id] [-m <id>] [--title <t>] [--status backlog|todo|running|review|done] \
  [--priority P0|P1|P2] [--assignee <nid>] [--complexity low|medium|high] \
  [--t-machine <m>] [--t-workspace <path>] [--depends-on KB-01,KB-02] \
  [--acceptance-type review_agent|ask_human|dispatcher_quick] [--acceptance-criteria <text>] \
  [--lifecycle ephemeral|normal] [--field k=v]... [--artifact <path>]... [--version <int>]
muho kanban schema show [-m <id>]
muho kanban schema add-field <name> --type text|enum [--values a,b,c] [-m <id>]

# 开工前独立审核与受控派发
muho kanban request <id> --revision <rev> --reviewer <node> [-m <id>]
muho kanban review <id> --revision <rev> --request <req> --verdict approved|needs_info|needs_human|rejected --evidence <text> [--scope <text>] [--acceptance <text>] [--question <text>]
muho kanban authorize <id> --revision <rev> --request <req> [-m <id>]
muho kanban dispatch <id> --revision <rev> --to <node>
muho kanban return <id> --claim <claim_id> --reason <text>
muho kanban withdraw <id> --revision <rev> [-m <id>]
muho kanban release <id> --revision <rev> --claim <claim_id> --verification <text> [-m <id>]
```

### 共享区、会话镜像与术语词库
```sh
muho shared ls [subdir] [-m <id>]
muho shared read <rel_path> [-m <id>] [--offset <line>] [--limit <lines>]
muho shared write <rel_path> <content|-> [-m <id>] [--mode overwrite|append|create_only] [--sha256 <hex>]
muho shared stage <rel_path> [--dest <remote_dir>] [-m <id>]

muho session read <node_or_session_id> [-m <id>] [--tail 10]

muho glossary search <query> [-m <id>] [--mission-only] [--limit <n>]
muho glossary ls [-m <id>] [--scope all|mission|global] [--status done|basket|all]
muho glossary get <term> [-m <id>]
# 以下仅 Operator 可用：
muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>] [--meaning <m>] [--example <e>] [--tag <t>]...
muho glossary explain [-m <id>] [--id <item_id>]... [--client <c>] [--model <m>] [--effort <lvl>]
```

## 实战组合示例

```sh
# 1. 通过 stdin 派生带独立 worktree 的远端消融实验节点
muho delegate exp_r2 --machine gpu1 --workspace /data/work/repo --worktree \
  --role "运行 R2 消融实验" --task - <<'EOF'
去掉 Module-X 复现 Table 2 主指标，将结果写入 shared/r2_results.md 并更新看板 KB-02。
EOF

# 2. 挂载自动继承父节点 worktree 路径的纯终端运行训练
muho spawn-terminal exp_r2_train --inherit-workspace --cmd "python train.py --ablate module_x"

# 3. 完工后更新看板并横向不打断通知写作节点
muho kanban upsert KB-02 --status done --artifact shared/r2_results.md
muho send writer "R2 消融结果已核验（见 shared/r2_results.md），可以开始起草 Section 4.3。"
```
