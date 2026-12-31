# Missions & Shared Context

A **Mission** is the shared workspace for one multi-agent project. Instead of scattering prompts across unrelated tabs, every local and remote node reads the same background, rules, `shared/` files, Kanban board, and session mirrors.

## Mission Templates (General & Research)

When creating a Mission in **New Mission** (or via CLI), choose between two templates:

- **`general`** *(default)*: Everyday engineering and multi-agent collaboration.
- **`research`**: Integrates multi-machine experiments with manuscript drafting, PDF preview, and verified sync in the same Mission (see [Research Workflow](./research-workflow.md)).

```sh
muho mission create icse27 --name "ICSE 27 Paper" --template research
muho mission edit -m icse27 --template general   # Switch anytime; pauses paper sync and keeps drafts/history
```

When importing with `muho mission create --from-file <mission.yaml>`, set `mission.template` inside the YAML file (`--template` is mutually exclusive with `--from-file`).

## Archive and Restore a Mission

Hover over a Mission in the sidebar or overview, click the archive icon, and confirm its name and ID. Archiving hides the Mission from the daily list and Live Attention while keeping all nodes, sessions, shared files, Kanban cards, and workspaces intact. Running terminals stay active, while auto-dispatch, auto-resume, and any Research paper sync pause (cancelled automatic assignments require a fresh review, and paused paper bindings must be re-verified after restore).

To restore in the Workbench, click the archive icon beside **Missions** or **Archived Missions** on the home screen, search by name or ID, and click **Restore**. Muho reserves the Mission ID while archived and restores the previous `active` or `paused` state.

From the CLI (human Operator only):

```sh
muho mission archive first-run
muho mission ls --archived
muho mission restore first-run
```

## The Zero-FUSE `.muho/` Control Tree

Every Execution Machine keeps its own local Git checkout at native SSD speed—no macFUSE, no kernel extensions, no slow network mounts. Muho Server stores only a lightweight control tree in `$MUHO_HOME` (default `~/.muho`):

```text
$MUHO_HOME/
├── muho.db                         # SQLite index & audit ledger
├── models.yaml                     # Global model presets
├── openviking.json                 # Optional personal memory connection & switches (0600)
├── AGENTS.md                       # Global worker collaboration protocol
├── superagent/                     # Muho Bot workspace (AGENTS.md & MEMORY.md)
├── skills/                         # Curated global Skill library
└── missions/<mission-id>/
    ├── mission.yaml                # Desired topology, template, background, knowledge[], scheduler
    ├── AGENTS.md                   # Mission rules & accumulated learnings
    ├── sessions/<session_id>.jsonl # Redacted session mirrors
    └── shared/
        ├── MEMORY.md               # Optional Mission notes (created on first save)
        ├── kanban/                 # 1-Card-1-File DAG board
        ├── glossary.md             # Auto-synced Mission glossary
        └── ...                     # Project reports, tables, scripts
```

## `mission.yaml` & Layered Rules

`mission.yaml` declares a Mission's desired state: `background`, `knowledge[]` paths, `nodes[]` bound to `hc` coordinates, and optional `scheduler` / `recovery` settings. Automated updates edit the YAML AST in place, preserving your comments and formatting.

Rules stay split across two layers so collaboration mechanics don't get mixed into project notes:

1. **Global `$MUHO_HOME/AGENTS.md`**: Short protocol teaching managed nodes to run `muho context`, prefer artifacts & Kanban (*Silence by Default*), respect `<muho_msg>` authority, and never bypass Muho.
2. **Mission `missions/<id>/AGENTS.md`**: Project-specific conventions, experiment parameters, and human decisions.

Both inject non-destructively at launch—never polluting your Git repository. Editing Mission `AGENTS.md` with `--notify-nodes` (or in the Workbench) pushes updates to active nodes right away.

## Shared Space (`shared/`)

`shared/` is an open folder accessible to every node on any machine. Beyond `shared/kanban/` and `shared/glossary.md`, Muho imposes no fixed layout. Local and remote agents use the exact same path-jailed commands:

```sh
muho shared ls
muho shared read bench.md --offset 1 --limit 80
muho shared write summary.md - <<'EOF'
# Baseline Summary
Throughput improved by 18.4% on gpu1.
EOF
muho shared stage datasets/eval_subset.json --dest /tmp/eval
```

## Cross-Machine Visibility

- **Files Viewer & Mission Notes (`shared/MEMORY.md`)**: Browse local or remote workspaces and `shared/`, preview Markdown, images, HTML reports, and `.excalidraw` diagrams, and leave inline **Git Changes** review comments that deliver back to the owning node. Keep Mission-specific notes in **Files → `shared/MEMORY.md`** (created on first save); managed nodes automatically receive an excerpt (`mission_notes`, up to 4,000 chars for files ≤ 256 KiB) in `muho context` and read the full file via `muho shared read MEMORY.md`.
- **Session Mirrors**: Muho incrementally mirrors redacted native transcripts to `sessions/<session_id>.jsonl`. Inspect any node's recent turns without interrupting it:
  ```sh
  muho session read bench -m first-run --tail 10
  ```
- **One-Command Context**: Every managed node starts by running `muho context`, receiving Mission `background`, `knowledge[]`, live `nodes[]` (workspace paths, roles, status), model presets, its own `{ id, parent, role }`, plus optional `mission_notes` and `personal_memory` references.

For full schemas and storage rules, see [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) and [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md).
