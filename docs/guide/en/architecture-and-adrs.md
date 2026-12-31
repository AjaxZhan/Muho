# Architecture & ADRs

Muho rests on a small set of hard boundaries that keep cross-machine orchestration predictable, debuggable, and free of vendor lock-in.

![Muho 3-layer architecture: Pure Clients connect to Muho Server, which manages Execution Machines via Herdr Core](../../assets/architecture-dark.svg)

## The 3-Layer Stack

- **1 · Pure Clients (`apps/desktop`, `apps/web`, `packages/cli`, `apps/mobile`, Feishu)**: Hold only connection bookmarks (`$MUHO_HOME/servers.yaml`), never authoritative state. Desktop isolates each Server window behind its own loopback proxy and cookie jar.
- **2 · Muho Server (`packages/core`, `muho serve`)**: Single-process control plane (Bun + Hono + SQLite) owning Mission state, Reconcile, delivery queues, Live Attention, Kanban, TunnelManager, Session mirrors, and Muho Bot.
- **3 · Execution Machines (`packages/hc-client`, `hc-core`)**: Run native CLIs and shells over framed JSON-RPC with backpressure; remote nodes call back via the auto-pushed POSIX `muho` Thin Client (`~/.muho/bin/muho`) over a 3-mode tunnel (`direct`, `ssh-reverse`, or `hc-relay`).

## Core Guardrails

- **Native `hc-core`, zero ACP**: Drive real coding CLIs directly instead of wrapping them in an abstraction that strips features or auth.
- **Zero FUSE**: Keep native local disk speed on every machine; share context through `.muho/` and `muho shared`.
- **Non-destructive integration**: Never override `CODEX_HOME`, never silently kill orphaned terminals, and never overwrite unmanaged local skills or hooks.
- **One CLI, no built-in MCP server**: Humans, Muho Bot, and remote nodes all speak `muho`.
- **Prompt-cache-safe Router & zero-zombie Attention**: Keep Router epochs append-only; debounce and auto-resolve transient `blocked`/`error` alerts on recovery.

## Living Specs (`docs/architecture/`)

Internal design source of truth (maintained primarily in Chinese alongside the code):

| Spec | Scope |
| :--- | :--- |
| [`00-system-overview.md`](../../architecture/00-system-overview.md) | Tech stack, monorepo layout, 3-layer boundaries, NFRs |
| [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) | Domain model, `.muho/` control tree, SQLite schema |
| [`02-hc-bridge-and-reconcile.md`](../../architecture/02-hc-bridge-and-reconcile.md) | `hc-core` bridge, 6-state Reconcile, adoption, Turn Diffs |
| [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) | State-Aware Delivery, `<muho_inbox>`, 3-mode tunnel, Live Attention, Feishu |
| [`04-harness-and-muho-skill.md`](../../architecture/04-harness-and-muho-skill.md) | 8-CLI `HarnessAdapter` matrix, workspace trust, anti-bypass hooks, Skill sync, Router recall |
| [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md) | `shared/` sandbox, 1-Card-1-File DAG Kanban, review-gated auto-dispatch |
| [`06-web-api-and-security.md`](../../architecture/06-web-api-and-security.md) | REST/WS contracts, CSWSH defense, LoopbackProxy, Files Viewer, Port Forwarding |
| [`07-cli-spec.md`](../../architecture/07-cli-spec.md) | Full `muho` CLI grammar, dual-mode auth, exit codes, Thin Client |
| [`08-overleaf-olcli-adapter.md`](../../architecture/08-overleaf-olcli-adapter.md) | Research paper runtime adapter, revision-guarded sync, sandboxed LaTeX builds, and remote paper workers |

## Architecture Decision Records (`docs/adr/`)

| ADR | Decision |
| :--- | :--- |
| [ADR-0001](../../adr/0001-hc-core-native-no-acp.md) | Reuse `hc-core` natively with unified `muho` CLI; no ACP |
| [ADR-0002](../../adr/0002-minimal-muho-tree-no-fuse.md) | Minimal `.muho/` control tree; no FUSE or remote source projection |
| [ADR-0003](../../adr/0003-flat-node-tree-and-1to1-session.md) | Flat `nodes` tree, 1:1 Session binding, native Pure Terminal Nodes |
| [ADR-0004](../../adr/0004-codex-non-destructive-injection.md) | Never override `CODEX_HOME`; use `-c` flags and env-gated hooks |
| [ADR-0005](../../adr/0005-three-mode-remote-mcp-transport.md) | 3-mode adaptive callback tunnel (`direct` / `ssh-reverse` / `hc-relay`) |
| [ADR-0006](../../adr/0006-unified-cli-over-mcp-in-v1.md) | Unified `muho` CLI instead of a built-in MCP Server |
| [ADR-0007](../../adr/0007-mission-kanban-dispatcher-and-recovery.md) | Kanban auto-dispatch, `dispatcher_node`, model catalog, network/sleep recovery |
| [ADR-0008](../../adr/0008-session-centric-archiving-and-harness-resume.md) | Session-centric archiving, native Resume, and Context-Bootstrap fallback |
| [ADR-0009](../../adr/0009-device-management-and-global-skill-sync.md) | Top-level Machines domain and curated global Skill sync |
| [ADR-0010](../../adr/0010-client-server-multi-server.md) | Strict Pure Client / Muho Server split and multi-Server switching |
| [ADR-0011](../../adr/0011-global-superagent-router-and-quiet-comm.md) | Global SuperAgent Router, Silence-by-Default, and Live Attention |
| [ADR-0012](../../adr/0012-mission-read-only-files-viewer.md) | Cross-machine Read-Only Files Viewer |
| [ADR-0013](../../adr/0013-mobile-app-flutter-rust-core.md) | Muho Mobile architecture (Flutter + Rust Core) |
| [ADR-0014](../../adr/0014-client-port-forwarding.md) | Client Port Forwarding (`WS /ws/ports/tunnel`) with multi-Server isolation |
| [ADR-0015](../../adr/0015-superagent-task-routing-and-requirements-review.md) | Muho Bot task routing, pre-dispatch review, and Feishu private chat |

Also see the [Glossary](../../GLOSSARY.md) and [Engineering Lessons Learned](../../LESSONS_LEARNED.md).
