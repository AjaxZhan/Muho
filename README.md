<div align="center">

# Muho

**Cross-Machine Multi-Agent Mission Control**

面向跨机异构工作流（如本地写作/规划 + 远端 GPU 编码/实验）的多智能体任务控制面，原生构建于 **Herdr (`hc-core`)** 与 CLI Coding Harness（**Codex · Claude Code · AGY · Pi**）之上。

[![Version](https://img.shields.io/badge/version-v1.0-2563eb.svg)](#)
[![Runtime](https://img.shields.io/badge/runtime-Bun-f97316.svg)](https://bun.sh)
[![Frontend](https://img.shields.io/badge/UI-React%2019%20%2B%20Tauri%202-0ea5e9.svg)](./apps/web)
[![Code Style](https://img.shields.io/badge/lint-Biome-60a5fa.svg)](./biome.json)

[核心特性](#核心特性) · [架构概览](#架构概览) · [快速开始](#快速开始) · [CLI 速查](#cli-速查) · [项目结构](#项目结构) · [文档索引](#文档与设计资产) · [开发与测试](#开发与测试)

</div>

---

## 为什么选择 Muho？

在真实研发与科研场景中，一个复杂任务（例如论文 Rebuttal、跨仓库重构、多机训练实验）往往同时横跨**本地笔记本**与**多台远端服务器**，并在不同终端中并发运行多个 Coding Agent 与长耗时脚本。传统方式下，开发者需要在十几个 SSH 终端、TMux 面板和各自独立的 Agent 会话之间来回切换、手动复制上下文、反复盯梢断网中断或清理临时窗口。

**Muho** 将分散在多台机器上的 Agent 与终端统一收口为一个项目级的 **Mission** 控制面：

- **零侵入复用现有工具链**：不引入 ACP 协议层，不覆盖用户 `CODEX_HOME` 或现有 Provider 凭证，直接驱动原生 CLI Coding Harness 与 `hc-core` 终端运行时。
- **确定性外层编排**：由常驻本地的中心 Daemon（`MuhoDaemon`）维护声明式拓扑（`mission.yaml`）、SQLite WAL 审计账本、状态感知消息投递与非破坏性 **Reconcile（对账/对齐）**。
- **人机协同优先**：所有跨节点消息、代码改动（Turn Diff）、看板任务与人工介入请求（Priority Inbox）均结构化沉淀，人类随时可以接管任意终端或一键归档/恢复会话。

---

## 核心特性

### 1. 跨机异构节点树（Node Tree）与非破坏性 Reconcile
- **混合节点模型**：在同一棵跨机 **Node Tree** 中原生管理 **Agent Node**（1:1 绑定可恢复的 Coding Agent 会话）与 **Pure Terminal Node**（`agent: null`，运行训练脚本、日志观察等纯 Shell 命令）。
- **声明式对账（Reconcile）**：比对 `mission.yaml` 期望状态与 `hc-core` 实时终端，精准识别 `synced` / `missing` / `stopped` / `drifted` / `machine_offline` / `orphaned`，支持干跑预览、按父先子后拓扑收敛、热修复标签漂移，绝不静默误杀孤儿终端。
- **Git Worktree 隔离**：支持为并行开发节点自动在 `<repo>/.muho-worktrees/<mission>/<node>` 创建隔离工作树，并在归档或删除前检测未提交改动。

### 2. 状态感知投递（State-Aware Delivery）与跨机通信
- **不打断工具调用**：直接继承 `hc-core` 原生 5 态（`idle` / `working` / `done` / `blocked` / `error`）。目标处于 `idle` 或 `done` 时立即投递；处于 `working` 或 `blocked` 时自动排队，待回合结束后合并为 `<muho_inbox>` 批量送达；仅在显式 `--urgent` 时插队 Steer。
- **三模式跨机回连**：远端节点通过自动下发、零运行依赖的 POSIX `muho` Thin Client 回连中心 Daemon，自适应选择 `Direct` / `SSH Reverse Tunnel` / `hc-relay` 传输通道。
- **Priority Inbox & 审计账本**：子节点受阻或执行 `muho ask-human` 时自动按树层级上报或进入人工收件箱；所有通信与状态迁移双写 SQLite 与脱敏 `events.jsonl`。

### 3. 共享空间（Shared Space）与 Mission 级看板自动调度
- **零 FUSE 极简共享**：每个 Mission 拥有独立的 `.muho/missions/<id>/shared/` 目录，提供目录沙箱读写、SHA-256 乐观锁并发写入与跨机文件分发（`muho shared stage`）。
- **1-Card-1-File 看板与 DAG 调度**：任务卡片独立存储于 `shared/kanban/cards/<ID>.yaml`（含乐观版本锁、自定义 Schema 字段、`complexity`、`t_machine`/`t_workspace`、`depends_on` 环检测与下游节点复用、`lifecycle: ephemeral | normal`）。
- **常驻 `dispatcher_node` 自动派发与三模式验收**：开启 `scheduler` 后，Mission 级并发上限自动排除 `dispatcher_node`、Pure Terminal Node 与独立 Review 节点；结合全局模型目录（`$MUHO_HOME/models.yaml`，仅标注 `model_name + effort + 自然语言描述`，零凭证存储）自动匹配模型，支持 `dispatcher_quick` / `review_agent` / `ask_human` 三种验收方式与返工熔断。

### 4. 独立断网与休眠自愈（Recovery Monitor）
- **与调度器解耦**：`mission.yaml` 中 `recovery`（`auto_resume`、`max_attempts`）与 `scheduler` 独立配置，即使未开启自动看板调度，手动协作的 Mission 也能享受断网/休眠自动续跑。
- **无痛恢复**：监测到远端重连或宿主休眠唤醒后，自动向中断在 `error` 状态的 Agent 节点发送续跑指令（达到上限后自动升级至 Priority Inbox），无需逐个终端手动输入“继续”。

### 5. 会话级归档与多 Harness 原生 Resume
- **只归档会话，不占用活跃节点**：临时任务（如文档撰写、短期调研）完成后可一键归档——刷新完整对话镜像（或脱敏终端快照）、持久化元数据至全局归档库，并释放 PTY 与活跃节点，绝不删除用户业务目录。
- **四端 Harness 原生恢复 + 自动降级**：恢复为新节点时，自动依据客户端适配原生 CLI 恢复参数：
  - **Codex**：`codex --no-daemon ... resume <session_id>`
  - **Claude Code**：`claude --resume <session_id>`
  - **AGY**：`agy --conversation <session_id>`
  - **Pi**：`pi --session <rollout_path_or_id>`
  - 当切换机器、切换客户端、切换工作目录或缺失 `session_id` 时，自动降级为 **Context-Bootstrap** 模式，将结构化摘要与近期对话镜像作为首条上下文消息注入新节点。

### 6. Web 工作台、Tauri 桌面端与全局设置中心
- **全功能工作台**：React Flow 交互式拓扑图 + 实时可接管 PTY 终端 + 看板/多维表双视图 + Turn Diff（含新建 untracked 文件与行级批注回注）+ `Cmd+K` 命令面板。
- **Orca 风格全局设置**：左下角设置入口，集中管理全局模型目录、多 Harness 探测状态、全局 `AGENTS.md` 与 `SKILL.md`、以及跨 Mission 会话归档全文检索、对话预览与一键恢复。
- **完整 Mission 生命周期**：支持 Mission 在线编辑（保留 YAML 注释的 AST 级增量补丁）与安全删除（可选保留终端并剥离管理标签、删除前自动将活跃会话归档至全局持久目录、可选清理临时 worktree）。

---

## 架构概览

```mermaid
flowchart TB
    subgraph CP["控制面 Control Plane（本地宿主）"]
        UI["Web Workbench / Tauri Desktop<br/>(React 19 · React Flow · Settings UI)"]
        CLI["Unified muho CLI<br/>(Operator Mode / Meta Agent)"]
        Daemon["MuhoDaemon (Hono HTTP + WebSocket)<br/>Reconciler · DeliveryEngine · Scheduler · RecoveryMonitor · SessionArchive"]
        Store[("Local Control Tree (.muho/)<br/>mission.yaml · SQLite WAL · shared/ · models.yaml · archives/")]
        UI <-->|"Cookie + CSRF Origin / WS"| Daemon
        CLI <-->|"Operator Bearer / Unix Socket"| Daemon
        Daemon <--> Store
    end

    subgraph TP["运行时与传输层 Transport"]
        HC["Herdr (hc-core)<br/>Framed Binary RPC · Terminal PTY · 5-State Status"]
        Tunnel["Adaptive Control-Plane Tunnel<br/>(Direct / SSH Reverse Tunnel / hc-relay)"]
    end

    subgraph EP["执行面 Execution Plane（本机 + 多台远端机器）"]
        Local["Local Machine<br/>Agent Nodes (Codex / Claude / AGY / Pi) + Pure Terminals"]
        Remote["Remote GPU / Dev Machines<br/>Agent Nodes + Pure Terminals + POSIX muho Thin Client"]
    end

    Daemon <-->|"Framed RPC + Events + CREDIT"| HC
    HC <--> Local
    HC <--> Remote
    Remote -.->|"MUHO_NODE_TOKEN (Node-Scoped)"| Tunnel
    Tunnel -.-> Daemon
```

### 核心设计护栏（ADRs）
- **No ACP**：原生复用 `hc-core` 与 CLI Coding Harness，不额外封装 Agent 通信协议层（[ADR-0001](./docs/adr/0001-hc-core-native-no-acp.md)）。
- **No FUSE**：采用极简 `.muho/` 本地控制树与显式 `shared/` 读写，不做跨机源码投影（[ADR-0002](./docs/adr/0002-minimal-muho-tree-no-fuse.md)）。
- **Zero `CODEX_HOME` Override**：通过 CLI 参数与门控 Hook 无损集成 Codex，完整保留用户既有配置与登录态（[ADR-0004](./docs/adr/0004-codex-non-destructive-injection.md)）。
- **Unified CLI in v1.0**：内外均统一使用 `muho` CLI（远端自动下发零依赖 POSIX Thin Client），v1.0 不内置 MCP Server（[ADR-0006](./docs/adr/0006-unified-cli-over-mcp-in-v1.md)）。

---

## 快速开始

### 环境要求
- **[Bun](https://bun.sh)** `>= 1.2`（Monorepo 包管理、运行与测试引擎）
- **Herdr (`hc`)**（用于真实本机/跨机终端管理；若仅体验前端 Demo 可先不安装）
- **可选**：本地或远端已安装的 CLI Coding Harness（`codex`、`claude`、`agy`、`pi` 任一或多个）
- **可选**：Rust 工具链与 Tauri 依赖（仅构建/运行 [apps/desktop](./apps/desktop) 桌面客户端时需要）

### 1. 安装依赖

```bash
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
```

### 2. 启动中心 Daemon 与 Web 工作台

**终端 A — 启动 Muho Daemon（默认监听 `http://127.0.0.1:3721`）：**
```bash
bun run packages/cli/src/bin.ts serve
```

**终端 B — 启动 Web 工作台开发服务器：**
```bash
bun run dev:web
```

启动后访问 Vite 输出的本地地址即可进入工作台（若未连接本地 Daemon，前端也支持直接体验内置的交互式 Demo 场景 `icse27-rebuttal`）。

### 3. 启动 Tauri 桌面端（可选）

```bash
bun run dev:desktop
```

### 4. 用 CLI 创建并运行第一个 Mission

```bash
# 便捷别名（也可将 packages/cli/src/bin.ts 链接为全局 muho 命令）
alias muho="bun run packages/cli/src/bin.ts"

# 1. 配置全局模型目录（继承本地 Harness 凭证，仅标注模型与推理强度）
muho models add codex-pro --client codex --model o3 --effort high --desc "复杂架构设计与深度调试"

# 2. 创建 Mission 并添加一个 Agent 节点
muho mission create demo-proj --name "跨机实验项目" --bg "本地写文档 + 远端跑实验"
muho node add lead -m demo-proj --machine local --workspace "$(pwd)" --client codex --role "项目主控"

# 3. 预览并执行 Reconcile，在 hc-core 中拉起终端
muho reconcile -m demo-proj --dry-run
muho reconcile -m demo-proj --apply

# 4. 查看 Mission 实时状态
muho status -m demo-proj
```

---

## CLI 速查

`muho` CLI 自动根据环境变量（`MUHO_NODE_TOKEN`）区分 **Operator 模式（Group A + B）** 与 **受管节点模式（仅 Group B，严格越权隔离）**，并在进入 Mission 目录时自动推断 `-m <mission_id>`。所有命令均支持 `--json` 机器可读输出。

### Operator 模式（控制面管理）
```bash
muho serve [--port 3721] [--host 127.0.0.1]             # 启动本地中心 Daemon
muho mission create | ls | show | edit | rm             # Mission 全生命周期管理（含调度/自愈配置与安全删除）
muho node add | ls | rm | resume | attach | archive     # 节点增删、接管、恢复与会话归档
muho reconcile [-m <id>] [--dry-run|--apply]            # 声明式对账收敛
muho sync [-m <id>] [--push-cli]                        # 下发远端 Thin Client 与全局 SKILL.md
muho models ls | add | rm                               # 管理全局模型目录 ($MUHO_HOME/models.yaml)
muho archive ls | show | restore | rm                   # 跨 Mission 检索、预览与恢复历史归档会话
muho inbox ls [--all] | resolve <item_id> <reply|->     # 处理人工介入收件箱
```

### Operator & 受管节点模式（协作与调度）
```bash
muho context                                            # 获取当前 Mission 拓扑、节点状态与可用模型目录
muho send <to_node> <msg|-> [--urgent] [--expects-reply]# 状态感知消息投递
muho delegate <id> --machine <m> --workspace <p> --role <r> --task <prompt|->  # 派生子 Agent 节点
muho spawn-terminal <id> [--workspace <p>|--inherit-workspace] [--cmd <cmd>]   # 派生纯 Terminal 节点
muho ask-human --title <t> --question <q>               # 发起阻塞式人工确认（进入 Priority Inbox）
muho kanban ls | upsert [card_id] ... | schema show     # 看板卡片增改（支持复杂度/依赖/验收/生命周期字段）
muho shared ls | read | write | stage                   # Mission 共享空间读写与跨机文件分发
muho session read <node_or_session> [--tail 10]         # 读取标准化对话镜像
muho node archive [node_id] [--title ...] [--tag ...]   # 节点自归档或由父节点/Dispatcher 归档子节点
```

完整语法、退出码与 Thin Client 规范请参阅 [docs/architecture/07-cli-spec.md](./docs/architecture/07-cli-spec.md)。

---

## 项目结构

```text
muho/
├── apps/
│   ├── web/                # React 19 + TypeScript + Vite + Tailwind v4 + React Flow Web 工作台
│   └── desktop/            # Tauri 2 桌面客户端外壳与 Daemon Sidecar 打包脚本
├── packages/
│   ├── shared/             # 领域 Zod Schema、AST 级 mission.yaml 补丁工具与消息信封编解码
│   ├── hc-client/          # Herdr (hc 0.1.23) Framed 二进制协议客户端、CREDIT 流控与 MockHcClient
│   ├── core/               # 中心 Daemon：Reconciler、DeliveryEngine、Scheduler、RecoveryMonitor、
│   │                       #   SessionArchive、Multi-Harness Adapters、Shared/Kanban、TurnDiff、Tunnel
│   └── cli/                # 统一 muho CLI 入口与双模式运行器
├── templates/
│   └── muho-global/        # 全局默认 AGENTS.md 与 muho Agent Skill（含任务卡片编写规范）
├── docs/
│   ├── prd/                # 版本化产品需求文档 (v1.0)
│   ├── architecture/       # 模块化活架构文档 (00 ~ 07)
│   ├── adr/                # 架构决策记录 (ADR-0001 ~ ADR-0008)
│   ├── flows/              # 端到端业务用例流 (UC-01)
│   └── diagrams/           # 独立可交互 HTML 架构图与状态机/时序图
├── AGENTS.md               # 仓库开发规范与 Code ↔ Design 映射
├── GLOSSARY.md             # 规范领域词汇表
└── PRD.md                  # v1.0 产品需求文档
```

---

## 文档与设计资产

本项目采用 **活架构文档（Living Specs）+ 版本化 PRD + 不可变 ADR + 可交互 HTML 图表** 管理设计资产，推荐从 [docs/README.md](./docs/README.md) 开始浏览：

| 类型 | 文档 | 说明 |
| :--- | :--- | :--- |
| **规范与词汇** | [GLOSSARY.md](./GLOSSARY.md) · [AGENTS.md](./AGENTS.md) | 领域术语表、禁用同义词、目录与设计映射及架构红线 |
| **需求文档** | [PRD.md](./PRD.md) | Muho v1.0 完整产品需求与功能验收标准 |
| **架构总览** | [docs/architecture/00-system-overview.md](./docs/architecture/00-system-overview.md) | 系统分层、安全边界与非功能指标 |
| **数据与对账** | [01-domain-and-data.md](./docs/architecture/01-domain-and-data.md) · [02-hc-bridge-and-reconcile.md](./docs/architecture/02-hc-bridge-and-reconcile.md) | 领域模型、SQLite Schema、`hc-core` 桥接与 Reconcile 状态机 |
| **通信与 CLI** | [03-comm-mcp-and-tunnel.md](./docs/architecture/03-comm-mcp-and-tunnel.md) · [07-cli-spec.md](./docs/architecture/07-cli-spec.md) | 状态感知投递、跨机三模式隧道、CLI 协议与 Thin Client |
| **Harness 与看板** | [04-harness-and-muho-skill.md](./docs/architecture/04-harness-and-muho-skill.md) · [05-shared-and-kanban.md](./docs/architecture/05-shared-and-kanban.md) | 多 Harness 适配、防绕过 Hook、共享空间与看板自动调度 |
| **Web API 与安全** | [06-web-api-and-security.md](./docs/architecture/06-web-api-and-security.md) | REST/WS 契约、Bootstrap Cookie / CSRF / Node Token 隔离 |
| **架构决策 (ADR)** | [docs/adr/0001](./docs/adr/0001-hc-core-native-no-acp.md) – [0008](./docs/adr/0008-session-centric-archiving-and-harness-resume.md) | 8 份已采纳的核心架构权衡决策 |
| **交互式架构图** | [docs/diagrams/](./docs/diagrams/) | 8 份独立 HTML 图表（支持浏览器直接打开，含深浅色主题与缩放） |

---

## 开发与测试

在仓库根目录执行以下命令进行类型检查、构建、代码规范检查与测试：

```bash
# 运行全部后端/核心/CLI/协议单元测试与集成测试
bun test

# 全量 TypeScript 类型检查 + Web 工作台生产构建
bun run build

# 仅执行类型检查
bun run typecheck

# 使用 Biome 检查或自动修复代码格式与 Lint
bun run lint
bun run lint:fix

# 构建桌面客户端（含 sidecar 准备）
bun run build:desktop
```

### 贡献指南
在修改代码或扩展架构前，请先阅读 [AGENTS.md](./AGENTS.md) 与 [GLOSSARY.md](./GLOSSARY.md)：
1. 严格遵循既有领域术语与 ADR 架构护栏；如需推翻已采纳的架构约束，请先在 `docs/adr/` 中新增替代 ADR。
2. 变更 Schema、RPC 契约、CLI 命令或 REST/WS 接口时，请在同一提交中同步更新 `docs/architecture/` 对应活文档，并确保 `bun test && bun run build && bun run lint` 全部通过。
