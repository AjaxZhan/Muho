<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**Coordinate coding agents across machines.**

Codex runs a benchmark on a GPU server. Claude Code uses the results to update the report on your laptop.<br />
Answer questions in one inbox, review diffs line by line, or step into any live terminal.

[**Download**](https://github.com/AjaxZhan/muho/releases/latest) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Docs](./docs/README.md) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho groups six nodes by machine. A GPU benchmark has run out of memory, a reviewer is checking the logs, and the lead is waiting for a decision." />
</picture>

<em>Demo · Two machines, five coding agents and a shell.</em>

</div>

## When the GPU runs out of memory

On `gpu-01`, the baseline is done but the latency test failed at batch size 64. If Codex retries at 32, can you still compare the two runs?

- **Inspect the run.** Open the `latency` terminal on `gpu-01` and compare its logs with the baseline.
- **Decide how to retry.** An agent can ask you through `muho ask-human`. Your Inbox reply goes back to that agent. Routine messages queue while it’s busy.
- **Hand off the results.** When `latency` writes the results to `shared/metrics.md` on the GPU server, `review` and `report` can read them on `studio`. Open **Files** to review the diff and send a line comment directly to the author.

This experiment is a **Mission** with its own agents, terminals, shared files and Kanban board. **Muho Bot** can coordinate work across Missions or handle a request about this run.

> Ask the reviewer whether we can compare batch sizes 32 and 64. If we need to rerun the baseline, check with me first.

## Quick start

[Herdr Core](https://herdr.dev/core/) (`hc`) keeps your terminals running. Install it on the machine running Muho Server. For a local Desktop setup, that’s your own computer. Install and sign in to each coding CLI where you plan to run it.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`)

### Desktop

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG) or **Linux** (x64, AppImage or DEB). Desktop includes a local Muho Server.

On macOS you can also install and launch Desktop from the terminal.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!IMPORTANT]
> Start with a trusted checkout. By default Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions`. These agents can edit files and run commands without prompting. [Launch settings for each CLI](./docs/architecture/04-harness-and-muho-skill.md)

1. Choose **New Mission** and give it an ID such as `first-run`.
2. Choose **Add Node**, enter `lead` as the node ID, select the local machine, pick your repository and choose a CLI.
3. In the terminal that opens, ask the agent to **find the test command, run one focused test and summarize the result**. Add a terminal node to watch logs alongside it.

<details>
<summary><strong>CLI + web interface</strong> · macOS and Linux, x64 and arm64</summary>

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

Open `first-run → lead` in your browser to follow the session. To preview which terminals Muho will start, use `--dry-run` in place of `--apply`.

</details>

**Language** · Muho follows your system language by default. In builds from this branch, use the language icon in the sidebar or **Settings → Appearance** to choose English or Simplified Chinese. On mobile, use the language icon at the top of the home screen.

## How it works

```mermaid
flowchart LR
    client["Desktop · Web · CLI"] --> server["Muho Server"]
    server --> local["Local · Agents and shells"]
    server -->|SSH| remote["Remote · Agents and shells"]
```

**Muho Server** keeps the Mission state, message queues and shared files. **Herdr Core** hosts the live terminals on each execution machine. You can close the browser tab and reconnect to running sessions while the hosts stay online.

| When you want to… | Use Muho to… |
| --- | --- |
| Work on two fixes in parallel | Give each agent its own Git worktree, then compare branches in **Files**. |
| Bring in an existing session | Adopt a running Herdr terminal into a Mission and keep its current session. |
| Hand off work across machines | Share selected files through `shared/` and link Kanban cards by dependency. Each machine uses its own checkout. |
| Check in from another device | Run Muho Server on an always-on host, connect over SSH and forward a remote dev server to localhost. |

### Add a remote terminal

In **Machines**, add an SSH host. In `first-run`, add a terminal under `lead`, choose the remote machine and select an existing directory there.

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

Open the URL printed by Vite. The web interface shows demo data when it cannot reach a local Muho Server. For live sessions, start `bun run packages/cli/src/bin.ts serve` in a second terminal and enter the one-time login code in your browser.

## Contributing

Read the [repository guide](./AGENTS.md) and [glossary](./GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to check your changes.

[Documentation](./docs/README.md) · [CLI reference](./docs/architecture/07-cli-spec.md) · [Architecture](./docs/architecture/00-system-overview.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
