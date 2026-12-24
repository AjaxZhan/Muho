# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line:

| Version | Supported |
| :--- | :--- |
| `1.1.x` | Yes |
| `1.0.x` | No — please upgrade to `1.1.x` |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Report vulnerabilities privately using GitHub Security Advisories:

- **Private Advisory Form**: <https://github.com/AjaxZhan/muho/security/advisories/new>

When submitting a report, please include as much of the following as possible:

- Affected component (`Muho Server`, `Muho Desktop`, `muho` CLI, Web Workbench, Mobile Beta, or `muho-client-core`) and Muho version
- Reproduction steps or a minimal proof of concept
- Expected security boundary vs. observed behavior and potential impact
- Any suggested mitigation or patch (optional)

We aim to acknowledge new private reports within **3 business days** and coordinate remediation and disclosure timing with you once verified.

## Security & Trust Model

Muho orchestrates interactive coding agents and live PTY terminals across local and remote machines. Understanding the trust boundaries below is essential when deploying Muho.

### 1. Autonomous Coding CLIs & Trusted Checkouts

By default, Muho launches managed Agent Nodes in **no-approval mode** so multi-agent workflows can proceed without blocking on every shell command (for example, Codex with `--yolo`, Claude Code and Antigravity with `--dangerously-skip-permissions`, Kimi Code with `--auto`, and OpenCode with `OPENCODE_PERMISSION='{"*":"allow"}'`).

- **Only run managed Agent Nodes in trusted repositories and environments.**
- Managed agents can read, modify, and execute commands within their machine/user privileges without interactive confirmation unless you explicitly configure stricter per-node settings (`approval_policy`, `permission_mode`, `sandbox`, or `mode: plan` in `node.agent.config`).
- See [docs/architecture/04-harness-and-muho-skill.md](./docs/architecture/04-harness-and-muho-skill.md) for the exact launch flags used by each harness.

### 2. Zero Public Port Exposure (`ssh -L` / `ssh -R`)

- **Muho Server** binds to loopback (`127.0.0.1`) by default and does not expose public listening ports.
- **Client → Remote Server**: Desktop and CLI connect to remote headless Servers over `ssh -L` local port-forwarding tunnels (or authenticated HTTPS / Tailscale when explicitly configured).
- **Execution Machine → Muho Server**: Remote Execution Machines call back via `ssh -R` reverse tunnels (TCP or Unix Domain Socket, compatible with network-isolated sandboxes) or `hc-relay` without requiring inbound firewall rules on the Server host.
- **Client Port Forwarding (`WS /ws/ports/tunnel`)**: Requires native Operator / `client_token` `Authorization: Bearer` headers, rejects cookies, browser `Origin` headers, and `MUHO_NODE_TOKEN`, and refuses arbitrary destination hosts or the Server's own control port.

### 3. `LoopbackProxy` 3-Gate Defense (DNS Rebinding, CSRF & CSWSH)

Because WebSocket PTY sessions can inject keystrokes into live terminals, even loopback-bound services must defend against DNS rebinding, CSRF, and Cross-Site WebSocket Hijacking (CSWSH):

- **Muho Server** generates a high-entropy `ui_token` on first start (`0600` in `$MUHO_HOME/auth.json`), exchanges one-time `?bootstrap=<code>` codes for `HttpOnly; SameSite=Strict` cookies (`Secure` under HTTPS), and validates both session authentication and strict `Origin` allowlists on `/api/ui/*` and `/ws/*`.
- **Muho Desktop** isolates each connected Server behind its own per-window `LoopbackProxy` port (`47200–48199`) with a **3-gate inbound defense**:
  1. Strict `Host === 127.0.0.1:<port>` verification (blocks DNS rebinding)
  2. Strict `Origin === http://127.0.0.1:<port>` verification (blocks cross-origin CSRF/CSWSH)
  3. Per-port `HttpOnly` proxy cookie (`__muho_p_<port>`, bootstrapped with `SameSite=Lax`) on `/api/*`, `/ws/*`, and all write requests
- Before forwarding upstream, `LoopbackProxy` **strips inbound `Cookie` and `Origin` headers** and injects the Server's revocable `Authorization: Bearer <client_token>`. Before returning responses, it **strips upstream `Set-Cookie` headers**, preventing RFC 6265 cross-port cookie leakage on `127.0.0.1`. Read-only static assets never receive injected Bearer tokens.

### 4. Credential Hygiene & Revocable Client Tokens

- Local credential files (`$MUHO_HOME/auth.json`, `server-credentials.json`, `feishu.json`) are created with **`0600` permissions** using private temporary files, `fsync`, and atomic `rename` (never following symlinks and never resetting on transient parse errors).
- Remote pairing (`POST /api/auth/pair`) uses ≥128-bit one-time `muho-pair://` tokens with a **5-minute TTL**, **3-attempt lockout**, and per-IP rate limiting.
- Issued `client_tokens` are individually revocable from Settings or the CLI. Revoking a token immediately terminates all active WebSocket sessions bound to that `clientTokenId` with close code `4001`.
- Audit logs (`events.jsonl`), mirrored transcripts (`sessions/*.jsonl`), and Desktop diagnostics (`~/.muho/logs/desktop.log`) automatically redact Bearer tokens, bootstrap codes, cookies, and common API key patterns.

### 5. Scoped `MUHO_NODE_TOKEN` & Least-Privilege Isolation

- Each managed Agent Node receives an isolated, node-scoped `MUHO_NODE_TOKEN` that only authorizes `/api/agent/*` endpoints for its own `mission_id` and `node_id`.
- Managed nodes cannot call Operator `/api/ui/*` APIs, impersonate another node, or manage Servers/Machines.
- Command-aware `PreToolUse` hooks block managed nodes from calling raw `hc (send|run|keys|interrupt|kill)` or reading control-plane credential files (`$MUHO_HOME/auth.json`, `daemon.json`, `feishu.json`).

### 6. Sandboxed Read-Only File & HTML Previews

- The Mission Files viewer (`ADR-0012`) is strictly read-only, pins requests to canonical workspace or `shared/` roots, rejects path traversal and external symlink escapes, and enforces payload size caps.
- HTML previews are served as JSON (`application/json`, `nosniff`) and rendered inside a sandboxed `iframe` without `allow-same-origin` so untrusted workspace HTML cannot execute in the Workbench origin.

For full architectural details, see [docs/architecture/06-web-api-and-security.md](./docs/architecture/06-web-api-and-security.md) and [docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md).
