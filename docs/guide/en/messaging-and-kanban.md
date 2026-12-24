# Messaging & Kanban

Muho coordinates work across machines using two complementary primitives: **State-Aware Delivery** for directed messages and a **1-Card-1-File DAG Kanban** for durable, conflict-free task tracking.

## Native 5-State Lifecycle & State-Aware Delivery

Muho inherits every node's live runtime state directly from **`hc-core`** without inventing a parallel state machine:

- **`idle`** — Ready for input
- **`done`** — Finished the previous turn and waiting for the next prompt
- **`working`** — Actively running model generation or tool calls
- **`blocked`** — Waiting on a native dialog (`permission`, `question`, or `auth`)
- **`error`** — Encountered a runtime error

When an Operator, Muho Bot, or another Agent Node runs `muho send`:

1. **Immediate return, zero CLI blocking**: The message is persisted to SQLite and returns `{ message_id, status: "queued" | "delivering" }` immediately.
2. **Never interrupts busy turns**: If the target is `idle` or `done`, Muho delivers immediately. If the target is `working` or `blocked`, the message waits safely in a per-target FIFO queue.
3. **Coalesced `<muho_inbox>` delivery**: If several messages queue up while a node is busy, Muho batches them into a single `<muho_inbox>` envelope the moment the target settles—preventing repeated wakeups.
4. **Long-message spillover**: Payloads larger than `2 KB` automatically spill to `shared/.messages/<id>.md` with a 500-character preview and path inside the envelope, preventing PTY paste stalls.

### Envelope Anatomy (`<muho_msg>`)

```xml
<muho_msg id="M-019" mission="icse27" from="exp_manager" relation="peer" kind="report" reply="none">
R2 ablation verified (see shared/r2_results.md). KB-02 is now done; ready to draft Section 4.3.
</muho_msg>
```

- **`relation`** (`user | operator | parent | child | peer | system`): Lets the receiving agent distinguish authoritative user/operator instructions from child progress reports (which should be verified against actual files).
- **`reply="none"` (Silence by Default)**: Unless the sender explicitly passes `--expects-reply`, the envelope instructs the receiver **not** to send polite acknowledgments, eliminating ping-pong loops. Rate-limit circuit breakers (6 messages / 5 minutes per edge, max 4 autonomous back-and-forth rounds) further guard against chatter.

### Withdrawal, Urgent Steer & Escalation

- **Withdraw before delivery**: Any message still in `pending` or `queued` can be cancelled cleanly before it ever hits the target PTY:
  ```sh
  muho message cancel M-019 -m icse27
  ```
- **Urgent Steer (`--urgent`)**: Bypasses the queue to redirect a node immediately when critical—use sparingly.
- **Explicit Human Escalation (`muho ask-human`)**: When an agent hits an ambiguous product, experiment, or risk decision that is not a CLI approval popup, it pushes a structured decision card straight to **Live Attention / Priority Inbox**:
  ```sh
  muho ask-human \
    --title "CUDA OOM at batch=64" \
    --summary "80GB A100 OOMs at seq=8192; batch=32 peaks at 53GB" \
    --question "Switch to batch=32 and record this constraint in AGENTS.md?" \
    --option "Approve batch=32 and update AGENTS.md" \
    --option "Keep batch=64 with gradient accumulation"
  ```

> [!NOTE]
> **Manual Delivery Hold**: From any node's menu in the Workbench, you can take manual control with **Take Over & Pause Delivery**. While held, incoming automated messages stay queued without interrupting your manual session until you explicitly release the hold.

## 1-Card-1-File DAG Kanban (`shared/kanban/`)

To eliminate write conflicts when multiple agents update tasks in parallel—while staying human-readable and Git-friendly—Muho stores every Kanban card as its own YAML file:

```text
.muho/missions/<mission-id>/shared/kanban/
├── _schema.yaml            # Columns + custom fields (e.g., reviewer: enum[R1, R2, R3])
└── cards/
    ├── KB-01.yaml
    └── KB-02.yaml
```

- **Optimistic locking (`--version`)**: Concurrent updates are serialized per `(mission_id, card_id)` with version checking so two agents never overwrite each other.
- **DAG dependencies (`--depends-on`)**: Cards declare upstream dependencies (for example `--depends-on KB-01,KB-02`) with automatic cycle detection.
- **Customizable fields**: Extend `_schema.yaml` on the fly from the UI or CLI:
  ```sh
  muho kanban schema add-field reviewer --type enum --values R1,R2,R3 -m icse27
  muho kanban upsert KB-02 -m icse27 \
    --title "Run Module-X ablation" \
    --status todo \
    --priority P0 \
    --depends-on KB-01 \
    --field reviewer=R2
  ```

## Pre-Dispatch Independent Review & Optional Auto-Dispatch

By default, Mission Kanban auto-dispatch is **off**, so cards act as a lightweight shared board and agents or operators delegate manually (`muho delegate`).

When you enable **Scheduler / Auto-Dispatch** on a Mission (`muho mission edit --scheduler-enabled true --max-concurrent 3`):

1. **Zero-Token Gatekeeper**: Muho Server tracks active concurrency (excluding the `dispatcher_node`, Pure Terminal Nodes, and independent Review nodes) and verifies DAG dependencies deterministically before waking any agent.
2. **Drafts Stay in `backlog`**: Agent proposals land in `backlog`; moving a card to `todo` expresses intent, but **never** triggers execution until its current requirement `revision` passes independent review and Operator authorization.
3. **Independent Pre-Dispatch Review**:
   - An Operator sends a card revision to an independent online review node (`muho kanban request ID --revision REV --reviewer NODE`).
   - The reviewer inspects files read-only and submits a verdict (`approved`, `needs_info`, `needs_human`, or `rejected`) via `muho kanban review`.
   - Once you verify and authorize that revision (`muho kanban authorize ID --revision REV --request REQUEST`), the card becomes eligible for dispatch.
4. **Version-Bound Dispatch**: The `dispatcher_node` assigns approved cards via `muho kanban dispatch ID --revision REV --to NODE` or spawns a scoped worker via `muho delegate ... --card ID --revision REV`. If a card is edited mid-flight or its revision expires, stale queued deliveries are automatically rejected before touching the PTY.
5. **Misrouted Task Return**: If a worker receives a misrouted task, it stops and returns the claim cleanly via `muho kanban return ID --claim CLAIM --reason "..."`, preserving any partial progress.

> [!TIP]
> **Automatic Network & Sleep Recovery** (`recovery.auto_resume`) works independently of the Kanban scheduler. If your laptop sleeps or an API connection drops mid-turn, Muho detects the transient interruption and resumes stalled nodes automatically up to `max_attempts`.
