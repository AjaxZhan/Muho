# 安装指南

Muho 跑在 **Herdr Core（`hc`）** 和你现有的编程 CLI 之上。最省事的方式是直接装桌面版；想挂在常开服务器上给多台电脑共用，就装 CLI + Web。

## 先准备好两样东西

1. **Herdr Core（`hc`）**：在运行 **Muho Server** 的机器上装好 [Herdr Core](https://herdr.dev/core/)（用桌面版的话，装在本机就行）。远端 SSH 机器不用提前手装，后面 `muho machine add --install` 会自动装。
2. **编程 CLI**：准备在哪台机器跑哪种 Agent，就在那台机器上装好并登录好：`codex`、`claude`、`opencode`、`kimi`、`agy`、`pi`、`omp`、`mcode` 任选。

> [!IMPORTANT]
> 请只在可信的项目目录里用 Muho。默认情况下，受管 CLI 会以免审批模式启动（比如 Codex 的 `--yolo`、Claude Code 的 `--dangerously-skip-permissions`），免得 Agent 动不动卡在弹窗上。要收紧权限，见 [支持的编程 CLI](./supported-clis.md)。

## 方式一：桌面版（推荐）

桌面版自带本机 Muho Server，装完就能编排本机和远端 SSH 机器，也可以切去连多台远端 Server。

- 从 [GitHub Releases](https://github.com/AjaxZhan/muho/releases/latest) 下载对应安装包（macOS `arm64`/`x64` `.dmg`，Linux `x64` `.AppImage`/`.deb`，Windows `x64` `-setup.exe`）。

桌面版首次启动和独立版安装脚本都会为当前用户配置 `PATH`。新开终端后，运行 `muho version` 即可检查命令是否可用。

**一键安装并启动 Muho Desktop**。以下命令会下载最新稳定版并校验 SHA-256。

**macOS · 终端**

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

**Windows x64 · PowerShell**

先安装 Git for Windows（含 Git Bash），重新打开 PowerShell 后执行下方命令。

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open
```

本机工作区可以使用 `D:\Projects\demo` 等盘符路径。SSH 连接需要 OpenSSH 客户端，远端执行机需提供 POSIX shell 才能下发薄客户端和 Hook。

> [!NOTE]
> 日常请用桌面版或 CLI + Web。移动端伴侣 App 目前还在早期 Beta，功能还不完整。

## 方式二：CLI + Web 工作台

Windows 用户完整解压 `muho-<版本>-windows-x64.zip`，在解压目录中运行 `.\muho.exe serve`，保留同目录的 `web-dist`。也可以在仓库根目录运行 `.\scripts\install.ps1`，脚本会核对 SHA-256，并按版本安装到 `%LOCALAPPDATA%\Programs\Muho-CLI\<tag>`。启动新版前先退出旧 Server，设置和 Mission 默认保存在 `%USERPROFILE%\.muho`。

适合 macOS / Linux（`x64` / `arm64`），安装脚本会校验 SHA-256 并把 `muho` 装到 `~/.local/bin`：

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

在新终端中启动 Muho Server。

```sh
muho serve            # 终端输出一次性登录链接 http://127.0.0.1:3721/?bootstrap=...
muho serve --headless # 在常开 Mac Mini / Linux 服务器上无头运行
```

后续升级 Muho 或底层 `hc-core` 不会中断正在跑的终端。工作台角落的更新横幅仅提示 **Muho** 新版本；`hc-core` 与本机各编程 CLI 的检测和升级可随时在 **设置 → 系统** 或命令行完成：

```sh
muho update --check && muho update --restart
muho hc check-update && muho hc update --sync-remotes
```

## 方式三：从源码跑

装好 [Bun](https://bun.sh/) `1.4+` 后直接启动前端（不连 Server 时会自动加载演示数据）；如需连接真实终端，另开窗口跑开发态 Server 并输入一次性登录码：

```sh
git clone https://github.com/AjaxZhan/muho.git && cd muho
bun install && bun run dev:web
bun run packages/cli/src/bin.ts serve   # 另开终端
```

界面默认跟随系统语言，支持**简体中文**与 **English**，在左侧栏图标或 **设置 → 外观** 里随时切换（只改界面文案，不动终端和文件内容）。

继续看 [快速开始](./quickstart.md)，5 分钟拉起第一个跨机器 Mission。
