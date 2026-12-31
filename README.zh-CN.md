<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**让不同机器上的编程 Agent 一起工作。**

在笔记本上写代码，在 GPU 服务器上跑实验，在同一个 Mission 里审阅结果、修改论文。<br />
Muho 把你常用的 CLI 和远端终端放进一张节点树。你可以交给 Muho Bot 协调，也可以随时接手。

<p align="center">
  <a href="https://github.com/anthropics/claude-code" title="兼容 Claude Code"><img src="./docs/assets/cli/claude-code.svg" height="32" alt="Claude Code" /></a>
  <a href="https://github.com/openai/codex" title="兼容 Codex"><img src="./docs/assets/cli/codex.svg" height="32" alt="Codex" /></a>
  <a href="https://github.com/anomalyco/opencode" title="兼容 OpenCode"><img src="./docs/assets/cli/opencode.svg" height="32" alt="OpenCode" /></a>
  <a href="https://github.com/MoonshotAI/kimi-code" title="兼容 Kimi Code"><img src="./docs/assets/cli/kimi-code.svg" height="32" alt="Kimi Code" /></a>
  <a href="https://antigravity.google/product/antigravity-cli/" title="兼容 Antigravity"><img src="./docs/assets/cli/antigravity.svg" height="32" alt="Antigravity" /></a>
  <a href="https://github.com/earendil-works/pi" title="兼容 Pi"><img src="./docs/assets/cli/pi.svg" height="32" alt="Pi" /></a>
  <a href="https://github.com/can1357/oh-my-pi" title="兼容 Oh My Pi (OMP)"><img src="./docs/assets/cli/omp.svg" height="32" alt="Oh My Pi" /></a>
  <a href="https://github.com/MiniMax-AI/minimax-code" title="兼容 MiniMax Code"><img src="./docs/assets/cli/minimax-code.svg" height="32" alt="MiniMax Code" /></a>
</p>

