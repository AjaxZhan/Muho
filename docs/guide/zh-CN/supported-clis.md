# 支持的编程 CLI

Muho 通过统一的 `HarnessAdapter` 抽象层原生接入六大编程 CLI 以及**纯终端节点**——直接复用你本机与远端已有的账号登录，零锁定、不魔改 Agent Loop。

> [!IMPORTANT]
> **安全提示与默认免审批模式**：默认情况下，Muho 会以免审批模式启动受管编程 CLI（例如 Codex 默认 `--yolo`、Claude Code 与 Antigravity 默认 `--dangerously-skip-permissions`、Kimi Code 默认 `--auto`），避免多 Agent 协作卡在常规确认弹窗上。请务必在可信仓库中使用；如需收紧权限，可在 `node.agent.config` 中显式配置 `approval_policy`、`permission_mode`、`sandbox` 或 `mode: plan`。

## 六大编程 CLI 与纯终端适配矩阵

| Harness（`--client`） | 默认免审批方式 | 启动语法摘要 | 原生 Resume 语法 | 规则注入方式 | Skill 软链路径 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`codex`**（`0.175+`） | `--yolo` | `codex --no-daemon --dangerously-bypass-hook-trust --yolo [-c model=...] [-c model_reasoning_effort=...] [--add-dir <sockDir>]` | `codex <flags...> resume <id>` | `-c developer_instructions=...` | `~/.agents/skills/<id>` |
| **`claude`**（`2.1+`） | `--dangerously-skip-permissions` | `claude [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--append-system-prompt <txt>] [--add-dir <sockDir>]` | `claude --resume <id> <flags...>` | `--append-system-prompt` | `~/.agents/skills/<id>` + `~/.claude/skills/<id>` |
| **`opencode`** | `OPENCODE_PERMISSION='{"*":"allow"}'` | `opencode [--model <provider/model>] [--variant <lvl>] [--agent <name>]` | `opencode --session <id> <flags...>` | `OPENCODE_CONFIG_CONTENT={"instructions":[<file>]}` | `~/.agents/skills/<id>` + `~/.config/opencode/skills/<id>` |
| **`kimi`**（`2.9+`） | `--auto` *（Never Ask）* | `kimi [--model <alias>] --auto [--add-dir <sockDir>]` *（推理强度经 `KIMI_MODEL_THINKING_EFFORT` 传入）* | `kimi --session <id> <flags...>` | `SessionStart` Hook（`additionalContext`） | `~/.agents/skills/<id>` + `~/.kimi-code/skills/<id>` |
| **`agy`**（`1.5+`） | `--dangerously-skip-permissions` | `agy [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--add-dir <sockDir>]` | `agy --conversation <id> <flags...>` | `SessionStart` Hook（`injectSteps`） | `~/.agents/skills/<id>` + `~/.gemini/config/skills/<id>` |
| **`pi`**（`pi-coding-agent`） | 原生默认免审批（无独立 flag） | `pi [--model <m>] [--thinking <lvl>] [--append-system-prompt <txt>] [--skill <path>]` | `pi --session <id_or_path> <flags...>` | `--append-system-prompt` | `~/.agents/skills/<id>` + `~/.pi/agent/skills/<id>` |
| **纯终端**（`none`） | 不适用（`agent: null`） | 普通 Shell 或持久化 `--cmd` | 重启时自动重跑 `--cmd` | 无（原始 Shell） | 不适用 |

## 无损集成核心护栏

Muho 严格保护你原有的本机与远端 CLI 环境：

- **绝不覆盖 `CODEX_HOME`**：Codex 直接使用你正常的 `~/.codex` 配置与登录态；Muho 仅通过 `-c developer_instructions=...` 注入协作规范，并以非破坏方式向 `~/.codex/hooks.json` 合并门控 Hook（完整保留你已有的第三方 Hook）。
- **环境变量门控 Hook**：所有受管 `SessionStart` 与 `PreToolUse` Hook 均以 `[ -n "${MUHO_NODE_TOKEN-}" ]` 门控。你在 Muho 之外手工敲 `codex`、`claude`、`agy` 或 `kimi` 时，这些 Hook 会零开销自动放行。
- **防绕过安全护栏**：在受管节点内部，`PreToolUse` Hook 会拦截破坏性的底层 `hc` 命令（`hc send`、`hc run`、`hc keys`、`hc interrupt`、`hc kill`）以及读取 Muho Server 凭据文件（`daemon.json`、`auth.json`、`feishu.json`），同时放行只读 `hc` 探测。
- **登录 Shell 环境重载**：受管节点统一经登录 Shell 包装器启动，自动 `source ~/.zshrc`（或 `~/.bashrc`）加载代理（`http_proxy` / `https_proxy`）、API Key 与 `PATH`，再把 `~/.muho/bin` 置前并以 `exec "$@"` 原地替换为目标 CLI 进程。
- **Skill 零覆盖软链**：同步的全局 Skill 落盘在 `~/.muho/skills/<id>/` 并软链至各已安装 Harness 目录；若目标路径已存在用户自有目录，默认保留并标为 `local_unmanaged`，绝不擅自覆盖。

## 原生 Resume 与 Context-Bootstrap 降级恢复

每个智能体节点严格 1:1 绑定原生 `session_id`（优先由 `SessionStart` Hook 确定性回传，兜底查询各 Harness 专属索引如 `~/.codex/state_5.sqlite` `threads` 或项目 JSONL 日志）。

- **同机、同 CLI 恢复**：`muho node resume` 与 `muho archive restore` 直接使用上表对应的原生恢复命令。
- **跨机器或更换 CLI 恢复**：当你把归档会话恢复到另一台执行机，或从一种 CLI 切换到另一种 CLI（例如从 `codex` 切到 `claude`）时，Muho 会自动启用 **Context-Bootstrap 降级模式**——新建原生会话并注入脱敏后的 `sessions/<session_id>.jsonl` 结构化摘要与原工作区路径，无缝接续上下文。

## 模型目录与一键检测更新

可在 `$MUHO_HOME/models.yaml` 维护全局模型能力目录（直接继承你的原生 Provider 登录态）：

```sh
muho models ls
muho models add fast-codex --client codex --model gpt-5.4 --effort low --desc "快速只读核验"
```

在 **设置 → 系统** 中，还可以一键检测本机六大编程 CLI 的上游新版本、按原有安装方式（`npm` / `pnpm` / `bun` / `brew` / `uv` / 原生安装器）就地升级，并追踪仍跑在旧版本上的在线节点一键无损刷新会话。
