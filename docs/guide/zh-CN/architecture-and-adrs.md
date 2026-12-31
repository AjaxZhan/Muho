# 架构设计与 ADR

Muho 的结构刻意保持简单、无环：客户端不做状态存储，单进程 Server 管全部真值，底层借 `hc-core` 托管原生终端，不造轮子也不碰用户原有环境。

![Muho 三层架构：纯客户端连接到 Muho Server，Muho Server 经 Herdr Core 调度各执行机](../../assets/architecture-zh-CN-dark.svg)

## 三层边界与硬原则

1. **Layer 1 · 纯客户端（桌面版 / Web / CLI / 飞书 / 移动端）**：只存连接书签（`servers.yaml`），不存权威业务状态；桌面端为每台 Server 分配隔离的本机回环代理，避免多端串话。
2. **Layer 2 · Muho Server（`muho serve`）**：Bun + Hono + SQLite 单进程控制面，统一管 Reconcile、排队投递、Live Attention、DAG 看板、会话镜像与 Muho Bot。
3. **Layer 3 · 执行机（`hc-core`）**：下行驱动本机与远端 PTY、状态事件与文件读写；上行靠自动推送的零依赖 `muho` 薄客户端经三模式隧道回连。

几条绝不妥协的底线：
- **原生复用 `hc-core`，不引 ACP**；**零 FUSE**，每台机器跑满本地硬盘速度。
- **无损接入**：不动 `CODEX_HOME`，不静默误杀孤立终端，不覆写用户自有 Skill 和 Hook。
- **统一薄 CLI 替代内置 MCP**；**保缓存 Muho Bot** + **零幽灵 Live Attention**。

## 活架构文档（`docs/architecture/`）

这些文档随代码同步更新，需要深挖协议、表结构或安全细节时直接看这里：

| 文档 | 内容 |
| :--- | :--- |
| [`00-system-overview.md`](../../architecture/00-system-overview.md) | 技术栈、目录边界、三层架构与约束 |
| [`01-domain-and-data.md`](../../architecture/01-domain-and-data.md) | 领域模型、`.muho/` 目录与 SQLite 表结构 |
| [`02-hc-bridge-and-reconcile.md`](../../architecture/02-hc-bridge-and-reconcile.md) | `hc-core` 桥接、六态 Reconcile、收编与 Turn Diff |
| [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) | 状态感知投递、`<muho_inbox>`、三模式隧道、Live Attention 与飞书 |
| [`04-harness-and-muho-skill.md`](../../architecture/04-harness-and-muho-skill.md) | 八大 CLI + 纯终端适配矩阵、工作区信任、防绕过 Hook、Skill 同步与 Router 召回 |
| [`05-shared-and-kanban.md`](../../architecture/05-shared-and-kanban.md) | `shared/` 沙箱、单卡单文件看板、开工前审核与自动调度 |
| [`06-web-api-and-security.md`](../../architecture/06-web-api-and-security.md) | REST / WS 契约、鉴权隔离、只读文件浏览器与端口转发 |
| [`07-cli-spec.md`](../../architecture/07-cli-spec.md) | 统一 `muho` CLI 完整语法、权限边界与薄客户端契约 |
| [`08-overleaf-olcli-adapter.md`](../../architecture/08-overleaf-olcli-adapter.md) | 科研论文运行时适配、版本受控同步、沙箱 LaTeX 编译与远端执行机 Worker |

## 架构决策记录（`docs/adr/`）

| ADR | 关键决策 |
| :--- | :--- |
| [ADR-0001](../../adr/0001-hc-core-native-no-acp.md) | 原生复用 `hc-core` 与 `muho` CLI，不引入 ACP |
| [ADR-0002](../../adr/0002-minimal-muho-tree-no-fuse.md) | 极简 `.muho/` 控制树，不搞跨机 FUSE 或源码投影 |
| [ADR-0003](../../adr/0003-flat-node-tree-and-1to1-session.md) | 扁平节点树、1:1 会话绑定与纯终端节点 |
| [ADR-0004](../../adr/0004-codex-non-destructive-injection.md) | 严禁覆盖 `CODEX_HOME`，用 `-c` 与门控 Hook 无损集成 Codex |
| [ADR-0005](../../adr/0005-three-mode-remote-mcp-transport.md) | 跨机回连三模式自适应传输（Direct / SSH 反向隧道 / `hc-relay`） |
| [ADR-0006](../../adr/0006-unified-cli-over-mcp-in-v1.md) | 统一用 `muho` CLI 替代内置 MCP Server |
| [ADR-0007](../../adr/0007-mission-kanban-dispatcher-and-recovery.md) | 看板自动调度、常驻 `dispatcher_node`、模型目录与断网自愈 |
| [ADR-0008](../../adr/0008-session-centric-archiving-and-harness-resume.md) | 会话级归档（只归档会话、不归档节点）与多 Harness 原生 Resume |
| [ADR-0009](../../adr/0009-device-management-and-global-skill-sync.md) | 顶层设备管理域与跨机全局 Skill 精选同步 |
| [ADR-0010](../../adr/0010-client-server-multi-server.md) | 纯 Client / Server 分层与多 Muho Server 切换 |
| [ADR-0011](../../adr/0011-global-superagent-router-and-quiet-comm.md) | 全局常驻 SuperAgent 总控、静默优先通信与 Live Attention |
| [ADR-0012](../../adr/0012-mission-read-only-files-viewer.md) | Mission 只读文件浏览器与跨机预览 |
| [ADR-0013](../../adr/0013-mobile-app-flutter-rust-core.md) | Muho Mobile 移动端客户端架构 |
| [ADR-0014](../../adr/0014-client-port-forwarding.md) | 客户端端口转发与多 Server 隔离 |
| [ADR-0015](../../adr/0015-superagent-task-routing-and-requirements-review.md) | Muho Bot 按任务委派、开工前审核与飞书私聊 |

延伸阅读：[领域词汇表](../../GLOSSARY.md) · [工程教训与避坑手册](../../LESSONS_LEARNED.md)。
