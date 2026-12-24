<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**Turn scattered coding agents across machines into one team.**

Stop being the human clipboard between **Claude Code** on your laptop, **Codex & OpenCode** on GPU servers, and a dozen SSH tabs.<br />
Muho unites your coding CLIs, remote machines, and messy context into one **Mission** —<br />
with a visual node tree, non-interrupting messaging, a central **Muho Bot**, and instant terminal glossary learning.

[**Download Desktop**](https://github.com/AjaxZhan/muho/releases/latest) · [The Story](#why-muho) · [Features](#what-makes-muho-different) · [Architecture](#architecture) · [Quick start](#quick-start) · [MIT License](./LICENSE) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho Workbench showing a branching top-down Node Tree across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a pure terminal, with dashed cross-machine communication arrows and a live Activity panel." />
</picture>

<em>One Mission · Three machines (<code>local</code>, <code>gpu1</code>, <code>dev-box</code>) · Four coding CLIs + a live shell · Branching Node Tree &amp; live cross-node messages</em>

</div>

## Why Muho

Picture a real deadline — a paper rebuttal, a distributed benchmark, or a cross-repo systems refactor.

**Claude Code** on your laptop is drafting the write-up. **Codex** and **OpenCode** on a remote GPU server are running parallel experiments in separate Git worktrees while a shell tails CUDA logs. **Kimi Code** on a dev box is verifying numbers across seeds.

Terminal multiplexers like tmux or [Herdr](https://herdr.dev/core/) keep those remote sessions alive — a huge step forward — while single-machine orchestrators work well for *one local repo → one branch → one PR*. Yet neither solves what actually drains your day: **your agent context is shattered across machines**.

- Every new session wakes up blind, forcing you to repeat the same background, paths, and rules.
- Remote results stay trapped on remote hosts until you copy-paste them back to your laptop.
- Sending raw text to a busy terminal hijacks active tool calls mid-flight.
- Your attention splits across ten windows, stale alerts, and unsearchable histories.

**Muho is the missing context and coordination layer.** Built natively on `hc-core` and the CLI coding harnesses you already pay for — zero wrapper lock-in, zero rewritten agent loops — it turns isolated agents and shells across machines into **one Mission that shares one brain**.

In the screenshot above, `lead` (**Codex**, `local`) fans out parallel worktrees on `gpu1` (`r2-ablation` in **OpenCode** + a live shell `r2-train`, `r3-latency` in **Codex**) and dispatches independent verification to `dev-box` (`verifier`, **Kimi Code**). Verified results flow straight through `shared/` and queued messages to `writer` (**Claude Code**, `local`). When `r3-latency` hits CUDA OOM, the blocker bubbles up to **Inbox** (or **Feishu**) — decide once, or click any node to step directly into its live terminal.

## What Makes Muho Different

### 1. One Mission, One Shared Context
Stop babysitting ad-hoc chat tabs. Organize your project around a **Mission** that bundles shared background, reference links, team rules (`AGENTS.md`), a shared artifact directory (`shared/`), a DAG task board (`shared/kanban/`), and readable cross-machine session mirrors (`muho session read`). Every new or resumed agent wakes up aligned — **no FUSE mounts, no repeated briefings**.

### 2. Mix the Best CLI Across Any Machine
Run **Claude Code, Codex, OpenCode, Kimi Code, Antigravity (`agy`), Pi**, and **Pure Terminals** together across your laptop, always-on Mac Mini, and remote SSH GPU/dev servers. Each machine keeps its own local checkout and isolated **Git Worktrees**; Muho automatically pushes a zero-dependency POSIX `muho` Thin Client and curated skills to every remote host.

### 3. Live Visual Node Tree & Safe Reconcile
See every agent and shell across machines in a live **Node Tree** (`Hierarchy`, `Constellation`, or `Flight Deck`) with parent-child delegations, cross-node message flows, worktree badges, and inline file diffs. Declarative **Reconcile** keeps `mission.yaml` aligned with live terminals (`--dry-run` preview, zero silent kills, sleep/network auto-resume, and one-click adoption of running Herdr terminals).

### 4. Messaging That Never Interrupts Work
Agents delegate, report, and hand off results across machines via `muho send` and `shared/`. Because Muho reads each terminal's native lifecycle (`idle | working | done | blocked | error`), routine messages **automatically queue and coalesce into one `<muho_inbox>` delivery** when a busy agent finishes its turn — with full audit trails, pre-delivery withdrawal, urgent Steer, and structured `ask-human` escalations.

### 5. Central Muho Bot + Direct Terminal Control
Delegate across Missions in plain language via **Muho Bot** (right sidebar or **Feishu private chat**). It picks or reuses the right idle node, tracks completion, silences routine chatter with `[SILENT_ACK]`, and pins only real blockers in **Live Attention** (auto-resolving the millisecond a node recovers). Unlike black-box bots, Muho keeps **dual-track control**: your full Mission tree and every live PTY terminal are always one click away.

### 6. Learn Unfamiliar Terms Right From the Terminal
Spot an unfamiliar paper term, CUDA flag, or system acronym scrolling through live agent output? Capture it with surrounding terminal context into your **Glossary Basket**, batch-explain terms in read-only mode tailored to your current Mission, and sync a reusable `shared/glossary.md` that both you and your agents can reference.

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

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`)

### Desktop (Recommended)

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG) or **Linux** (x64, AppImage or DEB). Desktop bundles a local Muho Server and can also connect to always-on remote Servers.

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

Read the [repository guide](./AGENTS.md) and [glossary](./docs/GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to verify your changes.

## License

Muho is open-source software licensed under the [MIT License](./LICENSE).

[Documentation](./docs/README.md) · [CLI reference](./docs/architecture/07-cli-spec.md) · [Architecture specs](./docs/architecture/00-system-overview.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
