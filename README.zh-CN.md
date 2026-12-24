<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**跨机器、跨 Harness 的多智能体任务控制面。**

在笔记本、Mac Mini 和远端 GPU / 研发服务器上统一编排 **Claude Code、Codex、OpenCode、Kimi Code、Antigravity、Pi** 与纯终端。<br />
通过 **Muho Bot** 或飞书私聊派发任务，实时查看跨机拓扑与逐行 Diff，随时接管任意终端。

[**下载桌面版**](https://github.com/AjaxZhan/muho/releases/latest) · [架构设计](#架构设计) · [快速开始](#快速开始) · [文档](./docs/README.md) · [MIT 协议](./LICENSE) · [English](./README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-zh-CN-dark.png" />
  <img src="./docs/assets/workbench-zh-CN-light.png" width="100%" alt="Muho 工作台展示跨越 local、gpu1 和 dev-box 三台机器的多节点拓扑图，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端，并带有跨节点横向通信流与实时动态面板。" />
</picture>

<em>一个 Mission · 三台机器（<code>local</code>、<code>gpu1</code>、<code>dev-box</code>）· 四种编程 Harness + 纯终端 · 跨机拓扑与实时通信流</em>

</div>

每个 **Mission** 都将分散在不同机器上的编程 Agent 与纯终端组织在同一棵声明式**节点树（Node Tree）**下，配套共享文件区（`shared/`）与 DAG 任务看板（`shared/kanban/`）。如上图所示：

- 本机的 `lead`（**Codex**）向远端 `gpu1` 并行派发隔离 Git Worktree 任务（**OpenCode** 节点 `r2-ablation` + 纯终端 `r2-train`，以及 **Codex** 节点 `r3-latency`），并在 `dev-box` 启动独立核验节点 `verifier`（**Kimi Code**）。
- 通过核验的实验数据经 `shared/` 与**状态感知消息队列**自动汇总给本机的 `writer`（**Claude Code**）—— 目标忙碌时安全排队合并，绝不打断正在执行的工具调用。
- 当 `r3-latency` 触发显存不足（CUDA OOM）时，异常会自动冒泡至**收件箱（Inbox）**（及已绑定的**飞书机器人**），你可以直接拍板回复，或一键切入远端终端查看日志。

## 架构设计

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-zh-CN-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-zh-CN-light.svg" />
    <img src="./docs/assets/architecture-zh-CN-light.svg" width="100%" alt="Muho 三层无环系统架构图：Layer 1 纯客户端层（Desktop、Web、Mobile、CLI、飞书私聊）经 SSH 隧道或 Direct HTTPS 连接 Layer 2 单进程 Muho Server（全局 SuperAgent 总控路由、两档事件门禁与活体待办、状态感知投递、声明式 Reconciler、DAG 看板与零 FUSE .muho/ 控制树），Layer 3 下行经 Herdr (hc-core) 统一纳管本机与远端异构执行机，上行经自动下发的零依赖 POSIX muho 薄客户端与三模式自适应隧道回连。" />
  </picture>
</div>

Muho 采用**严格无环三层控制面架构**（`纯客户端 → Muho Server → 执行机`）—— 零内核依赖、零厂商锁定、唯一状态真源：

- **纯客户端层 · 多 Server 切换与客户端端口转发**：桌面端（Tauri 每 Server 独立 `LoopbackProxy` 三重安全门禁 + 多窗口并行）、Web、移动端（Beta）、`muho` CLI（`--server`）与飞书私聊均不存业务真值；经零公网暴露的 `ssh -L` 隧道或可吊销 `muho-pair://` HTTPS 令牌接入本机或常开远端 Server，并支持基于 Raw TCP-over-WS（`WS /ws/ports/tunnel`）的远端开发端口转发。
- **统筹与直控双轨并存（`SuperAgent + 原生 PTY 直控`）**：既可在 **Muho Bot**（后台常驻本机 CLI Harness 投影的纯净对话流，具备保 Prefix Cache 周期轮转、`MEMORY.md` 长期记忆与按 ID 链式召回）中跨 Mission 统筹派活，也完整保留左侧 Mission 节点树与随时接管任意单节点终端的一级入口。
- **状态感知投递 & 活体待办（Live Attention）**：直接继承 `hc-core` 原生五态生命周期（`idle | working | done | blocked | error`）。节点忙碌时自动入队并在回合结束合并为 `<muho_inbox>` 无损送达；`2.5s` 入站防抖 + 状态恢复毫秒级自动消解彻底终结幽灵审批，`[SILENT_ACK]` 自动折叠无意义通知。
- **零侵入执行底座（`零 ACP · 零 FUSE · 绝不覆盖 CODEX_HOME`）**：下行通过 **Herdr（`hc-core`）** 单条 Framed JSON-RPC + CREDIT 流控连接直接驱动各 CLI 原生订阅；上行自动推送零依赖 POSIX `muho` 薄客户端至远端机器，自适应协商 **Direct / SSH `-R`（TCP 或 Unix Socket）/ `hc-relay`** 并以节点级 `MUHO_NODE_TOKEN` 鉴权回连。
- **声明式 Reconciler 对账 & 单卡单文件 DAG 看板**：非破坏性 Reconcile 将 `mission.yaml` 与实时 PTY 对齐（支持 `--dry-run` 预览、零静默误杀、断网/休眠自愈与会话级归档恢复）。各台机器保持各自本地代码目录与隔离 Git Worktree，通过 `shared/` 和乐观锁 `cards/*.yaml` 协作，并支持开工前独立需求审核与可选自动调度。

| 想做什么 | 在 Muho 里怎么做 |
| --- | --- |
| 让不同 CLI 各展所长 | 在同一棵节点树里混用 Claude Code 写稿/审查、Codex 统筹、OpenCode / Kimi Code 跑远端实验、纯终端跑训练与看日志。 |
| 并行推进多个改动 | 为每个 Agent 分配独立的 Git Worktree，在「文件」里逐行审阅 Diff 并把批注直接回注给对应节点。 |
| 跨机器无痛交接 | 各台机器使用各自的代码目录，通过 `shared/` 传递产物文件，用看板 `depends_on` 依赖链编排先后顺序。 |
| 接手已有终端会话 | 将正在运行的 Herdr 终端无损纳入 Mission，保留原进程与历史上下文。 |
| 换台设备继续工作 | 在常开 Mac Mini 或 Linux 服务器运行 `muho serve --headless`，经 SSH 接入或通过飞书私聊随时查进度与派活。 |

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
