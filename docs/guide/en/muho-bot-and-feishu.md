# Muho Bot & Feishu

**Muho Bot** (the Global **SuperAgent Router**) lets you orchestrate work across every Mission and machine in plain language—without losing direct control over any individual terminal.

## Dual-Track Control: Coordinate + Direct PTY

Muho never forces you to choose between a chat orchestrator and real terminals:

- **Full Console & Persistent Right Sidebar**: Talk to Muho Bot in its dedicated console view, or keep it docked in the right-hand sidebar while you inspect files, Kanban boards, or live diffs.
- **Direct PTY Always One Click Away**: Every Mission and Node stays permanently visible in the left rail. Click any node to open its raw terminal, or click `>_` in the top-right corner of Muho Bot to peek under the hood at the Router's own `hc-core` PTY.
- **Focused Signal, Folded Noise**: Intermediate tool calls and silent status checks fold into compact one-line pills so your chat thread stays readable—showing conclusions, delivery tracking cards, and actionable decisions.

## Talking to Muho Bot

Muho Bot runs in its own control workspace (`$MUHO_HOME/superagent/`) powered by the coding CLI you select in **Settings → SuperAgent Router**.

- **Mention nodes with `@`**: Reference `@bench` or `@first-run/bench` to target a specific node, or let Muho Bot choose or reuse an idle node with matching context.
- **Read-only checks answer immediately; heavy work delegates asynchronously**: Quick status lookups (`muho status`, `muho session read`, `muho kanban ls`) finish in seconds, while code edits, builds, and experiments are routed asynchronously to Mission Agent Nodes.
- **Reply / quote to continue a task**: Quote any earlier message, delivery card, or result to clarify requirements, follow up on the same deliverable, or track revisions cleanly.
- **Withdraw or stop safely**: Cancel queued delegations right from the delivery card before they hit a worker PTY, or stop Muho Bot cleanly without terminating already-running Agent Nodes.

From the CLI, Operators can interact with Muho Bot directly:

```sh
muho superagent status
muho superagent send "Check whether bench finished on gpu1 and summarize results." --focus-mission first-run
muho superagent history --search "ablation"
```

## Prefix-Cache-Safe Rotation & Memory

Long-lived orchestrator threads normally grow expensive and lose prompt cache hits. Muho Bot solves this by keeping active session prefixes append-only:

- **Automatic Idle Rotation**: After a configurable number of foreground turns (`auto_rotate_turns`, default `40`), Muho Bot rotates cleanly into a fresh native session once idle and drained—preserving prompt cache efficiency within every epoch.
- **Automatic Context Continuity**: Before delivering new user input, Muho Server automatically recalls relevant recent and keyword-matched exchanges from the same source and Mission (`<muho_history>`), and Muho Bot can inspect full records on demand by ID via `muho superagent history` and `muho session read`.
- **Long-Term `MEMORY.md`**: `$MUHO_HOME/superagent/MEMORY.md` holds curated cross-Mission notes and is never overwritten or cluttered by automatic rotation (append explicitly via `muho superagent rotate --summary "..."` if desired).
- **Optional OpenViking Memory**: Under **Settings → SuperAgent Router**, you can optionally connect an external OpenViking HTTP service for semantic long-term memory recall scoped per channel and Mission (disabled by default).

## Two-Tier Event Gate & Live Attention

Muho filters terminal chatter before it ever reaches you or consumes Router tokens:

1. **Tier 1 (Zero-Token Noise Filtering)**: Transient status flicker, routine heartbeats, and background noise are absorbed deterministically by Muho Server.
2. **Tier 2 (Tracked Delegation Settlement)**: When a task delegated by Muho Bot reaches completion or a sustained block, Server batches a `<muho_event>` callback for Muho Bot to verify results. If nothing needs your attention, Muho Bot responds with `[SILENT_ACK]` and folds quietly.
3. **Zero-Zombie Live Attention**:
   - Runtime `blocked` dialogs and transient `error` states pass a **`2.5s` (`2500ms`) debounce** before creating a Live Attention card.
   - The moment a node recovers (`working`, `idle`, or `done`) or a remote machine reconnects, Muho Server **automatically resolves** (`auto_resolved = 1`) its state-bound attention cards and cancels stale queued watchdog alerts.
   - Explicit `muho ask-human` escalations stay open until you (or an authorized reply) resolve them.

## Feishu Private Chat (P2P Bot)

Connect Muho Bot to a private Feishu (Lark) chat so you can delegate tasks, receive verified summaries, and answer `muho ask-human` escalations from your phone or desktop Feishu client.

### 1. Create a Feishu Self-Built App
1. In the Feishu Open Platform console, create a self-built app and enable the **Bot** capability.
2. Request these two permissions:
   - `im:message.p2p_msg:readonly` (receive private chat messages)
   - `im:message:send_as_bot` (send replies as the bot)
3. Under **Event Subscriptions**, choose **Long Connection (WebSocket)**, add `im.message.receive_v1` once connected, and publish the app to your target operator account.

> [!NOTE]
> One Feishu app should be bound to one Muho Server instance. Group chats and unauthorized senders are ignored automatically.

### 2. Create `$MUHO_HOME/feishu.json` on the Server Host

Create `$MUHO_HOME/feishu.json` owned by the user running Muho Server with strict **`0600`** permissions:

```json
{
  "enabled": true,
  "app_id": "cli_REPLACE",
  "tenant_key": "REPLACE",
  "open_id": "ou_REPLACE",
  "app_secret": "<App Secret>"
}
```

```sh
chmod 600 ~/.muho/feishu.json
muho daemon restart
```

> [!IMPORTANT]
> Only Muho Server reads `feishu.json`. Managed nodes are blocked by `PreToolUse` hooks from reading it, and you should never place Feishu secrets in Mission files, shell history, or `ask-human` prompts.

### 3. Verify Connection Status

Check connection health and delivery counts in **Settings → SuperAgent Router → Feishu P2P**, or run:

```sh
muho superagent status --json
```

The `feishu.state` field reports `disabled | invalid_config | idle | connecting | connected | reconnecting | failed`. Make sure **Proactive Delegation Callbacks** (`proactive_callbacks`) is enabled so asynchronous task verifications flow back to your Feishu thread.
