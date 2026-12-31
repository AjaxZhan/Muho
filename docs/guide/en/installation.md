# Installation

Muho runs on [Herdr Core](https://herdr.dev/core/) (`hc`) and the coding CLIs you already have installed. Use **Muho Desktop** for daily work, or install the standalone CLI + Web Workbench on a headless server.

## Prerequisites

1. **Herdr Core (`hc`)**: Install [Herdr Core](https://herdr.dev/core/) on the machine running **Muho Server**. Remote SSH machines do not need it pre-installed—`muho machine add ... --install` installs `hc` remotely.
2. **Coding CLIs**: Install and sign in to whichever CLIs you plan to run (`codex`, `claude`, `opencode`, `kimi`, `agy`, `pi`, `omp`, or `mcode`) on the machines that will execute them.

> [!IMPORTANT]
> Start with a trusted repository. By default, Muho launches coding CLIs in no-approval mode (such as `--yolo` on Codex and `--dangerously-skip-permissions` on Claude Code) so agents don't stall on routine prompts. See [Supported CLIs](./supported-clis.md) to tighten launch policies.

## Option 1: Muho Desktop (Recommended)

Muho Desktop bundles a local Muho Server and can also connect to remote Muho Servers in separate windows.

- **Download** from [GitHub Releases](https://github.com/AjaxZhan/muho/releases/latest) (macOS `arm64`/`x64` `.dmg`, Linux `x64` `.AppImage`/`.deb`, Windows `x64` `-setup.exe`).

The first Desktop launch and the standalone installer both set up `muho` on your user `PATH`. Open a new terminal and run `muho version` to check it.

**Install and launch Muho Desktop with one command.** Both commands download the latest stable release and verify its SHA-256 checksum.

**macOS · Terminal**

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

**Windows x64 · PowerShell**

Install Git for Windows with Git Bash, then reopen PowerShell and run the command below.

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open
```

Use Windows paths such as `D:\Projects\demo` for local workspaces. SSH connections require OpenSSH. Remote thin-client deployment and hooks require a POSIX shell on the destination.

> [!NOTE]
> Use Muho Desktop (or CLI + Web) for daily work. The mobile app (`apps/mobile`) is currently an early beta.

## Option 2: CLI + Web Workbench

On Windows, extract `muho-<version>-windows-x64.zip` and run `.\muho.exe serve` in that directory. Keep `web-dist` next to the executable. From a checkout, `.\scripts\install.ps1` verifies the release checksum and installs under `%LOCALAPPDATA%\Programs\Muho-CLI\<tag>`. Stop the old Server before starting a new version. Settings and Missions live in `%USERPROFILE%\.muho` by default.

Install the `muho` binary (with bundled Web UI) into `~/.local/bin` on macOS or Linux (`x64`/`arm64`):

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

Start Muho Server in a new terminal.

```sh
muho serve
```

Open the one-time bootstrap URL printed by `muho serve` (`http://127.0.0.1:3721/?bootstrap=...`) to sign in. On an always-on Mac Mini or Linux host, run `muho serve --headless`.

### Updates

Update Muho or `hc-core` without disturbing running terminals. In the Workbench, corner update banners notify you only about **Muho** releases; check and upgrade `hc-core` or local coding CLIs anytime in **Settings → System**, or from the CLI:

```sh
muho update --check && muho update --restart
muho hc check-update && muho hc update --sync-remotes
```

## Option 3: Run From Source

Requires [Bun](https://bun.sh/) `1.4+`:

```sh
git clone https://github.com/AjaxZhan/muho.git && cd muho
bun install
bun run dev:web
```

Without a live Server, the Web Workbench loads an interactive multi-machine sample Mission so you can explore the UI. To attach a live Server, run `bun run packages/cli/src/bin.ts serve` in a second terminal and enter its one-time login code.

## Language & Next Steps

Muho follows your system locale (**English** or **Simplified Chinese**) and can be switched anytime in the sidebar or **Settings → Appearance** without affecting terminal output or files.

Continue to [Quickstart](./quickstart.md) to launch your first cross-machine Mission.
