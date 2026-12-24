# Architecture & ADRs

Muho is built around a strict, minimal set of architectural boundaries designed to keep cross-machine multi-agent orchestration reliable, debuggable, and completely free of vendor lock-in.

![Muho 3-layer architecture: Pure Clients connect to Muho Server, which manages Execution Machines via Herdr Core](../../assets/architecture-dark.svg)

## The 3-Layer Acyclic Stack

1. **Layer 1 · Pure Clients (`apps/desktop`, `apps/web`, `packages/cli`, `apps/mobile`, Feishu)**:
   - Hold zero authoritative Mission state—only connection bookmarks (`Server Profiles` in `$MUHO_HOME/servers.yaml`).
   - Desktop isolates each connected Muho Server behind a per-window `LoopbackProxy` (`47200–48199`) enforcing strict `Host`, `Origin`, and per-port cookie isolation to prevent CSWSH and cross-port cookie leakage.
2. **Layer 2 · Muho Server (`packages/core`, `muho serve`)**:
   - Single-process TypeScript control plane (Bun + Hono + SQLite WAL + Drizzle) owning Mission topologies, SQLite state, Reconcile, State-Aware Delivery, Two-Tier Event Gate & Live Attention, Kanban Scheduler, TunnelManager, Session Collector, and the Global SuperAgent Router.
   - Authenticates web/desktop clients with `HttpOnly; SameSite=Strict` cookies or revocable `client_tokens`, and managed nodes with scoped `MUHO_NODE_TOKEN` bearer tokens.
3. **Layer 3 · Execution Machines (`packages/hc-client`, `hc-core`)**:
   - Downstream PTYs, terminal state events (`idle | working | done | blocked | error`), file operations, and commands run natively over a single framed JSON-RPC + `CREDIT` backpressure connection to **Herdr Core (`hc-core`)**.
   - Upstream callbacks from remote nodes use the auto-pushed zero-dependency POSIX `muho` Thin Client (`~/.muho/bin/muho`) over an adaptive 3-mode tunnel (`direct` / `ssh-reverse` TCP or Unix Socket / `hc-relay`).

## Core Engineering Guardrails

- **Native `hc-core`, Zero ACP**: Drive your actual coding CLIs directly rather than wrapping them in an abstraction protocol that strips capabilities or auth.
- **Zero FUSE, Zero Remote Source Projection**: Keep native disk speed on every Execution Machine; share structured context through `.muho/` and `muho shared`.
- **Non-Destructive Harness Integration**: Never override `CODEX_HOME`, never silently kill orphaned terminals, and never overwrite unmanaged local skills or third-party hooks.
- **Unified CLI Over Built-In MCP**: Humans, Meta Agents, and remote Worker Nodes all speak one audited `muho` CLI backed by central REST APIs.
- **Prefix-Cache-Safe SuperAgent & Zero-Zombie Attention**: Keep Router epochs append-only to preserve prompt caches; debounce (`2.5s`) and auto-resolve transient `blocked`/`error` alerts the moment nodes recover.

## Living Architecture Specifications (`docs/architecture/`)

Muho maintains living engineering specs alongside the codebase (written primarily in Chinese as the repository's internal design source of truth):

| Spec | Scope |
| :--- | :--- |
| [`00-system-overview.md`](../../architecture/00-system-overview.md) | Tech stack, Monorepo layout, 3-layer boundaries, and NFRs |
| [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) | Domain model, `.muho/` control tree, and SQLite Drizzle schema |
| [`02-hc-bridge-and-reconcile.md`](../../architecture/02-hc-bridge-and-reconcile.md) | `hc-core` framed JSON-RPC + CREDIT flow control, 6-state Reconcile, adoption, and Turn Diffs |
| [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) | State-Aware Delivery, `<muho_msg>`/`<muho_inbox>`, 3-mode callback tunnel, Live Attention, and Feishu P2P |
| [`04-harness-and-muho-skill.md`](../../architecture/04-harness-and-muho-skill.md) | `HarnessAdapter` matrix (6 CLIs + Pure Terminal), anti-bypass hooks, Skill sync, and Router recall |
| [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md) | `shared/` sandbox, 1-Card-1-File DAG Kanban, optimistic locking, pre-dispatch review, and auto-dispatch |
| [`06-web-api-and-security.md`](../../architecture/06-web-api-and-security.md) | REST & WebSocket contracts, CSWSH defense, LoopbackProxy, Files Viewer, and Port Forwarding |
| [`07-cli-spec.md`](../../architecture/07-cli-spec.md) | Full `muho` CLI grammar, dual-mode auth, exit codes, and Thin Client contract |

## Architecture Decision Records (`docs/adr/`)

All major design choices are recorded as immutable ADRs:

| ADR | Decision |
| :--- | :--- |
| [ADR-0001](../../adr/0001-hc-core-native-no-acp.md) | Reuse `hc-core` natively with unified `muho` CLI; do not introduce ACP |
| [ADR-0002](../../adr/0002-minimal-muho-tree-no-fuse.md) | Minimal `.muho/` local control tree; no cross-machine FUSE or source projection |
| [ADR-0003](../../adr/0003-flat-node-tree-and-1to1-session.md) | Flat `nodes` tree, 1:1 Session binding, and native Pure Terminal Nodes |
| [ADR-0004](../../adr/0004-codex-non-destructive-injection.md) | Never override `CODEX_HOME`; integrate Codex via `-c` flags and env-gated hooks |
| [ADR-0005](../../adr/0005-three-mode-remote-mcp-transport.md) | 3-mode adaptive remote callback transport (`direct` / `ssh-reverse` / `hc-relay`) |
| [ADR-0006](../../adr/0006-unified-cli-over-mcp-in-v1.md) | Unified `muho` CLI (auto-pushed Thin Client → Server) instead of built-in MCP Server |
| [ADR-0007](../../adr/0007-mission-kanban-dispatcher-and-recovery.md) | Mission Kanban auto-dispatch, `dispatcher_node`, global model catalog, and network/sleep recovery |
| [ADR-0008](../../adr/0008-session-centric-archiving-and-harness-resume.md) | Session-centric archiving and multi-harness native Resume + Context-Bootstrap fallback |
| [ADR-0009](../../adr/0009-device-management-and-global-skill-sync.md) | Top-level Machines domain and two-stage curated global Skill sync |
| [ADR-0010](../../adr/0010-client-server-multi-server.md) | Strict Pure Client / Muho Server split and multi-Server switching |
| [ADR-0011](../../adr/0011-global-superagent-router-and-quiet-comm.md) | Always-on Global SuperAgent Router, Silence-by-Default communication, and Live Attention |
| [ADR-0012](../../adr/0012-mission-read-only-files-viewer.md) | Mission Read-Only Files Viewer across local and remote Execution Machines |
| [ADR-0013](../../adr/0013-mobile-app-flutter-rust-core.md) | Muho Mobile architecture (Flutter + shared Rust Core) |
| [ADR-0014](../../adr/0014-client-port-forwarding.md) | Client Port Forwarding (`WS /ws/ports/tunnel`) with multi-Server security isolation |
| [ADR-0015](../../adr/0015-superagent-task-routing-and-requirements-review.md) | Muho Bot task-level delegation, pre-dispatch requirements review, and Feishu private chat |

Also see the canonical [Glossary](../../GLOSSARY.md) and [Engineering Lessons Learned](../../LESSONS_LEARNED.md).
