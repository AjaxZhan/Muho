<div align="center">

<img src="./apps/desktop/icon.svg" alt="Muho Logo" width="76" height="76" />

# Muho

**Cross-Machine Multi-Agent Mission Control**

面向跨机异构工作流的多智能体任务控制面，在本地笔记本与多台远端 GPU/开发服务器之间统一编排 Coding Agent（**Codex · Claude Code · AGY · Pi**）与纯终端 — 原生构建于 **Herdr (`hc-core`)** 之上。

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="https://github.com/AjaxZhan/muho/releases"><img src="https://img.shields.io/github/v/release/AjaxZhan/muho?color=2563eb&label=release" alt="Release" /></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun%20%E2%89%A5%201.2-f97316.svg" alt="Bun" /></a>
  <a href="./apps/desktop"><img src="https://img.shields.io/badge/app-React%2019%20%2B%20Tauri%202-0ea5e9.svg" alt="React 19 + Tauri 2" /></a>
  <a href="https://github.com/AjaxZhan/muho/releases"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-64748b.svg" alt="macOS | Linux" /></a>
  <a href="./biome.json"><img src="https://img.shields.io/badge/lint-Biome-60a5fa.svg" alt="Biome" /></a>
</p>

<p>
  <a href="#为什么选择-muho">为什么选择 Muho</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="#安装方式">安装方式</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#cli-速查">CLI 速查</a> ·
  <a href="#文档索引">文档索引</a>
</p>

<br />

<img src="./docs/assets/screenshot-topology.png" alt="Muho 跨机多智能体任务工作台" width="100%" />
<sub><em>跨机 Mission 工作台 — 横跨 <code>local</code> 与远端 GPU 主机的交互式节点树、混合 Agent 与纯终端节点、实时动态流。</em></sub>

</div>

---

## 为什么选择 Muho？

真实研发与科研工作流很少只发生在单台机器上。无论是论文 Rebuttal、跨仓库重构还是多机训练实验，往往同时横跨**本地笔记本**（规划、写作、审阅）与**多台远端 GPU/开发服务器**（并发运行 Coding Agent、跑实验与长耗时脚本）。

缺少统一控制面时，你不得不在十几个 SSH 标签页、tmux 面板和割裂的 Agent 会话之间疲于切换——手动复制上下文、反复盯梢断网中断、事后清理孤儿窗口。

**Muho** 将分散在多台异构机器上的 Agent 与终端统一收口为一个声明式的 **Mission** 控制面：

- **零侵入复用既有工具链** — 直接驱动原生 CLI Coding Harness 与 `hc-core` 终端，不引入 ACP 协议层，不做 FUSE 挂载，绝不覆盖用户 `CODEX_HOME` 或现有模型凭证。
- **确定性外层编排** — 常驻本地的中心 Daemon（`MuhoDaemon`）统一维护声明式拓扑（`mission.yaml`）、SQLite WAL 审计账本、状态感知消息投递与非破坏性 **Reconcile（对账收敛）**。
- **人机协同优先** — 所有跨节点通信、代码变更（Turn Diff）、看板任务与人工介入请求（Priority Inbox）均结构化沉淀；你随时可以接管任意实时 PTY 终端、在 Diff 上做行级批注，或一键归档与恢复会话。

---

## 核心特性

### 1. 跨机异构节点树（Node Tree）与非破坏性 Reconcile
- **混合节点模型**：在同一棵跨机节点树中原生管理 **Agent Node**（1:1 绑定可恢复的 Coding Agent 会话）与 **Pure Terminal Node**（`agent: null`，运行训练脚本、日志监控等纯 Shell 命令）。
- **声明式对账（Reconcile）**：比对 `mission.yaml` 期望状态与 `hc-core` 实时终端，精准识别 `synced` / `missing` / `stopped` / `drifted` / `machine_offline` / `orphaned`，支持 `--dry-run` 预览、按父先子后拓扑收敛与热修复标签漂移，绝不静默误杀孤儿终端。
- **Git Worktree 隔离**：为并行开发节点自动在 `<repo>/.muho-worktrees/<mission>/<node>` 创建隔离工作树，归档或删除前自动校验未提交改动。

