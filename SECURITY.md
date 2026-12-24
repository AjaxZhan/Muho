# Security Policy

## Supported Versions

Security fixes are released on the latest `1.1.x` line.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security bugs.

Report them privately through [GitHub Security Advisories](https://github.com/AjaxZhan/muho/security/advisories/new) with reproduction steps and affected versions. We will acknowledge reports within 3 business days and coordinate a fix before public disclosure.

## Trust Model in Brief

- **Autonomous CLIs by default**: Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions` so agents can work unattended. Only point Missions at trusted checkouts.
- **Zero open ports by default**: `muho serve` binds to `127.0.0.1:3721`. Remote access defaults to SSH tunnels (`ssh -L` for clients, `ssh -R` for remote callbacks); direct HTTPS pairing uses high-entropy one-time `muho-pair://` tokens and revocable per-device tokens (`muho server token revoke`).
- **Desktop isolation**: each Desktop window talks to its Server through a dedicated `LoopbackProxy` that validates `Host`, `Origin`, and a per-port boot cookie, and strips cookies across origins.
- **Scoped credentials**: local secrets (`daemon.json`, `auth.json`, `server-credentials.json`, `feishu.json`) are written atomically with `0600` permissions. Managed Agent Nodes only receive a scoped `MUHO_NODE_TOKEN` restricted to their own Mission.
