<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**Cross-machine multi-agent mission control.**

Orchestrate **Claude Code, Codex, OpenCode, Kimi Code, Antigravity, Pi**, and live shells across your laptop and remote GPU/dev servers.<br />
Delegate through **Muho Bot** or Feishu, inspect cross-machine topology & diffs, or step straight into any live terminal.

[**Download**](https://github.com/AjaxZhan/muho/releases/latest) · [Architecture](#architecture) · [Quick start](#quick-start) · [Docs](./docs/README.md) · [MIT License](./LICENSE) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="The Mission tree shows agents and a shell on three machines. The activity feed shows messages and file changes." />
</picture>

<em>One Mission · Three machines · Four coding CLIs and a shell</em>

</div>

In this **Mission**, Codex delegates experiments to `gpu1`. Kimi Code on `dev-box` verifies the results and saves a report in `shared/`. Claude Code on `local` uses it to update the paper.

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <img src="./docs/assets/architecture-light.svg" width="100%" alt="Desktop, web, mobile, CLI and Feishu connect to Muho Server. Herdr Core hosts agents and shells on local, gpu1 and dev-box." />
  </picture>
</p>

**Muho Server** manages tasks, messages, and shared files. **Herdr Core** (`hc-core`) hosts the terminals on each machine, so remote jobs keep running when you close your browser.

<details>
<summary>More about working across machines</summary>

- **Parallel changes.** Each machine has its own checkout. Give agents separate Git worktrees and send line comments back to them from **Files**.
- **Task handoffs.** Link tasks on the Kanban board and exchange results through `shared/`. Routine messages queue while an agent is busy. When it needs a decision, reply in your **Inbox**.
- **Live sessions.** Bring an existing Herdr terminal into a Mission, inspect its logs, or take over the session. You can also forward a remote development port to your laptop.

[System architecture](./docs/architecture/00-system-overview.md) · [Messaging and tunnels](./docs/architecture/03-comm-mcp-and-tunnel.md) · [Shared files and Kanban](./docs/architecture/05-shared-and-kanban.md)

</details>

## Quick start

[Herdr Core](https://herdr.dev/core/) (`hc`) hosts the live terminals. Install it on the machine running Muho Server (for a local Desktop setup, that's your own computer). Install and sign in to each coding CLI where you plan to run it.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`)

### Desktop (Recommended)

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG) or **Linux** (x64, AppImage or DEB). Desktop bundles a local Muho Server and can also connect to remote Servers.

> [!NOTE]
> **Muho Desktop** (or CLI + Web) is recommended for daily use. The mobile companion app (`apps/mobile`) is currently an early **beta** and not yet mature.

On macOS you can also install and launch Desktop from the terminal:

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

Install the CLI and web bundle on the host that will run the Server. The [installer](./scripts/install.sh) verifies the release checksum and puts `muho` in `~/.local/bin` by default.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho serve
```

Open the one-time login URL printed by the Server. Leave it running. To create the same Mission from the CLI, open a second terminal in a trusted repository on that host:

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply
muho send lead -m first-run "Find the test command, run one focused test and summarize the result."
```

Open `first-run → lead` in your browser to follow the session. To preview which terminals Muho will start, use `--dry-run` in place of `--apply`.

</details>

### Add a remote machine & cross-harness node

In **Machines**, add an SSH host. In `first-run`, add a child node under `lead`, choose the remote machine, pick a directory there, and select any installed CLI (or **Pure Terminal**).

To do the same with the CLI, replace `gpu-box` with an SSH host reachable from Muho Server and `/srv/project` with a directory on that host (`--install` installs Herdr Core remotely):

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho automatically pushes the zero-dependency `muho` Thin Client to `gpu` and establishes the reverse callback tunnel — `bench` can immediately talk back to `lead` via `muho send` and exchange files through `shared/`.

**Language** · Muho follows your system language by default. Use the language icon in the sidebar or **Settings → Appearance** to switch between English and Simplified Chinese.

## From source

With [Bun](https://bun.sh/) installed, you can explore the interactive cross-machine demo Mission in a browser:

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

Open the URL printed by Vite. The web interface loads the sample multi-machine Mission when it cannot reach a local Muho Server. For live sessions, start `bun run packages/cli/src/bin.ts serve` in a second terminal and enter the one-time login code in your browser.

## Contributing

Read the [repository guide](./AGENTS.md) and [glossary](./docs/GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to verify your changes.

## License

Muho is open-source software licensed under the [MIT License](./LICENSE).

[Documentation](./docs/README.md) · [CLI reference](./docs/architecture/07-cli-spec.md) · [Architecture specs](./docs/architecture/00-system-overview.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