### 2. 状态感知投递、Priority Inbox 与三模式跨机回连
- **不打断工具调用**：直接继承 `hc-core` 原生 5 态（`idle` / `working` / `done` / `blocked` / `error`）。目标处于 `idle`/`done` 时立即投递；处于 `working`/`blocked` 时自动排队并在回合结束后合并为 `<muho_inbox>` 送达；仅在显式 `--urgent` 时插队 Steer。
- **零依赖远端回连**：自动向远端机器下发纯 POSIX `muho` Thin Client，自适应协商 **Direct**、**SSH Reverse Tunnel** 或 **`hc-relay`** 通道回连本地 Daemon。
- **人机协同 Priority Inbox**：子节点受阻或执行 `muho ask-human` 时按树层级汇总至结构化决策抽屉（支持预设选项一键拍板、直达节点与 macOS 原生系统通知）；全部事件双写 SQLite WAL 与脱敏 `events.jsonl`。

<p align="center">
  <img src="./docs/assets/screenshot-inbox.png" alt="Muho Priority Inbox 人工决策收件箱" width="96%" />
</p>

### 3. 共享空间（Shared Space）与 DAG 看板自动调度
- **零 FUSE 共享空间**：每个 Mission 拥有独立的 `.muho/missions/<id>/shared/` 目录，提供沙箱读写、SHA-256 乐观锁并发写入与跨机文件分发（`muho shared stage`）。
- **1-Card-1-File DAG 看板**：卡片独立存储于 `shared/kanban/cards/<ID>.yaml`，内置乐观版本锁、自定义 Schema 字段、`complexity`、目标机器/工作区、`depends_on` 环检测与 `ephemeral | normal` 生命周期。
- **常驻 `dispatcher_node` 与三模式验收**：开启 `scheduler` 后自动按依赖与并发上限派发任务，结合全局模型目录（`$MUHO_HOME/models.yaml`，仅标注模型、推理强度与自然语言描述，零凭证存储）匹配模型，支持 `dispatcher_quick` / `review_agent` / `ask_human` 验收与返工熔断。

<p align="center">
  <img src="./docs/assets/screenshot-kanban.png" alt="Muho DAG 看板与自动调度" width="96%" />
</p>

### 4. 跨机 Turn Diff 与行级代码审阅
- **单回合与全任务视图**：无需切换 SSH 窗口，统一审阅本机与远端所有 Agent 节点的代码变更（含新建 untracked 文件）。
- **行级批注回注**：直接在 Diff 任意代码行添加审阅意见，一键回注至对应 Agent 节点进入下一轮修订。

<p align="center">
  <img src="./docs/assets/screenshot-diff.png" alt="Muho 跨机 Turn Diff 与代码审阅" width="96%" />
</p>

### 5. 独立断网自愈、会话归档与跨机设备/Skill 同步
- **与调度解耦的断网/休眠自愈（`RecoveryMonitor`）**：`recovery`（`auto_resume`、`max_attempts`）独立配置，即使未开启自动看板调度，远端重连或宿主唤醒后也能自动续跑中断在 `error` 的 Agent 节点。
- **会话级归档与四端原生 Resume**：短期任务完成后一键归档对话镜像并释放 PTY，绝不删除业务目录；恢复时自动适配 **Codex / Claude Code / AGY / Pi** 原生恢复参数，跨机或切换 Harness 时自动降级为 **Context-Bootstrap**。
- **设备管理、全局 Skill 同步与原生工作台**：内置 `muho machine` 跨机纳管与 `muho skill` 全局精选同步、支持 `Cmd/Ctrl+Click` 打开链接与本地路径的实时 PTY 终端、侧边栏 Git ahead/behind 徽章、`Cmd+K` 命令面板与应用内一键无感更新。

