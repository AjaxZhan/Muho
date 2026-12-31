# 支持的编程 CLI

Muho 不魔改任何 Agent，也不需要重新配 API Key——你本机或远端装了哪些编程 CLI、登录了什么账号，Muho 就直接用它们跑节点，顺带支持普通 Shell 作为**纯终端节点**。

> [!IMPORTANT]
> 默认情况下，受管 CLI 会以免审批模式启动，防止多 Agent 跑着跑着卡在常规确认弹窗上。请只在可信仓库里使用；需要收紧权限时，可在 `node.agent.config` 里显式设置 `approval_policy`、`permission_mode`、`sandbox` 或 `mode: plan`。

## 支持矩阵

| `--client` | 默认免审批方式 | 原生 Resume | Skill 软链目录 |
| :--- | :--- | :--- | :--- |
| **`codex`**（`0.175+`） | `--yolo` | `codex ... resume <id>` | `~/.agents/skills/<id>` |
| **`claude`**（`2.1+`） | `--dangerously-skip-permissions` | `claude --resume <id>` | `~/.agents/skills/` + `~/.claude/skills/` |
| **`opencode`** | `OPENCODE_PERMISSION='{"*":"allow"}'` | `opencode --session <id>` | `~/.agents/skills/` + `~/.config/opencode/skills/` |
| **`kimi`**（`2.9+`） | `--auto` | `kimi --session <id>` | `~/.agents/skills/` + `~/.kimi-code/skills/` |
| **`agy`**（`1.5+`） | `--dangerously-skip-permissions` | `agy --conversation <id>` | `~/.agents/skills/` + `~/.gemini/config/skills/` |
| **`pi`**（`pi-coding-agent`） | 原生默认免审批 | `pi --session <id_or_path>` | `~/.agents/skills/` + `~/.pi/agent/skills/` |
| **`omp`**（`oh-my-pi`） | `--yolo` | `omp --session <id_or_path>` | `~/.agents/skills/` + `~/.omp/agent/skills/` |
| **`mcode`**（`MiniMax Code`） | `PermissionRequest` Hook（普通确认自动放行，`ordinary_only`） | `mcode --session <id>` | `~/.agents/skills/` + `~/.minimax/skills/` |
| **`none`**（纯终端） | 不适用 | 重启时重跑 `--cmd` | 不适用 |

想看每个 Adapter 的完整启动参数、Hook 注入和防绕过细节，请看 [Harness 适配设计](../../architecture/04-harness-and-muho-skill.md)。

## 绝不弄脏你原有的 CLI 环境

- **不动 `CODEX_HOME`**：Codex 照常读你的 `~/.codex` 登录态和配置；Muho 注入规则和 Hook 时都做非破坏合并，你原本的第三方 Hook 全部保留。
- **限定范围的工作区信任与首条消息门控**：受管启动时，Codex（`-c projects=...`）与 AGY（合并 `--settings`）仅对当前节点工作目录预信任，不改写磁盘配置也不覆盖已显式拒绝的目录；Claude、Kimi、Pi 在启动后仅针对已知且路径/worktree 严格匹配的首次信任菜单自动确认（Pi 仅选本次会话），并在输入框就绪后再投递首条消息。未知弹窗或权限警告一律交给你处理。
- **只在受管终端里生效**：Muho 装进去的 Hook 都会检查 `MUHO_NODE_TOKEN`。你自己平时在终端敲 `codex` 或 `claude` 时，它们直接跳过、零感知。
- **不覆写本地 Skill**：同步全局 Skill 时，如果目标目录里已经有你自己放的同名文件夹，Muho 会跳过并标成 `local_unmanaged`，绝不覆盖。
- **保留登录 Shell 环境**：受管终端经登录 Shell 启动，自动带上你的代理变量、API Key 和 `PATH`。

## 原生 Resume 与跨 CLI 续跑

每个智能体节点和底层原生 `session_id` 严格 1:1 绑定：
- **同机、同 CLI**：`muho node resume` 和 `muho archive restore` 直接走上表的原生恢复命令，历史对话完整接上。无 PTY 附着且空闲满 2 小时的 `codex`、`agy`、`claude` 节点会自动释放进程（显示**已休眠**），点击或发消息时自动原生 `--resume` 唤醒。
- **换机器或换 CLI**：比如把原来在 `gpu1` 用 `codex` 跑的归档恢复到本机改用 `claude`，Muho 会自动退回 **Context-Bootstrap** 模式——开一个新原生会话，把脱敏后的历史摘要和原工作区路径喂进去接着干。

## 模型目录与 CLI 一键升级

常用模型组合可以登记到 `$MUHO_HOME/models.yaml`，建节点或派任务时按代号选用：

```sh
muho models ls
muho models add fast-codex --client codex --model gpt-5.4 --effort low --desc "快速只读核验"
```

在桌面版 / Web 的 **设置 → 系统** 里，可以随时检测本机八大 CLI 有没有新版本、按原安装方式就地升级，并顺手把还在跑旧版的节点无损刷到新版（工作台角落的更新横幅仅提示 Muho 本体更新）。
