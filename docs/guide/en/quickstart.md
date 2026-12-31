# Quickstart

Create a Mission, start a local lead agent, attach a remote SSH box, spawn an isolated child node, and coordinate across hosts—without SSH-ing back and forth.

## 1. Create a Mission & Local Node

In **Muho Desktop / Web**: click **New Mission**, choose the **General** template (or **Research** for experiment + paper projects), enter a Mission name (Muho suggests a unique ID automatically; expand **Mission ID & more settings** to customize the ID, background, or knowledge links), and click **Create Mission**. Then add node `lead` (`local`, a trusted Git repo, `codex` or `claude`) and give it a starter prompt. Or run from the CLI inside a trusted repo:

```sh
muho mission create first-run --name "First run" --template general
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

## 5. Start a Research Mission (Experiments + Paper)

For research projects that combine remote experiments with manuscript writing, start directly in **Research** mode:

1. Click **New Mission** and select the **Research** template. Enter a name (for example, `ICSE Paper Revision`).
2. Optionally link your paper project right in the wizard (or bind it later in **Edit Mission**), then click **Create Mission**.
3. Add your experiment nodes on a remote GPU machine alongside your paper-writing or review nodes inside the same Mission so tables, plots, and notes flow through `shared/`.

From the CLI:

```sh
muho mission create icse27-paper --name "ICSE 27 Paper" --template research
muho mission show -m icse27-paper
```

To switch an existing Mission later, open **Edit Mission** or run `muho mission edit -m <id> --template research`. See [Research Workflow](./research-workflow.md) for the complete end-to-end research setup.

## 6. Try Muho Bot (Optional)

Open the **Muho Bot** sidebar and delegate in plain language:

```text
@bench check whether the baseline finished and ask @lead to summarize the findings in shared/summary.md
```

Muho Bot checks status quietly first, delegates asynchronously, and reports back only when work settles or needs your decision.

## Next

- [Research Workflow](./research-workflow.md) · [Missions & Shared Context](./missions-and-context.md) · [Node Tree & Reconcile](./node-tree-and-reconcile.md) · [Messaging & Kanban](./messaging-and-kanban.md)
