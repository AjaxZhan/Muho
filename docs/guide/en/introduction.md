# Introduction

Muho connects coding CLIs and shells across your machines into one shared **Mission**, so your agents stop working like strangers. Built on [Herdr Core](https://herdr.dev/core/) (`hc-core`), it coordinates the CLIs you already use—no vendor lock-in, no rewritten agent loops.

![Muho Workbench showing a cross-machine Node Tree with Claude Code, Codex, OpenCode, Kimi Code, and a Pure Terminal](../../assets/workbench-dark.png)

## Why Muho

Real projects rarely stay on one machine. Your design notes live on your laptop (**Claude Code**), training runs on a remote GPU server (**Codex**, **OpenCode**, and a shell tailing CUDA logs), and verification runs on another box (**Kimi Code**).

Terminal multiplexers keep those panes alive, yet four things still break down:

- **Every session wakes up blind** — you keep re-explaining project background, paths, and conventions.
- **Results stay stranded across hosts** — you become a human clipboard between local editors and SSH tabs.
- **Pinging a busy terminal breaks tool calls** — raw keystrokes collide with active agent turns and approval prompts.
- **Failures go unnoticed** — you only find a dropped shell or blocked agent when you check that tab.

## One Mission, Shared Context

A **Mission** adds the missing coordination layer on top of your existing terminals:

- **Shared Context**: `mission.yaml`, `AGENTS.md`, a cross-machine `shared/` directory (including optional Mission notes in `shared/MEMORY.md`), a 1-file-per-card **Kanban** (`shared/kanban/`), and readable session mirrors (`muho session read`)—all in a lightweight `.muho/` tree with **zero FUSE mounts**.
- **General & Research Modes**: Start any Mission in **General** mode for engineering work, or switch to **Research** mode to keep multi-machine experiments, LaTeX paper drafts, and reviews together in one Mission ([Research Workflow](./research-workflow.md)).
- **Cross-Machine Node Tree**: Mix **Claude Code, Codex, OpenCode, Kimi Code, Antigravity (`agy`), Pi, OMP, MiniMax Code (`mcode`)**, and **Pure Terminal Nodes** across local and SSH hosts, with isolated **Git Worktrees** and non-destructive **Reconcile**.
- **State-Aware Delivery**: `muho send` queues messages while a target is `working` or `blocked` and batches them into one `<muho_inbox>` once it settles—never interrupting an active turn.
- **Muho Bot + Direct PTY**: Delegate across Missions in plain language from the sidebar or **Feishu private chat**, share optional personal preferences across Missions via OpenViking, and keep every raw terminal one click away.
- **Glossary Learning**: Capture unfamiliar terms directly from terminal output, batch-explain them in Mission context, and grow `shared/glossary.md`.

## Three-Layer Architecture

Muho splits clients, control plane, and execution hosts into a strict 3-layer stack:

![Muho 3-layer architecture: Pure Clients connect to Muho Server, which manages Execution Machines via Herdr Core](../../assets/architecture-dark.svg)

| Layer | Role | Examples |
| :--- | :--- | :--- |
| **1 · Muho Clients** | Pure UI/CLI surfaces storing only connection bookmarks (`Server Profiles`), never authoritative state. | Muho Desktop, Web Workbench, `muho` CLI, Feishu Chat, Mobile App (Beta) |
| **2 · Muho Server** | Single-process control plane (`muho serve`) owning SQLite state, Reconcile, delivery queues, Kanban, Live Attention, and Muho Bot. | Bundled local Server in Desktop, or an always-on headless Server on a Mac Mini / Linux host |
| **3 · Execution Machines** | Local or SSH hosts running native CLIs and shells via `hc-core`, calling back through an auto-pushed `muho` Thin Client. | `local`, `gpu1`, `dev-box`, Tailscale hosts |

> [!TIP]
> Ready to get started? Head to [Installation](./installation.md) or jump straight into the [Quickstart](./quickstart.md).
