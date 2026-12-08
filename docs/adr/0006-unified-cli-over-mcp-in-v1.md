---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0006: v1.0 全部统一使用 `muho` CLI（薄客户端 → 中心 Daemon），不内置 MCP Server

Muho 需同时兼容 Codex、Claude Code、AGY、Pi 等多种 CLI Coding Harness，并让人类、打开在 Mission `root_path` 的 Meta Agent 与内部执行节点协同工作。我们决定在 v1.0 阶段**取消内置 MCP Server**，全部统一通过 **`muho` CLI（纯薄客户端，自动读取环境变量并调用中心 Daemon REST API）+ 全局 Muho Skill** 完成通信、委托、看板与共享区读写。

## Considered Options
- **内置 Streamable HTTP MCP Server**：不同 Harness 的 MCP 注入方式、Bearer 鉴权与长连接重连行为差异大，兼容成本高；且每轮附带十余个工具 JSON Schema 消耗额外 Token，人与 Agent 也需维护 CLI + MCP 两套心智模型。
- **统一 `muho` CLI 薄客户端 + 中心 Daemon REST API（采纳）**：所有 Harness 原生具备 Shell 能力，零适配成本全通吃；人、Meta Agent、内部节点共用唯一一套命令；远端机器无需手动安装或部署 Bun/SQLite，由本机 Daemon 经 `hc file.write` 自动下发轻量单文件客户端至 `~/.muho/bin/muho` 并注入受管终端 `PATH`。

## Consequences
- **Codex 严格禁网沙箱适配**：因为 CLI 在 Shell 沙箱内执行，需在受管节点开启 `sandbox_workspace_write.network_access=true`，或通过 `ssh -R` 转发 **Unix Domain Socket**（配合 `--add-dir`）在不开 TCP 网络的情况下穿透沙箱。
- **面向未来零返工**：所有业务逻辑沉淀在中心 Daemon 的 REST API 中；后续若要推出 Harness 官方插件形态或第三方 MCP 聚合网关，只需在 REST API 之上薄包一层 MCP 即可，无需改动内核。
