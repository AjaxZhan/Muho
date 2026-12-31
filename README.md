<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**Bring your coding agents together across machines.**

Write code on your laptop, run experiments on a GPU server, and review the results alongside your paper.<br />
Muho puts your existing CLIs and remote terminals in one Mission. Ask Muho Bot to coordinate or jump into any terminal yourself.

<p align="center">
  <a href="https://github.com/anthropics/claude-code" title="Works with Claude Code"><img src="./docs/assets/cli/claude-code.svg" height="32" alt="Claude Code" /></a>
  <a href="https://github.com/openai/codex" title="Works with Codex"><img src="./docs/assets/cli/codex.svg" height="32" alt="Codex" /></a>
  <a href="https://github.com/anomalyco/opencode" title="Works with OpenCode"><img src="./docs/assets/cli/opencode.svg" height="32" alt="OpenCode" /></a>
  <a href="https://github.com/MoonshotAI/kimi-code" title="Works with Kimi Code"><img src="./docs/assets/cli/kimi-code.svg" height="32" alt="Kimi Code" /></a>
  <a href="https://antigravity.google/product/antigravity-cli/" title="Works with Antigravity"><img src="./docs/assets/cli/antigravity.svg" height="32" alt="Antigravity" /></a>
  <a href="https://github.com/earendil-works/pi" title="Works with Pi"><img src="./docs/assets/cli/pi.svg" height="32" alt="Pi" /></a>
  <a href="https://github.com/can1357/oh-my-pi" title="Works with Oh My Pi (OMP)"><img src="./docs/assets/cli/omp.svg" height="32" alt="Oh My Pi" /></a>
  <a href="https://github.com/MiniMax-AI/minimax-code" title="Works with MiniMax Code"><img src="./docs/assets/cli/minimax-code.svg" height="32" alt="MiniMax Code" /></a>
</p>

[**Download Desktop**](https://github.com/AjaxZhan/muho/releases/latest) · [**Website & Docs**](https://ajaxzhan.github.io/muho/) · [Research Mode](#research-mode-in-action) · [Capabilities](#core-capabilities) · [Architecture](#architecture) · [Quick start](#quick-start) · [简体中文](./README.zh-CN.md)

https://github.com/user-attachments/assets/4e738afc-86a0-4fbc-8e5e-9cb10c5ab5d5

<em>36s launch film — Cross-machine · Cross-harness · One shared context (unmute for sound)</em>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho Workbench showing a branching top-down Node Tree across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a pure terminal, with dashed cross-machine communication arrows and a live Activity panel." />
</picture>

<em>One Mission · Three machines (<code>local</code>, <code>gpu1</code>, <code>dev-box</code>) · Four coding CLIs + a live shell · Branching Node Tree &amp; live cross-node messages</em>

</div>

## Research Mode in Action

A reviewer asks for one more ablation. Create a Mission with the **Research** template, add an experiment Node, and link your paper. Give Muho Bot the revision request.

> Rerun the ablation on gpu1. Put the mean and variance for each group in the shared results file. Verify the numbers, update Table 2 and the discussion, and leave the draft for my review.

Check the training log while the run is in progress. When the results arrive, review **LaTeX and PDF side by side**, jump from the table back to its source, and sync the changes you approve. [Walk through a paper revision](https://ajaxzhan.github.io/muho/docs/research-workflow)

## Core Capabilities

- **Across machines** · Drag Nodes to change who reports to whom. Give parallel edits separate Git worktrees. Busy Agents pick up queued messages when their current turn ends.
- **Project context** · Nodes share a brief, a Kanban board, and results in `shared/`. Archive an entire Mission and restore it when work resumes.
- **Personal memory** · Opt in under **Settings → Memory** to carry your research, writing, and coding preferences into new sessions.

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <img src="./docs/assets/architecture-light.svg" width="100%" alt="Desktop, web, mobile, CLI and Feishu connect to Muho Server. Herdr Core hosts agents and shells on local, gpu1 and dev-box." />
  </picture>
</p>

Muho Server manages tasks and messages. Herdr Core hosts native CLI sessions on each machine. Connect to the same Server from Desktop, the web, or the CLI. [Architecture and ADRs](https://ajaxzhan.github.io/muho/docs/architecture-and-adrs)

## Quick start

Install [Herdr Core](https://herdr.dev/core/) (`hc`) on the machine running Muho Server (for a local Desktop setup, that's your own computer). Install and sign in to each coding CLI on the machines where you plan to run it.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`) · Oh My Pi (`omp`) · MiniMax Code (`mcode`)

### Desktop (Recommended)

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon / Intel DMG), **Linux** (x64 AppImage / DEB), or **Windows** (x64 setup.exe). Desktop bundles a local Muho Server, connects to remote Servers, and adds `muho` to your `PATH` (verify with `muho version`).

**One-command install** (downloads the latest stable release and verifies SHA-256):

**macOS · Terminal**

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

**Windows x64 · PowerShell** (requires Git for Windows with Git Bash)

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open
```

> [!IMPORTANT]
> Start with a trusted checkout. By default Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions`. These agents can edit files and run commands without prompting. [Launch settings for each CLI](./docs/architecture/04-harness-and-muho-skill.md)

1. Choose **New Mission**, pick the **General** or **Research** template, and give it an ID such as `first-run`.
2. Choose **Add Node**, enter `lead` as the node ID, select the local machine, pick your repository and choose a CLI.
3. In the terminal that opens, ask the agent to **find the test command, run one focused test and summarize the result**. Add a terminal node to watch logs alongside it.

<details>
<summary><strong>CLI + web interface</strong> · macOS and Linux (x64, arm64) · Windows (x64 ZIP)</summary>

**Windows x64 · PowerShell**. Run the command printed by the installer to start the Server. You can also extract the entire `windows-x64.zip` and run `.\muho.exe serve` from that directory.

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1)))
```

On macOS or Linux, install the CLI and web bundle on the host that will run the Server. The [installer](./scripts/install.sh) verifies the release checksum and puts `muho` in `~/.local/bin` by default.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

Start Muho Server in a new terminal.

```sh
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

<details>
<summary>Add a remote machine and Node</summary>

Add an SSH host in **Machines**, then add a child node under `lead` picking that machine, directory, and any installed CLI (or **Pure Terminal**) — or run:

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho automatically installs Herdr Core (`--install`), pushes the zero-dep `muho` thin client, and opens the reverse callback tunnel so `bench` can immediately report back via `muho send` and `shared/`.

</details>

**Language** · Follows your system language by default; switch between English and Simplified Chinese from the sidebar or **Settings → Appearance**.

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

Read [CONTRIBUTING.md](./CONTRIBUTING.md), the [repository guide](./AGENTS.md), and the [glossary](./docs/GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to verify your changes.

## License

Muho is open-source software licensed under the [MIT License](./LICENSE).

[Website & Docs](https://ajaxzhan.github.io/muho/) · [Research Workflow](https://ajaxzhan.github.io/muho/docs/research-workflow) · [User Guide](./docs/guide/en/introduction.md) · [Changelog](./CHANGELOG.md) · [Security](./SECURITY.md) · [Code of Conduct](./CODE_OF_CONDUCT.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
