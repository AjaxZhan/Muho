# Changelog

All notable changes to **Muho** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-12-31

**Research Missions** bring the paper, the experiments behind it, and the Agents working on both into one workspace. You can ask a Node to revise a results section, inspect the diff, and check the corresponding PDF page before you sync. [Try the research workflow](https://ajaxzhan.github.io/Muho/docs/research-workflow)

### Research workspace

- Choose General or Research when creating a Mission, or change the template of an existing one. Select the execution machine and project folder, then check access and preview differences before connecting a paper.
- Edit LaTeX alongside a PDF. Compile a local draft or preview the last synced cloud revision. Jump between source and output with SyncTeX and keep the last successful preview visible when a build fails.
- Review changes from a Node, compare local and remote revisions, resolve conflicts, and inspect sync history. Scheduled sync checks the approved revision again before writing. If a connection drops during a write, Muho reads the result back before offering a retry.
- Connect an existing Overleaf project, including a self-hosted instance. Remote paper jobs support macOS and Linux on Arm64 and x64. Packaged Servers need a matching worker in `MUHO_PAPER_WORKER_DIR` for those jobs.

### Personal memory and settings

- Opt in to OpenViking under **Settings → Memory**. Muho Bot and managed Agents on one Server can recall personal preferences across Missions. Capture and recall have separate controls, and the internal message filter is on by default.
- Muho Server handles capture for managed sessions and suppresses duplicate plugin writes. Project notes stay in each Mission’s `shared/MEMORY.md`, accessible through **Files**. Standalone CLI and plugin installation is available in the same settings page.
- Use direct choices in Settings, search long machine lists, and browse folders on the selected machine. Memory switches save immediately after initial setup.

### Missions, Nodes and sessions

- Archive and restore a whole Mission from the Workbench or CLI. Archiving pauses scheduling and automatic recovery while preserving files, sessions, the board, and running terminals.
- Drag a subtree to a new parent or back to the Mission root. Removing a Node or archiving its session promotes its direct children one level and tells affected Agents who their new parent is.
- Muho tracks the foreground session through CLI switches and forks. You can repair a binding with a verified main session ID. Internal subagent activity no longer redirects recovery to the wrong conversation.
- The Workbench keeps up to three Node terminal tabs open. Eligible detached Agents can sleep after two hours of observed inactivity and resume on demand.

### Remote work and reliability

- See round-trip latency and transfer rates in Desktop. Pin selected port forwards to restore them at startup. A manually disconnected SSH machine stays disconnected until you enable it again.
- The Workbench streams Node changes and fetches only changed Mission sections. The Server skips unchanged transcripts, coalesces Git refreshes, and limits background fetches.
- Fixed stalled stream recovery after reconnects, terminal rendering failures under heavy glyph use, and focus loss in searchable pickers. Muho scopes workspace trust to managed launches and waits for the CLI to be ready before delivering the first message.

### Upgrading

If you used the earlier project-scoped memory configuration, review the saved connection and click **Save & enable** once to start personal memory. Previous project memories and pending batches stay in their original scope. Restart existing managed Agents when idle to pick up the updated integration.

## [1.1.11] - 2026-12-27

### Added

- Choose Frost Light or Frost Dark for a translucent Workbench with a Mission switcher.
- Drag sibling Nodes into a new order in the Mission tree. Muho remembers their order across sessions.
- Open SSH connections from the Workbench and attach multiple local files to Agent terminals.
- Search usage tips, open onboarding separately, and see contextual hints in the terminal.

### Changed

- Simplified the machine overview, grouped Node and terminal actions, and added per-target notes to port forwarding.
- Localized native macOS menus and grouped recovery actions by context.
- Redesigned the mobile workspace and updated the Android launcher icon.

### Fixed

- Kept the Muho icon visible in the collapsed sidebar, fitted device counts inside the rail, and made the active Node easier to identify in Frost Light.

## [1.1.10] - 2026-12-25

### Added

- **Remote File Detection & Local Download**: Automatically detect remote connections (SSH/Direct remote Servers, remote Web hosts, and remote execution machines) in the Files tab and offer **Download to Local** from the toolbar, large/binary file placeholders, and file-tree/image context menus.
- **Native Save Dialog & Streaming Progress**: Added HTTP `Range` (`206`) chunked downloads with live progress bar, transfer speed, and cancel button; Desktop opens the OS native Save dialog (`NSSavePanel` on macOS, `SaveFileDialog` on Windows, `zenity`/`kdialog` on Linux) and streams chunks atomically to disk with one-click Open File / Open Folder actions.

### Fixed

- **macOS Auto-Updater System Proxy & `ECONNRESET` Resume**: Detect live macOS System Proxy settings (`scutil --proxy`) when Finder-launched `Muho.app` lacks shell proxy environment variables, automatically retry and resume interrupted GitHub Release downloads via HTTP `Range` (`206`) with a `curl` fallback, and replace raw Bun `fetch()` socket diagnostics with clear error messages.
- **Muho Bot Reliability**: Bind AGY replies by batch to avoid replaying delayed transcripts, preserve quoted context and pending work across long conversations, and fetch missed Bot replies when the stream reconnects.

## [1.1.9] - 2026-12-25

### Changed

- Updated the GitHub Actions used for checkout, caching, Java setup, website deployment, and release publishing.
- Grouped routine GitHub Actions updates into a monthly pull request targeting `dev`. The release workflow now verifies that the repository owner initiated the run.
- Added a 36-second introduction to the English and Chinese READMEs.

### Fixed

- Fixed intermittent Windows CI failures when cleaning up temporary Server data after the Web Workbench asset tests.

## [1.1.8] - 2026-12-25

### Added
- Windows x64 support for Muho Desktop and the standalone CLI and Server, with a per-user installer and a ZIP containing the Web Workbench.
- One-command Desktop installation and launch from PowerShell on Windows and Terminal on macOS. Both installers verify the release checksum.
- A bilingual website and user guides covering installation, Missions, and remote machines.
- MIT License (`LICENSE`) and open-source governance, security, contributing, issue/PR templates, and GitHub Pages deployment workflow.
- Refined cross-machine narrative, branching topology showcase, and three-machine architecture diagrams in `README.md` and `README.zh-CN.md`.

### Fixed
- Refresh file previews and embedded assets when files are updated at the same path.
- Stage release packages in a transient draft on the default branch and build the exact requested tag in CI.

## [1.1.7] - 2026-12-25

### Added
- **Bilingual UI (English & Simplified Chinese)**: Full i18n support across Web Workbench, Muho Desktop (including native menus), and Muho Mobile Beta, with system-language detection and instant switching.
- **Tracked Bot Task Routing & Requirements Review (ADR-0015)**: Route user delegations through tracked Kanban rounds with delivery verification, independent pre-dispatch review, and versioned authorization.
- **Feishu Private Chat Integration**: Bind Feishu DMs to durable Muho Bot replies and Priority Inbox decisions with Server-side credential isolation (`0600` `$MUHO_HOME/feishu.json`).
- **Scoped Conversation Recall & Optional OpenViking Memory**: Automatically recall scoped Router conversations across idle session rotations, with optional OpenViking memory scoped per Mission and channel.
- **Task Takeover & Continuation**: Explicitly take over a node (`delivery-hold`) to pause and manually resume queued instructions, and continue Bot requests directly from prior messages, dispatch receipts, or results.
- **Workspace & File Preview Enhancements**: Create and select directories on local or remote execution machines from the workspace picker; open full-size images locally and open remote `.excalidraw` drawings as local copies.

### Fixed
- Render GitHub-style HTML, SVG, `<picture>` dark/light themes, and Markdown alerts in preview; open Codex HTML links in the local browser across SSH.
- Stop SuperAgent Router outside the prompt queue, prevent callback loops, persist Router inputs with per-delegation callback reconciliation, and preserve Bot request idempotency keys on retry.
- Enforce single-winner Inbox decisions across clients and route native blocked dialogs to the corresponding terminal.
- Reconcile Bot receipts when a Kanban claim is invalidated and distinguish satisfied dependencies from review/dispatch approval.

## [1.1.6] - 2026-12-22

### Added
- **Topology & Navigation Upgrades**: Responsive topology views (`Hierarchy`, `Constellation`, `Flight Deck`), grouped overviews and node filtering for large swarms, sibling node reordering, smart LeftRail folding, and shared node controls.
- **Muho Bot Mentions & Quick Controls**: `@Mission` mentions in the Bot composer, stream, and routing protocol; renamed visible SuperAgent labels to **Muho Bot**; added a quick top-right Harness switcher and direct New Session button in the node terminal toolbar.
- **Unified Files & Git Changes**: Added quick `shared/` access and replaced the standalone Diff tab with Git Changes inside the Files tab.
- **24-Hour Activity Rollup**: Added a 24-hour busy-time & user-turn activity widget in LeftRail merging real-time spans with mirrored session logs.
- **Obsidian Markdown Support**: Added wikilink image embeds and per-note asset subfolder resolution in Markdown preview.

### Changed
- Added SWR/ETag caching, gzip compression, and upstream keep-alive connection pooling for Files and Desktop proxy requests.

### Fixed
- Mirrored the controlling terminal grid for observers, ignored observer mouse/reply reports during replay, and kept live terminal state visible alongside pending human requests.
- Improved Agy idle artifact prompt recognition and live composer rechecks before blocking escalation.
- Prevented orphaned daemon restarts and improved supervision of reused daemons.
- Persisted Muho Bot composer draft/history across view switches, parsed `#L` line/range suffixes when opening file links, and distinguished stale Git upstream counts.

## [1.1.5] - 2026-12-21

### Added
- Redesigned Muho Bot chat UI with IME Enter confirmation guards and collapsed verbose bot narration.
- Lazy Mermaid diagram rendering in Markdown preview.
- Distinct status hues across `working`, `blocked`, `need_human`, and inbox states, plus refined working spinner and last-active timestamps.

### Fixed
- Stopped escalating finished terminals to Priority Inbox and auto-healed stale entries on restart.
- Fixed cross-machine parent resolution, subtree management, and spawn rollback in the core engine.
- Registered Tailwind v4 theme color tokens.

## [1.1.4] - 2026-12-15

### Added
- **Global Always-On SuperAgent & Quiet Comm (ADR-0011)**: Dual-slot SuperAgent console and persistent right sidebar, `@mention` composer, tracked delegation callbacks, debounced Live Attention auto-heal, and withdrawal of queued messages.
- **Sandboxed Read-Only Files Viewer (ADR-0012)**: Mission workspace and `shared/` file tree, Markdown & syntax-highlighted text viewers, terminal `Cmd+Click` external single-file preview, and sandboxed HTML preview with local temp browser open.
- **Muho Mobile Beta (ADR-0013)**: Shared Rust client core (`crates/muho-client-core` with Direct + `russh` SSH tunnel) and Flutter Android MVP (opt-in `arm64-v8a` release APK).
- **Client Port Forwarding (ADR-0014)**: Raw TCP-over-WebSocket forwarding (`WS /ws/ports/tunnel`) for local and remote Layer 3 execution machines, plus `muho port` CLI.
- **Cross-Machine Clipboard Image Paste**: Paste local clipboard screenshots directly into local or remote agent terminals.
- **Lifecycle & UX**: Local Harness update manager with stale-node session refresh prompts, active/remote Server restart controls, interactive onboarding tour, resizable LeftRail, and seamless server-switch loading screen.

### Fixed
- Guarded cold-start delivery readiness and ephemeral node auto-archive.
- Forced UTF-8 locale for macOS `pbcopy` and hardened OSC 52/5522 clipboard copy.
- Added `/tmp` fallback in `ensurePrivateControlDir` for long `TMPDIR` or unwritable socket paths.

## [1.1.3] - 2026-12-13

### Added
- GitHub Actions CI workflow (`.github/workflows/ci.yml`), Desktop Rust cache warming on `main`, and engineering guardrails in `docs/LESSONS_LEARNED.md`.
- Enabled `noUncheckedIndexedAccess` in `apps/web/tsconfig.app.json` with empty-state and malformed-payload SSR smoke tests (`apps/web/src/emptyStateRender.test.tsx`).

### Fixed
- Granted Tauri v2 ACL permissions for custom `LoopbackProxy` IPC commands (`apps/desktop/src-tauri/permissions/muho-commands.toml`) and improved Linux CI test portability.

## [1.1.2] - 2026-12-13

### Fixed
- Fixed 0-Mission render crash causing a blank white screen on fresh installations; added React `ErrorBoundary`, pre-mount timeout fallback, and persistent Desktop diagnostics (`~/.muho/logs/desktop.log`).
- Accelerated CI and Desktop Rust builds with shared caching, `lld` linker on Linux, and streamlined release crate types.

## [1.1.1] - 2026-12-13

### Fixed
- Fixed macOS WKWebView blank screen where Vite `crossorigin` static assets omitted proxy session cookies.
- Prevented `ensureLocalCliBin` from writing through symlinks into `Muho.app/Contents/MacOS/muho-daemon`; switched install and CLI shims to atomic wrapper scripts.
- Hardened remote thin-client pushes, non-destructive hook config merges, `0600` credential writes, updater, SSH tunnels, PTY WebSocket `4001` revocation handling, and compiled Bun self-restart.
- Added macOS ad-hoc deep code signing in release CI and `--desktop` mode in `scripts/install.sh`.

## [1.1.0] - 2026-12-13

### Added
- **Multi-Server Client/Server Architecture (ADR-0010)**: Strict 3-layer stack (`Pure Clients → Muho Server → Execution Machines`) with Desktop Server Switcher, per-window `LoopbackProxy` (3-gate CSWSH defense), SSH tunnel supervisor, revocable `client_tokens`, one-time `muho-pair://` pairing, `--headless` server mode, and `muho server` CLI profiles.
- **Kanban DAG View**: Interactive dependency graph visualization in Mission Kanban.
- **Terminal & Sidebar Productivity**: `Cmd/Ctrl+Click` opening for URLs and local paths (including wrapped multi-line OSC 8 links), Git ahead/behind badges, and per-mission add-node actions.
- **Brand & Bilingual Docs**: New vermilion curtain-and-light app icon and bilingual `README.md` / `README.zh-CN.md` with adaptive SVG diagrams.

### Fixed
- Detected `hc` shell-fallback and auto-recovered lost Agent Nodes and Operators.
- Unified HTTPS revocable cookie bootstrap and hardened PTY auto-reconnect and multi-window lifecycle.

## [1.0.1] - 2026-12-11

### Added
- Added `muho terminal exec` to send raw commands directly to Pure Terminal nodes with audit logging.

### Fixed
- Blocked `muho send` to Pure Terminal nodes with guidance toward `muho terminal exec`, fixed AGY hook output and TypeScript checks, and fixed macOS 15 / Ubuntu 24.04 desktop CI release builds.

## [1.0.0] - 2026-12-11

### Added
- **Core Cross-Machine Mission Control**: Built natively on `hc-core` with declarative `mission.yaml` Reconcile (`--dry-run` / `--apply`), hierarchical Node Tree, Pure Terminal nodes, and zero-restart Herdr tab adoption.
- **Multi-Harness Support**: Non-destructive integration for Codex, Claude Code, OpenCode, Kimi Code, Antigravity (`agy`), and Pi, with auto-pushed zero-dependency remote `muho` Thin Client and adaptive 3-mode callback tunnels (`direct` / `ssh-reverse` / `hc-relay`).
- **State-Aware Messaging & Shared Space**: Async queued/coalesced `<muho_msg>` / `<muho_inbox>` delivery, urgent Steer, `muho ask-human` escalations, and Mission `shared/` workspace.
- **Kanban, Archiving & Device Management**: 1-Card-1-File Kanban with auto-dispatch & scheduler (ADR-0007), session-centric archiving & native harness resume (ADR-0008), and top-level Machines management with live hardware telemetry and two-stage global Skill sync (ADR-0009).
- **Web Workbench & Tauri v2 Desktop App**: Interactive React + xterm.js workbench with Kitty Graphics Protocol inline images, Diff review comments, Terminal Glossary capture & batch explainer, native macOS notifications (`UNUserNotificationCenter`), and GitHub Releases self-updater.

[Unreleased]: https://github.com/AjaxZhan/muho/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/AjaxZhan/muho/compare/v1.1.19...v1.2.0
[1.1.11]: https://github.com/AjaxZhan/muho/compare/v1.1.10...v1.1.11
[1.1.10]: https://github.com/AjaxZhan/muho/compare/v1.1.9...v1.1.10
[1.1.9]: https://github.com/AjaxZhan/muho/compare/v1.1.8...v1.1.9
[1.1.8]: https://github.com/AjaxZhan/muho/compare/v1.1.7...v1.1.8
[1.1.7]: https://github.com/AjaxZhan/muho/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/AjaxZhan/muho/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/AjaxZhan/muho/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/AjaxZhan/muho/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/AjaxZhan/muho/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/AjaxZhan/muho/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/AjaxZhan/muho/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/AjaxZhan/muho/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/AjaxZhan/muho/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/AjaxZhan/muho/releases/tag/v1.0.0
