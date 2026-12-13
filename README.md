<div align="center">

<img src="./apps/desktop/icon.svg" alt="Muho Logo" width="76" height="76" />

# Muho

**Cross-Machine Multi-Agent Mission Control**

Orchestrate coding agents (**Codex · Claude Code · AGY · Pi**) and pure terminals across your laptop and remote GPU/dev servers — natively powered by **Herdr (`hc-core`)**.

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="https://github.com/AjaxZhan/muho/releases"><img src="https://img.shields.io/github/v/release/AjaxZhan/muho?color=2563eb&label=release" alt="Release" /></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun%20%E2%89%A5%201.2-f97316.svg" alt="Bun" /></a>
  <a href="./apps/desktop"><img src="https://img.shields.io/badge/app-React%2019%20%2B%20Tauri%202-0ea5e9.svg" alt="React 19 + Tauri 2" /></a>
  <a href="https://github.com/AjaxZhan/muho/releases"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-64748b.svg" alt="macOS | Linux" /></a>
  <a href="./biome.json"><img src="https://img.shields.io/badge/lint-Biome-60a5fa.svg" alt="Biome" /></a>
</p>

<p>
  <a href="#why-muho">Why Muho</a> ·
  <a href="#features">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#cli-reference">CLI</a> ·
  <a href="#documentation">Docs</a>
</p>

<br />

<img src="./docs/assets/screenshot-topology.png" alt="Muho Cross-Machine Mission Workbench" width="100%" />
<sub><em>Cross-Machine Mission Workbench — interactive Node Tree across <code>local</code> and remote GPU hosts, hybrid Agent &amp; Pure Terminal nodes, and live activity feed.</em></sub>

</div>

---

## Why Muho?

Real-world engineering and research workflows rarely live on a single machine. A paper rebuttal, a cross-repo refactor, or a distributed training run typically spans **your local laptop** (planning, writing, reviewing) and **multiple remote GPU/dev servers** (running coding agents, benchmarks, and long-lived shell jobs).

Without a control plane, you end up juggling a dozen SSH tabs, tmux panes, and isolated agent sessions — copying context by hand, nursing dropped connections, and cleaning up orphaned windows.

**Muho** brings all of your heterogeneous machines, coding agents, and terminals into a single declarative **Mission**:

- **Zero-Invasion Integration** — Drives native CLI coding harnesses and `hc-core` terminals directly. No ACP protocol layer, no FUSE mounts, and never overrides your `CODEX_HOME` or provider credentials.
- **Deterministic Outer-Loop Control** — A local central daemon (`MuhoDaemon`) maintains declarative topology (`mission.yaml`), a SQLite WAL audit ledger, state-aware message delivery, and non-destructive **Reconcile**.
- **Human-in-the-Loop by Design** — Every cross-node message, Turn Diff, Kanban task, and escalation (`Priority Inbox`) is structured and auditable. Jump into any live PTY terminal, comment on diffs, or archive and resume sessions anytime.

---

## Features

### 1. Cross-Machine Node Tree & Non-Destructive Reconcile
- **Hybrid Node Model**: Manage **Agent Nodes** (1:1 bound to resumable coding agent sessions) and **Pure Terminal Nodes** (`agent: null` for training jobs, log tails, and shell commands) in the same cross-machine tree.
- **Declarative Reconcile**: Diffs desired state in `mission.yaml` against live `hc-core` terminals (`synced`, `missing`, `stopped`, `drifted`, `machine_offline`, `orphaned`), with `--dry-run` preview, parent-first convergence, hot tag repair, and zero silent kills of orphaned terminals.
- **Git Worktree Isolation**: Automatically provisions isolated worktrees at `<repo>/.muho-worktrees/<mission>/<node>` for parallel branches, with dirty-state checks before archiving or removal.