### 6. Pure Client / 多 Server 协作模式（家里 · 公司 · 外出笔记本）
- **随时连接任意 Muho Server**：既可以只在笔记本本地单机运行，也可以在家里 Mac Mini、公司主力机或云端开发机上常驻无头 **Muho Server**（`muho serve --headless`，支持通过 `muho server install-service` 生成 launchd / systemd 服务模板）。
- **零端口暴露 SSH 隧道与 Direct 一次性配对**：一条命令通过 SSH 自动签发专属可吊销令牌并建立本地隧道（`muho server add home --ssh-host mac-mini`），也支持通过 Tailscale / HTTPS 粘贴高熵一次性 `muho-pair://` 配对串；丢失设备时可随时吊销令牌并即时踢断其 WebSocket（`4001`）。
- **桌面端多窗口切换与分层断线自愈**：支持单窗切换 Server 或多窗并行打开多个 Server（每个 Server 独立安全回环代理、本机剪贴板/链接路由，并内置 `Cmd/Ctrl+Shift+L` 菜单栏逃生舱一键切回本机）；网络抖动或休眠唤醒时客户端隧道与 PTY WebSocket 携带稳定 `window_id` 自动重连并无缝继承控制权，不干扰远端运行中的 `hc` 终端。

---

## 支持的 Coding Harness

| Harness | 原生 Resume 命令 | 非破坏性集成方式 | Context-Bootstrap 降级 |
| :--- | :--- | :--- | :--- |
| **Codex** | `codex --no-daemon ... resume <session_id>` | `-c` 参数 + 门控 Hook（绝不覆盖 `CODEX_HOME`） | 自动降级 |
| **Claude Code** | `claude --resume <session_id>` | 原生 CLI 参数 + 会话 Hook | 自动降级 |
| **AGY** | `agy --conversation <session_id>` | 原生 CLI 参数 + Mission 级会话隔离 | 自动降级 |
| **Pi** | `pi --session <rollout_path_or_id>` | 原生 CLI 会话绑定 | 自动降级 |
| **Pure Terminal** | 命令重启（`muho terminal restart`） | 直接 PTY 操控（`muho terminal exec` / `read`） | 脱敏终端快照 |

---

## 系统架构

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" alt="Muho 系统架构图" width="100%" />
  </picture>
</div>

---

## 安装方式

### 方式一：桌面客户端（推荐）

**macOS / Linux 一键安装**（自动校验 SHA-256、安装 `Muho.app` 并关联 `muho` CLI，避免 macOS 浏览器隔离弹窗）：

```bash
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

也可以前往 [GitHub Releases](https://github.com/AjaxZhan/muho/releases) 手动下载安装包：

- **macOS (Apple Silicon)**：`muho-desktop-<version>-darwin-arm64.dmg`
- **macOS (Intel)**：`muho-desktop-<version>-darwin-x64.dmg`
- **Linux (x64)**：`muho-desktop-<version>-linux-x64.AppImage`

> **macOS `.dmg` 提示**：本项目暂未购买付费 Apple Developer 公证证书。如通过浏览器下载 `.dmg` 打开时提示「已损坏」，在终端执行一次 `xattr -cr /Applications/Muho.app` 即可（推荐直接使用上方一键安装命令）。安装后在 **设置 → 系统与更新** 中一键升级将自动无感完成，且不中断运行中的 `hc-core` 终端与 Agent 会话。

### 方式二：独立 CLI 与 Daemon 一键安装

在 macOS 或 Linux 上安装独立 `muho` 二进制与 Web UI（内置 SHA-256 完整性校验）：

```bash
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
```

安装完成后启动中心 Daemon：

```bash
muho serve
```

### 方式三：从源码运行

**环境要求**：[Bun](https://bun.sh) `>= 1.2`、[Herdr (`hc`)](https://github.com/AjaxZhan/herdr)（仅体验前端内置 Demo 时可暂不安装），以及本地/远端任意 Coding Harness（`codex`、`claude`、`agy`、`pi`）。

```bash
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install

# 终端 A — 启动 Muho Daemon（默认监听 http://127.0.0.1:3721）
bun run packages/cli/src/bin.ts serve

# 终端 B — 启动 Web 工作台（或运行 `bun run dev:desktop` 启动 Tauri 桌面端）
bun run dev:web
```

---

## 快速开始

5 条命令创建并拉起你的第一个跨机 Mission：

```bash
# 1. 配置全局模型目录（继承本地 Harness 登录态，零凭证存储）
muho models add codex-pro --client codex --model o3 --effort high --desc "复杂架构设计与深度调试"

# 2. （可选）纳管一台远端 SSH GPU/开发服务器
muho machine add gpu-box --via "ssh gpu-box" --install

