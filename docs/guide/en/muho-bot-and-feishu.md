# Muho Bot & Feishu

**Muho Bot** (the Global SuperAgent Router) lets you direct work across every Mission and machine in plain language, while keeping every raw terminal one click away.

## Coordinate + Direct PTY

Use Muho Bot in its full console or docked in the right sidebar while you inspect Files, Kanban, or Git Diffs. Every Mission and Node stays in the left rail—click any node for its raw PTY, or click `>_` in Muho Bot's header to peek at the Router's own terminal.

- **Mention nodes with `@`**: Target `@bench` or `@first-run/bench`, or let Muho Bot pick an idle node with matching context.
- **Fast reads, async work**: Status checks (`muho status`, `session read`, `kanban ls`) answer in seconds; edits and experiments delegate asynchronously while intermediate tool calls fold into compact one-line pills.
- **Quote, cancel, or stop**: Quote any earlier message or delivery card to continue a thread, cancel queued delegations before they hit a worker, or stop Muho Bot without killing running Agent Nodes.

```sh
muho superagent status
muho superagent send "Check whether bench finished on gpu1 and summarize results." --focus-mission first-run
muho superagent history --search "ablation"
```

## Prompt-Cache Rotation & Memory

Long orchestrator chats get slow and lose prompt cache hits. Muho Bot keeps each session prefix append-only and automatically rotates into a fresh native session once idle after `auto_rotate_turns` (default `40`).

Before new user input arrives, Muho Server automatically recalls relevant recent and keyword-matched turns (`<muho_history>`). Curated cross-Mission notes live in `$MUHO_HOME/superagent/MEMORY.md` (append explicitly via `muho superagent rotate --summary "..."`).

### Personal preferences and Mission notes

1. In **Settings → Memory → Personal memory**, choose a cloud, existing or self-hosted service. Test the connection and click **Save & enable**. Subsequent switch changes save immediately.
2. Restart existing managed Agents. Try telling one “I prefer research reports to start with the conclusion.” After sync, ask about your preferences in a different Mission. Inspect the result in **Manage my memory**.
3. View project notes under **Files → shared/ → MEMORY.md** in that Mission. Nodes get an excerpt with `muho context`.

The Bot and managed nodes on a Server share one OpenViking user. Capture and recall have separate switches. English and Chinese preference cues select candidate user messages for redaction and extraction. Previous project data stays in its original location. Standalone CLI and plugin setup is available under installation tools.

## Quiet Event Gate & Live Attention

- **Zero-token noise filter**: Routine status flicker and heartbeats are absorbed by Muho Server without waking the Router.
- **Verified callbacks**: When a tracked delegation finishes or stalls, Muho Bot verifies the artifacts and folds quietly with `[SILENT_ACK]` if nothing needs your input.
- **Zero-zombie alerts**: Runtime `blocked` and `error` states wait through a brief `2.5s` debounce before creating a **Live Attention** card, and auto-resolve the instant the node recovers. Explicit `muho ask-human` escalations stay open until you resolve them.

## Feishu Private Chat (P2P Bot)

Connect Muho Bot to a private Feishu (Lark) chat to delegate tasks, receive verified summaries, and answer `muho ask-human` prompts from your phone or desktop.

1. **Create a Feishu self-built app**: Enable **Bot**, grant `im:message.p2p_msg:readonly` and `im:message:send_as_bot`, choose **Long Connection (WebSocket)** under Event Subscriptions, subscribe to `im.message.receive_v1`, and publish to your account. *(Bind one app per Server; group chats and other senders are ignored.)*
2. **Write `$MUHO_HOME/feishu.json` on the Server host** (`chmod 600`—Server-only, blocked from managed nodes):
   ```json
   {
     "enabled": true,
     "app_id": "cli_REPLACE",
     "tenant_key": "REPLACE",
     "open_id": "ou_REPLACE",
     "app_secret": "<App Secret>"
   }
   ```
   Then run `chmod 600 ~/.muho/feishu.json && muho daemon restart`.
3. **Verify**: Check `feishu.state` in **Settings → SuperAgent Router → Feishu P2P** or `muho superagent status --json`, and keep **Proactive Delegation Callbacks** enabled so async updates flow back to Feishu.

Deep specs: [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md).