### 2. State-Aware Delivery, Priority Inbox & 3-Mode Tunneling
- **Never Interrupts Tool Calls**: Inherits `hc-core`'s native 5-state lifecycle (`idle`, `working`, `done`, `blocked`, `error`). Delivers immediately when `idle`/`done`; queues and coalesces into `<muho_inbox>` when `working`/`blocked`; steers mid-turn only on explicit `--urgent`.
- **Zero-Dependency Remote Callback**: Auto-pushes a pure POSIX `muho` Thin Client to remote machines and auto-negotiates **Direct**, **SSH Reverse Tunnel**, or **`hc-relay`** back to your local daemon.
- **Human-in-the-Loop Priority Inbox**: Blockers and `muho ask-human` escalations route cleanly up the tree into a structured decision drawer (with one-click options, jump-to-node, and native macOS notifications). All events dual-write to SQLite WAL and redacted `events.jsonl`.

<p align="center">
  <img src="./docs/assets/screenshot-inbox.png" alt="Muho Priority Inbox" width="96%" />
</p>

### 3. Shared Space & DAG Kanban Auto-Scheduling
- **Zero-FUSE Shared Space**: Each Mission gets an isolated `.muho/missions/<id>/shared/` directory with sandboxed read/write, SHA-256 optimistic locking, and cross-machine file staging (`muho shared stage`).
- **1-Card-1-File DAG Kanban**: Cards live as standalone YAML files (`shared/kanban/cards/<ID>.yaml`) with optimistic version locks, custom schema fields, `complexity`, target machine/workspace, `depends_on` cycle detection, and `ephemeral | normal` lifecycles.
- **Dispatcher & Three-Mode Acceptance**: Enable `scheduler` for automatic dispatch via a dedicated `dispatcher_node`, matching tasks against your global model catalog (`$MUHO_HOME/models.yaml` — model + effort + description, zero credentials) with `dispatcher_quick`, `review_agent`, or `ask_human` acceptance and rework circuit breakers.

<p align="center">
  <img src="./docs/assets/screenshot-kanban.png" alt="Muho DAG Kanban Board" width="96%" />
</p>

### 4. Cross-Machine Turn Diff & Inline Code Review
- **Last-Turn & Full-Task Diffs**: Inspect structured code changes across every local and remote Agent node — including newly created untracked files — without switching SSH windows.
- **Inline Review Feedback**: Attach line-level review comments directly on any diff hunk and inject them back into the responsible Agent node's next turn.

<p align="center">
  <img src="./docs/assets/screenshot-diff.png" alt="Muho Turn Diff & Code Review" width="96%" />
</p>

### 5. Independent Recovery, Session Archiving & Fleet Sync
- **Decoupled Self-Healing (`RecoveryMonitor`)**: Configure `recovery` (`auto_resume`, `max_attempts`) independently from the scheduler so even manual Missions auto-resume `error`-interrupted nodes after remote reconnects or host sleep/wake.
- **Session-Centric Archiving & Native Resume**: Archive completed short-lived tasks in one click to snapshot full conversation mirrors and free PTYs without touching project files; restore natively across **Codex**, **Claude Code**, **AGY**, and **Pi** (with automatic **Context-Bootstrap** fallback when switching machines or harnesses).
- **Machines, Global Skill Sync & Native Workbench**: Top-level `muho machine` onboarding/monitoring, `muho skill` curated cross-machine sync, live PTY terminals with `Cmd/Ctrl+Click` URL & local path opening, Git ahead/behind badges, `Cmd+K` command palette, and one-click in-app updates.

