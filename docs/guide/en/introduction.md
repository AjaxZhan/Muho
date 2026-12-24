# Introduction

**Muho** is a cross-machine multi-agent mission control platform built natively on [Herdr Core](https://herdr.dev/core/) (`hc-core`) and the coding CLIs you already use. It turns scattered terminal sessions across your laptop, workstations, and remote SSH GPU servers into a single coordinated team.

![Muho Workbench showing a cross-machine Node Tree with Claude Code, Codex, OpenCode, Kimi Code, and a Pure Terminal](../../assets/workbench-dark.png)

## The Problem: Fragmented Agent Context

Real engineering and research projects rarely fit inside one repository on one machine.

Your paper draft or design notes live on your laptop (**Claude Code**). Your training jobs and ablations run on a remote GPU server (**Codex**, **OpenCode**, and a shell tailing CUDA logs). Verification runs on a separate dev box (**Kimi Code**). Terminal multiplexers keep those panes alive, and single-machine orchestrators handle *one repo → one PR*, yet the context connecting them remains broken:

- **Every new session wakes up blind** — forcing you to re-explain project background, file paths, and conventions.
- **Results stay stranded across hosts** — turning you into a human clipboard between local editors and remote SSH tabs.
- **Pinging a busy terminal breaks tool calls** — raw keystroke injection collides with active agent turns and approval dialogs.
- **Monitoring drifts silently** — when a remote shell drops or an agent blocks on a question, you only find out when you check that tab.

## The Muho Model: One Mission, Shared Context

Muho adds the missing **context and coordination layer** on top of your existing CLIs—with zero vendor lock-in and zero rewritten agent loops.

A **Mission** groups everything a multi-agent project needs:

- **Shared Context (`mission.yaml`, `AGENTS.md`, `shared/`)**: Project background, reference `knowledge[]` paths, team rules, a cross-machine `shared/` directory, a 1-Card-1-File DAG **Kanban** (`shared/kanban/`), and readable session mirrors (`muho session read`)—all stored in a lightweight local `.muho/` control tree with **zero FUSE mounts**.
- **Cross-Machine Node Tree**: Mix **Claude Code, Codex, OpenCode, Kimi Code, Antigravity (`agy`), Pi**, and **Pure Terminal Nodes** across `local` and SSH **Execution Machines**, complete with isolated **Git Worktrees** and non-destructive **Reconcile**.
- **State-Aware Delivery**: Agents coordinate through `muho send` and `shared/`. Messages queue while a target is `working` or `blocked` and coalesce into a single `<muho_inbox>` delivery once it settles—never interrupting an active tool call.
- **Central Muho Bot + Direct Control**: Delegate across Missions in plain language via the always-on **Muho Bot** (Global SuperAgent Router) in the sidebar or **Feishu private chat**, while every live PTY terminal stays one click away.
- **Terminal Glossary Learning**: Capture unfamiliar terms directly from live terminal output with surrounding context, batch-explain them grounded in your Mission, and grow a shared `shared/glossary.md`.

## Three-Layer Architecture at a Glance

Muho enforces a strict, acyclic 3-layer stack so clients stay thin and state stays consistent:

![Muho 3-layer architecture: Pure Clients connect to Muho Server, which manages Execution Machines via Herdr Core](../../assets/architecture-dark.svg)

| Layer | Role | Examples |
| :--- | :--- | :--- |
| **Layer 1 · Muho Clients** | Pure control surfaces holding only connection bookmarks (`Server Profiles`), never authoritative business state. | Muho Desktop, Web Workbench, `muho` CLI, Feishu Private Chat, Mobile App (Early Beta) |
| **Layer 2 · Muho Server** | Single-process control plane (`muho serve`) owning SQLite state, Mission topologies, async delivery queues, Kanban, Live Attention, and the SuperAgent Router. | Local Server bundled in Desktop, or an always-on headless Server on a Mac Mini / Linux host |
| **Layer 3 · Execution Machines** | Local or remote SSH hosts running native coding CLIs and shells via **`hc-core`**, calling back upstream through an auto-pushed zero-dep `muho` Thin Client. | `local`, `gpu1`, `dev-box`, Tailscale hosts |

> [!TIP]
> Ready to try it out? Continue to [Installation](./installation.md) or jump straight into the [Quickstart](./quickstart.md).
