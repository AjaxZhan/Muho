---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0004: 严禁覆盖 `CODEX_HOME`，采用 `-c` 与门控 Hook 无损集成 Codex

实测 `codex-cli 0.174.0` 表明，`~/.codex/` 存放了用户登录凭据、自定义 Provider、项目信任配置及 `state_5.sqlite` 会话库。若通过临时目录覆盖 `CODEX_HOME` 隔离配置，会导致登录失效、`codex resume` 跨重启丢失并破坏现有用户配置。我们决定保持 `~/.codex` 完整不动，改用启动参数 `-c` + 环境变量门控 Hook 无损集成。

## Considered Options
- **隔离 `CODEX_HOME=/tmp/muho/...`**：破坏认证、自定义模型配置与持久化会话数据库。
- **直接修改业务仓库的 `AGENTS.md` / `.codex/config.toml`**：污染 Git 工作树与单窗口 Diff 审查。
- **保留 `~/.codex` + `-c` 运行时注入 + 门控 `hooks.json`（采纳）**：通过 `env` 传入 `MUHO_NODE_TOKEN` 与 `~/.muho/bin` 到 `PATH`（供薄客户端 `muho` CLI 自动鉴权，不经 URL 暴露），通过 `-c developer_instructions` 注入规则，通过 `[ -n "${MUHO_NODE_TOKEN-}" ]` 门控合并 `SessionStart` / `PreToolUse` / `Stop` Hook，实现 100% 确定性 `session_id` 捕获且零干扰非受管 Codex。

## Consequences
- 受管 Codex 启动必须携带 `--no-daemon`（`hc` 硬性要求）与 `--dangerously-bypass-hook-trust`（或预先注册 `trusted_hash`）；严格禁网沙箱下需启用 `sandbox_workspace_write.network_access=true` 或通过 SSH `-R` Unix Socket + `--add-dir` 连通中心 Daemon。
- 同步至工作区 `.agents/skills/` 的 Mission 专属 Skill 必须自动写入 `.git/info/exclude`，保证 `git diff` 洁净。
