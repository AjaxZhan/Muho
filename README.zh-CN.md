<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho" />

# Muho

**让分散在多台机器上的编程 Agent，共享同一个上下文大脑。**

告别在笔记本、GPU 服务器和十几个 SSH 窗口之间反复复制粘贴背景与日志。<br />
把 **Claude Code、Codex、OpenCode、Kimi Code、Antigravity、Pi** 与纯终端收拢到同一个 **Mission** ——<br />
自带可视化节点树、状态感知通信、中心总控 **Muho Bot** 与终端术语速学。

[**下载桌面版**](https://github.com/AjaxZhan/muho/releases/latest) · [为什么做 Muho](#为什么做-muho) · [核心特色](#核心特色) · [架构设计](#架构设计) · [快速开始](#快速开始) · [MIT 协议](./LICENSE) · [English](./README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-zh-CN-dark.png" />
  <img src="./docs/assets/workbench-zh-CN-light.png" width="100%" alt="Muho 工作台展示跨越 local、gpu1 和 dev-box 三台机器的树形拓扑结构，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端，并带有跨机虚线通信流与实时动态面板。" />
</picture>

<em>一个 Mission · 三台机器（<code>local</code>、<code>gpu1</code>、<code>dev-box</code>）· 四种编程 Harness + 纯终端 · 树形节点拓扑与跨机实时通信</em>

</div>

## 为什么做 Muho

真实的科研实验和复杂工程，从来不会只发生在一台机器、一个终端或一个 CLI 里。

写一篇论文 Rebuttal、跑一套跨机模型基准评测，或做一个跨仓库重构时，你往往需要：在**本机**用 **Claude Code** 写论文和做审查，在**远端 GPU 服务器**用 **Codex / OpenCode** 开多个隔离 Git Worktree 并行跑实验、配一个纯终端盯训练日志，再在**另一台研发机**用 **Kimi Code** 做独立核验。

传统的终端复用器（tmux 或单独使用 [Herdr](https://herdr.dev/core/)）能保活进程、提供跨机终端与基础发消息，但仍停留在「窗口/会话」原语；而单机多 Agent 工具大多围绕「本地 1 个仓库 → 1 个分支 → 1 个 PR」设计。它们都没有解决最让人精疲力竭的核心痛点——**Agent Context 极度割裂**：

- **上下文反复复述**：每新开一个会话，都要重新讲一遍项目背景、远端路径、审稿意见与团队规范。
- **跨机交接全靠人肉复制**：GPU 机跑完的消融指标，本机写作 Agent 看不到，只能手动来回搬运。
- **基础发消息容易打断执行**：直接往忙碌终端里塞文字，轻则打断正在跑的工具调用，重则引发乒乓死循环。
- **注意力碎片化**：十几个窗口来回切换，无从追溯谁给谁发过什么，改动散落在不同机器上。

**Muho 正是为了统一跨机 Agent Context 而生。** 它原生构建在 `hc-core` 与你已在使用的 CLI Harness 之上（零魔改、零锁定），把分散在多台机器上的 Agent 和纯终端，组织成**上下文一致、通信结构化、全程可审计**的同一个 Mission。

如上方工作台所示：
- 本机 `lead`（**Codex**）在 `gpu1` 派生多个隔离 Git Worktree 节点（**OpenCode** 节点 `r2-ablation` + 纯终端 `r2-train`、**Codex** 节点 `r3-latency`），并在 `dev-box` 派发独立核验节点 `verifier`（**Kimi Code**）。
- 核验通过的实验结论经 `shared/` 与**状态感知队列**自动传给本机 `writer`（**Claude Code**）—— 目标忙碌时安全排队合并，绝不打断正在执行的工具调用。
- 当 `r3-latency` 触发显存不足（CUDA OOM）时，异常会自动冒泡至**收件箱（Inbox）**（及已绑定的**飞书机器人**），直接拍板或一键切入远端实时终端排障。

## 核心特色

### 1. 统一 Agent Context · 以任务（Mission）为中心的编排
告别零散命名、用完即忘的裸终端窗口。一个 **Mission** 统一承载项目背景、`knowledge[]` 资料指针、团队规范（`AGENTS.md`）、跨机共享区（`shared/`）、单卡单文件 DAG 看板（`shared/kanban/`）以及可跨机按需阅读的会话镜像（`muho session read`）。无论新起还是恢复节点，Agent 醒来即掌握全局上下文——**零 FUSE 挂载、无需反复复述背景**。

### 2. 跨机器、跨 Harness 混编
在同一项任务中自由混用最擅长的 CLI：**Claude Code、Codex、OpenCode、Kimi Code、Antigravity（`agy`）、Pi** 以及**纯终端**，无缝横跨笔记本、常开 Mac Mini 与远端 SSH GPU / 研发服务器。每台机器各自保留本地代码目录与隔离 **Git Worktree**；Muho 会自动将零依赖 POSIX `muho` 薄客户端与精选全局 Skill 同步到远端。

### 3. 可视化动态节点树 & 声明式 Reconcile 对账
在**节点树**（支持 `结构图 / 星图 / 甲板` 三种视图）中一眼看清跨机父子派生关系、横向通信流、Worktree 隔离状态、实时运行灯与代码 Diff。声明式 **Reconcile** 将 `mission.yaml` 与实时 `hc-core` 终端非破坏性对齐（支持 `--dry-run` 预览、零静默误杀、断网/休眠自愈，以及一键无损收编已有 Herdr 终端）。

### 4. 状态感知跨节点通信
节点间通过 `muho send` 与 `shared/` 跨机器委派、汇报和交接产物。Muho 直接继承 `hc-core` 原生五态生命周期（`idle | working | done | blocked | error`）：目标忙碌时消息自动安全入队，待回合结束合并为 `<muho_inbox>` 无损送达，**绝不打断正在执行的工具调用**；同时支持全链路审计、未送达一键撤回、紧急 Steer 与 `muho ask-human` 人工请示。

### 5. 中心总控 Bot（`Muho Bot` & 飞书私聊）
通过常驻侧边栏的 **Muho Bot** 或**飞书私聊**跨 Mission 一句话派活。它能自动匹配或复用合适的空闲节点、持续跟进交付、用 `[SILENT_ACK]` 自动静默过滤噪声，并在 **Live Attention 活体待办**中呈现真正需要你拍板的问题（`2.5s` 防抖 + 状态恢复毫秒级自动消解）。与纯黑盒 Bot 不同，Muho 坚持**统筹与直控双轨并存**——左侧 Mission 树与任意节点原生终端永远一键直达。

### 6. 终端术语快速学习（Glossary）
在看 Agent 跑实验、读论文或排查陌生系统日志时遇到不懂的术语？直接在终端内一键采集上下文并加入**术语待学篮**，按需以只读模式结合当前 Mission 背景批量生成通俗解释，自动沉淀为可复用的 Mission / 全局 `shared/glossary.md`，人机共享同一套领域词表。

## 架构设计

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-zh-CN-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-zh-CN-light.svg" />
    <img src="./docs/assets/architecture-zh-CN-light.svg" width="100%" alt="Muho 三层无环系统架构图：Layer 1 纯客户端层（Desktop、Web、Mobile、CLI、飞书私聊）经 SSH 隧道或 Direct HTTPS 连接 Layer 2 单进程 Muho Server（全局 SuperAgent 总控路由、两档事件门禁与活体待办、状态感知投递、声明式 Reconciler、DAG 看板与零 FUSE .muho/ 控制树），Layer 3 下行经 Herdr (hc-core) 统一纳管本机与远端异构执行机，上行经自动下发的零依赖 POSIX muho 薄客户端与三模式自适应隧道回连。" />
  </picture>
</div>

### 底层核心工程巧思

- **严格无环三层架构（`纯客户端 → Muho Server → 执行机`）**：客户端（Desktop、Web、移动端、CLI、飞书）不存任何业务真值。桌面端采用每 Server 独立 `LoopbackProxy` 三重安全门禁 + 多窗口并行切换，支持零公网暴露的 `ssh -L` 隧道或可吊销 `muho-pair://` HTTPS 令牌，并内置基于 Raw TCP-over-WS（`WS /ws/ports/tunnel`）的远端开发端口转发。
- **零侵入执行底座（`零 ACP · 零 FUSE · 绝不覆盖 CODEX_HOME`）**：下行经 **Herdr（`hc-core`）** 单条 Framed JSON-RPC + CREDIT 流控连接直接驱动各 CLI 原生订阅；上行自动推送零依赖 POSIX `muho` 薄客户端至远端机器，自适应协商 **Direct / SSH `-R`（TCP 或 Unix Socket）/ `hc-relay`**，以节点级 `MUHO_NODE_TOKEN` 鉴权回连。
- **保缓存 SuperAgent 与零幽灵 Live Attention**：Muho Bot 达到周期阈值时增量沉淀 `MEMORY.md` 并无感轮转，单周期内绝不篡改前缀以保护大模型 Prefix Cache；细节通过 `session read` / `superagent history` 按 ID 链式召回；运行时异常经 `2.5s` 防抖确认并在恢复瞬间自动消解，彻底终结幽灵告警。
- **单卡单文件 DAG 看板 & 开工前独立审核**：任务卡以独立 `cards/*.yaml` + 乐观锁落盘，彻底杜绝多 Agent 并发写冲突；内置 `depends_on` 环检测，并在开启自动调度时强制经过独立需求审核与版本绑定认领，防止 Agent 草稿抢跑。

## 快速开始

先在运行 Muho Server 的机器上安装 [Herdr Core](https://herdr.dev/core/)（`hc`），用它来托管终端。使用桌面版内置的 Server 时，装在本机即可。在哪台机器上跑 Agent，就在哪台机器上装好相应的 CLI 并登录。

**支持的 CLI** · Codex（`codex`）· Claude Code（`claude`）· OpenCode（`opencode`）· Kimi Code（`kimi`）· Antigravity（`agy`）· Pi（`pi`）

### 桌面版（推荐）

[下载 Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest)。**macOS** 提供 Apple Silicon 和 Intel 版 DMG，**Linux** 提供 x64 版 AppImage 和 DEB。桌面版内置本机 Muho Server，也可连接任意常开远端 Server。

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
