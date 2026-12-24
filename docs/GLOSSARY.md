# Muho

Cross-machine multi-agent mission control built on `hc-core` and native CLI coding harnesses.

## Language

### Core Topology

**Mission**:
A project-level multi-agent endeavor (potentially spanning multiple machines) that groups shared background, a node tree, a shared space, team rules, and an audit ledger.
_Avoid_: Campaign, Workspace, War Room

**Node**:
The smallest managed unit in a Mission's node tree, uniquely mapped to one `hc` terminal coordinate `(machine, space, tag, address)` and hosting either one Agent or zero Agents (a Pure Terminal).
_Avoid_: Worker, Pane, Container

**Agent Node**:
A Node that hosts an interactive CLI coding harness and binds 1:1 to a single resumable Agent Session.
_Avoid_: Subagent, Managed Session, Bot

**Pure Terminal Node**:
A Node with `agent: null` that runs a plain shell or long-running command (such as training scripts or log tailing) inside the same Mission node tree.
_Avoid_: Runner Tab, Raw Shell

**Node Tree**:
The mutable hierarchical tree (or multi-root forest) formed by `parent` links between Nodes across machines, defining visual hierarchy and default escalation paths.
_Avoid_: Mesh Graph, DAG

### Coordination & Control

**Shared Space (`shared/`)**:
A Mission-scoped directory of files, data, and state accessible to every Node in the Mission, with layout defined freely by the user aside from the built-in `kanban/`.
_Avoid_: Blackboard, Artifact Bucket

**Kanban (`shared/kanban/`)**:
The built-in customizable task board inside a Mission's Shared Space supporting human and Agent task claiming.
_Avoid_: Ticket Tracker, Issue Ledger

**Reconcile（对账/对齐）**:
The process of comparing declared Nodes in `mission.yaml` (desired state) against live terminals in `hc-core` (actual state) and aligning any drift (`missing`, `stopped`, `drifted`, `machine_offline`, `orphaned`).
_Avoid_: Syncing Terminals, Restarting

**Node State**:
The live runtime state of a Node, inherited directly from `hc-core`'s built-in terminal status (`idle`, `working`, `done`, `blocked` with `permission | question | auth`, and `error`), without inventing a separate `Human Node` or parallel node state machine.
_Avoid_: Human Node, Custom Agent Status, `need_human` Node

**State-Aware Delivery**:
Message delivery that sends immediately when the target Node is `idle` or `done`, queues while `working` or `blocked` to avoid interrupting active tool calls, and bypasses the queue only on explicit urgent Steer.
_Avoid_: Async Mail, Raw Send-Keys

**External Operator**:
Any control-plane entry outside a Mission's worker workspaces—the Web Workbench, the Global **SuperAgent**, human CLI usage, or a Meta Agent opened at a Mission's `root_path` (`.muho/missions/<id>/`) with global visibility to inspect state, mutate topology, and send audited messages via `muho` CLI and skills.
_Avoid_: Internal Subagent, Vendor-Locked API Bot

**SuperAgent（全局总控 SuperAgent / Router）**:
The persistent, always-on control-plane Router (`$MUHO_HOME/superagent/`) at the top of Muho's 5-layer Super-Agent architecture (`UI & Control → Event Dispatch Gate → SuperAgent Router → Isolated Node Workers → Muho Server + hc-core Runtime`). Backed by a user-selected native CLI Harness on `hc-core` and projected into the Web Workbench's Bot chat thread (accessible both as the full **总控台** main view and as the persistent **right-hand sidebar** alongside direct Mission/Node views, with intermediate Agent Loops folded into compact pills), it answers lightweight read-only checks immediately, delegates repo edits and heavy execution asynchronously to Mission `Agent Nodes`, recalls Worker or past Router context on demand by ID (`muho session read` / `muho superagent history`), and delivers proactive settlement summaries (or `[SILENT_ACK]`) without bloating context.
_Avoid_: Raw Operator PTY Tab, Monolithic Coding Session

**Live Attention（活体待办 / 实时关注栏）**:
Debounced, state-bound attention cards pinned to the top of the SuperAgent console representing actionable human escalations (`muho ask-human`) or sustained runtime blocks/offline drifts (`blocked`, `error`, `machine_offline`, `drift`), which automatically resolve and retract pending watchdog notices the moment the target Node recovers.
_Avoid_: Static Zombie Alert, Unbound Notification Toast

### Deployment & Runtime Roles (Canonical 3-Layer Stack)

**Muho Client（客户端）**:
Any pure client surface used to view or operate a `Muho Server` — Muho Desktop, `muho` CLI, or Web Browser. Clients hold only connection bookmarks (`Server Profile`) and never store authoritative Mission state.
_Avoid_: Peer Hub, Sync Client

**Muho Server（服务端）**:
The standalone Muho control-plane service (`muho serve`, running either as **本机 Server** bundled inside Muho Desktop or as **远端 Server** on a remote always-on host/workstation) that exclusively owns its SQLite store, Mission topologies, async delivery queues, schedulers, and downstream execution machines. User-facing UI and documentation always call this **Muho Server** (not "Daemon"); `daemon.json` and `muho daemon` are kept strictly as backward-compatible internal/CLI artifacts.
_Avoid_: Daemon (in user-facing UI), 大脑机, Hub Federation Node, Workspace Server

**Execution Machine（执行机 / Machine）**:
Any local or remote host managed under a `Muho Server` via `hc-core` to run Agent Nodes and Pure Terminal Nodes (the Server host itself is registered as its default `local` Execution Machine). Its lightweight terminal engine is always referred to specifically as **`hc-core`** rather than "lightweight daemon".
_Avoid_: 算力机, 轻量 Daemon, Worker Host

**Server Profile**:
A client-side connection entry in `$MUHO_HOME/servers.yaml` (shared by Muho Desktop and `muho` CLI) targeting a specific `Muho Server` over local loopback, `ssh-tunnel`, or direct HTTPS, paired with a revocable `client_token`.
_Avoid_: Remote Workspace, Cluster Context
