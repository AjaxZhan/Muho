<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**One shared context for every coding agent across your machines.**

Stop copy-pasting between your laptop, GPU boxes, and a dozen SSH tabs.<br />
Unite **Claude Code, Codex, OpenCode, Kimi Code, Antigravity, Pi**, and live shells into one **Mission** —<br />
with a visual node tree, state-aware messaging, a central **Muho Bot**, and instant terminal glossary learning.

[**Download Desktop**](https://github.com/AjaxZhan/muho/releases/latest) · [Why Muho](#why-muho) · [Features](#what-makes-muho-different) · [Architecture](#architecture) · [Quick start](#quick-start) · [MIT License](./LICENSE) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho Workbench showing a branching top-down Node Tree across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a pure terminal, with dashed cross-machine communication arrows and a live Activity panel." />
</picture>

<em>One Mission · Three machines (<code>local</code>, <code>gpu1</code>, <code>dev-box</code>) · Four coding harnesses + a live shell · Branching Node Tree &amp; live cross-node messages</em>

</div>

## Why Muho

Real research and systems work rarely fits on one machine or inside one coding CLI.

During a paper rebuttal, a distributed benchmark, or a cross-repo refactor, you might use **Claude Code** on your laptop to write and review, **Codex** and **OpenCode** on a remote GPU server to run parallel experiments in Git worktrees, **Kimi Code** on a dev box to audit results, and plain shells to watch training logs.

Terminal multiplexers (like tmux or [Herdr](https://herdr.dev/core/)) keep remote panes alive and let you send raw text between windows, while single-machine agent tools assume *1 local repo → 1 branch → 1 PR*. Neither solves the real bottleneck: **fragmented Agent Context**.

- Every new agent starts blind — you repeat the same project background, paths, and rules across machines.
- Machine A has no structured way to hand off verified results to Machine B without you copy-pasting.
- Pinging a busy agent in a terminal interrupts active tool calls mid-flight.
- Your attention fractures across ten tabs, stale alerts, and unsearchable session histories.

**Muho bridges that gap.** Built natively on top of `hc-core` and your existing CLI coding harnesses (with zero wrapper lock-in), Muho turns scattered agents and shells across machines into **one Mission with one shared context**.

In the workbench above:
- `lead` (**Codex** on `local`) spawns isolated Git worktrees on `gpu1` (`r2-ablation` in **OpenCode** + a live shell `r2-train`, `r3-latency` in **Codex**) and an independent verifier on `dev-box` (`verifier` in **Kimi Code**).
- Verified results flow through `shared/` and **state-aware queues** directly to `writer` (**Claude Code** on `local`) — never interrupting active tool calls.
- When `r3-latency` hits CUDA OOM, the escalation bubbles up to **Inbox** (and **Feishu Bot** if bound). Decide once, or click any node to step straight into its live terminal.

## What Makes Muho Different

### 1. Unified Agent Context & Mission-Centric Orchestration
Instead of managing isolated chats or raw panes, organize everything around a **Mission**. Every Mission bundles shared background, `knowledge[]` pointers, team rules (`AGENTS.md`), a shared workspace (`shared/`), a 1-card-1-file DAG task board (`shared/kanban/`), and readable cross-machine session mirrors (`muho session read`). Every newly spawned or resumed agent wakes up knowing the full picture — **no FUSE mounts, no repeated briefings**.

### 2. Cross-Machine, Cross-Harness Execution
Use the best coding CLI for each role — **Claude Code, Codex, OpenCode, Kimi Code, Antigravity (`agy`), Pi**, and **Pure Terminals** — across your laptop, always-on Mac Mini, and remote SSH GPU/dev servers. Each machine keeps its own local checkout and isolated **Git Worktrees**; Muho automatically pushes a zero-dependency POSIX `muho` Thin Client and curated skills to remote hosts.

### 3. Visual Node Tree & Non-Destructive Reconcile
See every agent and shell across all machines in a live **Node Tree** (`Hierarchy`, `Constellation`, or `Flight Deck`) with real-time status, worktree badges, inline file diffs, and cross-node message flows. Declarative **Reconcile** aligns `mission.yaml` with live terminals (`--dry-run` preview, zero silent kills, sleep/network auto-resume, and one-click adoption of existing Herdr terminals).

### 4. State-Aware Cross-Node Communication
Agents delegate, report, and hand off work across machines via `muho send` and `shared/`. Because Muho inherits `hc-core`'s native 5-state lifecycle (`idle | working | done | blocked | error`), routine messages **queue and coalesce into `<muho_inbox>` while a node is busy** instead of interrupting tool calls — with full audit logs, one-click withdrawal before delivery, urgent Steer, and structured `muho ask-human` escalations.

### 5. Central Orchestrator Bot (`Muho Bot` & Feishu)
Coordinate across Missions from the always-on **Muho Bot** (right sidebar or full console) or **Feishu private chat**. Describe a goal and Muho Bot selects or reuses the right node, tracks completion, suppresses noise with `[SILENT_ACK]`, and surfaces real decisions in **Live Attention** (with `2.5s` debounce and millisecond auto-resolve on recovery). Unlike black-box bots, Muho keeps **dual-track control**: your full Mission tree and every live PTY terminal stay one click away.

### 6. Instant Terminal Glossary Learning
Spot an unfamiliar paper term, flag, or system concept inside any live agent terminal? Capture it straight from the terminal into your **Glossary Basket**, batch-explain terms in read-only mode using your current Mission context, and sync a clean `shared/glossary.md` knowledge base that both you and your agents can reference.

## Architecture

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" width="100%" alt="Muho 3-Layer Acyclic Architecture: Pure Clients (Desktop, Web, Mobile, CLI, Feishu Bot) connected via SSH Tunnel or Direct HTTPS to a single-process Muho Server (SuperAgent Router, Two-Tier Event Gate & Live Attention, State-Aware Delivery, Declarative Reconciler, DAG Kanban, Zero-FUSE .muho/ Control Tree), driving local and remote machines downstream via Herdr (hc-core) and receiving upstream callbacks via an auto-pushed POSIX muho Thin Client over Direct, SSH Reverse Tunnel, or hc-relay." />
  </picture>
</div>

### Engineering Design Under the Hood

- **Strict 3-Layer Acyclic Stack (`Pure Clients → Muho Server → Execution Machines`)** — Clients (Desktop, Web, Mobile, CLI, Feishu Bot) hold zero business truth. Desktop runs an isolated per-Server `LoopbackProxy` with multi-window switching, zero-exposure `ssh -L` tunnels or revocable `muho-pair://` HTTPS tokens, and built-in **raw TCP-over-WS client port forwarding** (`WS /ws/ports/tunnel`).
- **Zero-Invasion Runtime (`Zero ACP · Zero FUSE · Zero CODEX_HOME Override`)** — Downstream PTYs run natively on **Herdr (`hc-core`)** over a single Framed JSON-RPC + CREDIT stream using your existing CLI logins and subscriptions. Upstream callbacks run through an auto-pushed zero-dependency POSIX `muho` Thin Client that auto-negotiates **Direct / SSH `-R` (TCP or Unix Socket) / `hc-relay`** with scoped `MUHO_NODE_TOKEN` auth.
- **Prefix-Cache-Safe SuperAgent & Zero-Zombie Live Attention** — Muho Bot rotates long sessions cleanly into `MEMORY.md` without mutating in-flight prefixes (preserving prompt cache hits), recalls worker/router history on demand by ID, and auto-resolves transient `blocked`/`error` alerts the millisecond a node recovers.
- **1-Card-1-File DAG Kanban & Pre-Dispatch Review** — Cards live as standalone `cards/*.yaml` files with optimistic version locks (eliminating multi-agent write conflicts), `depends_on` DAG checks, and an independent pre-dispatch review gate so agent-written drafts never jump the gun when auto-dispatch is enabled.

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