# 3. 创建 Mission 并添加 Agent 节点
muho mission create demo-proj --name "跨机实验项目" --bg "本地写文档 + 远端跑实验"
muho node add lead -m demo-proj --machine local --workspace "$(pwd)" --client codex --role "项目主控"

# 4. 预览并执行 Reconcile，在 hc-core 中拉起终端
muho reconcile -m demo-proj --dry-run
muho reconcile -m demo-proj --apply

# 5. 查看 Mission 实时状态
muho status -m demo-proj
```

---

## CLI 速查

`muho` 自动根据环境变量（`MUHO_NODE_TOKEN`）区分 **Operator 模式** 与 **受管节点模式**（严格越权隔离），并在进入 Mission 目录时自动推断 `-m <mission_id>`。所有命令均支持 `--json` 输出。

<details open>
<summary><strong>Operator 模式（控制面管理）</strong></summary>

```bash
muho serve [--port 3721] [--host 127.0.0.1] [--headless]          # 启动本地或无头 Muho Server
muho server ls | add | use | rm | info | pair | token | install-service  # 管理多 Server 配置与客户端令牌
muho --server <id> status | mission ls | ...                       # 指定任意远端 Server 执行命令 (-S)
muho daemon status | restart                                       # 管理 Daemon 生命周期
muho update [--check] [--force] [--restart]                        # 从 GitHub Releases 自动升级
muho mission create | ls | show | edit | rm                        # Mission 全生命周期管理（含安全删除）
muho machine ls | add | connect | rename | rm | info               # 管理本地与远端机器
muho skill ls | add | update | sync | rm                           # 跨机全局 Skill 精选同步
muho models ls | add | rm                                          # 管理全局模型目录 ($MUHO_HOME/models.yaml)
muho node add | edit | adopt | ls | rm | resume | attach | archive
muho archive ls | show | restore | rm                              # 跨 Mission 检索、预览与恢复归档会话
muho hc ls | check-update | update | restart                       # 检查与维护 hc-core 运行时
muho reconcile [-m <id>] [--dry-run|--apply]                       # 声明式对账收敛
muho sync [-m <id>] [--push-cli]                                   # 下发远端 Thin Client 与全局 SKILL.md
muho inbox ls [--all] | resolve <item_id> <reply|->                # 处理 Priority Inbox 人工介入请求
```

</details>

<details>
<summary><strong>Operator &amp; 受管节点模式（Agent 协作与调度）</strong></summary>

```bash
muho context                                            # 获取当前 Mission 背景、实时拓扑、模型与自身身份
muho send <to_node> <msg|-> [--urgent] [--expects-reply]# 向 Agent 节点发送状态感知消息
muho delegate <id> --machine <m> --workspace <p> --role <r> --task <prompt|->  # 派生子 Agent 节点
muho spawn-terminal <id> [--workspace <p>|--inherit-workspace] [--cmd <cmd>]   # 派生纯 Terminal 节点
muho terminal read | exec | restart | rm <node_id>      # 操作纯 Terminal 节点
muho ask-human --title <t> --question <q>               # 发起人工决策升级（进入 Priority Inbox）
muho kanban ls | upsert [card_id] ... | schema show     # 操作 1-Card-1-File DAG 看板卡片
muho shared ls | read | write | stage                   # 读写 Mission 共享空间与跨机分发文件
muho session read <node_or_session> [--tail 10]         # 读取标准化对话镜像
muho glossary search | ls | get <term>                  # 检索项目与 Mission 领域词汇表
muho node archive <node_id> [--title ...] [--tag ...]   # 节点自归档或归档子节点会话
```

</details>

完整参数、退出码与 Thin Client 规范请参阅 [docs/architecture/07-cli-spec.md](./docs/architecture/07-cli-spec.md)。

---

## 项目结构

```text
muho/
├── apps/
│   ├── web/                # React 19 + TypeScript + Vite + Tailwind v4 + React Flow 工作台
│   └── desktop/            # Tauri 2 桌面客户端、原生通知与 Daemon Sidecar 打包脚本
├── packages/
│   ├── shared/             # 领域 Zod Schema、AST 级 mission.yaml 补丁工具与消息信封编解码
│   ├── hc-client/          # Herdr (hc-core) Framed 二进制协议客户端、CREDIT 流控与 MockHcClient
│   ├── core/               # 中心 Daemon：Reconciler、DeliveryEngine、Scheduler、RecoveryMonitor、
│   │                       #   SessionArchive、Harness Adapters、Shared/Kanban、TurnDiff、Tunnel、SkillSync
│   └── cli/                # 统一 muho CLI 入口与双模式运行器
├── templates/
│   └── muho-global/        # 全局默认 AGENTS.md 与 muho Agent Skill
├── scripts/
│   ├── install.sh          # macOS / Linux 独立安装脚本（含 SHA-256 校验）
│   └── release.ts          # 原子版本同步、发版前检查与一键打 Tag 脚本
└── docs/
    ├── architecture/       # 模块化活架构文档 (00–07)
    ├── adr/                # 不可变架构决策记录 (ADR-0001–0010)
    ├── diagrams/           # 11 份独立可交互 HTML 架构图
    ├── assets/             # 深浅色自适应矢量架构图 SVG
    ├── flows/              # 端到端业务用例流 (UC-01)
    └── prd/                # 版本化产品需求文档 (v1.0)
