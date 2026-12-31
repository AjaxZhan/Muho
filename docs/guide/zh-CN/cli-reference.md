# CLI 命令参考

`muho` 是人类、Muho Bot 与所有本机/远端受管节点共用的唯一 CLI。每个子命令都带精确 `--help`（如 `muho delegate --help`、`muho kanban upsert --help`）。完整参数与错误码契约见 [CLI 规范](../../architecture/07-cli-spec.md)。

## 两种身份与通用规则

- **Operator 模式**（默认无 `MUHO_NODE_TOKEN`）：全量运维（Group A）+ 协作（Group B），支持 `-S / --server <id>` 切换目标 Server。`-m` 省略时会按 `MUHO_MISSION` 或当前目录自动推断。
- **受管 Node 模式**（受管终端自动注入 `MUHO_NODE_TOKEN`，或手动传 `--as <mission>/<node>`）：锁定在所属 Mission 内，只开放 Group B + `muho node archive`，越权返回退出码 `4`。
- **通用习惯**：管道输出或加 `--json` 返回紧凑 JSON；消息/正文/任务参数传 `-` 从 `stdin` 原样读入。退出码：`0` 成功 · `2` 参数错 · `3` 不存在 · `4` 无权限 · `5` 版本冲突 · `6` 频控 · `7` Server 不通 · `8` 远端离线。

## Group A：Operator 运维命令

### Server、端口转发与维护
```sh
muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--headless] [--display-name <name>]
muho server ls | info | use <id> | rm <id> | pair [--public-url <url>] | install-service [--write]
muho server add <id> (--ssh-host <host> [--remote-port 3721] | --pair <url> | --url <url> --token <tok>) [--name <n>] [--use]
muho server token ls | create --name <name> | revoke <token_id>
muho port listening [--machine <m>] | forward <remote_port> [--local <p>] [--machine <m>]
muho daemon status | restart
muho update [--check] [--force] [--restart]
muho version
```

### Mission、模型、执行机与 Skill
```sh
muho mission create <id> [--name <n>] [--template general|research] [--bg <text|->]
muho mission create --from-file <mission.yaml>    # 从 YAML 读取 mission.template（与 --template 互斥）
muho mission ls [--archived] | show [-m <id>] | rm <id> [--keep-terminals] [--no-archive-sessions] [--purge-files]
muho mission archive <id> | restore <id>          # 仅人工 Operator
muho mission edit [-m <id>] [--name <n>] [--template general|research] [--bg <text|->] [--scheduler-enabled true|false] \
  [--max-concurrent <n>] [--recovery-auto-resume true|false] [--max-resume-attempts <n>] [--notify-nodes]

muho models ls | rm <id>
muho models add <id> --client codex|claude|agy|pi|opencode|kimi|omp|mcode --model <name> [--effort low|medium|high|xhigh] --desc <text>

muho machine ls [--refresh] | info <m> [--refresh] | connect <m> | rename <m> <new> | update-hc <m> | rm <m> [--force]
muho machine add [target] [--via <cmd>] [--name <n>] [--install] [--no-sync]

muho skill ls [--refresh] | update [id] | sync [--machine <m>] [--skill <id>] [--force] | rm <id>
muho skill add <git-url|local-path> [--subpath <dir>] [--ref <branch>] [--name <id>] [--overwrite] [--no-sync]
```

### 节点、归档、Herdr、Reconcile 与总控
```sh
# 注：node rm、terminal rm 与 node archive 会将直接子节点提升一级（或变为根节点），并通知直接子 Agent。
muho node add <nid> [-m <id>] --machine <m> --workspace <p> [--parent <pid>] [--client codex|claude|agy|pi|opencode|kimi|omp|mcode|none] [--model <m>] [--effort low|medium|high|xhigh] [--worktree] [--inherit-workspace] [--role <r>]
muho node ls [-m <id>] | edit <nid> [--name|--parent|--role|--workspace|--restart] | rm <nid> [--kill-terminal] | resume <nid> | attach <nid> [--observe]
muho node adopt (<hc_addr> [nid] | --plan <file|-> | --space <s> [--machine <m>]) [-m <id>] [--parent <pid>] [--bootstrap]
muho node archive <nid> [-m <id>] [--title <t>] [--summary <s>] [--tag <tag>]... [--drop-worktree]

muho archive ls [-m <id> | --all] [--q <kw>] | show <aid> [--tail 20] | rm <aid>
muho archive restore <aid> [--mission <id>] [--node-id <nid>] [--parent <pid>] [--machine <m>] [--workspace <p>] [--client <c>] [--fallback-bootstrap]

muho hc ls [--machine <m>] [--space <s>] [--unmanaged] | check-update | update [--sync-remotes] | restart
muho reconcile [-m <id>] [--dry-run | --apply] [--respawn-stopped]
muho sync [-m <id>] [--push-cli]
muho status [-m <id>]
muho inbox ls [-m <id> | --all-missions] [--all] | resolve <item_id> <reply|-> [-m <id>]
muho message cancel <message_id> [-m <id>]
muho superagent status [--json] | rotate [--summary <text|->] | history [--search <q>] [--recent <n>]
muho superagent send <message|-> [--focus-mission <id>] [--focus-node <nid>] [--reply-to <entry_id>] [--idempotency-key <key>]
muho superagent task list | route|context|progress|verify|cancel <JSON|->
```

