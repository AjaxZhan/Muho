<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**One workbench for coding agents and terminals across machines.**

Run Codex on your laptop, Claude Code on a dev server, and a benchmark on a GPU box.<br />
Follow the work, review the diff, and take over any terminal from one window.

[**Download**](https://github.com/AjaxZhan/muho/releases/latest) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Docs](./docs/README.md) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho groups six nodes by machine. A GPU benchmark has run out of memory, a reviewer is checking the logs, and the lead is waiting for a decision." />
</picture>

<em>Demo · Two machines, five coding agents and a shell.</em>

</div>

## What happens when a run stalls?

In the example above, the baseline is done. The latency test ran out of GPU memory at batch size 64. Should the agent halve the batch size, or would that invalidate the comparison?

- **See the failure in context.** Open the live terminal on `gpu-01` and inspect the run alongside the baseline. Switch from machine view to the Node Tree to see who delegated the work.
- **Make the call once.** An agent can ask through `muho ask-human`. Reply in the Inbox and the answer goes back to the requesting agent. Routine messages queue while an agent is busy.
- **Review the result.** The reviewer can put verified numbers in `shared/metrics.md` for the report writer. Open **Files**, compare the changes, and send a line comment straight to the agent.

Muho groups the goal, agents, terminals, shared files and Kanban board into a **Mission**. You can work directly in a node or ask **Muho Bot** in the sidebar to coordinate across Missions.

> Which runs are waiting on me? Ask the reviewer to check whether the two batches are comparable before we rerun anything.

## Quick start

Install [Herdr Core](https://herdr.dev/core/) (`hc`) on the machine running Muho Server. Sign in to your preferred coding CLI on each machine where it will run.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`)

### Desktop

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG) or **Linux** (x64, AppImage or DEB). Desktop includes a local Muho Server.

On macOS you can also install and launch Desktop from the terminal.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!IMPORTANT]
> Start with a trusted checkout. By default Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions`. These agents can edit files and run commands without prompting. [Launch settings for each CLI](./docs/architecture/04-harness-and-muho-skill.md)

1. Create a Mission with **New Mission** (新建 Mission). Give it an ID such as `first-run`.
2. Choose **Add node** (添加节点), enter `lead` as the node ID, select the local machine, pick your repository and choose a CLI.
3. In the terminal that opens, ask the agent to **find the test command, run one focused test and summarize the result**. Add a terminal node to watch logs alongside it.

<details>
<summary><strong>CLI + web workbench</strong> · macOS and Linux, x64 and arm64</summary>

Install the CLI and web bundle on the host that will run the Server. The [installer](./scripts/install.sh) checks the release checksum and puts `muho` in `~/.local/bin` by default.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho serve
```

Open the one-time login URL printed by the Server. Leave it running. To create the same Mission from the CLI, open a second terminal in a trusted repository on that host. This example uses Codex.

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply
muho send lead -m first-run "Find the test command, run one focused test and summarize the result."
```

Open `first-run → lead` in the workbench to follow the session. To preview which terminals Muho will start, use `--dry-run` in place of `--apply`.

</details>

## How it works

```mermaid
flowchart LR
    client["Desktop · Web · CLI"] --> server["Muho Server"]
    server --> local["Local · Agents and shells"]
    server -->|SSH| remote["Remote · Agents and shells"]
```

**Muho Server** keeps the Mission state, message queues and shared files. **Herdr Core** hosts the live terminals on each execution machine. You can close the workbench and reconnect to running sessions while the hosts stay online.

| When you want to… | Use Muho to… |
| --- | --- |
| Work on two fixes in parallel | Give each agent its own Git worktree, then compare branches in **Files**. |
| Bring in an existing session | Adopt a running Herdr terminal into a Mission and keep its current session. |
| Hand off work across machines | Share selected files through `shared/` and link Kanban cards by dependency. Each machine uses its own checkout. |
| Check in from another device | Run Muho Server on an always-on host, connect over SSH and forward a remote dev server to localhost. |

### Add a remote terminal

In the **Devices** (设备) view, add an SSH host. In `first-run`, add a terminal under `lead`, choose the remote machine and select an existing directory there.

To do the same with the CLI, replace `gpu-box` with an SSH host reachable from Muho Server and `/srv/project` with a directory on that host. `--install` requests remote installation of Herdr Core.

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client none
muho reconcile -m first-run --apply
```

Open `bench` under `lead` to run your benchmark. To start a Claude Code node instead, choose `--client claude` on a machine where that CLI is set up.

## From source

With [Bun](https://bun.sh/) installed, you can explore the sample Mission in a browser.

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

Open the URL printed by Vite. The workbench uses demo data when it cannot reach a local Muho Server. For live sessions, start `bun run packages/cli/src/bin.ts serve` in a second terminal and use the one-time login code in the workbench.

## Contributing

Read the [repository guide](./AGENTS.md) and [glossary](./GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to check your changes.

[Documentation](./docs/README.md) · [CLI reference](./docs/architecture/07-cli-spec.md) · [Architecture](./docs/architecture/00-system-overview.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
