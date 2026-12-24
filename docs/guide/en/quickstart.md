# Quickstart

Create a Mission, start a local lead agent, attach a remote SSH box, spawn an isolated child node, and coordinate across hosts—without SSH-ing back and forth.

## 1. Create a Mission & Local Node

In **Muho Desktop / Web**: click **New Mission** (`first-run`), add node `lead` (`local`, a trusted Git repo, `codex` or `claude`), and give it a starter prompt. Or run from the CLI inside a trusted repo:

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --dry-run && muho reconcile -m first-run --apply
muho send lead -m first-run "Find the test command, run one focused test, and summarize the result."
```

Open `first-run → lead` in the Workbench to watch the session live.

## 2. Attach a Remote Machine

Add any SSH host reachable from Muho Server (UI: **Machines → Add Machine**, or CLI):

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho machine ls
```

`--install` installs `hc-core` remotely if missing. Drop `--no-sync` to sync global Skills too.

## 3. Spawn a Remote Child Node & Log Shell

Add a child node `bench` on `gpu` with a different CLI (`opencode`) in its own Git Worktree, plus a Pure Terminal tailing GPU metrics:

```sh
muho node add bench -m first-run --parent lead --machine gpu \
  --workspace /srv/project --client opencode --worktree --role "Run remote benchmarks"
muho reconcile -m first-run --apply
muho spawn-terminal gpu-logs -m first-run --machine gpu --workspace /srv/project --cmd "nvidia-smi -l 5"
```

Muho creates `/srv/project/.muho-worktrees/first-run/bench`, pushes its zero-dependency `muho` Thin Client to `~/.muho/bin/muho` on `gpu`, and sets up the reverse callback tunnel automatically.

## 4. Coordinate & Inspect

Check live status and send a state-aware message (queued automatically if `bench` is busy):

```sh
muho status -m first-run
muho send bench -m first-run "Run the baseline benchmark and write results to shared/bench.md."
```

- **Files & Git Diffs**: Browse `local` and `gpu` workspaces in the **Files** tab, preview Markdown/images/HTML, and leave inline Diff Review comments that route back to the owning node.
- **Shared Space**: Read cross-machine outputs with `muho shared ls -m first-run` and `muho shared read bench.md -m first-run`.
- **Live Attention**: Resolve `muho ask-human` escalations or blocked dialogs from the **Live Attention** strip or `muho inbox ls -m first-run`.

## 5. Try Muho Bot (Optional)

Open the **Muho Bot** sidebar and delegate in plain language:

```text
@bench check whether the baseline finished and ask @lead to summarize the findings in shared/summary.md
```

Muho Bot checks status quietly first, delegates asynchronously, and reports back only when work settles or needs your decision.

## Next

- [Missions & Shared Context](./missions-and-context.md) · [Node Tree & Reconcile](./node-tree-and-reconcile.md) · [Messaging & Kanban](./messaging-and-kanban.md)