## Group B：协作命令（Operator 与受管节点通用）

### 通信、委托与纯终端
```sh
muho context [-m <id>]                            # 同时返回可选的 personal_memory 与 mission_notes（shared/MEMORY.md 摘要）
muho context --delivery <message_id> [--json]     # 受管节点：按信封引用读取本条消息正文
muho send <to_node> <message|-> [-m <id>] [--urgent] [--expects-reply] [--kind report|request|task|review|steer]
muho ask-human --title <t> --question <q> [--summary <s>] [--option <opt>]...

muho delegate <nid> --machine <m> --workspace <p> --role <r> --task <prompt|-> [--client <c>] [--worktree] [--model <m>] [--effort <lvl>]
muho spawn-terminal <nid> [--machine <m>] [--workspace <p> | --inherit-workspace] [--cmd <cmd>] [--replace]
muho terminal read <nid> [--lines 80] | exec <nid> <cmd|-> | restart <nid> [--cmd <cmd>] | rm <nid> [--keep-terminal]
```

### 看板（`shared/kanban/`）
```sh
muho kanban ls [-m <id>] [--status <s>] [--assignee <nid>] [--field k=v]...
muho kanban upsert [card_id] [-m <id>] [--title <t>] [--status backlog|todo|running|review|done] [--priority P0|P1|P2] [--assignee <nid>] [--depends-on KB-01,KB-02] [--field k=v]... [--artifact <p>]... [--version <int>]
muho kanban schema show [-m <id>] | add-field <name> --type text|enum [--values a,b,c] [-m <id>]

# 开工前独立审核与受控派发
muho kanban request <id> --revision <rev> --reviewer <node> [-m <id>]
muho kanban review <id> --revision <rev> --request <req> --verdict approved|needs_info|needs_human|rejected --evidence <text>
muho kanban authorize <id> --revision <rev> --request <req> [-m <id>]
muho kanban dispatch <id> --revision <rev> --to <node>
muho kanban return <id> --claim <claim_id> --reason <text>
muho kanban withdraw <id> --revision <rev> [-m <id>] | release <id> --revision <rev> --claim <claim_id> --verification <text> [-m <id>]
```

### 共享区、会话镜像与术语词库
```sh
muho shared ls [subdir] | read <rel_path> [--offset <n>] [--limit <n>] | write <rel_path> <content|-> [--mode overwrite|append|create_only] | stage <rel_path> [--dest <dir>]
muho session read <node_or_session_id> [-m <id>] [--tail 10]

muho glossary search <q> [--mission-only] [--limit <n>] | ls [--scope all|mission|global] [--status done|basket|all] | get <term>
muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>]  # 仅 Operator
muho glossary explain [-m <id>] [--id <item_id>]... [--client <c>] [--model <m>] [--effort <lvl>] # 仅 Operator
```

## 常见组合套路

```sh
# 1. 派生带 worktree 的远端实验节点，再在隔离目录里挂纯终端跑训练
muho delegate exp_r2 --machine gpu1 --workspace /data/work/repo --worktree \
  --role "运行 R2 消融实验" --task "去掉 Module-X 复现 Table 2 主指标，写入 shared/r2_results.md 并更新 KB-02。"
muho spawn-terminal exp_r2_train --inherit-workspace --cmd "python train.py --ablate module_x"

# 2. 完工后更新看板并横向不打断通知写作节点
muho kanban upsert KB-02 --status done --artifact shared/r2_results.md
muho send writer "R2 消融结果已写入 shared/r2_results.md，可以开始起草 Section 4.3。"
```
