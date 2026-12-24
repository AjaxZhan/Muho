# Installation

Muho runs on top of **Herdr Core (`hc`)** and your existing coding CLIs. You can run Muho as a self-contained desktop app (**recommended**), as a standalone CLI + Web server, or directly from source.

## Prerequisites

1. **Herdr Core (`hc`)**: Install [Herdr Core](https://herdr.dev/core/) on the machine that will run **Muho Server** (for a local Desktop setup, that is your own computer). Remote SSH Execution Machines do not require manual installation up front—Muho can install `hc` remotely via `muho machine add ... --install`.
2. **Coding CLIs**: Install and sign in to whichever coding CLIs you plan to use on the machines where they will run:
   - Codex (`codex`)
   - Claude Code (`claude`)
   - OpenCode (`opencode`)
   - Kimi Code (`kimi`)
   - Antigravity (`agy`)
   - Pi (`pi`)

> [!IMPORTANT]
> Start with a trusted repository. By default, Muho launches coding CLIs in no-approval mode (for example `--yolo` for Codex and `--dangerously-skip-permissions` for Claude Code) so managed agents can work autonomously without blocking on routine prompts. See [Supported CLIs](./supported-clis.md) to review or customize launch policies.

## Option 1: Muho Desktop (Recommended)

**Muho Desktop** bundles a local Muho Server for instant single-machine or SSH remote orchestration, and can also connect to one or more always-on remote Muho Servers in separate windows.

- **Download**: Get the latest installer from [GitHub Releases](https://github.com/AjaxZhan/muho/releases/latest):
  - **macOS**: Apple Silicon (`arm64`) or Intel (`x64`) `.dmg`
  - **Linux**: `x64` `.AppImage` or `.deb`
- **macOS one-line install & launch**:

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!NOTE]
> **Muho Desktop** (or CLI + Web) is recommended for daily use. The mobile companion app (`apps/mobile`) is currently an early **beta** and not yet mature.

## Option 2: CLI + Web Workbench

Install the `muho` CLI and bundled Web Workbench on macOS or Linux (`x64` / `arm64`). The installer verifies the release checksum and places `muho` into `~/.local/bin` by default:

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho version
```

Start Muho Server:

```sh
muho serve
```

Muho Server prints a one-time bootstrap login URL (`http://127.0.0.1:3721/?bootstrap=...`). Open it in your browser to establish an authenticated session cookie.

For an always-on headless workstation or Mac Mini, add `--headless`:

```sh
muho serve --headless
```

### Checking for Updates

You can check for and apply official GitHub Release updates directly from the CLI (or via **Settings → System** in the UI):

```sh
muho update --check
muho update --restart
```

To inspect or update `hc-core` without interrupting running terminals:

```sh
muho hc check-update
muho hc update --sync-remotes
```

## Option 3: Run From Source

With [Bun](https://bun.sh/) (`1.4+`) installed, you can clone the repository and explore the interactive multi-machine demo Mission immediately in your browser:

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

When Vite cannot reach a local Muho Server, the Web Workbench automatically loads a multi-machine sample Mission so you can inspect the UI. To attach to a live Server during development, run this in a second terminal:

```sh
bun run packages/cli/src/bin.ts serve
```

Then open the Vite URL and enter the one-time login code printed by the Server.

## Interface Language

Muho follows your system language by default and supports **English** and **Simplified Chinese (`zh-CN`)**. Click the language switcher in the sidebar or go to **Settings → Appearance** to switch at any time—only built-in UI copy changes; terminal output, files, and messages are untouched.

## Next Steps

Continue to [Quickstart](./quickstart.md) to launch your first cross-machine Mission.
