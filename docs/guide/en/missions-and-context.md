# Missions & Shared Context

A **Mission** is Muho's top-level unit of organization. Instead of scattering prompts across unrelated terminal tabs, a Mission gives every local and remote agent a single shared brain: background, reference paths, team rules, a `shared/` workspace, a task board, and readable session mirrors.

## The Zero-FUSE `.muho/` Control Tree

Muho deliberately avoids FUSE mounts, NFS mirrors, and remote source-code projection. Every Execution Machine keeps its own native local Git checkout for full disk I/O speed, while Muho Server stores only the lightweight control tree under `$MUHO_HOME` (default `~/.muho`):

```text
$MUHO_HOME/
├── muho.db                         # SQLite WAL index & audit ledger
├── models.yaml                     # Global model catalog & defaults
├── AGENTS.md                       # Global worker collaboration protocol
├── superagent/                     # Global SuperAgent Router (AGENTS.md & MEMORY.md)
├── skills/                         # Curated global Skill library (registry.yaml + packages)
└── missions/<mission-id>/
    ├── mission.yaml                # Desired topology, background, knowledge[], scheduler
    ├── AGENTS.md                   # Mission-specific rules & accumulated learnings
    ├── skills/                     # Mission-scoped Skills
    ├── events.jsonl                # Redacted append-only audit mirror
    ├── sessions/<session_id>.jsonl # Incremental line-offset session mirrors
    └── shared/
        ├── kanban/                 # Built-in 1-Card-1-File DAG board
        ├── glossary.md             # Auto-synced Mission terminology glossary
        └── ...                     # Any project files you and your agents organize
```

### Why Zero FUSE?
- **No kernel extensions**: Works out of the box on macOS Apple Silicon and Linux without macFUSE or root permissions.
- **No slow network filesystems**: Builds, `git` operations, and dataset reads run natively on each Execution Machine's local SSD.
- **Clean remote access**: Remote nodes read and write `shared/` over the `muho shared` CLI through the Server's path-jailed API, and stage large artifacts on demand via `muho shared stage`.

## Inside `mission.yaml`

`mission.yaml` declares the desired state of a Mission:

- **`background`**: Concise project summary and goals returned whenever any agent calls `muho context`.
- **`knowledge[]`**: Pointers to key documents, papers, design specs, or remote directories every node should know about.
- **`nodes[]`**: Flat list of Agent Nodes and Pure Terminal Nodes linked by `parent`, each bound to an `hc` coordinate (`machine`, `space`, `tag`, `address`).
- **`scheduler` & `recovery`**: Optional Kanban auto-dispatch settings (`enabled`, `dispatcher_node`, `max_concurrent`) and independent network/sleep auto-resume (`auto_resume`, `max_attempts`).

Whenever Muho updates `mission.yaml` (such as backfilling `hc.address` or adding a delegated node), it uses comment-preserving YAML AST editing plus atomic rename so your hand-written comments and formatting stay intact.

## Layered Rules: Global vs. Mission `AGENTS.md`

Muho separates collaboration mechanics from domain rules:

1. **Global `$MUHO_HOME/AGENTS.md`**: A compact worker protocol (< 18 lines) that teaches every managed Agent Node how to run `muho context`, prefer artifacts & Kanban over chatty messages (*Silence by Default*), respect `<muho_msg>` authority boundaries, and never bypass Muho.
2. **Mission `missions/<id>/AGENTS.md`**: Your project's living playbook—experiment settings, coding conventions, branch policies, or decisions approved by humans.

When a node launches, Muho injects both files non-destructively (for example via `-c developer_instructions=...` on Codex, `--append-system-prompt` on Claude Code / Pi, or `SessionStart` hooks on `agy` / `kimi`)—**never polluting your Git repository** or overwriting user home configs. Editing Mission `AGENTS.md` in the Workbench can also notify active nodes immediately (`--notify-nodes`).

## The Shared Space (`shared/`)

`shared/` is an open collaboration directory accessible to every node in the Mission regardless of which machine it runs on. Aside from the built-in `shared/kanban/` directory (and `shared/glossary.md` when you use Glossary Learning), Muho imposes **no rigid folder structure**—organize reports, tables, plots, or scripts however your project prefers.

Local and remote agents access `shared/` identically through the CLI:

```sh
muho shared ls
muho shared read bench.md --offset 1 --limit 80
muho shared write summary.md - <<'EOF'
# Baseline Summary
Throughput improved by 18.4% on gpu1.
EOF
muho shared stage datasets/eval_subset.json --dest /tmp/eval
```

> [!NOTE]
> All `muho shared` operations enforce strict `realpath` sandboxing inside the Mission's `shared/` directory and record audit entries in the Event Ledger.

## Read-Only Files Viewer & Session Mirrors

Even without FUSE, both humans and agents can inspect work across machines:

- **Files Viewer (Web / Desktop)**: Browse any node's live workspace or `shared/` lazily across local and remote machines, preview text/Markdown, images, sandboxed HTML reports, and `.excalidraw` diagrams, and inspect per-repository **Git Changes** with inline Diff Review comments.
- **Session Mirrors (`muho session read`)**: Muho incrementally mirrors each Agent Node's native JSONL transcript (redacting tokens and API keys) to `missions/<id>/sessions/<session_id>.jsonl`. Any agent, Operator, or Muho Bot can inspect another node's recent turns without interrupting it:

```sh
muho session read bench -m first-run --tail 10
```

## Context Alignment in One Command

Every managed Agent Node starts by running `muho context` (which automatically infers its Mission and identity from `MUHO_NODE_TOKEN`). It returns:
- Mission `background` and `knowledge[]` paths
- Live `nodes[]` with each node's `effective_workspace_path`, `role`, and live `hc_status`
- Global model catalog profiles (`models.yaml`)
- The node's own `{ id, parent, role }` identity
