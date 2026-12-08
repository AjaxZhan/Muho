---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0002: 采用极简 `.muho/` 本地控制树，不实现跨机 FUSE 或远端源码投影

为让多机多目录协作具备“1 个 Mission = 1 个文件夹”的清爽心智模型，我们决定 `.muho/` 只存放跨机共享的小体量控制面资产与账本（`AGENTS.md`、`skills/`、`mission.yaml`、`sessions/`、`shared/`），远端业务代码与数据目录仅在 `mission.yaml` 中记录路径指针，需要时通过 `hc` 按需读取实时真值，不采用 FUSE 挂载，也不维护 `_TREE.txt` / `_LATEST.diff` 本地源码投影。

## Considered Options
- **双向 FUSE 挂载远端工作区**：macOS（Apple Silicon）下 macFUSE 需降低系统安全策略，FUSE-T 在文件锁/断网僵死上脆弱，且 Coding Agent 的 `rg`/`git status` 会触发数千次跨网 RPC 并导致“机器失明”（在本地误跑远端 Conda 脚本）。
- **本地维护远端 `_TREE.txt` / `_LATEST.diff` 静态投影**：既然 `hc exec` 原生可毫秒级读取远端实时真值，额外维护静态投影只会引入同步复杂度与缓存过期问题。
- **极简 `.muho/` 控制树 + 按需 `hc` 真值 + `muho shared` CLI 沙箱读写（采纳）**：零内核扩展、零大文件带宽浪费、Agent 明确感知机器边界。

## Consequences
- 远端节点无法直接本地打开 Hub 上的 `shared/`，统一通过自动下发的 `muho shared ls/read/write/stage` 薄客户端命令访问共享区（大文件按需经 `hc` 分片投送）。
