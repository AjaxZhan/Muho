<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**跨机器、跨 Harness 的多智能体任务控制面。**

在笔记本、Mac Mini 和远端 GPU / 研发服务器上统一编排 **Claude Code、Codex、OpenCode、Kimi Code、Antigravity、Pi** 与纯终端。<br />
通过 **Muho Bot** 或飞书私聊派发任务，实时查看跨机拓扑与逐行 Diff，随时接管任意终端。

[**下载桌面版**](https://github.com/AjaxZhan/muho/releases/latest) · [架构设计](#架构设计) · [快速开始](#快速开始) · [文档](./docs/README.md) · [MIT 协议](./LICENSE) · [English](./README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-zh-CN-dark.png" />
  <img src="./docs/assets/workbench-zh-CN-light.png" width="100%" alt="Muho 的节点树显示三台机器上的任务分工，右侧动态栏显示节点间的消息和文件改动。" />
</picture>

<em>一个 Mission · 三台机器 · 四种编程 Agent 和一个终端</em>

</div>

在这个 **Mission** 里，Codex 把实验派到 `gpu1` 上运行。`dev-box` 上的 Kimi Code 核验结果，把报告放进共享目录 `shared/`。本机的 Claude Code 随后就能根据报告更新论文。

## 架构设计

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-zh-CN-dark.svg" />
    <img src="./docs/assets/architecture-zh-CN-light.svg" width="100%" alt="桌面端、浏览器、移动端、CLI 和飞书接入 Muho Server。Herdr Core 在 local、gpu1 和 dev-box 上托管编程 Agent 与终端。" />
  </picture>
</p>

**Muho Server** 管理任务、消息和共享文件。**Herdr Core**（`hc-core`）在各台机器上托管终端。关掉浏览器，远端任务仍会继续运行。

<details>
<summary>跨机器协作细节</summary>

- **并行开发时**，可以给每个 Agent 分配独立的 Git worktree。在「文件」中逐行批注，意见会发回对应的 Agent。
- **交接任务时**，可以在看板里标明依赖，通过 `shared/` 传递结果。Agent 忙碌时，普通消息会排队。需要你做决定时，可以在收件箱里回复。
- **接手已有会话时**，把正在运行的 Herdr 终端加入 Mission，就能查看日志或接管操作。也可以把远端开发服务的端口转发到本机。

[系统架构](./docs/architecture/00-system-overview.md) · [消息与隧道](./docs/architecture/03-comm-mcp-and-tunnel.md) · [共享目录与看板](./docs/architecture/05-shared-and-kanban.md)

</details>

## 快速开始

先在运行 Muho Server 的机器上安装 [Herdr Core](https://herdr.dev/core/)（`hc`），用它来托管终端。使用桌面版内置的 Server 时，装在本机即可。在哪台机器上跑 Agent，就在哪台机器上装好相应的 CLI 并登录。

**支持的 CLI** · Codex（`codex`）· Claude Code（`claude`）· OpenCode（`opencode`）· Kimi Code（`kimi`）· Antigravity（`agy`）· Pi（`pi`）

### 桌面版（推荐）

[下载 Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest)。**macOS** 提供 Apple Silicon 和 Intel 版 DMG，**Linux** 提供 x64 版 AppImage 和 DEB。桌面版内置本机 Muho Server，也可连接任意远端 Server。

> [!NOTE]
> 日常使用推荐 **Muho 桌面版**（或 CLI + Web 界面）。移动端 App（`apps/mobile`）目前尚不成熟，仍处于早期 **Beta** 阶段。

在 macOS 上，也可以从终端一键安装并打开桌面版：

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!IMPORTANT]
> 请选择可信的项目目录。Muho 默认以 `--yolo` 启动 Codex，以 `--dangerously-skip-permissions` 启动 Claude Code。它们可以直接修改文件、执行命令，无需逐次确认。[查看各 CLI 的启动设置](./docs/architecture/04-harness-and-muho-skill.md)

1. 点击「新建 Mission」，填入 ID，例如 `first-run`。
2. 点击「添加节点」，把节点 ID 设为 `lead`，选择本机、项目目录和要使用的 CLI。
3. 在自动打开的终端里输入「找到项目的测试命令，跑一个有代表性的测试，告诉我结果」。也可以再加一个纯终端节点，同时查看日志。

<details>
<summary><strong>CLI 和 Web 界面</strong> · 适用于 macOS 和 Linux 的 x64、arm64 机器</summary>

在准备运行 Muho Server 的主机上安装 CLI 和 Web 界面。[安装脚本](./scripts/install.sh) 会校验发布包，默认把 `muho` 安装到 `~/.local/bin`。

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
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

### 添加远端执行机与跨 Harness 节点

在「设备」中添加 SSH 主机。回到 `first-run`，在 `lead` 下添加子节点，选择刚接入的远端机器、远端目录以及远端已安装的任意 CLI（或纯终端）。

用 CLI 操作时，将 `gpu-box` 换成 Muho Server 可通过 SSH 访问的主机，将 `/srv/project` 换成远端目录（`--install` 会自动在远端安装 Herdr Core）：

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client opencode
muho reconcile -m first-run --apply
```

Muho 会自动将零依赖的 `muho` 薄客户端推送至 `gpu` 并建立反向回连隧道 —— `bench` 随即就能通过 `muho send` 向 `lead` 汇报并通过 `shared/` 交换文件。

**界面语言** · Muho 默认跟随系统语言。点击侧栏的语言图标，或打开「设置 → 外观」，即可切换简体中文和 English。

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

提交 PR 前请阅读[仓库指南](./AGENTS.md)和[术语表](./docs/GLOSSARY.md)，并运行 `bun run typecheck`、`bun run test` 和 `bun run build` 检查改动。

## 开源协议

Muho 基于 [MIT License](./LICENSE) 开源。

[文档目录](./docs/README.md) · [CLI 参考](./docs/architecture/07-cli-spec.md) · [架构概览](./docs/architecture/00-system-overview.md) · [反馈问题](https://github.com/AjaxZhan/muho/issues)