### 6. Pure Client / Multi-Server Mode (Home · Office · Laptop)
- **Connect Any Muho Server**: Run a single local daemon on your laptop, or host always-on headless **Muho Servers** (`muho serve --headless`, with launchd/systemd support via `muho server install-service`) on your home Mac Mini, office workstation, or cloud dev box.
- **Zero-Exposure SSH Tunnel & Direct Pairing**: Pair remotely in one command via SSH (`muho server add home --ssh-host mac-mini`) with automatic local loopback tunneling, or via high-entropy one-time `muho-pair://` URIs over Tailscale / HTTPS with revocable per-device tokens (`mct1_*`) and instant WebSocket revocation (`4001`).
- **Multi-Window Desktop Switcher & Layered Recovery**: Switch active Servers or open multiple Servers side-by-side in independent Tauri windows (each isolated via a per-Server loopback proxy, local clipboard/URL routing, and `Cmd/Ctrl+Shift+L` escape hatch back to Local). Client tunnel/WS auto-reconnects cleanly with stable `window_id` control inheritance without disturbing running remote `hc` terminals.

---

## Supported Coding Harnesses

| Harness | Native Resume Command | Non-Destructive Injection | Context-Bootstrap Fallback |
| :--- | :--- | :--- | :--- |
| **Codex** | `codex --no-daemon ... resume <session_id>` | `-c` flags + gated hooks (never overrides `CODEX_HOME`) | Automatic |
| **Claude Code** | `claude --resume <session_id>` | Native CLI flags + session hooks | Automatic |
| **AGY** | `agy --conversation <session_id>` | Native CLI flags + per-mission isolation | Automatic |
| **Pi** | `pi --session <rollout_path_or_id>` | Native CLI session binding | Automatic |
| **Pure Terminal** | Shell command restart (`muho terminal restart`) | Direct PTY (`muho terminal exec` / `read`) | Redacted snapshot |

---

## Architecture

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" alt="Muho System Architecture" width="100%" />
  </picture>
</div>

---

## Installation

### Option 1: Desktop App (Recommended)

**macOS & Linux one-line installer** (verifies SHA-256, installs `Muho.app` + `muho` CLI cleanly with no macOS browser quarantine warning):

```bash
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

Or download installers directly from [GitHub Releases](https://github.com/AjaxZhan/muho/releases):

- **macOS (Apple Silicon)**: `muho-desktop-<version>-darwin-arm64.dmg`
- **macOS (Intel)**: `muho-desktop-<version>-darwin-x64.dmg`
- **Linux (x64)**: `muho-desktop-<version>-linux-x64.AppImage`

> **macOS `.dmg` note**: Muho is an independent open-source project without a paid Apple Developer notarization certificate. If downloading the `.dmg` via a browser shows *"Muho is damaged and can't be opened"*, run `xattr -cr /Applications/Muho.app` once (or use the one-line installer above). Future updates via **Settings → System & Updates** install seamlessly in-app without interrupting running `hc-core` terminals.

### Option 2: Standalone CLI & Daemon Installer

Install the `muho` binary and Web UI bundle on macOS or Linux (with automatic SHA-256 verification):

```bash
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

Then start the central daemon:

```bash
muho serve
```

### Option 3: From Source

