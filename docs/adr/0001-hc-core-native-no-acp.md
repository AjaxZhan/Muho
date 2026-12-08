---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0001: 原生复用 `hc-core` 与统一 `muho` CLI，不引入 ACP 协议层

Muho 需要统一管理多台机器上的 Codex、Claude Code、AGY、Pi 及纯终端窗口，且核心红线是不侵入任何 Harness 的原生 `agent-loop`。我们决定直接复用本机已验证的 `hc-core`（OpenRPC 1.3.2，自带跨机 PTY、`terminal.attach`、`events.subscribe`、`file.write`、`machine.exec`）作为物理执行层，语义协作全部走统一 **`muho` CLI（薄客户端 → 中心 Daemon REST API）+ 全局 Skill + Hooks**（见 ADR-0006），不引入 ACP（Agent Client Protocol）。

## Considered Options
- **引入 ACP 作为统一客户端协议**：要求每个 Harness 适配 ACP 或自建易碎的桥接层，且容易接管/破坏原生 TUI 与新特性，也无法覆盖纯 Terminal 节点。
- **原生 `hc-core` + 统一 `muho` CLI（采纳）**：任何能在 PTY 中运行的 CLI 工具零改造即可纳管，人类随时可 `hc attach` 接管现场。

## Consequences
- 跨机状态感知依赖 `hc-core` 的 OSC 7501 状态回报与 `turn` 计数；不发射 OSC 7501 的普通程序退化为纯 Terminal 或通过显式 `muho ask-human` CLI 命令请求人工介入。
- 创建节点时必须向 `hc` 传入 `no_notify: true`，关闭 `hc` 自身的裸文本父通知，确保全部父子通信经由中心 Muho Daemon 落盘审计。
