# 项目简介

你的笔记本里跑着 Claude Code，GPU 服务器上跑着 Codex 和训练脚本，另一台开发机上还开着 OpenCode。**Muho** 基于 [Herdr Core](https://herdr.dev/core/)（`hc-core`）把这些散落在不同机器上的终端拢成一个团队——共用项目背景、共享目录和任务看板，彼此能传话，但不互相打断。

![Muho 工作台展示跨越 local、gpu1 与 dev-box 三台机器的节点树，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端](../../assets/workbench-zh-CN-dark.png)

## 解决什么问题

稍微大一点的工程或科研实验，从来不会只发生在一台机器的同一个仓库里。单机编排工具擅长「1 仓库 → 1 PR」，终端复用器能让窗口不死，但最耗精力的地方没人管：**机器之间，Agent 的上下文是断的。**

- 新开一个终端就两眼一抹黑，同样的项目背景和规范得反复复述。
- 实验结果和日志散在各台 SSH 机器上，你成了十几个窗口之间的人肉剪贴板。
- 往正在跑工具调用的终端直接塞输入，轻则打断节奏，重则撞上确认弹窗。
- 远端进程崩了、断网了或者卡在弹窗上，不切过去根本不知道。

## 心智模型：一个 Mission，共用一个大脑

Muho 不重写 Agent Loop，也不绑死某家模型或客户端，而是直接复用你本机和远端已登录的编程 CLI，在上面加了一层薄控制面。

所有协作都围绕 **Mission（任务域）** 展开：

- **同一份共享上下文**：项目背景（`mission.yaml`）、协作规范（`AGENTS.md`）、跨机共享目录（`shared/`，含可选项目笔记 `shared/MEMORY.md`）、单卡单文件看板（`shared/kanban/`）和可读会话镜像，全收在轻量的 `.muho/` 控制树里，**不搞 FUSE 挂载**。
- **通用与科研模式**：创建 Mission 时按需选择**通用**或**科研**模板，把跨机实验、论文写作与审阅整合在同一个任务域中（详见 [科研工作流](./research-workflow.md)）。
- **跨机器节点树**：在 `local` 和任意 SSH 执行机上混编 **Claude Code、Codex、OpenCode、Kimi Code、Antigravity（`agy`）、Pi、OMP、MiniMax Code（`mcode`）** 和纯终端，按需开 Git Worktree 隔离，由 **Reconcile** 负责对齐拓扑。
- **不打断的消息投递**：节点通过 `muho send` 传话；对方正忙时消息先排队，等当前回合结束合并成一条 `<muho_inbox>` 送达。
- **总控与直控并存**：既可以在 **Muho Bot** 或**飞书私聊**里用自然语言跨 Mission 派活，通过可选的 OpenViking 个人记忆跨项目共享偏好，也可以随时点开左侧任意节点的原生 PTY 终端亲手接管。
- **终端术语速学（Glossary）**：看日志时按住修饰键划选陌生缩写，连同上下文静默收进待学篮，回头结合项目背景批量解释并沉淀到 `shared/glossary.md`。

## 三层架构

客户端只做外壳，控制面管真值，执行机只管跑终端：

![Muho 三层架构：纯客户端连接到 Muho Server，Muho Server 经 Herdr Core 调度各执行机](../../assets/architecture-zh-CN-dark.svg)

| 层级 | 管什么 | 形态 |
| :--- | :--- | :--- |
| **Layer 1 · 客户端** | 纯操作界面，只存连接书签，不存业务状态。 | 桌面版、Web 工作台、`muho` CLI、飞书私聊、移动端（早期 Beta） |
| **Layer 2 · Muho Server** | 单进程控制面（`muho serve`），独占拓扑、队列、看板、Live Attention 与 Muho Bot。 | 桌面版内置本机 Server，或常开主机上的无头 Server |
| **Layer 3 · 执行机** | 经 `hc-core` 托管编程 CLI 与纯终端的主机，上行靠自动推送的薄客户端回连 Server。 | `local`、`gpu1`、`dev-box`、Tailscale 主机 |

> [!TIP]
> 准备上手？先看 [安装指南](./installation.md)，或直接按 [快速开始](./quickstart.md) 跑通第一个跨机器 Mission。
