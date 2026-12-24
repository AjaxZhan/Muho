# 项目简介

**Muho** 是一套原生构建在 [Herdr Core](https://herdr.dev/core/)（`hc-core`）与现有编程 CLI 之上的**跨机器多 Agent 指挥与协作平台**，将散落在笔记本、工作站与远端 SSH GPU 服务器上的独立终端会话，真正聚合成共享同一个大脑的协作团队。

![Muho 工作台展示跨越 local、gpu1 与 dev-box 三台机器的节点树，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端](../../assets/workbench-zh-CN-dark.png)

## 痛点：跨机器、多 CLI 下的上下文割裂

真实的科研实验或复杂系统工程，从来不会只发生在一台机器的同一个仓库里。

论文与设计文档在本机笔记本里（**Claude Code**），模型训练与消融实验跑在远端 GPU 服务器上（**Codex**、**OpenCode** 以及盯日志的纯终端），代码核验跑在另一台研发机上（**Kimi Code**）。终端复用器能让窗口活在后台，单机编排工具擅长「1 仓库 → 1 PR」，但它们都没有解决最消耗精力的问题——**Agent 的上下文在机器之间是割裂的**：

- **每新开一个会话都两眼一抹黑**：你不得不反复复述相同的项目背景、文件路径与团队规范。
- **远端结果孤立在各台机器上**：你沦为本机编辑器与十几个 SSH 窗口之间的「人肉剪贴板」。
- **往忙碌终端发消息会打断工具调用**：直接向 PTY 塞键盘输入，容易与正在进行的工具调用或确认弹窗冲突。
- **异常与漂移难以全局感知**：远端进程退回裸 Shell、机器断网或节点弹出人工确认时，不切过去就无从得知。

## Muho 的解法：一个 Mission，共享同一份上下文

Muho 补上的正是这层**统一上下文与协作控制面**——零厂商锁定、不重写 Agent Loop，直接复用你本机与远端已登录的编程 CLI。

一切围绕 **Mission（任务域）** 组织：

- **统一共享上下文（`mission.yaml`、`AGENTS.md`、`shared/`）**：集中承载项目背景、参考资料 `knowledge[]` 路径、团队规范、跨机共享目录 `shared/`、单卡单文件 DAG 看板（`shared/kanban/`）以及可读会话镜像（`muho session read`）——全部存于轻量 `.muho/` 控制树，**零 FUSE 挂载**。
- **跨机器可视化节点树**：在 `local` 与任意 SSH **执行机（Execution Machine）** 上自由混编 **Claude Code、Codex、OpenCode、Kimi Code、Antigravity（`agy`）、Pi** 与**纯终端节点**，原生支持 **Git Worktree** 隔离与非破坏性 **Reconcile**。
- **状态感知不打断投递**：节点通过 `muho send` 与 `shared/` 跨机交接；目标处于 `working` 或 `blocked` 时自动排队并在回合结束后合并为单个 `<muho_inbox>` 送达，绝不打断工具调用。
- **中心总控 Muho Bot + 任意节点直控（双轨并存）**：在侧边栏 **Muho Bot**（全局常驻 SuperAgent）或**飞书私聊**中用自然语言跨 Mission 派活，同时任意节点的实时 PTY 终端永远一键直达。
- **终端术语速学（Glossary）**：在实时终端输出中连带上下文划词收集陌生术语，结合 Mission 背景只读批量解释，沉淀为人机共享的 `shared/glossary.md`。

## 三层无环架构一览

Muho 坚持严格的无环三层分层，让客户端保持极简、状态始终强一致：

![Muho 三层架构：纯客户端连接到 Muho Server，Muho Server 经 Herdr Core 调度各执行机](../../assets/architecture-zh-CN-dark.svg)

| 层级 | 职责 | 形态 |
| :--- | :--- | :--- |
| **Layer 1 · Muho 客户端** | 纯操控外壳，仅保存连接书签（`Server Profile`），绝不存储权威业务状态。 | Muho 桌面版、Web 工作台、`muho` CLI、飞书私聊、移动端（早期 Beta） |
| **Layer 2 · Muho Server** | 单进程控制面（`muho serve`），独占 SQLite 状态、Mission 拓扑、异步投递队列、看板、Live Attention 与 SuperAgent Router。 | 桌面版内置本机 Server，或部署在 Mac Mini / Linux 主机上的常驻无头 Server |
| **Layer 3 · 执行机（Execution Machine）** | 经 **`hc-core`** 托管原生编程 CLI 与纯终端的本机或远端 SSH 主机，上行通过自动推送的零依赖 `muho` 薄客户端回连 Server。 | `local`、`gpu1`、`dev-box`、Tailscale 主机 |

> [!TIP]
> 准备开始了吗？请继续阅读 [安装指南](./installation.md)，或直接跳到 [快速开始](./quickstart.md) 跑通你的第一个跨机器 Mission。
