---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0005: 跨机控制面回连采用三模式自适应传输（Direct / SSH 反向隧道 / `hc-relay`）

Muho Control Plane Daemon 默认运行在用户本机（常处于公司内网或 NAT 之后），而远端算力节点（如仅支持出站 SSH 的 `gpu-box`）往往无法主动反向发起 TCP 连接访问本机 `127.0.0.1:3721`。我们决定为远端 `muho` 薄客户端回连中心 Daemon REST API 实现三模式自适应传输，由 `TunnelManager` 根据 `hc machine.list()` 属性自动选择。

## Considered Options
- **要求用户全员部署 Tailscale / 公网域名**：对仅开放出站 SSH 的内网算力节点不可用，直接阻断核心远端实验场景。
- **每台远端机独立部署一套 Muho Server + 多主同步**：复杂度暴增，引入分布式账本冲突。
- **单 Hub + 三模式自适应传输（采纳）**：
  1. **Direct**：Tailscale 或可达局域网直连中心 Daemon URL；
  2. **SSH Reverse Tunnel（SSH 机器默认）**：Daemon 托管 `ssh -NT -R` 反向隧道（支持 TCP `127.0.0.1:<rport>` 或 **Unix Domain Socket** `/tmp/muho-<m>.sock` 穿透严格禁网沙箱），零防火墙暴露且端到端加密；
  3. **`hc-relay`（兜底）**：针对 `--via` 非标准传输或禁转发主机，远端 `muho` 薄客户端借 `hc` `doc.set` + `events.subscribe` 中继请求。

## Consequences
- `TunnelManager` 需与 `MachineHealthManager` 联动：当远端机器进入 `needs_login` 时暂停隧道保活并在 Priority Inbox 提示 `hc machine login`，重连后自动重建反向隧道。
