---
version: v1.0
status: draft
implements: [Global, NFR]
related_adrs: [0001, 0002, 0003, 0010, 0011]
diagram: ../diagrams/01-system-architecture.html
---

# 00 · 系统总览与 Monorepo 边界（v1.0）

## 1. 技术栈与实测底座
- **语言与运行时**：TypeScript 全栈 Monorepo（**Bun 1.4+ / Hono / SQLite WAL + Drizzle**）。
- **Web 工作台**：**React 19 + Vite + Tailwind CSS v4 + `@xyflow/react` + `xterm.js`**（已有极简 5 主题交互原型位于 `apps/web/`）。
- **物理执行底座**：原生复用本机实测的 **`hc 0.1.23`（herdr-core, OpenRPC 1.3.2）**，面向 **`codex-cli 0.174.0`** 为首要一等公民，同时抽象支持 `claude`、`agy`、`pi` 及纯 Terminal 节点。
- **统一交互协议（ADR-0006）**：v1.0 不内置 MCP Server；人、Meta Agent 与所有本地/远端执行节点**统一使用 `muho` CLI（纯薄客户端）+ 全局 Muho Skill** 调用中心 Daemon REST API。远端机器无需手动安装 `muho`，由本机 Daemon 经 `hc file.write` 自动下发单文件薄客户端至 `~/.muho/bin/muho` 并注入受管终端 `PATH`。

## 2. 四层职责边界
1. **客户端入口（External Operators — 纯外壳层，ADR-0010 / ADR-0011）**：Muho Desktop（支持单窗口切换与多窗口并行连接多个独立的 `Muho Server`）、浏览器 Web 工作台（坚持**「统筹与直控双轨并存」**：左侧 `LeftRail` 的 Mission 列表与 Node 树永远常驻不隐藏、完整保留用户单独操控任意节点的能力；同时将总控台升级为支持全屏与分屏常驻伴随的 **Global SuperAgent** 原生会话舱，收拢 `@node` 调度、投递追踪与 **Live Attention** 活体待办）、`muho` CLI（`--server/-S` 切换 `Server Profile`），以及打开在 Mission `root_path`（`.muho/missions/<id>/`）的 Meta Agent。客户端不存业务真值、不作跨机同步中介；剪贴板与 `Cmd+Click` URL/本机路径按操作机分流，Desktop 经 `LoopbackProxy` 三重安全门禁与 `ssh -L` / Direct HTTPS 接入目标 `Muho Server`。
2. **Muho Server（单进程控制面 Daemon，`muho serve [--headless]`）**：承载 `Auth Guard`（含可吊销 `client_tokens` 与高熵配对）、`HTTP/WS API（含 Web 端与 /api/agent/* 节点端）`、`SuperAgent Router Runtime`（托管于本机 `hc-core` 的全局常驻 Harness 会话 + 主干提纯 JSONL 流投影 + 保 Prefix Cache 的 `MEMORY.md` 无感轮转与按 ID 历史召回）、`Topology Reconciler`、`Async Delivery Engine`（支持待发撤回）、`Two-Tier Event Gate & Live Attention`（2.5s 防抖 + 状态恢复自动消解 + 受托任务终态 `<muho_event>` 批次回调与 `[SILENT_ACK]` 静默判别）、`Kanban & Shared Engine`、`TunnelManager` 与 `Session Collector`。可本机启动，亦可在常在线 Mac Mini / Linux 服务器上 `--headless` 常驻，供多台电脑共享强一致视图。
3. **存储与控制树**：SQLite WAL（`$MUHO_HOME/muho.db`）作结构化索引与账本主存；`$MUHO_HOME/`（默认 `~/.muho/`）存放极简 `.muho/` 控制树（绝不挂载 FUSE、绝不投影远端业务源码）。
4. **物理运行时（`hc-core`）**：单条 `hc connect` Framed JSON-RPC 长连接统一代理本地与远端机器（如 `gpu-box` / `gpu1.tailnet`）的 PTY、状态流、文件原子写与命令执行。

## 3. Monorepo 目录规划
```text
muho/
├── README.md                    # 项目主页（含简体中文 README.zh-CN.md）
├── LICENSE                      # MIT License
├── AGENTS.md                    # 仓库开发地图与 ADR 红线
├── docs/                        # 全部文档资产（GLOSSARY、PRD、活架构、ADR、图表）
├── apps/
│   ├── desktop/                 # Tauri 2 桌面客户端（推荐主入口）
│   ├── web/                     # Web 工作台（React 19 + Vite + 5 套主题）
│   └── mobile/                  # Flutter + Rust Core 移动端（Beta）
├── crates/
│   └── muho-client-core/        # 跨客户端共享 Rust 核心（配对 / SSH 隧道 / 协议）
├── packages/
│   ├── shared/                  # Zod Schema、TS 类型、AST 保留注释的 mission.yaml 编解码
│   ├── hc-client/               # hc connect Framed JSON-RPC 2.0 + CREDIT 流控 + 监督器
│   ├── core/                    # Reconciler / Delivery / Subscriptions / Harnesses / Kanban / Sync / Tunnel
│   └── cli/                     # 统一 muho CLI（本机运维 + 自动下发至远端的 Thin Client）
└── templates/
    └── muho-global/             # 内置全局 .muho/AGENTS.md 与 .muho/skills/muho/SKILL.md
```

## 4. 关键非功能约束（NFR）
- **零内核依赖**：不依赖 macFUSE / Linux FUSE，macOS Apple Silicon 与 Linux 开箱即用。
- **配置与日志位置**：默认 `MUHO_HOME = ~/.muho`（可通过环境变量或项目级 `.muho/` 覆盖）；`$MUHO_HOME/daemon.json` 与 `auth.json` 强制 `0600` 权限。
- **跨机容错**：远端机器断开或 2FA 过期标为 `machine_offline` 而非 `stopped`，暂停投递与镜像并在 Inbox 提示 `hc machine login`；`hc connect` 断连自动指数退避重连。
