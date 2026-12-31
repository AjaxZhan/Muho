# Messaging & Kanban

Muho coordinates work across machines with two primitives: **State-Aware Delivery** for messages that never interrupt an active turn, and a **1-Card-1-File DAG Kanban** for conflict-free task tracking.

## State-Aware Delivery

Muho reads each node's live state directly from `hc-core` (`idle`, `done`, `working`, `blocked`, `error`). When an Operator, Muho Bot, or agent runs `muho send`:

- **Non-blocking**: Returns `{ message_id, status: "queued" | "delivering" }` immediately.
- **Safe around active turns**: Delivers right away if the target is `idle` or `done`; otherwise queues FIFO while `working` or `blocked`. If the target is **Sleeping** (released after 2 hours idle), Muho automatically wakes it via native `--resume` before delivering.
- **Coalesced `<muho_inbox>`**: Multiple queued messages merge into one envelope once the node settles. Payloads over `2 KB` spill to `shared/.messages/<id>.md` with an inline preview—or reference `muho context --delivery <message_id>` so the receiving node reads the full message cleanly without PTY paste stalls.

```xml
<muho_msg id="M-019" mission="icse27" from="exp_manager" relation="peer" kind="report" reply="none">
R2 ablation verified (see shared/r2_results.md). KB-02 is now done; ready to draft Section 4.3.
</muho_msg>
```

`relation` (`user | operator | parent | child | peer | system`) distinguishes authoritative instructions from child reports to verify. By default (`reply="none"`), receivers stay quiet unless `--expects-reply` is set, and per-edge rate limits prevent ping-pong loops.

### Withdraw, Steer, Escalate & Hold

- **Withdraw before delivery**: `muho message cancel M-019 -m icse27` cancels any `pending` or `queued` message before it touches the PTY.
- **Urgent Steer**: Pass `--urgent` to bypass the queue when redirecting a node is critical—use sparingly.
- **Human Escalation**: Agents push ambiguous decisions straight to **Live Attention** via `muho ask-human`:
  ```sh
  muho ask-human --title "CUDA OOM at batch=64" \
    --question "Switch to batch=32 and record this constraint in AGENTS.md?" \
    --option "Approve batch=32" --option "Keep batch=64 with grad accum"
  ```
- **Manual Takeover**: Click **Take Over & Pause Delivery** in any node's menu to type freely while incoming automated messages stay queued until you release the hold.

## 1-Card-1-File DAG Kanban (`shared/kanban/`)

Every card is its own YAML file under `shared/kanban/cards/` (with `_schema.yaml` defining columns and custom fields), keeping edits Git-friendly and free of parallel write conflicts. Optimistic locking (`--version`) prevents overwrites, and `--depends-on` tracks DAG dependencies with cycle detection:

```sh
muho kanban schema add-field reviewer --type enum --values R1,R2,R3 -m icse27
muho kanban upsert KB-02 -m icse27 --title "Run Module-X ablation" \
  --status todo --priority P0 --depends-on KB-01 --field reviewer=R2
```

## Review-Gated Auto-Dispatch (Optional)

Auto-dispatch is **off** by default so Kanban stays a lightweight shared board. Enable it with `muho mission edit --scheduler-enabled true --max-concurrent 3`:

1. **Zero-Token Gatekeeper**: Muho Server enforces concurrency limits and DAG readiness deterministically before waking an agent.
2. **Independent Review & Authorization**: Agent drafts land in `backlog`; moving a card to `todo` records intent only. An Operator requests review (`muho kanban request`), an independent reviewer inspects read-only and submits a verdict (`muho kanban review`), and you authorize that revision (`muho kanban authorize`).
3. **Revision-Bound Dispatch**: The `dispatcher_node` dispatches approved cards via `muho kanban dispatch` or `muho delegate --card ID --revision REV`. Stale revisions are rejected automatically, and misrouted workers return claims cleanly via `muho kanban return`.

> [!TIP]
> **Network & Sleep Recovery** (`recovery.auto_resume`) works independently of Kanban auto-dispatch—resuming nodes automatically if your laptop sleeps or an API connection drops mid-turn.

Deep specs: [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) and [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md).
