# Quickstart

In five minutes, you will create a Mission, launch a local lead agent, attach a remote SSH Execution Machine, spawn a cross-harness child node, reconcile live terminals, and exchange state-aware messages.

## 1. Create Your First Mission & Local Node

### Using Muho Desktop / Web Workbench

1. Open Muho Desktop (or open the bootstrap URL printed by `muho serve`).
2. Click **New Mission** and enter an ID such as `first-run`.
3. Click **Add Node**:
   - **Node ID**: `lead`
   - **Machine**: `local`
   - **Workspace**: pick a trusted local Git repository
   - **Client**: choose an installed CLI (e.g. `codex` or `claude`)
4. In the live terminal that opens, ask the agent:
   > *"Find the test command, run one focused test, and summarize the result."*
5. Optionally add a **Pure Terminal Node** alongside `lead` to watch build logs or run dev servers in the same Node Tree.

### Using the `muho` CLI

From a terminal inside a trusted repository on the Muho Server host:

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
```

Preview what Muho plans to launch with `--dry-run`, then apply it:

```sh
muho reconcile -m first-run --dry-run
muho reconcile -m first-run --apply
```

Send your first structured task to `lead`:

```sh
muho send lead -m first-run "Find the test command, run one focused test, and summarize the result."
```

Open `first-run → lead` in Muho Desktop or your browser to watch the session live.

## 2. Add a Remote Execution Machine

Connect any SSH host reachable from your Muho Server (replace `gpu-box` with your SSH alias or `user@host`, and `/srv/project` with a directory on that host).

- **In the UI**: Open **Machines** in the left rail, click **Add Machine**, choose a host from your SSH config (or enter a target), and enable automatic Herdr Core installation if needed.
- **Via CLI**:

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho machine ls
```

> [!TIP]
> `--install` automatically installs `hc-core` on the remote host if it is missing. Omit `--no-sync` if you want Muho to immediately sync your curated global Skills to the new machine as well.

## 3. Spawn a Remote Cross-Harness Child Node

Now add a child node `bench` under `lead` running a different coding CLI (such as `opencode` or `codex`) on `gpu`, optionally isolated in its own Git Worktree (`--worktree`):

```sh
muho node add bench -m first-run \
  --parent lead \
  --machine gpu \
  --workspace /srv/project \
  --client opencode \
  --worktree \
  --role "Run remote benchmarks"

muho reconcile -m first-run --apply
```

Behind the scenes, Muho automatically:
1. Creates an isolated worktree at `/srv/project/.muho-worktrees/first-run/bench`.
2. Pushes the zero-dependency POSIX `muho` Thin Client to `~/.muho/bin/muho` on `gpu`.
3. Establishes a reverse callback tunnel (`direct`, `ssh-reverse`, or `hc-relay`) with a scoped `MUHO_NODE_TOKEN`.

You can also add a **Pure Terminal Node** on `gpu` that automatically inherits `bench`'s worktree path (`--inherit-workspace`) to tail GPU logs:

```sh
muho spawn-terminal gpu-logs -m first-run \
  --machine gpu \
  --workspace /srv/project \
  --cmd "nvidia-smi -l 5"
```

## 4. Coordinate, Inspect Diffs, and Check Live Attention

Check the live topology, queue depth, and any drift across machines:

```sh
muho status -m first-run
```

Send a message to `bench` (if `bench` is `working`, Muho queues it and delivers once the current turn finishes):

```sh
muho send bench -m first-run "Run the baseline benchmark and write results to shared/bench.md."
```

Inspect what your agents wrote without SSH-ing back and forth:

- **Files & Git Diffs**: Open the **Files** tab in the Workbench to browse both `local` and `gpu` workspaces, preview Markdown/images/HTML, inspect **Git Changes** per repository, and leave inline Diff Review comments that deliver straight back to the owning node.
- **Shared Space (`shared/`)**: Read files written by remote nodes via `muho shared ls -m first-run` and `muho shared read bench.md -m first-run`.
- **Live Attention / Inbox**: If an agent hits an ambiguous decision (`muho ask-human`) or stays `blocked`, review and resolve it from the **Live Attention** strip or via `muho inbox ls -m first-run`.

## 5. Try Muho Bot (Optional)

Instead of issuing every command manually, open the **Muho Bot** console or right-hand sidebar and type in plain language:

```text
@bench check whether the baseline finished and ask @lead to summarize the findings in shared/summary.md
```

Muho Bot checks node status silently first, delegates asynchronously, and reports back only when work settles or needs your decision.

## Next Steps

- Learn how context stays unified without FUSE in [Missions & Shared Context](./missions-and-context.md).
- Explore how `mission.yaml` stays in sync with live terminals in [Node Tree & Reconcile](./node-tree-and-reconcile.md).
- Dive into non-interrupting messaging and DAG boards in [Messaging & Kanban](./messaging-and-kanban.md).
