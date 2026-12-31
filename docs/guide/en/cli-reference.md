# CLI Reference

`muho` is the unified CLI for humans, Muho Bot, and every local or remote Managed Node. Run `muho <command> --help` for exact flags and enum values.

## Modes & Conventions

| Mode | Trigger | Permissions |
| :--- | :--- | :--- |
| **Operator** | No `MUHO_NODE_TOKEN` | Full access (Group A + B). Use `-S <profile>` to target a remote Server. |
| **Managed Node** | `MUHO_NODE_TOKEN` or `--as <mission>/<node>` | Scoped to its `MUHO_MISSION`: Group B + `node archive`. Operator commands exit `4`. |

- **Mission inference**: `-m / --mission <id>` → `MUHO_MISSION` → cwd inside `.muho/missions/<id>/`.
- **I/O**: Tables on a TTY, JSON when piped or `--json`. Pass `-` for `<message|->`, `<content|->`, or `<task|->` to read `stdin`.
- **Exit codes**: `0` OK · `2` invalid args · `3` not found · `4` forbidden · `5` version conflict · `6` rate limited · `7` Server unreachable · `8` machine offline.

## Operator Commands (Group A)

```sh
# Server, profiles & ports
muho serve [--port 3721] [--host 127.0.0.1] [--public-url <url>] [--headless] [--display-name <name>]
muho server ls | use <id> | rm <id> | info | pair [--public-url <url>] | install-service [--write]
muho server add <id> (--ssh-host <host> [--remote-port 3721] | --pair <uri> | --url <url> --token <tok>) [--name <n>] [--use]
muho server token ls | create --name <name> | revoke <token_id>
muho port listening [--machine <m>] [--json] | forward <remote_port> [--local <p>] [--machine <m>]
muho daemon status | restart
muho update [--check] [--force] [--restart]
muho version

# Missions, models, machines & skills
muho mission create <id> [--name <n>] [--template general|research] [--bg <text|->]
muho mission create --from-file <mission.yaml>    # Reads mission.template from YAML (mutually exclusive with --template)
muho mission ls [--archived] | show [-m <id>] | rm <id> [--keep-terminals] [--no-archive-sessions] [--purge-files]
muho mission archive <id> | restore <id>          # Human Operator only
muho mission edit [-m <id>] [--name <n>] [--template general|research] [--bg <text|->] [--scheduler-enabled true|false] \
  [--max-concurrent <n>] [--recovery-auto-resume true|false] [--max-resume-attempts <n>] [--notify-nodes]
muho models ls | add <id> --client codex|claude|agy|pi|opencode|kimi|omp|mcode --model <m> [--effort low|medium|high|xhigh] --desc <text> | rm <id>
muho machine ls [--refresh] | info <m> [--refresh] [--limit <n>] | add [target] [--via <cmd>] [--name <n>] [--install] [--no-sync]
muho machine connect <m> | rename <m> <new> [--no-update-refs] | update-hc <m> | rm <m> [--force]
muho skill ls [--refresh] | add <git-url|path> [--subpath <d>] [--ref <b>] [--name <id>] [--overwrite] [--no-sync]
muho skill update [id] [--no-sync] | sync [--machine <m>] [--skill <id>] [--force] | rm <id> [--no-sync]

# Nodes, adoption, archives, Herdr & reconcile
# Note: node rm, terminal rm, and node archive promote direct children up one level (or to root) and notify direct Agent children.
muho node add <id> [-m <m>] --machine <h> --workspace <p> [--parent <pid>] [--client codex|claude|agy|pi|opencode|kimi|omp|mcode|none] \
  [--model <mod>] [--effort low|medium|high|xhigh] [--worktree] [--inherit-workspace] [--role <r>] [--desc <d>] [--space <s>] [--tag <t>]
muho node ls [-m <m>] | resume <id> [-m <m>] | attach <id> [-m <m>] [--observe] | rm <id> [-m <m>] [--kill-terminal]
muho node edit <id> [-m <m>] [--name <d|none>] [--parent <pid|none>] [--role <r>] [--desc <d>] [--space <s>] [--tag <t>] [--workspace <p>] [--restart]
muho node adopt <hc_addr> [id] [-m <m>] [--parent <pid>] [--client auto|...] [--bootstrap]
muho node adopt (--plan <file|-> | --space <s> [--machine <h>] [--tag <q>]...) [-m <m>] [--bootstrap]
muho node archive <id> [-m <m>] [--title <t>] [--summary <s>] [--tag <t>]... [--drop-worktree]
muho archive ls [-m <m> | --all] [--q <kw>] [--client <c>] [--tag <t>] | show <id> [--tail 20] | rm <id>
muho archive restore <id> [--mission <m>] [--node-id <nid>] [--parent <pid>] [--machine <h>] [--workspace <p>] [--client <c>] [--fallback-bootstrap]
muho hc ls [--machine <h>] [--space <s>] [--tag <q>] [--unmanaged] | check-update [--force] | update [--version <v>] [--sync-remotes] | restart
muho reconcile [-m <m>] [--dry-run | --apply] [--respawn-stopped]
muho sync [-m <m>] [--push-cli]
muho status [-m <m>]

# Inbox, messages & Muho Bot
muho inbox ls [-m <m> | --all-missions] [--all] | resolve <item_id> <reply|-> [-m <m>]
muho message cancel <message_id> [-m <m>]
muho superagent status [--json] | rotate [--summary <text|->] | history [--search <q>] [--around <id>] [--recent <n>]
muho superagent send <msg|-> [--focus-mission <m>] [--focus-node <nid>] [--reply-to <id>] [--idempotency-key <k>]
muho superagent task list | route|context|progress|verify|cancel <JSON|->
```

