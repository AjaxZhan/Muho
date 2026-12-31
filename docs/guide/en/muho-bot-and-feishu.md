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

### Personal Memory & Mission Notes

Muho separates **cross-Mission personal preferences** (optional OpenViking store shared by Muho Bot and every managed node on the Server) from **per-Mission project notes** (kept locally in each Mission's `shared/MEMORY.md`):

1. **Connect a service**: Open **Settings → Memory → Personal memory** and pick one of three modes:
   - **Volcengine Cloud**: Paste your OpenViking User API Key.
   - **Existing service URL**: Enter an HTTPS URL (or loopback HTTP on the Muho Server host) reachable from Muho Server, plus an optional API key.
   - **Self-host locally (`http://127.0.0.1:1933`)**: Expand the setup instructions, click **Install OpenViking Server** to install OpenViking Server, `uv`, and Python on the Server host, then run `openviking-server init`, `openviking-server doctor`, and `openviking-server` in a terminal on that host.
2. **Test & enable**: Click **Test connection**, choose your three switches (**Remember my preferences**, **Recall personal memory**, **Filter Muho internal traffic**), and click **Save & enable**. Once enabled, toggling the master switch or any of these three switches saves immediately—use **Change connection** only when updating the endpoint or key.
3. **Verify across Missions**: Restart existing managed Agent Nodes. Tell one *"Start every research report with the conclusion."* Once pending sync completes, open a fresh session in another Mission and ask *"How do I like my research reports?"*
4. **Inspect in Studio**: Click **Manage my memory** to open OpenViking Studio (`viking://~/memories/`). When connected to a **remote Muho Server** running OpenViking on loopback (`127.0.0.1:1933`), first forward port `1933` on `local` in **Ports** so Desktop opens Studio through your local forward.
5. **Optional standalone CLI & plugins**: Expand **Installation tools and standalone plugins** to inspect any Execution Machine, install the `ov` CLI and native coding-CLI memory plugins together (`codex`, `claude`, `agy`, `opencode`, `kimi`, `pi`, `mcode`), and configure that machine's `ov` connection for standalone runs outside Muho.
6. **Project notes stay in Files**: Ask a Node to record project decisions in `shared/MEMORY.md`. Read the file under **Files → `shared/` → `MEMORY.md`**. Managed nodes automatically receive an excerpt (`mission_notes`) in `muho context` and read the full file via `muho shared read MEMORY.md`.

Muho Bot and managed nodes on the same Server share one OpenViking user. Automatic capture selects candidate English and Chinese preference cues from new user input and redacts them before extraction; earlier project-scoped data remains untouched in its original location.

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
