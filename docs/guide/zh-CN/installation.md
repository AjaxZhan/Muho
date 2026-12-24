# 安装指南

Muho 运行在 **Herdr Core（`hc`）** 与你已安装的编程 CLI 之上。你可以使用开箱即用的**桌面版（推荐）**、独立的 **CLI + Web 套件**，或直接从源码启动。

## 前置依赖

1. **Herdr Core（`hc`）**：在准备运行 **Muho Server** 的机器上安装 [Herdr Core](https://herdr.dev/core/)（若使用桌面版内置本机 Server，装在本机即可）。远端 SSH 执行机无需提前手工安装——后续可通过 `muho machine add ... --install` 自动在远端安装。
2. **编程 CLI**：在哪台机器上运行 Agent，就在哪台机器上安装并登录对应的原生 CLI：
   - Codex（`codex`）
   - Claude Code（`claude`）
   - OpenCode（`opencode`）
   - Kimi Code（`kimi`）
   - Antigravity（`agy`）
   - Pi（`pi`）

> [!IMPORTANT]
> 请选择可信的项目目录。默认情况下，Muho 会以免审批模式启动受管编程 CLI（例如 Codex 默认 `--yolo`，Claude Code 默认 `--dangerously-skip-permissions`），以便 Agent 自主执行而不会卡在常规确认弹窗上。你可以在 [支持的编程 CLI](./supported-clis.md) 中查看或自定义权限策略。

## 方式一：Muho 桌面版（推荐）

**Muho 桌面版**内置本机 Muho Server，开箱即可编排本机与远端 SSH 执行机；同时也支持在单窗口切换或多窗口并行连接多台常开远端 Muho Server。

- **下载安装包**：前往 [GitHub Releases](https://github.com/AjaxZhan/muho/releases/latest) 下载对应平台版本：
  - **macOS**：Apple Silicon（`arm64`）或 Intel（`x64`）`.dmg`
  - **Linux**：`x64` `.AppImage` 或 `.deb`
- **macOS 终端一键安装并启动**：

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!NOTE]
> 日常使用推荐 **Muho 桌面版**（或 CLI + Web 界面）。移动端伴侣 App（`apps/mobile`）目前尚不成熟，仍处于早期 **Beta** 阶段。

## 方式二：CLI + Web 工作台

适用于 macOS 与 Linux（`x64` / `arm64`）。安装脚本会自动校验发布包 SHA-256 哈希，并默认将 `muho` 安装至 `~/.local/bin`：

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho version
```

启动 Muho Server：

```sh
muho serve
```

终端会输出一次性登录地址（`http://127.0.0.1:3721/?bootstrap=...`），在浏览器中打开即可完成安全登录。

如果要在常在线的 Mac Mini 或 Linux 服务器上后台运行，请加上 `--headless`：

```sh
muho serve --headless
```

### 检查与安装更新

可以直接通过 CLI（或在界面的 **设置 → 系统** 中）检测并更新 Muho 官方 Release：

```sh
muho update --check
muho update --restart
```

如需更新 `hc-core`（不会中断正在运行的终端）：

```sh
muho hc check-update
muho hc update --sync-remotes
```

## 方式三：从源码运行

安装 [Bun](https://bun.sh/)（`1.4+`）后，可以直接拉取仓库并在浏览器中体验内置的跨机演示 Mission：

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

当 Vite 未连接到本机 Muho Server 时，前端会自动加载跨机器协作示例数据供体验。如需连接真实会话，在另一个终端启动开发态 Server：

```sh
bun run packages/cli/src/bin.ts serve
```

然后在浏览器中打开 Vite 地址，输入 Server 输出的一次性登录码即可。

## 界面语言

Muho 默认跟随系统语言，支持**简体中文（`zh-CN`）**与 **English**。点击左侧栏语言图标或进入 **设置 → 外观** 即可即时切换——切换仅影响内置界面文案，终端输出、文件内容与消息正文保持原样。

## 下一步

继续阅读 [快速开始](./quickstart.md)，5 分钟跑通你的第一个跨机器 Mission。