## Collaboration Commands (Group B)

Available to Operators and Managed Nodes (nodes omit `-m`):

```sh
# Context, messaging & human escalation
muho context [-m <m>]                              # Also returns optional personal_memory & mission_notes (shared/MEMORY.md excerpt)
muho context --delivery <message_id> [--json]      # Managed Node: read full message referenced by an envelope
muho send <to_node> <message|-> [-m <m>] [--urgent] [--expects-reply] [--kind report|request|task|review|steer]
muho ask-human --title <t> --question <q> [--summary <s>] [--option <opt>]...

# Delegation & Pure Terminals
muho delegate <id> --machine <h> --workspace <p> --role <r> --task <prompt|-> [--client <c>] [--worktree] [--model <mod>] [--effort <lvl>]
muho spawn-terminal <id> [--machine <h>] [--workspace <p> | --inherit-workspace] [--cmd <cmd>] [--tag <t>] [--replace]
muho terminal read <id> [--lines 80] | exec <id> <cmd|-> | restart <id> [--cmd <cmd>] [--workspace <p>] | rm <id> [--keep-terminal]

# Kanban (shared/kanban/)
muho kanban ls [--status <s>] [--assignee <nid>] [--field k=v]...
muho kanban upsert [id] [--title <t>] [--status backlog|todo|running|review|done] [--priority P0|P1|P2] \
  [--assignee <nid>] [--depends-on KB-01,KB-02] [--artifact <p>]... [--field k=v]... [--version <int>]
muho kanban schema show | add-field <name> --type text|enum [--values a,b,c]
muho kanban request <id> --revision <r> --reviewer <n> | review <id> --revision <r> --request <req> --verdict <v> --evidence <t>
muho kanban authorize <id> --revision <r> --request <req> | dispatch <id> --revision <r> --to <n>
muho kanban return <id> --claim <c> --reason <t> | withdraw <id> --revision <r> | release <id> --revision <r> --claim <c> --verification <t>

# Shared Space, sessions & glossary
muho shared ls [dir] | read <path> [--offset <l>] [--limit <n>] | write <path> <content|-> [--mode overwrite|append|create_only] | stage <path> [--dest <dir>]
muho session read <node_or_session_id> [-m <m>] [--tail 10]
muho glossary search <q> [--mission-only] [--limit <n>] | ls [--scope all|mission|global] [--status done|basket|all] | get <term>
muho glossary add <term> [--global] [--context <t>] [--note <t>] [--summary <s>] [--tag <t>]...   # Operator only
muho glossary explain [-m <m>] [--id <item_id>]... [--client <c>] [--model <mod>] [--effort <lvl>] # Operator only
```

## Example Workflow

```sh
muho delegate exp_r2 --machine gpu1 --workspace /data/work/repo --worktree \
  --role "Run R2 ablation" --task "Ablate Module-X, write metrics to shared/r2_results.md, and update KB-02."
muho spawn-terminal exp_r2_train --inherit-workspace --cmd "python train.py --ablate module_x"
muho kanban upsert KB-02 --status done --artifact shared/r2_results.md
muho send writer "R2 ablation verified in shared/r2_results.md; ready for Section 4.3."
```

Full grammar and Thin Client spec: [`07-cli-spec.md`](../../architecture/07-cli-spec.md).
