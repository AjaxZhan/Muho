# 架构设计与 ADR

Muho 坚持清晰克制的架构边界，让跨机器多 Agent 协作在高并发、弱网与异构 CLI 环境下依然稳定、可观测、可审计且零厂商锁定。

![Muho 三层架构：纯客户端连接到 Muho Server，Muho Server 经 Herdr Core 调度各执行机](../../assets/architecture-zh-CN-dark.svg)

## 严格无环三层架构

1. **Layer 1 · 纯客户端（`apps/desktop`、`apps/web`、`packages/cli`、`apps/mobile`、飞书）**：
   - 绝不存储权威 Mission 状态，仅保存连接书签（`$MUHO_HOME/servers.yaml` 中的 `Server Profile`）。
   - 桌面端为每个连接中的 Muho Server 分配独立 `LoopbackProxy` 端口（`47200–48199`），强制校验 `Host`、`Origin` 与端口专属 Cookie，彻底阻断 CSWSH 与跨端口 Cookie 串泄。
2. **Layer 2 · Muho Server（`packages/core`、`muho serve`）**：
   - 基于 Bun + Hono + SQLite WAL + Drizzle 的单进程控制面，统一承载拓扑 Reconcile、异步状态感知投递、两档事件门禁与 Live Attention、DAG 看板调度、TunnelManager、会话镜像以及全局常驻 SuperAgent Router。
   - Web/桌面端采用 `HttpOnly; SameSite=Strict` 会话 Cookie 或可吊销 `client_token`；受管节点统一使用最小权限 `MUHO_NODE_TOKEN`。
3. **Layer 3 · 执行机（`packages/hc-client`、`hc-core`）**：
   - 下行通过单条 Framed JSON-RPC + `CREDIT` 流控长连接驱动 **Herdr Core（`hc-core`）**，托管本机与远端 PTY、原生 5 态事件、文件读写与命令执行。
   - 上行通过自动推送的零依赖 POSIX `muho` 薄客户端（`~/.muho/bin/muho`），经三模式自适应隧道（`direct` / `ssh-reverse` TCP 或 Unix Socket / `hc-relay`）回连控制面。

## 核心工程原则

- **原生复用 `hc-core`，绝不引入 ACP**：直接驱动现有编程 CLI，完整保留原生能力与用户登录态。
- **零 FUSE、零跨机源码投影**：保留每台执行机的原生本地磁盘速度，经 `.muho/` 与 `muho shared` 共享上下文。
- **无损接入现有工具链**：绝不覆盖 `CODEX_HOME`，绝不静默误杀孤立终端，绝不覆盖用户自有本地 Skill 与第三方 Hook。
- **统一薄客户端 CLI 替代内置 MCP**：人、Meta Agent 与远端 Worker 统一通过可审计的 `muho` CLI 与中心 REST API 交互。
- **保缓存 SuperAgent 与零幽灵 Live Attention**：单周期只追加保护 Prefix Cache；运行态阻塞经 `2.5s` 防抖确认并在恢复瞬间自动消解。

## 活架构设计文档（`docs/architecture/`）

Muho 将以下活文档与代码同步维护，作为各子系统的权威设计真值：

| 文档 | 覆盖范围 |
| :--- | :--- |
| [`00-system-overview.md`](../../architecture/00-system-overview.md) | 技术栈、Monorepo 目录边界、三层架构与非功能约束 |
| [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) | 领域模型、`.muho/` 控制树与 SQLite Drizzle 表结构 |
| [`02-hc-bridge-and-reconcile.md`](../../architecture/02-hc-bridge-and-reconcile.md) | `hc-core` Framed JSON-RPC + CREDIT 流控、六态 Reconcile、收编与 Turn Diff |
| [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) | 状态感知投递、`<muho_msg>`/`<muho_inbox>`、三模式回连隧道、Live Attention 与飞书私聊 |
| [`04-harness-and-muho-skill.md`](../../architecture/04-harness-and-muho-skill.md) | 六大 CLI + 纯终端 `HarnessAdapter` 矩阵、防绕过 Hook、Skill 同步与 Router 召回 |
| [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md) | `shared/` 沙箱、单卡单文件 DAG 看板、乐观锁、开工前独立审核与自动调度 |
| [`06-web-api-and-security.md`](../../architecture/06-web-api-and-security.md) | REST & WebSocket 契约、防 CSWSH、LoopbackProxy、只读文件浏览器与端口转发 |
| [`07-cli-spec.md`](../../architecture/07-cli-spec.md) | 统一 `muho` CLI 完整语法、双模式鉴权、错误码与 Thin Client 契约 |

## 架构决策记录（`docs/adr/`）

所有关键技术取舍均以只追加、不篡改的 ADR 归档：

| ADR | 核心决策 |
| :--- | :--- |
| [ADR-0001](../../adr/0001-hc-core-native-no-acp.md) | 原生复用 `hc-core` 与统一 `muho` CLI，不引入 ACP 协议层 |
| [ADR-0002](../../adr/0002-minimal-muho-tree-no-fuse.md) | 采用极简 `.muho/` 本地控制树，不实现跨机 FUSE 或源码投影 |
| [ADR-0003](../../adr/0003-flat-node-tree-and-1to1-session.md) | 采用扁平 `nodes` 节点树、1:1 Session 绑定并原生支持纯 Terminal 节点 |
| [ADR-0004](../../adr/0004-codex-non-destructive-injection.md) | 严禁覆盖 `CODEX_HOME`，采用 `-c` 与门控 Hook 无损集成 Codex |
| [ADR-0005](../../adr/0005-three-mode-remote-mcp-transport.md) | 跨机控制面回连采用三模式自适应传输（Direct / SSH 反向隧道 / `hc-relay`） |
| [ADR-0006](../../adr/0006-unified-cli-over-mcp-in-v1.md) | v1.0 统一使用 `muho` CLI（自动下发薄客户端 → 中心 Server），不内置 MCP Server |
| [ADR-0007](../../adr/0007-mission-kanban-dispatcher-and-recovery.md) | Mission 级看板自动调度、常驻 `dispatcher_node`、全局模型目录与断网自愈 |
| [ADR-0008](../../adr/0008-session-centric-archiving-and-harness-resume.md) | 会话级归档（只归档会话、不归档节点）与多 Harness 原生 Resume 适配 |
| [ADR-0009](../../adr/0009-device-management-and-global-skill-sync.md) | 顶层设备管理域（Machines）与跨机全局 Skill 精选同步机制 |
| [ADR-0010](../../adr/0010-client-server-multi-server.md) | 纯 Client / Server 分层与多 Muho Server 切换架构 |
| [ADR-0011](../../adr/0011-global-superagent-router-and-quiet-comm.md) | 全局常驻 SuperAgent 总控架构、静默优先通信与活体待办（Live Attention） |
| [ADR-0012](../../adr/0012-mission-read-only-files-viewer.md) | Mission 只读文件浏览器（Files Viewer）与跨机文本 / Markdown 预览 |
| [ADR-0013](../../adr/0013-mobile-app-flutter-rust-core.md) | Muho Mobile 移动端客户端架构（Flutter + 共享 Rust Core） |
| [ADR-0014](../../adr/0014-client-port-forwarding.md) | 客户端端口转发（Client Port Forwarding）与多 Server 安全隔离架构 |
| [ADR-0015](../../adr/0015-superagent-task-routing-and-requirements-review.md) | v1.2.0 Muho Bot 按任务委派、需求审核与飞书私聊 |

延伸阅读：[领域词汇表](../../GLOSSARY.md) 与 [工程教训与避坑手册](../../LESSONS_LEARNED.md)。