```

---

## 文档索引

本项目采用 **活架构文档（Living Specs）+ 版本化 PRD + 不可变 ADR + 可交互图表** 管理设计资产，推荐从 [docs/README.md](./docs/README.md) 开始浏览：

| 类型 | 文档 | 说明 |
| :--- | :--- | :--- |
| **规范与词汇** | [GLOSSARY.md](./GLOSSARY.md) · [AGENTS.md](./AGENTS.md) | 规范领域词汇表、代码 ↔ 设计映射与架构护栏 |
| **需求文档** | [PRD.md](./PRD.md) | Muho v1.0 完整产品需求与验收标准 |
| **系统与数据** | [00-system-overview](./docs/architecture/00-system-overview.md) · [01-domain-and-data](./docs/architecture/01-domain-and-data.md) · [02-hc-bridge-and-reconcile](./docs/architecture/02-hc-bridge-and-reconcile.md) | 系统分层、领域模型、SQLite WAL、`hc-core` 桥接与 Reconcile |
| **通信与 CLI** | [03-comm-mcp-and-tunnel](./docs/architecture/03-comm-mcp-and-tunnel.md) · [07-cli-spec](./docs/architecture/07-cli-spec.md) | 状态感知投递、三模式跨机隧道、CLI 协议与 Thin Client |
| **Harness 与看板** | [04-harness-and-muho-skill](./docs/architecture/04-harness-and-muho-skill.md) · [05-shared-and-kanban](./docs/architecture/05-shared-and-kanban.md) | 多 Harness 适配、防绕过 Hook、共享空间与 DAG 调度 |
| **Web API 与安全** | [06-web-api-and-security](./docs/architecture/06-web-api-and-security.md) | REST/WS 契约、Cookie/CSRF 与 `MUHO_NODE_TOKEN` 隔离 |
| **ADR 与发版** | [docs/adr/](./docs/adr/) · [docs/RELEASING.md](./docs/RELEASING.md) | 10 份已采纳架构决策记录与标准化发版流程 |

---

## 开发与贡献

```bash
bun test               # 运行全部后端/核心/CLI/协议单元测试与集成测试
bun run build          # 全量 TypeScript 类型检查 + Web 工作台生产构建
bun run typecheck      # 仅执行 TypeScript 类型检查
bun run lint           # 使用 Biome 检查代码格式与规范
bun run lint:fix       # 自动修复代码格式与规范问题
bun run build:desktop  # 构建 Tauri 桌面客户端（含 Daemon Sidecar）
```

在提交代码前，请先阅读 [AGENTS.md](./AGENTS.md) 与 [GLOSSARY.md](./GLOSSARY.md)：

1. 严格遵循规范领域词汇与既有 ADR 架构护栏；如需推翻已采纳的架构约束，请先在 `docs/adr/` 中新增替代 ADR。
2. 变更 Schema、RPC 契约或 CLI 命令/参数时，请在同一提交中同步更新 `docs/architecture/`、CLI `--help` 与全局 Skill 模板。
3. 提交 PR 前请确保 `bun test && bun run build && bun run lint` 全部通过。
