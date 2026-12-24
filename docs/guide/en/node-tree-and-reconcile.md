# Node Tree & Reconcile

A Mission's running environment is modeled as a **Node Tree**: a flat list of Nodes linked by `parent` relationships that can span any number of Execution Machines and coding CLIs.

## Agent Nodes vs. Pure Terminal Nodes

Every Node maps uniquely to one `hc-core` terminal coordinate `(machine, space, tag, address)` and belongs to one of two kinds:

| Kind | `agent` Field | Behavior | Interaction Commands |
| :--- | :--- | :--- | :--- |
| **Agent Node** | Coding CLI (`codex`, `claude`, `opencode`, `kimi`, `agy`, `pi`) | Bound **1:1** to a single resumable native Agent Session; receives structured `<muho_msg>` envelopes and tracks turn diffs. | `muho send`, `muho delegate`, `muho session read`, `muho node archive` |
| **Pure Terminal Node** | `null` (`--client none`) | Runs a plain shell or long-running command (training loop, dev server, `nvidia-smi`, log tail) inside the same tree. Optionally persists `--cmd` in `mission.yaml` for restart/recovery. | `muho spawn-terminal`, `muho terminal read`, `muho terminal exec`, `muho terminal restart`, `muho terminal rm` |

> [!TIP]
> Pure Terminal Nodes never receive `<muho_msg>` XML envelopes. If you or an agent needs to run a command in a Pure Terminal Node, use `muho terminal exec <node_id> "<command>"` (raw command execution with full audit logging).

## Viewing the Node Tree

The Workbench provides three complementary views over the same live topology:

- **Hierarchy**: Classic top-down tree showing parent-child delegation links, machine badges, live node states, and animated dashed cross-node communication flows.
- **Constellation**: Spatial graph layout ideal for multi-root Missions and large cross-machine topologies.
- **Flight Deck**: Compact operational overview focusing on live status, active turns, worktree indicators, and quick terminal focus across all nodes.

In any view, clicking a node opens its live PTY terminal. Multiple browser tabs default to read-only observation (`observe: true`) so window resizes never fight; click to take input control whenever you want to type directly.

## Git Worktree Isolation & Workspace Inheritance

When multiple agents edit the same repository simultaneously—even on the same remote server—pass `--worktree` (`isolation: git-worktree`):

```sh
muho node add exp-r2 -m icse27 \
  --parent lead \
  --machine gpu1 \
  --workspace /data/work/repo \
  --client codex \
  --worktree \
  --role "Run R2 ablation"
```

Muho automatically:
1. Creates an isolated worktree at `<repo>/.muho-worktrees/<mission_id>/<node_id>` (and registers it in `.git/info/exclude` so `git status` stays clean).
2. Records that path as the node's **`effective_workspace_path`**.
3. Lets Pure Terminal child nodes inherit their parent's isolated worktree via `--inherit-workspace`, ensuring training scripts run against the agent's edits rather than the untouched main checkout:

```sh
muho spawn-terminal exp-r2-train --inherit-workspace --cmd "python train.py --ablate module_x"
```

## Non-Destructive Reconcile

**Reconcile** compares the desired topology declared in `mission.yaml` against live terminals in `hc-core` and computes one of six states per node:

| Reconcile State | Meaning | Default Action |
| :--- | :--- | :--- |
| **`synced`** | Live terminal matches declared coordinate and labels | No change needed |
| **`missing`** | Declared in `mission.yaml`, not running in `hc-core` | Creates terminals in topological parent-first order and backfills `hc.address` |
| **`stopped`** | Process exited, or an Agent Node's `keep: true` terminal degraded into a bare shell | Honestly marked `stopped` (never falsely reported as `idle`). Resumes in place with native `--resume` on click, delivery, or `--respawn-stopped` |
| **`drifted`** | Metadata or config differs from the live terminal | **Hot changes** (`parent`, `tag`, `space`) update labels with zero restart; **cold changes** (`workspace`, `model`) ask before restarting |
| **`machine_offline`** | Remote `hc` machine is unreachable or `needs_login` | **Never marked `stopped`**. Pauses delivery & mirrors, surfaces a Live Attention card (`hc machine login`), and auto-reconnects when back online |
| **`orphaned`** | Live terminal has `muho.mission` labels but was removed from `mission.yaml` | **Zero silent kills**—explicitly choose whether to re-adopt into `mission.yaml` or terminate |

Always preview changes before applying if you edited `mission.yaml` by hand:

```sh
muho reconcile -m first-run --dry-run
muho reconcile -m first-run --apply
```

## Adopting Existing Herdr Terminals

Already have coding agents or dev servers running in Herdr (`hc`)? You can bring them into a Mission **non-destructively** without restarting the process:

```sh
# Discover live unmanaged terminals across machines
muho hc ls --unmanaged

# Adopt a single terminal (auto-detects CLI client & foreground cwd)
muho node adopt gpu1/t1r worker1 -m first-run --parent lead --bootstrap

# Adopt an entire Herdr Space or batch topology plan
muho node adopt --space my-space --machine local -m first-run
muho node adopt --plan topology.json -m first-run --bootstrap
```

Adopted nodes (`ownership: adopted`) preserve their existing `herdr.space` / `herdr.tab` layout. Muho writes a scoped `$MUHO_HOME/node-env/<mission>/<node>.env` file (usable via `muho --as <mission>/<node>`) and, when unbinding or deleting the Mission, simply strips `muho.*` labels while leaving your original process running.

## Session-Centric Archiving & Native Resume

Nodes are lightweight topology slots, while **Sessions** hold valuable conversation history. Muho archives **Sessions**, not Nodes:

```sh
# Archive a node's session (optionally dropping its temporary worktree)
muho node archive exp-r2 -m icse27 \
  --title "R2 ablation completed" \
  --summary "Module-X ablation drops F1 by 3.2 pts; tables saved in shared/r2.md" \
  --tag ablation

# Search archives across all Missions
muho archive ls --all --q "ablation"

# Restore with native CLI --resume (or Context-Bootstrap fallback across machines/clients)
muho archive restore <archive_id> --mission icse27 --node-id exp-r2-followup
```

When restoring on the same machine and CLI, Muho invokes the harness's native resume flag (`codex resume`, `claude --resume`, `opencode --session`, `kimi --session`, `agy --conversation`, `pi --session`). If you restore onto a different machine or switch CLIs, Muho seamlessly falls back to **Context-Bootstrap** using the mirrored JSONL transcript summary.
