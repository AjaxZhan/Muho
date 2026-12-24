# CLI Reference

`muho` is the single unified CLI used by humans, Muho Bot (SuperAgent), Meta Agents, and every local or remote Managed Node. Every command supports `--help` (`muho <command> --help` or `muho <command> <subcommand> --help`) for exact flags and valid enum values.

## Execution Modes & Conventions

| Mode | Trigger | Permissions |
| :--- | :--- | :--- |
| **Operator Mode** | No `MUHO_NODE_TOKEN` in environment | Full control: Group A (Server/Mission/Machine/Node management) + Group B (Collaboration). Supports `--server` / `-S <profile>` to target any remote Muho Server. |
| **Managed Node Mode** | `MUHO_NODE_TOKEN` injected by `hc-core` (or `--as <mission>/<node>` outside a managed shell) | Scoped to its own `MUHO_MISSION`: Group B collaboration primitives + `muho node archive`. Operator-only commands are hidden from `--help` and exit with code `4` (`forbidden`). |

### Helpful Conventions
- **Mission auto-inference (Operator Mode)**: `-m / --mission <id>` → `MUHO_MISSION` env var → current directory inside `.muho/missions/<id>/`.
- **Dual output**: Clean human-readable tables on a TTY; compact JSON when piped or passed `--json`.
- **Stdin piping (`-`)**: Any command accepting `<message|->`, `<content|->`, or `<task|->` reads verbatim from `stdin` when given `-`, avoiding shell quoting issues.
- **Standard exit codes**: `0` OK · `2` invalid args · `3` not found · `4` forbidden · `5` version conflict · `6` rate limited · `7` Server unreachable · `8` remote `hc` machine offline.

---

## Operator Commands (Group A)

### Server, Profiles & Ports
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

### Missions & Global Models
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

### Execution Machines & Global Skills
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

### Nodes, Adoption, Archives, Herdr & Reconcile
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

### Inbox, Messages & Muho Bot (SuperAgent)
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

## Managed Node & Collaboration Commands (Group B)

Available to both Operators and Managed Nodes (nodes automatically omit `-m` because `MUHO_MISSION` is bound to their token):

### Context & Messaging
```sh
muho context [-m <id>]
muho send <to_node> <message|-> [-m <id>] [--urgent] [--expects-reply] [--kind report|request|task|review|steer]
muho ask-human --title <title> --question <question> [--summary <summary>] [--option <opt>]...
```

### Delegation & Pure Terminals
```sh
muho delegate <node_id> --machine <m> --workspace <path> --role <role> --task <prompt|-> \
  [--client codex|claude|pi|agy|opencode|kimi] [--tag <t>] [--space <s>] [--worktree] [--model <m>] [--effort low|medium|high]

muho spawn-terminal <node_id> [--machine <m>] [--workspace <path> | --inherit-workspace] [--tag <t>] [--cmd <shell_cmd>] [--replace]
muho terminal read <node_id> [-m <id>] [--lines 80]
muho terminal exec <node_id> <shell_command|-> [-m <id>]
muho terminal restart <node_id> [-m <id>] [--cmd <shell_cmd>] [--workspace <path>]
muho terminal rm <node_id> [-m <id>] [--keep-terminal]
```

### Kanban (`shared/kanban/`)
```sh
muho kanban ls [-m <id>] [--status <s>] [--assignee <nid>] [--field k=v]...
muho kanban upsert [card_id] [-m <id>] [--title <t>] [--status backlog|todo|running|review|done] \
  [--priority P0|P1|P2] [--assignee <nid>] [--complexity low|medium|high] \
  [--t-machine <m>] [--t-workspace <path>] [--depends-on KB-01,KB-02] \
  [--acceptance-type review_agent|ask_human|dispatcher_quick] [--acceptance-criteria <text>] \
  [--lifecycle ephemeral|normal] [--field k=v]... [--artifact <path>]... [--version <int>]
muho kanban schema show [-m <id>]
muho kanban schema add-field <name> --type text|enum [--values a,b,c] [-m <id>]

# Pre-dispatch review & controlled dispatch
muho kanban request <id> --revision <rev> --reviewer <node> [-m <id>]
muho kanban review <id> --revision <rev> --request <req> --verdict approved|needs_info|needs_human|rejected --evidence <text> [--scope <text>] [--acceptance <text>] [--question <text>]
muho kanban authorize <id> --revision <rev> --request <req> [-m <id>]
muho kanban dispatch <id> --revision <rev> --to <node>
muho kanban return <id> --claim <claim_id> --reason <text>
muho kanban withdraw <id> --revision <rev> [-m <id>]
muho kanban release <id> --revision <rev> --claim <claim_id> --verification <text> [-m <id>]
```

### Shared Space, Sessions & Glossary
```sh
muho shared ls [subdir] [-m <id>]
muho shared read <rel_path> [-m <id>] [--offset <line>] [--limit <lines>]
muho shared write <rel_path> <content|-> [-m <id>] [--mode overwrite|append|create_only] [--sha256 <hex>]
muho shared stage <rel_path> [--dest <remote_dir>] [-m <id>]

muho session read <node_or_session_id> [-m <id>] [--tail 10]

muho glossary search <query> [-m <id>] [--mission-only] [--limit <n>]
muho glossary ls [-m <id>] [--scope all|mission|global] [--status done|basket|all]
muho glossary get <term> [-m <id>]
# Operator-only glossary mutations:
muho glossary add <term> [-m <id>] [--global] [--context <text>] [--note <text>] [--summary <s>] [--meaning <m>] [--example <e>] [--tag <t>]...
muho glossary explain [-m <id>] [--id <item_id>]... [--client <c>] [--model <m>] [--effort <lvl>]
```

## End-to-End Example

```sh
# 1. Delegate a remote worktree ablation with a heredoc prompt
muho delegate exp_r2 --machine gpu1 --workspace /data/work/repo --worktree \
  --role "Run R2 ablation" --task - <<'EOF'
Ablate Module-X, write Table 2 metrics to shared/r2_results.md, and update KB-02.
EOF

# 2. Attach a Pure Terminal inheriting the parent's worktree
muho spawn-terminal exp_r2_train --inherit-workspace --cmd "python train.py --ablate module_x"

# 3. Record results and notify the writer without interrupting active turns
muho kanban upsert KB-02 --status done --artifact shared/r2_results.md
muho send writer "R2 ablation verified in shared/r2_results.md; ready for Section 4.3."
```
