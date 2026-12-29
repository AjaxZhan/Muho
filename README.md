<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**Turn scattered coding agents across machines into one team.**

Stop being the human clipboard between **Claude Code** on your laptop, **Codex & OpenCode** on GPU servers, and a dozen SSH tabs.<br />
Muho unites your coding CLIs, remote machines, and messy context into one **Mission** —<br />
with a visual node tree, non-interrupting messaging, a central **Muho Bot**, and instant terminal glossary learning.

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

[**Download Desktop**](https://github.com/AjaxZhan/muho/releases/latest) · [**Website & Docs**](https://ajaxzhan.github.io/muho/) · [The Story](#why-muho) · [Features](#what-makes-muho-different) · [Architecture](#architecture) · [Quick start](#quick-start) · [简体中文](./README.zh-CN.md)

https://github.com/user-attachments/assets/4e738afc-86a0-4fbc-8e5e-9cb10c5ab5d5

<em>36s launch film — Cross-machine · Cross-harness · One shared context (unmute for sound)</em>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho Workbench showing a branching top-down Node Tree across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a pure terminal, with dashed cross-machine communication arrows and a live Activity panel." />
</picture>

<em>One Mission · Three machines (<code>local</code>, <code>gpu1</code>, <code>dev-box</code>) · Four coding CLIs + a live shell · Branching Node Tree &amp; live cross-node messages</em>

</div>

## Why Muho

You have a good research idea — or an ambitious systems project — but the work never lives in one place.

Your notes and draft live on your laptop (**Claude Code**). Your experiments run on a remote GPU server (**Codex**, **OpenCode**, and a shell tailing CUDA logs). Verification runs on a dev box (**Kimi Code**). Terminal multiplexers keep those panes alive, and single-machine orchestrators handle *one repo → one PR*, yet **your agent context stays shattered across machines**:

- Every new session wakes up blind, forcing you to repeat the same background, paths, and rules.
- Remote results stay stranded until you copy-paste them back, and pinging a busy terminal interrupts active tool calls.

**Muho is the missing context layer.** Built natively on [Herdr](https://herdr.dev/core/) (`hc-core`) and the coding CLIs you already use — zero lock-in, zero rewritten agent loops — it unites all of them into **one Mission that shares one brain**.

## What Makes Muho Different

### 1. One Mission, One Shared Context
Organize work around a **Mission** with shared background, reference pointers, team rules (`AGENTS.md`), a `shared/` folder, a DAG task board (`shared/kanban/`), and readable session mirrors (`muho session read`). Every new or resumed agent wakes up aligned — **no FUSE mounts, no repeated briefings**.

### 2. Mix the Best CLI Across Any Machine
Run **Claude Code, Codex, OpenCode, Kimi Code, Antigravity (`agy`), Pi, Oh My Pi (`omp`), MiniMax Code (`mcode`)**, and **Pure Terminals** together across your laptop, Mac Mini, and SSH GPU/dev servers. Each machine keeps its own checkout and isolated **Git Worktrees**; Muho auto-pushes a zero-dep POSIX `muho` client and syncs your skills.

### 3. Live Visual Node Tree & Safe Reconcile
Track parent-child delegations, cross-node message flows, worktrees, and inline diffs in a live **Node Tree** (`Hierarchy`, `Constellation`, `Flight Deck`). Declarative **Reconcile** keeps `mission.yaml` aligned with live terminals — `--dry-run` preview, zero silent kills, auto-resume, and one-click adoption of running Herdr panes.

### 4. Messaging That Never Interrupts Work
Agents delegate, report, and hand off work across machines via `muho send` and `shared/`. Routine messages **queue and coalesce into one `<muho_inbox>` delivery** while a node is busy — never hijacking tool calls — with full audit logs, withdrawal before delivery, urgent Steer, and `ask-human` escalations.

### 5. Central Muho Bot + Direct Terminal Control
Delegate across Missions in plain language via **Muho Bot** (sidebar or **Feishu private chat**). It picks or reuses the right node, filters noise with `[SILENT_ACK]`, and surfaces only real blockers in **Live Attention** (auto-resolving on recovery) — while every live PTY terminal stays one click away.

### 6. Learn Unfamiliar Terms Right From the Terminal
Spot an unfamiliar paper term, CUDA flag, or acronym in live agent output? Capture it with terminal context into your **Glossary Basket**, batch-explain terms in read-only mode tailored to your Mission, and grow a shared `shared/glossary.md` for both you and your agents.

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <img src="./docs/assets/architecture-light.svg" width="100%" alt="Desktop, web, mobile, CLI and Feishu connect to Muho Server. Herdr Core hosts agents and shells on local, gpu1 and dev-box." />
  </picture>
</p>

### The Craft Under the Hood

- **Strict 3-Layer Acyclic Stack (`Pure Clients → Muho Server → Execution Machines`)** — Clients (Desktop, Web, Mobile, CLI, Feishu) hold zero business state. Desktop isolates each Server behind a per-window `LoopbackProxy`, connects over zero-exposure `ssh -L` tunnels or revocable `muho-pair://` HTTPS tokens, and forwards remote dev servers to localhost via raw TCP-over-WS (`WS /ws/ports/tunnel`).
- **Zero-Invasion Runtime (`Zero ACP · Zero FUSE · Zero CODEX_HOME Override`)** — Downstream PTYs run natively on **Herdr (`hc-core`)** over a single Framed JSON-RPC + CREDIT stream using your existing CLI logins. Upstream callbacks use an auto-pushed zero-dependency POSIX `muho` Thin Client that auto-negotiates **Direct / SSH `-R` (TCP or Unix Socket) / `hc-relay`** with scoped `MUHO_NODE_TOKEN` auth.
- **Prefix-Cache-Safe SuperAgent & Zero-Zombie Live Attention** — Muho Bot rotates long threads cleanly into `MEMORY.md` without mutating active prefixes (preserving prompt cache hits), recalls worker or router history on demand by ID, and debounces (`2.5s`) + auto-resolves transient `blocked`/`error` alerts on recovery.
- **1-Card-1-File DAG Kanban & Pre-Dispatch Review** — Cards live as standalone `cards/*.yaml` files with optimistic version locks (zero multi-agent write conflicts), `depends_on` cycle checks, and an independent pre-dispatch review gate so agent drafts never jump the gun when auto-dispatch is enabled.

## Quick start

Install [Herdr Core](https://herdr.dev/core/) (`hc`) on the machine running Muho Server (for a local Desktop setup, that's your own computer). Install and sign in to each coding CLI on the machines where you plan to run it.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`) · Oh My Pi (`omp`) · MiniMax Code (`mcode`)

### Desktop (Recommended)

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG), **Linux** (x64, AppImage or DEB), or **Windows** (x64, setup.exe). Desktop bundles a local Muho Server and can also connect to always-on remote Servers.

The first Desktop launch and the standalone installer both set up `muho` on your user `PATH`. Open a new terminal and run `muho version` to check it.

> [!NOTE]
> **Muho Desktop** (or CLI + Web) is recommended for daily use. The mobile companion app (`apps/mobile`) is currently an early **beta** and not yet mature.

**Install and launch Muho Desktop with one command.** Both commands download the latest stable release and verify its SHA-256 checksum.

**macOS · Terminal**

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

**Windows x64 · PowerShell**

Install Git for Windows with Git Bash, then reopen PowerShell and run the command below.

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open
```

> [!IMPORTANT]
> Start with a trusted checkout. By default Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions`. These agents can edit files and run commands without prompting. [Launch settings for each CLI](./docs/architecture/04-harness-and-muho-skill.md)

1. Choose **New Mission** and give it an ID such as `first-run`.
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

### Add a remote machine & cross-harness node

In **Machines**, add an SSH host. In `first-run`, add a child node under `lead`, choose the remote machine, pick a directory there, and select any installed CLI (or **Pure Terminal**).

To do the same with the CLI, replace `gpu-box` with an SSH host reachable from Muho Server and `/srv/project` with a directory on that host (`--install` installs Herdr Core remotely):

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho automatically pushes the zero-dependency `muho` Thin Client to `gpu` and establishes the reverse callback tunnel — `bench` can immediately report back to `lead` via `muho send` and exchange files through `shared/`.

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

Read [CONTRIBUTING.md](./CONTRIBUTING.md), the [repository guide](./AGENTS.md), and the [glossary](./docs/GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to verify your changes.

## License

Muho is open-source software licensed under the [MIT License](./LICENSE).

[Website & Docs](https://ajaxzhan.github.io/muho/) · [User Guide](./docs/guide/en/introduction.md) · [Changelog](./CHANGELOG.md) · [Security](./SECURITY.md) · [Code of Conduct](./CODE_OF_CONDUCT.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
