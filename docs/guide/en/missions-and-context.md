# Missions & Shared Context

A **Mission** is the shared workspace for one multi-agent project. Instead of scattering prompts across unrelated tabs, every local and remote node reads the same background, rules, `shared/` files, Kanban board, and session mirrors.

## Archive and restore a Mission

Hover over a Mission in the sidebar or overview, select the archive icon, and confirm its name and ID. Archiving hides the Mission from the list and Live Attention. Muho keeps its nodes, sessions, shared files, board and workspaces. Running terminals stay active. Scheduling and automatic recovery pause. Cancelled automatic assignments need a fresh review.

Select the archive icon beside Missions or **Archived Missions** on the home screen. Search by name or ID and select **Restore**. Muho reserves the ID while archived and restores the previous active or paused state.

## The Zero-FUSE `.muho/` Control Tree

Every Execution Machine keeps its own local Git checkout at native SSD speed—no macFUSE, no kernel extensions, no slow network mounts. Muho Server stores only a lightweight control tree in `$MUHO_HOME` (default `~/.muho`):

```text
$MUHO_HOME/
├── muho.db                         # SQLite index & audit ledger
├── models.yaml                     # Global model presets
├── AGENTS.md                       # Global worker collaboration protocol
├── superagent/                     # Muho Bot workspace (AGENTS.md & MEMORY.md)
├── skills/                         # Curated global Skill library
└── missions/<mission-id>/
    ├── mission.yaml                # Desired topology, background, knowledge[], scheduler
    ├── AGENTS.md                   # Mission rules & accumulated learnings
    ├── sessions/<session_id>.jsonl # Redacted session mirrors
    └── shared/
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

- **Files Viewer (Web / Desktop)**: Browse local or remote workspaces and `shared/`, preview Markdown, images, HTML reports, and `.excalidraw` diagrams, and leave inline **Git Changes** review comments that deliver back to the owning node.
- **Session Mirrors**: Muho incrementally mirrors redacted native transcripts to `sessions/<session_id>.jsonl`. Inspect any node's recent turns without interrupting it:
  ```sh
  muho session read bench -m first-run --tail 10
  ```
- **One-Command Context**: Every managed node starts by running `muho context`, receiving Mission `background`, `knowledge[]`, live `nodes[]` (workspace paths, roles, status), model presets, and its own `{ id, parent, role }`.

For full schemas and storage rules, see [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) and [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md).