[**下载桌面版**](https://github.com/AjaxZhan/muho/releases/latest) · [**官网与文档站**](https://ajaxzhan.github.io/muho/) · [科研场景](#科研协作场景) · [核心能力](#核心能力) · [架构设计](#架构设计) · [快速开始](#快速开始) · [English](./README.md)

https://github.com/user-attachments/assets/4e738afc-86a0-4fbc-8e5e-9cb10c5ab5d5

<em>36 秒产品短片 — 跨机器 · 跨 Harness · 共享上下文（建议开启声音观看）</em>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-zh-CN-dark.png" />
  <img src="./docs/assets/workbench-zh-CN-light.png" width="100%" alt="Muho 工作台展示跨越 local、gpu1 和 dev-box 三台机器的树形拓扑结构，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端，并带有跨机虚线通信流与实时动态面板。" />
</picture>

<em>一个 Mission · 三台机器（<code>local</code>、<code>gpu1</code>、<code>dev-box</code>）· 四种编程 CLI + 纯终端 · 树形节点拓扑与跨机实时通信</em>

</div>

## 科研协作场景

审稿人要求补一组消融实验。新建 Mission，选择 **科研**，再把实验节点和论文项目放在一起。把这条任务交给 Muho Bot。

> 在 gpu1 上复跑消融实验，把各组均值和方差写入共享区。核对数据后，更新论文表 2 和对应的讨论段落，等我审阅。

实验还在跑时，你可以打开终端查看日志。数据回来后，在论文工作区对照 **LaTeX 源码和 PDF**，从表格跳回对应的源码行。确认差异，再同步选中的改动。[跟着示例完成一次论文修订](https://ajaxzhan.github.io/muho/docs/research-workflow)

## 核心能力

- **跨机协作** · 在节点树里拖动节点就能调整分工，用独立的 Git Worktree 并行改代码。忙碌节点在当前回合结束后接收排队消息。
- **项目上下文** · 节点共享任务背景、看板和 `shared/` 中的成果。项目告一段落可以整项归档，恢复后继续工作。
- **个人记忆** · 在「设置 → 记忆」按需开启，让新会话沿用你对调研、写作和代码风格的偏好。

## 架构设计

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-zh-CN-dark.svg" />
    <img src="./docs/assets/architecture-zh-CN-light.svg" width="100%" alt="桌面端、Web、移动端、CLI 和飞书连接到 Muho Server。Herdr Core 在 local、gpu1 和 dev-box 上托管 Agent 与终端。" />
  </picture>
</p>

Muho Server 管理任务和消息，Herdr Core 在各台机器上托管原生 CLI 会话。你可以从桌面、浏览器或命令行连接同一台 Server。[架构设计与 ADR](https://ajaxzhan.github.io/muho/docs/architecture-and-adrs)

## 快速开始

先在运行 Muho Server 的机器上安装 [Herdr Core](https://herdr.dev/core/)（`hc`），用它来托管终端。使用桌面版内置的 Server 时，装在本机即可。在哪台机器上跑 Agent，就在哪台机器上装好相应的 CLI 并登录。

**支持的 CLI** · Codex（`codex`）· Claude Code（`claude`）· OpenCode（`opencode`）· Kimi Code（`kimi`）· Antigravity（`agy`）· Pi（`pi`）· Oh My Pi（`omp`）· MiniMax Code（`mcode`）

### 桌面版（推荐）

[下载 Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest)（**macOS** Apple Silicon / Intel DMG、**Linux** x64 AppImage / DEB、**Windows** x64 安装程序）。桌面版内置本机 Muho Server，也可连接远端 Server，并自动配置 `muho` 到用户 `PATH`（新开终端运行 `muho version` 检查）。

**一键安装并启动**（自动下载最新稳定版并校验 SHA-256）：

**macOS · 终端**

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

**Windows x64 · PowerShell**（需先安装含 Git Bash 的 Git for Windows）

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1))) -Desktop -Open
```

> [!IMPORTANT]
> 请选择可信的项目目录。Muho 默认以 `--yolo` 启动 Codex，以 `--dangerously-skip-permissions` 启动 Claude Code。它们可以直接修改文件、执行命令，无需逐次确认。[查看各 CLI 的启动设置](./docs/architecture/04-harness-and-muho-skill.md)

1. 点击「新建 Mission」，选择**通用**或**科研**模板，填入 ID，例如 `first-run`。
2. 点击「添加节点」，把节点 ID 设为 `lead`，选择本机、项目目录和要使用的 CLI。
3. 在自动打开的终端里输入「找到项目的测试命令，跑一个有代表性的测试，告诉我结果」。也可以再加一个纯终端节点，同时查看日志。

<details>
<summary><strong>CLI 和 Web 界面</strong> · macOS 和 Linux（x64、arm64）· Windows（x64 ZIP）</summary>

**Windows x64 · PowerShell** 安装独立版后，执行脚本输出的启动命令。也可以完整解压 `windows-x64.zip`，在解压目录运行 `.\muho.exe serve`。

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.ps1)))
```

在 macOS 或 Linux 主机上安装 CLI 和 Web 界面。[安装脚本](./scripts/install.sh) 会校验发布包，默认把 `muho` 安装到 `~/.local/bin`。

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

在新终端中启动 Muho Server。

```sh
muho serve
```

打开终端输出的一次性登录链接，保持服务运行。如果想用命令行创建同样的 Mission，在这台主机的可信项目目录下另开一个终端：

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply
muho send lead -m first-run "找到项目的测试命令，跑一个有代表性的测试，告诉我结果。"
```

在浏览器中打开 `first-run → lead` 就能跟进会话。想先预览 Muho 将启动哪些终端，可以把 `--apply` 换成 `--dry-run`。

</details>

<details>
<summary>添加远端执行机与节点</summary>

在「设备」中添加 SSH 主机，回到 `first-run` 在 `lead` 下添加子节点并选择远端机器、目录及任意已安装 CLI（或**纯终端**），或直接用 CLI：

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho 会自动在远端安装 Herdr Core（`--install`）、推送零依赖 `muho` 薄客户端并建立反向回连隧道，`bench` 随即就能通过 `muho send` 与 `shared/` 汇报协作。

</details>

**界面语言** · 默认跟随系统语言，可通过侧栏语言图标或「设置 → 外观」切换简体中文与 English。

## 从源码运行

安装 [Bun](https://bun.sh/) 后，可以先在浏览器里直接体验多机器、多 Harness 示例 Mission：

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

打开 Vite 输出的地址。如果连不上本机 Muho Server，页面会展示跨机协作演示数据。要使用真实会话，在另一个终端运行 `bun run packages/cli/src/bin.ts serve`，再到浏览器里输入一次性登录码。

## 参与贡献

提交 PR 前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)、[仓库指南](./AGENTS.md)和[术语表](./docs/GLOSSARY.md)，并运行 `bun run typecheck`、`bun run test` 和 `bun run build` 检查改动。

## 开源协议

Muho 基于 [MIT License](./LICENSE) 开源。

[官网与文档站](https://ajaxzhan.github.io/muho/) · [科研工作流](https://ajaxzhan.github.io/muho/docs/research-workflow) · [用户指南](./docs/guide/zh-CN/introduction.md) · [更新日志](./CHANGELOG.md) · [安全策略](./SECURITY.md) · [行为准则](./CODE_OF_CONDUCT.md) · [反馈问题](https://github.com/AjaxZhan/muho/issues)
