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
Any control-plane entry outside a Mission's worker workspaces—the Web Workbench, human CLI usage, or a Meta Agent opened at a Mission's `root_path` (`.muho/missions/<id>/`) with global visibility to inspect state, mutate topology, and send audited messages via `muho` CLI and skills.
_Avoid_: Internal Subagent, Hardcoded Orchestrator Bot

**Muho Server**:
A standalone Muho control-plane daemon instance (`muho serve`, running either locally or headless on a remote always-on host) that exclusively owns its SQLite store, Mission topologies, async delivery queues, schedulers, and downstream `hc` execution machines.
_Avoid_: Hub Federation Node, Workspace Server

**Server Profile**:
A client-side connection entry in `$MUHO_HOME/servers.yaml` (shared by Muho Desktop and `muho` CLI) targeting a specific `Muho Server` over local loopback, `ssh-tunnel`, or direct HTTPS, paired with a revocable `client_token`.
_Avoid_: Remote Workspace, Cluster Context
