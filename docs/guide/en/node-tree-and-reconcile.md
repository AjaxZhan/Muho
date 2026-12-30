# Node Tree & Reconcile

A Mission runs as a **Node Tree**: a flat list of Nodes linked by `parent`, spanning any mix of Execution Machines and coding CLIs.

## Agent Nodes vs. Pure Terminals

Every Node maps 1:1 to a single `hc-core` terminal `(machine, space, tag, address)`:

| Kind | `agent` | Behavior | Commands |
| :--- | :--- | :--- | :--- |
| **Agent Node** | `codex`, `claude`, `opencode`, `kimi`, `agy`, `pi`, `omp`, `mcode` | Tracks one resumable main session, receives `<muho_msg>` envelopes, and tracks turn diffs. | `muho send`, `muho delegate`, `muho session read`, `muho node archive` |
| **Pure Terminal** | `null` (`--client none`) | Plain shell or persisted `--cmd` (training loop, dev server, `nvidia-smi`). Never receives XML envelopes. | `muho spawn-terminal`, `muho terminal exec`, `muho terminal read`, `muho terminal restart` |

Switch between **Hierarchy** (tree + live message flows), **Constellation** (spatial graph for multi-root Missions), and **Flight Deck** (status overview). Extra browser tabs default to read-only (`observe: true`) so window sizes don't fight; click to take input anytime.

## Switch or repair the main session

Use the coding CLI’s own commands to start, resume, or fork a session. Muho follows the confirmed main session while internal agents run. When the terminal shows a child session notice, return to the main session to resume automatic delivery.

If Muho reports a conflicting session or a saved child session, find the main session ID in the CLI’s history. Open **… → Restart with main session ID** in the terminal, enter the ID, and confirm. Restarting interrupts work in that terminal. Muho checks the session record, workspace, and ownership first. Restart older terminals when idle to load the updated extensions.

## Move nodes in the sidebar

Expand a Mission and drag a node to the **center of another row**. Release when the row is outlined to make that node the new parent. The entire subtree moves with it. Drop on the **Mission heading** to return to the root level. To reorder siblings, drop on the blue line at the top or bottom edge of a sibling. Press Esc to cancel a drag.

## Git Worktrees & Workspace Inheritance

Pass `--worktree` when parallel agents edit the same repo—even on the same remote box. Muho creates `<repo>/.muho-worktrees/<mission>/<node>`, hides it in `.git/info/exclude`, and lets child Pure Terminals inherit it with `--inherit-workspace`:

```sh
muho node add exp-r2 -m icse27 --parent lead --machine gpu1 \
  --workspace /data/work/repo --client codex --worktree --role "Run R2 ablation"
muho spawn-terminal exp-r2-train --inherit-workspace --cmd "python train.py --ablate module_x"
```

## Non-Destructive Reconcile

`muho reconcile` compares `mission.yaml` against live `hc-core` terminals (`--dry-run` to preview, `--apply` to execute):

| State | Meaning | Action |
| :--- | :--- | :--- |
| **`synced`** | Matches `mission.yaml` | None |
| **`missing`** | Declared, not running | Spawns parent-first and backfills `hc.address` |
| **`stopped`** | Exited or degraded to a bare shell | Honestly marked `stopped` (never faked as `idle`); resumes in place via native `--resume` on click, delivery, or `--respawn-stopped` |
| **`drifted`** | Metadata or config differs | Hot fields (`parent`, `tag`, `space`) update with zero restart; cold fields (`workspace`, `model`) ask first |
| **`machine_offline`** | Remote host unreachable or `needs_login` | Never marked `stopped`; pauses delivery, raises Live Attention, reconnects automatically |
| **`orphaned`** | Live terminal removed from `mission.yaml` | **Zero silent kills**—explicitly choose to re-adopt or terminate |

## Adopting Existing Herdr Terminals

Bring already-running `hc` agents or shells into a Mission without restarting them. Unbinding or deleting the Mission strips `muho.*` labels and leaves your original processes running:

```sh
muho hc ls --unmanaged
muho node adopt gpu1/t1r worker1 -m first-run --parent lead --bootstrap
muho node adopt --space my-space --machine local -m first-run
```

## Archiving Sessions

Removing a node or archiving its session moves its direct children up one level. Children of a root node become roots themselves. Each direct Agent child receives a notice naming its new parent or root status. No action or reply is needed.

Nodes are disposable slots; **Sessions** hold the history. Archive a finished session (optionally dropping its worktree) and restore it later—natively on the same machine/CLI, or via **Context-Bootstrap** across machines or CLIs:

```sh
muho node archive exp-r2 -m icse27 --title "R2 ablation completed" --summary "Tables in shared/r2.md" --tag ablation
muho archive ls --all --q "ablation"
muho archive restore <archive_id> --mission icse27 --node-id exp-r2-followup
```

Deep spec: [`02-hc-bridge-and-reconcile.md`](../../architecture/02-hc-bridge-and-reconcile.md).
