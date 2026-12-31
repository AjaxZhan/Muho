# Muho 文档总地图 / Documentation Hub

本目录包含面向用户的**双语使用指南（User Guide）**，以及面向研发与架构审阅的**活架构（Living Specs）、PRD、ADR 与视觉图表**。

---

## 用户使用指南 / User Guide (`docs/guide/`)

完整的结构化用户文档（清单定义于 [guide/manifest.json](./guide/manifest.json)）：

| 分区 / Section | 简体中文 (`docs/guide/zh-CN/`) | English (`docs/guide/en/`) |
| :--- | :--- | :--- |
| **快速上手 / Start Here** | [项目简介](./guide/zh-CN/introduction.md) · [安装指南](./guide/zh-CN/installation.md) · [快速开始](./guide/zh-CN/quickstart.md) | [Introduction](./guide/en/introduction.md) · [Installation](./guide/en/installation.md) · [Quickstart](./guide/en/quickstart.md) |
| **核心概念 / Core Concepts** | [Mission 与共享上下文](./guide/zh-CN/missions-and-context.md) · [节点树与 Reconcile](./guide/zh-CN/node-tree-and-reconcile.md) · [节点通信与看板](./guide/zh-CN/messaging-and-kanban.md) | [Missions & Shared Context](./guide/en/missions-and-context.md) · [Node Tree & Reconcile](./guide/en/node-tree-and-reconcile.md) · [Messaging & Kanban](./guide/en/messaging-and-kanban.md) |
| **核心功能 / Features** | [科研工作流](./guide/zh-CN/research-workflow.md) · [Muho Bot 与飞书私聊](./guide/zh-CN/muho-bot-and-feishu.md) · [远端执行机与多 Server](./guide/zh-CN/remote-machines-and-servers.md) · [终端术语速学](./guide/zh-CN/glossary-learning.md) | [Research Workflow](./guide/en/research-workflow.md) · [Muho Bot & Feishu](./guide/en/muho-bot-and-feishu.md) · [Remote Machines & Servers](./guide/en/remote-machines-and-servers.md) · [Terminal Glossary Learning](./guide/en/glossary-learning.md) |
| **参考与架构 / Reference** | [支持的编程 CLI](./guide/zh-CN/supported-clis.md) · [CLI 命令参考](./guide/zh-CN/cli-reference.md) · [架构设计与 ADR](./guide/zh-CN/architecture-and-adrs.md) | [Supported CLIs](./guide/en/supported-clis.md) · [CLI Reference](./guide/en/cli-reference.md) · [Architecture & ADRs](./guide/en/architecture-and-adrs.md) |

---

## 工程架构、规范与 ADR（Internal Specs & Design Assets）

本部分采用 **「活架构（Living Specs）+ 版本化 PRD + 不可变决策记录（ADR）+ 独立视觉图表」** 结构管理 Muho 全部需求与设计资产。

### 1. 入口与基础规范
- **领域词汇表**：[GLOSSARY.md](./GLOSSARY.md)（严格定义核心术语与禁用同义词）
- **仓库开发规范**：[../AGENTS.md](../AGENTS.md)（代码目录 ↔ 设计文档映射与红线）
- **工程教训与避坑手册**：[LESSONS_LEARNED.md](./LESSONS_LEARNED.md)（真实 P0/P1 事故复盘、不可违反红线与自动化防线）
- **发版与 CI 流程**：[RELEASING.md](./RELEASING.md)（单命令版本同步、Tag 与 GitHub Actions 自动构建发布）

### 2. 需求文档（PRD）
| 版本 | 文档 | 状态 | 范围 |
| :--- | :--- | :--- | :--- |
| **v1.0** | [prd/v1.0-mvp.md](./prd/v1.0-mvp.md) | `approved` | Web 工作台 + 核心外层控制面 + CLI + 全局 Muho Skill（解决 P1–P7 核心痛点） |

