<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**Cross-machine multi-agent mission control.**

Orchestrate **Claude Code, Codex, OpenCode, Kimi Code, Antigravity, Pi**, and live shells across your laptop and remote GPU/dev servers.<br />
Delegate through **Muho Bot** or Feishu, inspect cross-machine topology & diffs, or step straight into any live terminal.

[**Download**](https://github.com/AjaxZhan/muho/releases/latest) · [Architecture](#architecture) · [Quick start](#quick-start) · [Docs](./docs/README.md) · [MIT License](./LICENSE) · [简体中文](./README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho Workbench showing a cross-machine Mission topology across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a pure terminal, with dashed cross-node communication arrows and a live Activity feed." />
</picture>

<em>One Mission · Three machines (<code>local</code>, <code>gpu1</code>, <code>dev-box</code>) · Four coding harnesses + a live shell · Cross-machine topology &amp; message flow</em>

</div>

Each **Mission** organizes coding agents and pure terminals into a declarative cross-machine **Node Tree** backed by a shared file space (`shared/`) and a DAG task board (`shared/kanban/`). In the example above:

- `lead` (**Codex** on `local`) delegates isolated Git worktrees on `gpu1` (`r2-ablation` in **OpenCode** + a pure shell `r2-train`, `r3-latency` in **Codex**) and independent verification on `dev-box` (`verifier` in **Kimi Code**).
- Verified results flow through `shared/` and **state-aware message queues** directly to `writer` (**Claude Code** on `local`) — queuing cleanly while a node is busy so active tool calls are never interrupted.
- When `r3-latency` hits CUDA OOM, the escalation bubbles up to **Inbox** (and **Feishu Bot** if bound). Decide inline or open the remote terminal to inspect logs directly.

## Architecture

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" width="100%" alt="Muho 3-Layer Acyclic Architecture: Pure Clients (Desktop, Web, Mobile, CLI, Feishu Bot) connected via SSH Tunnel or Direct HTTPS to a single-process Muho Server (SuperAgent Router, Two-Tier Event Gate & Live Attention, State-Aware Delivery, Declarative Reconciler, DAG Kanban, Zero-FUSE .muho/ Control Tree), driving local and remote machines downstream via Herdr (hc-core) and receiving upstream callbacks via an auto-pushed POSIX muho Thin Client over Direct, SSH Reverse Tunnel, or hc-relay." />
  </picture>
</div>

Muho is built as a **strict 3-layer acyclic control plane** (`Pure Clients → Muho Server → Execution Machines`) — zero kernel extensions, zero vendor lock-in, and zero duplicated truth:

- **Pure Clients · Multi-Server & Port Forwarding** — Desktop (Tauri with per-Server `LoopbackProxy` and multi-window isolation), Web, Mobile (Beta), `muho` CLI (`--server`), and Feishu P2P Bot hold zero business state. Connect to local or always-on headless Servers over zero-exposure `ssh -L` tunnels or revocable `muho-pair://` HTTPS tokens, and forward remote dev servers to localhost over raw TCP-over-WS (`WS /ws/ports/tunnel`).
- **Dual-Track Orchestration (`SuperAgent + Direct PTY`)** — Coordinate across Missions via **Muho Bot** (an always-on native CLI Harness projected into a clean chat stream with Prefix-Cache-safe epoch compaction, `MEMORY.md`, and on-demand session recall), while keeping the full Mission tree and every live terminal one click away.
- **State-Aware Delivery & Live Attention** — Inherits `hc-core`'s native 5-state lifecycle (`idle | working | done | blocked | error`). Routine messages queue and coalesce into `<muho_inbox>` while a node is busy; `2.5s` debounce + millisecond auto-resolve on recovery eliminate zombie alerts, while `[SILENT_ACK]` suppresses noise.
- **Zero-Invasion Runtime (`Zero ACP · Zero FUSE · Zero CODEX_HOME Override`)** — Downstream PTYs run natively on **Herdr (`hc-core`)** over a single Framed JSON-RPC + CREDIT stream using your existing CLI subscriptions. Upstream callbacks run through an auto-pushed zero-dependency POSIX `muho` Thin Client that auto-negotiates **Direct / SSH `-R` (TCP or Unix Socket) / `hc-relay`** with scoped `MUHO_NODE_TOKEN` auth.
- **Declarative Reconcile & 1-Card-1-File DAG Kanban** — Non-destructive Reconcile aligns `mission.yaml` with live PTYs (with `--dry-run` preview, zero silent kills, sleep/network auto-resume, and session archive/resume). Each machine keeps its own local checkout and isolated Git worktrees while collaborating via `shared/` and optimistic-locked `cards/*.yaml` with pre-dispatch independent review and optional auto-dispatch.

| When you want to… | Use Muho to… |
| --- | --- |
| Mix the best CLI for each job | Run Claude Code for writing/review, Codex for orchestration, OpenCode or Kimi Code on remote hosts, and pure shells for training/logs in one tree. |
| Work on parallel fixes safely | Give each agent its own isolated Git worktree, then review diffs line by line in **Files** and send inline comments back to the node. |
| Hand off work across machines | Keep each machine on its own checkout, exchange selected artifacts via `shared/`, and chain Kanban cards with `depends_on`. |
| Adopt an existing session | Bring a running Herdr terminal into a Mission without restarting its process or losing session history. |
| Work from another device | Run `muho serve --headless` on an always-on Mac Mini or Linux server, connect over SSH, or delegate from Feishu private chat. |

## Quick start

[Herdr Core](https://herdr.dev/core/) (`hc`) hosts the live terminals. Install it on the machine running Muho Server (for a local Desktop setup, that's your own computer). Install and sign in to each coding CLI where you plan to run it.

**Supported CLIs** · Codex (`codex`) · Claude Code (`claude`) · OpenCode (`opencode`) · Kimi Code (`kimi`) · Antigravity (`agy`) · Pi (`pi`)

### Desktop (Recommended)

[Download Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest) for **macOS** (Apple Silicon or Intel, DMG) or **Linux** (x64, AppImage or DEB). Desktop bundles a local Muho Server and can also connect to remote Servers.

> [!NOTE]
> **Muho Desktop** (or CLI + Web) is recommended for daily use. The mobile companion app (`apps/mobile`) is currently an early **beta** and not yet mature.

On macOS you can also install and launch Desktop from the terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!IMPORTANT]
> Start with a trusted checkout. By default Muho launches Codex with `--yolo` and Claude Code with `--dangerously-skip-permissions`. These agents can edit files and run commands without prompting. [Launch settings for each CLI](./docs/architecture/04-harness-and-muho-skill.md)

1. Choose **New Mission** and give it an ID such as `first-run`.
2. Choose **Add Node**, enter `lead` as the node ID, select the local machine, pick your repository and choose a CLI.
3. In the terminal that opens, ask the agent to **find the test command, run one focused test and summarize the result**. Add a terminal node to watch logs alongside it.

<details>
<summary><strong>CLI + web interface</strong> · macOS and Linux, x64 and arm64</summary>

Install the CLI and web bundle on the host that will run the Server. The [installer](./scripts/install.sh) verifies the release checksum and puts `muho` in `~/.local/bin` by default.

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho serve
```

Open the one-time login URL printed by the Server. Leave it running. To create the same Mission from the CLI, open a second terminal in a trusted repository on that host:

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply
muho send lead -m first-run "Find the test command, run one focused test and summarize the result."
```

Open `first-run → lead` in your browser to follow the session. To preview which terminals Muho will start, use `--dry-run` in place of `--apply`.

</details>

### Add a remote machine & cross-harness node

In **Machines**, add an SSH host. In `first-run`, add a child node under `lead`, choose the remote machine, pick a directory there, and select any installed CLI (or **Pure Terminal**).

To do the same with the CLI, replace `gpu-box` with an SSH host reachable from Muho Server and `/srv/project` with a directory on that host (`--install` installs Herdr Core remotely):

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho automatically pushes the zero-dependency `muho` Thin Client to `gpu` and establishes the reverse callback tunnel — `bench` can immediately talk back to `lead` via `muho send` and exchange files through `shared/`.

**Language** · Muho follows your system language by default. Use the language icon in the sidebar or **Settings → Appearance** to switch between English and Simplified Chinese.

## From source

With [Bun](https://bun.sh/) installed, you can explore the interactive cross-machine demo Mission in a browser:

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

Open the URL printed by Vite. The web interface loads the sample multi-machine Mission when it cannot reach a local Muho Server. For live sessions, start `bun run packages/cli/src/bin.ts serve` in a second terminal and enter the one-time login code in your browser.

## Contributing

Read the [repository guide](./AGENTS.md) and [glossary](./docs/GLOSSARY.md) before opening a pull request. Run `bun run typecheck`, `bun run test` and `bun run build` to verify your changes.

## License

Muho is open-source software licensed under the [MIT License](./LICENSE).

[Documentation](./docs/README.md) · [CLI reference](./docs/architecture/07-cli-spec.md) · [Architecture specs](./docs/architecture/00-system-overview.md) · [Report an issue](https://github.com/AjaxZhan/muho/issues)