**Prerequisites**: [Bun](https://bun.sh) `>= 1.2`, [Herdr (`hc`)](https://github.com/AjaxZhan/herdr) (optional if only exploring the built-in frontend demo), and one or more coding harnesses (`codex`, `claude`, `agy`, `pi`).

```bash
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install

# Terminal A — Start Muho Daemon (default http://127.0.0.1:3721)
bun run packages/cli/src/bin.ts serve

# Terminal B — Start Web Workbench (or run `bun run dev:desktop` for Tauri)
bun run dev:web
```

---

## Quick Start

Create and launch your first cross-machine Mission in 5 steps:

```bash
# 1. Register a model profile (inherits your local harness auth; zero credentials stored)
muho models add codex-pro --client codex --model o3 --effort high --desc "Architecture & deep debugging"

# 2. (Optional) Register a remote SSH GPU/dev machine
muho machine add gpu-box --via "ssh gpu-box" --install

# 3. Create a Mission and add an Agent Node
muho mission create demo-proj --name "Cross-Machine Experiment" --bg "Local writing + remote GPU runs"
muho node add lead -m demo-proj --machine local --workspace "$(pwd)" --client codex --role "Mission Lead"

# 4. Preview and apply declarative Reconcile to spawn terminals in hc-core
muho reconcile -m demo-proj --dry-run
muho reconcile -m demo-proj --apply

# 5. Inspect live Mission status
muho status -m demo-proj
```

---

## CLI Reference

`muho` automatically distinguishes **Operator Mode** (full control plane) from **Managed Node Mode** (scoped via `MUHO_NODE_TOKEN` with strict privilege isolation) and infers `-m <mission_id>` from your working directory. Every command supports `--json`.

<details open>
<summary><strong>Operator Mode (Control Plane Management)</strong></summary>

```bash
muho serve [--port 3721] [--host 127.0.0.1] [--headless]          # Start local or headless Muho Server
muho server ls | add | use | rm | info | pair | token | install-service  # Manage multi-Server profiles & tokens
muho --server <id> status | mission ls | ...                       # Target any remote Server Profile (-S)
muho daemon status | restart                                       # Manage daemon lifecycle
muho update [--check] [--force] [--restart]                        # Self-update from GitHub Releases
muho mission create | ls | show | edit | rm                        # Full Mission lifecycle (incl. safe delete)
muho machine ls | add | connect | rename | rm | info               # Manage local & remote machines
muho skill ls | add | update | sync | rm                           # Curated global skill sync across machines
muho models ls | add | rm                                          # Manage global model profiles ($MUHO_HOME/models.yaml)
muho node add | edit | adopt | ls | rm | resume | attach | archive
muho archive ls | show | restore | rm                              # Search, preview & restore archived sessions
muho hc ls | check-update | update | restart                       # Inspect & maintain hc-core runtime
muho reconcile [-m <id>] [--dry-run|--apply]                       # Declarative topology convergence
muho sync [-m <id>] [--push-cli]                                   # Push POSIX Thin Client & global SKILL.md
muho inbox ls [--all] | resolve <item_id> <reply|->                # Resolve Priority Inbox escalations
```

</details>

<details>
<summary><strong>Operator & Managed Node Mode (Agent Collaboration)</strong></summary>

```bash
muho context                                            # Inspect mission background, live tree, models & identity
muho send <to_node> <msg|-> [--urgent] [--expects-reply]# State-aware message delivery to Agent nodes
muho delegate <id> --machine <m> --workspace <p> --role <r> --task <prompt|->  # Spawn child Agent node
muho spawn-terminal <id> [--workspace <p>|--inherit-workspace] [--cmd <cmd>]   # Spawn Pure Terminal node
muho terminal read | exec | restart | rm <node_id>      # Operate Pure Terminal nodes
muho ask-human --title <t> --question <q>               # Escalate decision to Priority Inbox
muho kanban ls | upsert [card_id] ... | schema show     # Manage 1-Card-1-File DAG Kanban cards
muho shared ls | read | write | stage                   # Mission shared space & cross-machine staging
muho session read <node_or_session> [--tail 10]         # Read normalized conversation mirror
muho glossary search | ls | get <term>                  # Query project & mission domain glossary
muho node archive <node_id> [--title ...] [--tag ...]   # Archive self or child session
```

</details>

See [docs/architecture/07-cli-spec.md](./docs/architecture/07-cli-spec.md) for full flag specs, exit codes, and Thin Client behavior.

---

## Project Structure

```text
muho/
├── apps/
│   ├── web/                # React 19 + TypeScript + Vite + Tailwind v4 + React Flow Workbench
│   └── desktop/            # Tauri 2 desktop shell, native notifications & daemon sidecar bundler
├── packages/
│   ├── shared/             # Zod domain schemas, AST mission.yaml patcher & message envelope codecs
│   ├── hc-client/          # Herdr (hc-core) framed binary RPC client, CREDIT flow control & MockHcClient
│   ├── core/               # Central daemon: Reconciler, DeliveryEngine, Scheduler, RecoveryMonitor,
│   │                       #   SessionArchive, Harness Adapters, Shared/Kanban, TurnDiff, Tunnel, SkillSync
│   └── cli/                # Unified muho CLI entry point & dual-mode runner
├── templates/
│   └── muho-global/        # Default global AGENTS.md & muho Agent Skill
├── scripts/
│   ├── install.sh          # Standalone macOS/Linux installer with SHA-256 verification
│   └── release.ts          # Atomic version sync, pre-flight checks & tag release script
└── docs/
    ├── architecture/       # Modular living architecture specs (00–07)
    ├── adr/                # Immutable Architecture Decision Records (ADR-0001–0010)
    ├── diagrams/           # 11 standalone interactive HTML architecture diagrams
    ├── assets/             # Light & dark vector architecture SVGs
    ├── flows/              # End-to-end use case flows (UC-01)
    └── prd/                # Versioned Product Requirements Document (v1.0)
```

---

## Documentation

Muho maintains **Living Architecture Specs + Versioned PRD + Immutable ADRs + Interactive Diagrams**. Start at [docs/README.md](./docs/README.md):

| Category | Documents | Summary |
| :--- | :--- | :--- |
| **Standards & Glossary** | [GLOSSARY.md](./GLOSSARY.md) · [AGENTS.md](./AGENTS.md) | Canonical domain vocabulary, Code ↔ Design map & guardrails |
| **Product Spec** | [PRD.md](./PRD.md) | Complete v1.0 requirements and acceptance criteria |
| **System & Data** | [00-system-overview](./docs/architecture/00-system-overview.md) · [01-domain-and-data](./docs/architecture/01-domain-and-data.md) · [02-hc-bridge-and-reconcile](./docs/architecture/02-hc-bridge-and-reconcile.md) | Layering, domain schemas, SQLite WAL, `hc-core` bridge & Reconcile |
| **Comm & CLI** | [03-comm-mcp-and-tunnel](./docs/architecture/03-comm-mcp-and-tunnel.md) · [07-cli-spec](./docs/architecture/07-cli-spec.md) | State-aware delivery, 3-mode tunneling, CLI contract & Thin Client |
| **Harnesses & Kanban** | [04-harness-and-muho-skill](./docs/architecture/04-harness-and-muho-skill.md) · [05-shared-and-kanban](./docs/architecture/05-shared-and-kanban.md) | Multi-harness adapters, anti-bypass hooks, Shared Space & DAG scheduler |
| **Web API & Security** | [06-web-api-and-security](./docs/architecture/06-web-api-and-security.md) | REST/WS contracts, Cookie/CSRF & `MUHO_NODE_TOKEN` isolation |
| **ADRs & Releasing** | [docs/adr/](./docs/adr/) · [docs/RELEASING.md](./docs/RELEASING.md) | 10 accepted architectural decisions & release automation guide |

---

## Development & Contributing

```bash
bun test               # Run all unit & integration tests across packages
bun run build          # Full TypeScript typecheck + Web Workbench production build
bun run typecheck      # TypeScript check only
bun run lint           # Check formatting & lint rules with Biome
bun run lint:fix       # Auto-fix formatting & lint issues
bun run build:desktop  # Build Tauri desktop bundle (with daemon sidecar)
```

Before contributing, please read [AGENTS.md](./AGENTS.md) and [GLOSSARY.md](./GLOSSARY.md):

1. Respect canonical domain terminology and accepted ADRs (to supersede an architectural constraint, add a new ADR in `docs/adr/` first).
2. Keep living docs in `docs/architecture/`, CLI `--help`, and global skill templates synced whenever changing schemas, RPC contracts, or CLI flags.
3. Ensure `bun test && bun run build && bun run lint` pass before opening a PR.