### 3. 系统架构与详细设计（活文档）
| 编号 | 模块文档 | 覆盖 PRD | 关联图表（`docs/diagrams/`） |
| :--- | :--- | :--- | :--- |
| `00` | [architecture/00-system-overview.md](./architecture/00-system-overview.md) | 全局 / NFR / ADR-0011 | `01-system-architecture.html`（系统分层架构图） |
| `01` | [architecture/01-domain-and-data.md](./architecture/01-domain-and-data.md) | FR-01 / FR-04 / ADR-0009 / ADR-0011 | `02-domain-class-er.html`（领域类图 & 数据库 Schema） |
| `02` | [architecture/02-hc-bridge-and-reconcile.md](./architecture/02-hc-bridge-and-reconcile.md) | FR-01 / FR-05 | `03-reconcile-state-machine.html`（Reconcile & 节点状态机图） |
| `03` | [architecture/03-comm-mcp-and-tunnel.md](./architecture/03-comm-mcp-and-tunnel.md) | FR-03 / FR-04 / ADR-0011 / ADR-0015 | `04-delivery-and-tunnel-sequence.html`（统一 CLI 投递与跨机隧道时序图） |
| `04` | [architecture/04-harness-and-muho-skill.md](./architecture/04-harness-and-muho-skill.md) | FR-06 / ADR-0009 / ADR-0011 | `05-harness-adapter-class.html`（HarnessAdapter 类图 & 防绕过防线） |
| `05` | [architecture/05-shared-and-kanban.md](./architecture/05-shared-and-kanban.md) | FR-02 / ADR-0007 / ADR-0015 | `07-kanban-dispatcher-architecture.html`（1-Card-1-File 并发与看板自动调度） |
| `06` | [architecture/06-web-api-and-security.md](./architecture/06-web-api-and-security.md) | FR-05 / ADR-0007–0015 | `08-session-archive-and-settings.html`（REST/WS、常驻 SuperAgent 舱与安全鉴权） |
| `07` | [architecture/07-cli-spec.md](./architecture/07-cli-spec.md) | FR-01–FR-06 / ADR-0009–0015 | —（统一 `muho` CLI 语法、自动推断、错误码与 Thin Client） |
| `08` | [architecture/08-overleaf-olcli-adapter.md](./architecture/08-overleaf-olcli-adapter.md) | KB-119 | Overleaf 适配、会话隔离、编译与恢复验证 |

### 4. 用例与端到端业务流
- [flows/uc01-paper-rebuttal.md](./flows/uc01-paper-rebuttal.md) — **UC-01：论文 Rebuttal 端到端协作流**（关联图表：`06-uc01-rebuttal-swimlane.html`）

### 5. 架构决策记录（ADR — 只追加不篡改）
| ADR | 标题 | 状态 |
| :--- | :--- | :--- |
| [0001](./adr/0001-hc-core-native-no-acp.md) | 原生复用 `hc-core` 与统一 `muho` CLI，不引入 ACP 协议层 | `accepted` |
| [0002](./adr/0002-minimal-muho-tree-no-fuse.md) | 采用极简 `.muho/` 本地控制树，不实现跨机 FUSE 或源码投影 | `accepted` |
| [0003](./adr/0003-flat-node-tree-and-1to1-session.md) | 采用扁平 `nodes` 节点树、1:1 Session 绑定并原生支持纯 Terminal 节点 | `accepted` |
| [0004](./adr/0004-codex-non-destructive-injection.md) | 严禁覆盖 `CODEX_HOME`，采用 `-c` 与门控 Hook 无损集成 Codex | `accepted` |
| [0005](./adr/0005-three-mode-remote-mcp-transport.md) | 跨机控制面回连采用三模式自适应传输（Direct / SSH 反向隧道 / `hc-relay`） | `accepted` |
| [0006](./adr/0006-unified-cli-over-mcp-in-v1.md) | v1.0 统一使用 `muho` CLI（自动下发薄客户端 → 中心 Daemon），不内置 MCP Server | `accepted` |
| [0007](./adr/0007-mission-kanban-dispatcher-and-recovery.md) | Mission 级看板自动调度、常驻 `dispatcher_node`、全局模型目录、断网恢复与全局设置/Mission 生命周期 | `accepted` |
| [0008](./adr/0008-session-centric-archiving-and-harness-resume.md) | 会话级归档（只归档会话、不归档节点）与多 Harness 原生 Resume 适配 | `accepted` |
| [0009](./adr/0009-device-management-and-global-skill-sync.md) | 顶层设备管理域（Machines）与跨机全局 Skill 精选同步机制 | `accepted` |
| [0010](./adr/0010-client-server-multi-server.md) | 纯 Client / Server 分层与多 Muho Server 切换架构（关联图表：`09` / `10` / `11`） | `accepted` |
| [0011](./adr/0011-global-superagent-router-and-quiet-comm.md) | 全局常驻 SuperAgent 总控架构、静默优先通信与活体待办（Live Attention） | `accepted` |
| [0012](./adr/0012-mission-read-only-files-viewer.md) | Mission 只读文件浏览器（Files Viewer）与跨机文本 / Markdown 预览 | `accepted` |
| [0013](./adr/0013-mobile-app-flutter-rust-core.md) | Muho Mobile 移动端客户端架构（Flutter + 共享 Rust Core） | `accepted` |
| [0014](./adr/0014-client-port-forwarding.md) | 客户端端口转发（Client Port Forwarding）与多 Server 安全隔离架构（关联图表：`12` / `13`） | `accepted` |
| [0015](./adr/0015-superagent-task-routing-and-requirements-review.md) | v1.2.0 Muho Bot 按任务委派、需求审核与飞书私聊 | `accepted` |
