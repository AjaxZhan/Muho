---
version: v1.0
status: draft
implements: [FR-04, FR-06]
related_adrs: [0001, 0004, 0006, 0009, 0011, 0015]
diagram: ../diagrams/05-harness-adapter-class.html
---

# 04 · 多 Harness 适配、无损 Codex 集成与全局 Muho Skill（v1.0）

## 1. 统一 `HarnessAdapter` 抽象

Windows 本机保留原生 PATH 分隔符和盘符，优先直接执行 Harness 的 `.exe`。需要 POSIX 工具的 Git 操作和 npm 脚本通过 Git for Windows 的 Bash 运行。受管节点通过 `MUHO_BIN_DIR\muho.cmd` 回连，本机 Hook 使用 PowerShell 检查节点令牌，再经标准输入转交 JSON。Windows 本机 Skill 目录用 junction。远端 POSIX 执行机使用目标机的 PATH 和 shell。
由于 v1.0 采用统一 `muho` 薄客户端 CLI（见 [ADR-0006](../adr/0006-unified-cli-over-mcp-in-v1.md)），**所有 Harness 均无需维护各自脆弱的 MCP 配置注入**，只需按需适配启动参数、规则注入、Skill 路径、Hooks 与会话捕获。目前已完整接入八大 Coding Harness（`CodexAdapter`、`ClaudeAdapter`、`AgyAdapter`、`PiAdapter`、`OpenCodeAdapter`、`KimiAdapter`、`OmpAdapter`、`McodeAdapter`）以及纯终端 `TerminalAdapter`（`agent: null`），跨层元数据统一收敛至 `packages/shared/src/harnesses.ts`：

```ts
export interface HarnessAdapter {
  readonly client: 'codex' | 'claude' | 'agy' | 'pi' | 'opencode' | 'kimi' | 'omp' | 'mcode' | 'terminal';
  readonly capabilities: {
    emitsOsc7501: boolean;
    supportsHooks: boolean;
    supportsDeterministicSessionId: boolean;
    supportsResume: boolean;
    supportsDeveloperInstructions: boolean;
  };
  prepareRemoteAssets(ctx: NodeLaunchContext, hc: HcClient): Promise<PreparedAssets>;
  buildLaunchArgv(ctx: NodeLaunchContext, assets: PreparedAssets): { argv: string[]; env: Record<string, string> };
  buildResumeArgv(ctx: NodeLaunchContext, sessionId: string, assets: PreparedAssets): { argv: string[]; env: Record<string, string> };
  discoverSessionFallback(ctx: NodeLaunchContext, hc: HcClient): Promise<{ sessionId: string; logPath: string } | null>;
  normalizeSessionTurns(rawJsonl: string, tailTurns: number): NormalizedTurn[];
}
```

## 2. Codex 无损集成规范（实测 `codex-cli 0.174.0`，严禁覆盖 `CODEX_HOME`）
1. **必带 `--no-daemon`**：避免命令逃逸出 `hc` 控制。新开和恢复会话时，若启动目录为绝对路径，额外传入 `--cd <workspace>`，使 Codex 的工作根目录与 `terminal.run.cwd` 一致。
2. **薄客户端与环境注入**：
   - `prepareRemoteAssets` 经 `hc file.write` 将零依赖 `muho` 薄客户端同步至远端 `~/.muho/bin/muho`（按 SHA-256 差量更新）。
   - `terminal.run` 注入环境变量：`PATH="$HOME/.muho/bin:$PATH"`、`MUHO_NODE_TOKEN`、`MUHO_MISSION`、`MUHO_NODE`、`MUHO_HUB_URL`（或 `MUHO_HUB_SOCK`）。
   - **严格禁网沙箱兼容**：按需传入 `-c sandbox_workspace_write.network_access=true`，或当隧道采用 Unix Socket（`/tmp/muho-<m>/hub.sock`）时通过 `--add-dir /tmp/muho-<m>` 在不开 TCP 网络的情况下穿透沙箱。
   - 按 `node.agent.config` 注入 `-c model=...`、`-c model_reasoning_effort=...`。
3. **无损规则与 Skill 同步（不污染业务仓库）**：
   - 将 `.muho/AGENTS.md` + `missions/<id>/AGENTS.md` + 极简节点身份头拼接，经 `-c developer_instructions=<toml_str>` 注入（跨上下文压缩留存）。
   - 统一通过 `SkillSyncService`（ADR-0009，见下文 §5）按 `tree_hash` 两段式差量同步全局精选 Skill（含内置 `muho`）至远端 `~/.muho/skills/<id>/` 并软链至 `~/.agents/skills/<id>` 与各已安装 Harness 目录（兼容降级为单文件 `SKILL.md` 同步）。
4. **门控 Hooks 与确定性 `session_id` 捕获**：
   - 非破坏式合并至 `~/.codex/hooks.json`（保留用户已有第三方 Hook），全量以 `[ -n "${MUHO_NODE_TOKEN-}" ]` 门控，受管启动带 `--dangerously-bypass-hook-trust`。
   - **`SessionStart` Hook** 读取 stdin JSON 的 `session_id` + `transcript_path` 通过薄客户端回传 Daemon，由主会话判定逻辑核验后绑定。按已确认 ID 查询 `~/.codex/state_5.sqlite` `threads` 表（**绝不用无 `cwd` 的 `session_index.jsonl`**）。
5. **会话行级镜像（`line_offset`）**：由于 `hc file.read` 仅支持 1-based 行偏移，控制面在 `turn` 递增或 30s 心跳时循环调 `hc file.read(on, remote_path, offset: line_offset, limit: 500)` 追加至 `.muho/missions/<id>/sessions/<session_id>.jsonl` 并脱敏。

### 受管启动与工作区信任

- 新开和恢复 Codex 时，`-c` 的单个参数为 `projects={"/absolute/workspace"={trust_level="trusted"}}`。路径编码在 TOML 值里，点与等号均为普通字符。只传实际工作目录。用户配置已拒绝该目录或其上级、读取失败或无法解析时，保留原生流程。屏幕上的 Folder access 和 Open restricted 由用户处理。
- AGY 的 `--settings` 会替换 `trustedWorkspaces` 数组。启动时合并原有目录和当前工作目录，保留磁盘上的用户配置。隧道 socket 目录只用作 `--add-dir`。
- 受管节点、Operator 与 Router 仅在启动后 120 秒内、首回合前处理已知菜单。每次移动焦点和确认都重新核对当前终端、进程、启动代次、完整模板与路径。未知菜单、权限警告及身份不明时留给用户。停止、替换或归档会撤销探针。
- Claude 和 Kimi 的工作树菜单可能持久信任主仓库。仅当节点明确配置该仓库为 Git worktree 的源目录，且 Git 登记的主仓库和工作树都匹配时，才可确认仓库范围。Claude 若显示 Opened from 还须匹配工作树。Pi 只选 `Trust (this session only)`。
- 普通投递与 Router 在首条消息发送前核对启动屏幕。Kimi 的信任菜单消失且出现空输入框和上下文用量后才可投递。

## 3. 防绕过三道防线与双层协议分离（SuperAgent Router vs 静默 Worker，ADR-0011）
1. **双层认知层（严防过度通信与主会话退化）**：
   - **受管 Worker 节点协议（极简 `.muho/AGENTS.md` < 18 行 + `.muho/skills/muho/SKILL.md`）**：确立 **Artifact & Kanban First（产物与看板优先、沉默是金）**——常规推进直接落盘产物并更新 `shared/kanban/`，回合结束直接静默待命；仅在模糊决策需人类拍板（调 `muho ask-human`）、被显式要求回复（`reply != "none"`）或无看板跟踪的子任务最终交付单条摘要时才发信；严格按 `<muho_msg>` 的 `relation` 区分权威指令与子节点汇报，`reply="none"` 严禁礼貌性回复。
   - **全局 SuperAgent Router 协议（`$MUHO_HOME/superagent/AGENTS.md` + `MEMORY.md`）**：SuperAgent 独立运行于 `$MUHO_HOME/superagent/`（无 `MUHO_NODE_TOKEN`），遵循四条 Router 铁律：① **按机动性划定执行边界**（1–2 步只读快查与状态咨询直接秒回以省去交接损耗；凡修改业务仓库代码、跨多文件搜查排障、跑构建测试或长耗时工作一律异步派发给目标 Mission `Agent Node`）；② **先静默拉取后精准推送**（结合 `[ui_focus: mission=... active_node=...]` 指针优先用 `status / session read / terminal read / kanban ls` 查清事实，非下达新任务不调 `muho send`）；③ **单周期只追加保 Prefix Token Cache + 按 ID 双层链式召回**（单 Epoch 内不篡改 CLI 历史前缀，跨 Epoch 自动按来源与 Mission 召回对话，保留 `MEMORY.md` 的长期笔记，另可通过 `muho superagent history` 与 `muho session read` 按 ID 召回历史细节）；④ **有分寸的主动交付**（收到 `<muho_event>` 受托终态回调后静默核验，需交付/请示时输出简明结论，无需打扰时回复 `[SILENT_ACK]` 静默折叠）。
   - **逐条关联（ADR-0015）**：Server 在启动和恢复时追加 Router 规则，已有自定义 `AGENTS.md` 同样生效。每个动作按当前输入的 `entry_id` 指定来源。对用户输入以 `[reply_to=<entry_id>]` 开头回答，对回调使用 `[reply_to=<event_id>]` 并逐项核验。多项独立回复各自另起一行，共同回复使用逗号分隔 ID。Server 在存入时间线前去掉标签，按原消息归属折叠 `[SILENT_ACK]`。
2. **协议层**：`no_notify: true` 关闭 `hc` 裸通知；所有 `muho` CLI 响应保持精炼并附紧凑 `[muho_state]` 抗压缩提示；Server 增量监听 SuperAgent 底层本地 Harness JSONL 日志，默认在前端**折叠中间冗长 Agent Loop 为单行轨迹胶囊**，主视觉流仅呈现结论与内联交互卡片（同时保留 `>_` 底层原始 PTY 逃生舱）。
3. **确定性 Hooks 层**：
   - **命令感知 `PreToolUse` Hook**：解析命令 token，精准阻断 `hc (send|run|keys|interrupt|kill)`、`herdr-app do` 以及受管节点读取 `$MUHO_HOME/daemon.json` / `auth.json` 控制面凭据（提示改用 `muho` CLI），**显式放行只读探测命令**（`hc exec`、`hc file read`、`hc ls`、`hc get`、`hc read`、`hc machine ls`）；本机与远端受管节点启动时均自动非破坏式合并安装门控 Hooks。
   - **移除催报 `Stop` Hook（ADR-0011）**：不再在 `Stop` Hook 中因节点回合结束未发消息而注入催报提醒，避免强制唤醒与无效乒乓消息。

### 3.1 飞书回传边界（ADR-0015）

飞书输入在 `ui_focus` 携带不透明的 `source`，沿同来源和引用链核对上下文。Router 只给面向用户的结论加 `[reply_to=…]`，分渠道答复。Server 对转录中匹配原批次的显式回答记录 `meta.explicit_answer`。Harness 明确标注的中间消息、工具调用和推理回退文本排除在外。仅由单项批次推断出的关联保留在工作台。受管节点的 `ask-human` 标题、问题与选项可能回传，应只包含决策必要信息。Server 自行读取 `feishu.json`，PreToolUse 拦截受管节点读取该文件。

## 4. 八大 Harness 启动、免审批默认参数、Hooks、Skill 与原生 Resume 适配矩阵（ADR-0008）

默认情况下，Muho 为所有受管 Agent 节点开启**免审批（No-Approval）模式**（除非在 `node.agent.config` 中显式指定受限的 `approval_policy` / `permission_mode` / `sandbox` / `mode: plan`）：

| Harness (`client`) | 默认免审批方式 | 启动语法 (`buildLaunchArgv`) | 原生 Resume 语法 (`buildResumeArgv`) | 规则注入方式 | Skill 同步路径 | Hooks 与会话兜底发现 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`codex`** (`0.175+`) | `--yolo` | `codex --no-daemon [--cd <workspace>] [-c projects=<table>] --dangerously-bypass-hook-trust --yolo [-c model=...] [-c model_reasoning_effort=...] [-c developer_instructions=...] [--add-dir <sockDir>]` | `codex <flags...> resume <id>` | `-c developer_instructions=...` | `~/.agents/skills/muho/SKILL.md` | `~/.codex/hooks.json`；兜底 `~/.codex/state_5.sqlite` `threads` |
| **`claude`** (`2.1+`) | `--dangerously-skip-permissions` | `claude [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--append-system-prompt <txt>] [--add-dir <sockDir>]` | `claude --resume <id> <flags...>` | `--append-system-prompt` | `~/.agents/skills/muho/SKILL.md` + `~/.claude/skills/muho/SKILL.md` | `~/.claude/settings.json`（`hooks` 字段）；兜底 `~/.claude/projects/<encoded-cwd>/*.jsonl` |
| **`agy`** (`1.5+`) | `--dangerously-skip-permissions` | `agy [--settings <json>] [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--add-dir <sockDir>]`（模型名已带 `-low/-medium/-high/-xhigh` 后缀时不重复传 `--effort`） | `agy --conversation <id> <flags...>` | `SessionStart` Hook 返回 protojson `injectSteps` | `~/.agents/skills/muho/SKILL.md` + `~/.gemini/config/skills/muho/SKILL.md` | `~/.gemini/config/hooks.json`（`"muho"` 键，camelCase protojson）；比对 `rootConversationId`，旧版按 ID 核验转录首轮及原生库父子关系 |
| **`pi`** (`pi-coding-agent`) | 原生默认免审批（无独立 flag） | `pi [--model <m>] [--thinking <lvl>] [--append-system-prompt <txt>] [--skill <path>]` | `pi --session <id_or_path> <flags...>` | `--append-system-prompt` | `~/.agents/skills/muho/SKILL.md` + `~/.pi/agent/skills/muho/SKILL.md` | 受管启动及恢复均传入 `--extension`，按 ID 补查 `~/.pi/agent/sessions/--<encoded-cwd>--/*.jsonl` |
| **`opencode`** | `OPENCODE_PERMISSION='{"*":"allow"}'` | `opencode [--model <provider/model>] [--variant <lvl>] [--agent <name>]`（附带 `OPENCODE_PERMISSION`） | `opencode --session <id> <flags...>` | `OPENCODE_CONFIG_CONTENT={"instructions":[<file>]}` | `~/.agents/skills/muho/SKILL.md` + `~/.config/opencode/skills/muho/SKILL.md` | 通过 `OPENCODE_TUI_CONFIG` 加载 TUI 插件，核验 `~/.local/share/opencode/opencode.db` / `opencode session list --format json` |
| **`kimi`** (`2.9+`) | `--auto`（Never Ask；`--yolo` 为 Ask When Needed） | `kimi [--model <alias>] --auto [--add-dir <sockDir>]`（推理强度经环境变量 `KIMI_MODEL_THINKING_EFFORT=<lvl>` 传入，不传 `--effort` 与 `--skills-dir`） | `kimi --session <id> <flags...>`（不与 `--agent-file` 混用） | `SessionStart` Hook 返回 `hookSpecificOutput.additionalContext` | `~/.agents/skills/muho/SKILL.md` + `~/.kimi-code/skills/muho/SKILL.md` | `~/.kimi-code/config.toml` `[[hooks]]` 区块（`kimi doctor` 校验通过）；兜底 `kimi session list --cwd <dir> --json` + `agents/main/wire.jsonl` |
| **`omp`** (`oh-my-pi`, 实测 `19.8.15`) | `--yolo`（限制模式如 `ask`/`on-request`/`manual` 显式映射为 `--approval-mode always-ask`；未知策略快速失败） | `omp [--session-id <uuid>] --allow-home [--model <m>] [--thinking <lvl>] --yolo [--append-system-prompt <txt>] [--skill <path>] [--add-dir <sockDir>] [--hook <hookPath>]` | `omp --session <id_or_path> <flags...>` | `--append-system-prompt` | `~/.agents/skills/muho/SKILL.md` + `~/.omp/agent/skills/muho/SKILL.md` | 零侵入 `--hook ~/.muho/runtime/omp-muho-hook.js`（监听 `session_start`/`session_switch`/`session_branch`/`tool_call`，不改写 `~/.omp/agent/config.yml`）；兜底按 OMP 严格根目录优先级、三作用域编码、头部 `cwd` 精确校验与前 10 行扫描 `type:"session"`（兼容首行定宽 `title` 槽位） |
| **`mcode`** (`MiniMax Code`, 实测 `0.9.3`) | 每节点 `muho-mcode-hook` shim 派发 `PermissionRequest` Hook（覆盖普通确认 `ordinary_only`；高风险或显式拒绝规则仍需原生确认；`ask`/`on-request`/`manual` 保持交互确认，未知策略快速失败） | `mcode [--model <provider/model>] [--append-system-prompt-file <path>]`（默认发射 OSC 7501 `app=mcode`，关闭 `tui.programStatus` 时不阻塞投递） | `mcode --session <id> <flags...>` | `--append-system-prompt-file` | `~/.agents/skills/muho/SKILL.md` + `~/.minimax/skills/muho/SKILL.md` | 无损合并 `<dataDir>/hooks.json`（保留既有停用状态，仅通过 `PATH` 中的每次启动私有 `0700` `muho-mcode-hook` 派发 `SessionStart`、`PreToolUse(*)`（fail-closed 拦截命令与 `$MUHO_HOME` 敏感文件读写，覆盖直接调用与 PTC 子调用）、`PermissionRequest(*)`，绕过 `safeHookEnvironment` 对 `MUHO_*` 的过滤且不写入密钥）；忽略临时 `minimax-plugin-hooks/transcripts/*.compatible.jsonl` 投影，经 `<dataDir>/v2/sqlite/runtime-state.sqlite` 绑定永久 `v2/sessions/<relativeDir>/messages.jsonl` |

- 当跨机/换客户端恢复或缺少原生 `session_id` 时，统一降级为 **Context-Bootstrap Fallback**（新建会话并注入 `sessions/<session_id>.jsonl` 结构化摘要与原路径）。
- **登录 Shell 环境重载（`.zshrc` / `.bashrc`）**：所有受管 Agent 节点与全局总控终端在 `hc terminal.run` 启动/重启时统一经 `wrapArgvWithShellProfile` 包装为登录 Shell，先 `source ~/.zshrc`（或 `~/.bashrc`）刷新代理（`http_proxy`/`https_proxy`）、API Key 与 `PATH`，再把 `MUHO_BIN_DIR` 重新置前并以 `exec "$@"` 原地替换为目标 Harness 进程（不残留多余父 Shell 进程，不干扰 `hc-core` 状态识别）。
- 全局 `skills/muho/SKILL.md` 内置《任务卡片编写规范》（ADR-0007），规范任意 Agent 帮用户新建看板卡片时的 `complexity / t_machine / t_workspace / depends_on / acceptance_type / acceptance_criteria / lifecycle` 填写标准。

### 4.1 受管 Agent Node 的主会话

`SessionBindingService` 处理主会话选择、冲突、旧记录核验和路径补查。每次新建 PTY 时分配 `MUHO_LAUNCH_ID`，Server 重启并接回存活 PTY 时使用原标识。Hook 仍需节点令牌。终端状态仍来自 hc-core。内建子代理、独立团队成员和仅查看子线程均无权替换主会话。

| 来源 | 使用的证据 |
| --- | --- |
| Codex、Claude Code、Kimi | 会话级 Hook 上报来自受管进程。排除明确的子代理、团队事件、Claude 子目录和 Kimi 非 main 日志。Codex 查库排除 subagent 及其他内部来源 |
| Antigravity | `conversationId` 与 `rootConversationId` 一致。旧版缺失根 ID 时，仅重查上报的候选 ID，主会话证据可来自原生父字段或首个真实用户回合。继承的 Node Identity 不足以证明归属 |
| OMP | 主会话启动、成功切换与分支。结合父记录、嵌套目录和任务标记排除内部会话，保留用户主动创建的同级 fork |
| Pi | 在受管 TUI 监听 `session_start` 的原因、前一文件与当前 SessionManager。新会话尚无文件时先清空旧目标，文件写入后上报 ID |
| OpenCode | TUI 路由和会话元数据共同确认当前根会话。首页等待新 ID，子视图暂停自动投递，返回主视图后恢复。支持仅有 ID 的会话 |
| MiniMax Code | SessionStart 经启动实例专用脚本传回。排除临时投影，按精确 ID 查询永久记录并检查父会话 |

同一次启动的事件串行处理。Pi、OpenCode、OMP 的前台报告携带单调序号，失败后有限重试，重复和过期序号无效。只有报告成功切换时才换绑。后台查询只按确定的 ID 补路径，重启和归档禁止把目录最新记录当作恢复目标。PID 和原生元数据缺失时，进程来源判别能力受限。旧进程的扩展升级在下一次受管启动生效。

Server 启动时检查旧绑定，恢复和归档前再次核验已知子记录。跨节点抢占、已识别子记录和显式子视图会暂停自动投递。版本变化使旧确认和在途读取失效。没有可恢复 ID 时保留快照归档能力。全局 Router 沿用独立的 Operator 身份和批次关联。

## 5. 顶层设备管理与全局 Skill 两段式跨机同步（ADR-0009）

全局 Skill 同步脱离单个 Mission，归属顶层 **设备（Machines）** 基础设施域，采用**主节点精选权威库 → 设备级缓存 → 设备内 Harness 目录软链**的两段式单向同步架构：

1. **权威源与精选纳管（`$MUHO_HOME/skills/` + `registry.yaml`）**：
   - 仅托管系统内置 `muho` 与用户显式添加的精选 Skill（绝不自动全量同步本机存量 Skill）；
   - **Git 仓库导入**：主节点浅克隆至临时目录并自动扫描仓库内全部 `SKILL.md`（支持 `skills/<name>/SKILL.md` 等子目录结构，如 `cathrynlavery/diagram-design`），仅提取所选 Skill 子目录（剔除 `.git`）；远端设备无需 GitHub 鉴权或代理；
   - **本机精选导入**：用户手动勾选本机候选项后**整目录纯复制到 `$MUHO_HOME/skills/<id>/`**，绝不替换或改动用户原始目录；
   - **统一收口**：内置 `muho` Skill 与用户导入 Skill 走同一套 `SkillSyncService`，不再在 `HarnessAdapter` 中硬编码常量同步。
2. **Stage 1（跨机差量分发 → `<machine>:~/.muho/skills/<id>/`）**：
   - `local` 设备直接复用 `$MUHO_HOME/skills/<id>/`（零拷贝）；
   - 远端设备通过单次 `hc machine.exec` 批量校验 `.muho-meta.json` 中的 `tree_hash`：未变更则 0 字节跳过；有变更时主节点打包 `tar.gz` 经 `hc file.write` 推送并在远端原子解压替换（防 tar-slip 校验 + 默认 50 MB 单包保护）。
3. **Stage 2（设备内 Harness 软链映射与零侵入护栏）**：
   - 对目标设备上 `~/.agents/skills` 及已安装的 Harness 专属目录（`~/.claude/skills`、`~/.gemini/config/skills`、`~/.pi/agent/skills`、`~/.config/opencode/skills`、`~/.kimi-code/skills`、`~/.omp/agent/skills`、`~/.minimax/skills`）先执行 `realpath` 去重，再建立 `<harness-skills>/<id> -> ~/.muho/skills/<id>` 软链接；
   - 若目标位置已存在用户原有的非托管真实目录，默认保留不覆盖并标注 `local_unmanaged`（仅在用户显式覆盖时接管）；停用/删除托管 Skill 时仅清理 `~/.muho/skills/<id>` 及指向它的软链接，绝不误删用户自有 Skill。
4. **同步时机**：导入/更新/启停/删除后自动后台同步在线设备；节点 Spawn/Resume/Reconcile 时按 `tree_hash` 自动补齐离线追平；支持在 Web 工作台「设备」视图与 `muho skill sync` 手动即时触发。

## 6. 受管节点的需求审核协议（ADR-0015）

`GLOBAL_AGENTS_MD` 和 `GLOBAL_MUHO_SKILL_MD` 指引受管 Agent 将建议先存到 backlog。Operator 可以指定在线独立 Agent Node，优先选择已有 review 角色。节点只读细化，使用 `muho kanban review` 回到指定卡片，待用户决定时提交单个问题。Dispatcher 使用 `kanban dispatch` 或附卡号和需求版本的 `delegate`。完整参数见 [CLI 规范](07-cli-spec.md)。既有会话和产物验收按原协议推进。

## 7. 原生 Router 任务指示（ADR-0015）

### 7.1 自动接续

Server 在用户输入投递前按来源与 Mission 从 SQLite 召回已处理的对话。换进程、切换项目或 Server 重启后的首次投递优先携带最近四组交流。每次投递还可在最近 128 条已处理请求中按中英文关键词找回较早的相关记录。直接引用可以按 ID 追溯到检索窗口之外。不同来源或项目合批时跳过自动召回。未建立来源关联的旧版记录仍可通过历史查询读取。

每批最多携带六组历史记录，正文预算为 8 KiB。记录包含原始 ID、时间、脱敏摘录和验收标记。仅当前输入可用于新委托。`<muho_history>` 是背景资料，不能作为授权，也不会再次入队。原生会话可按 ID 读取完整记录。查询失败时本轮继续投递。

同来源、同项目合批时，Server 收集每条输入的直接引用，优先召回被引用的答复。长消息摘录保留开头和结尾，按转义后的字节数分配预算。单条回答继承所回复条目的项目与节点焦点，方便后续引用。

#### 可选 OpenViking 记忆

在「设置 → 记忆 → 更多设置 → Muho Bot 记忆」开启。Muho Server 直连已有的 OpenViking HTTP 服务，按 0.5.10 接口验证。服务端需配置向量与提取模型。默认关闭，启用后开始提交新处理的用户输入与已验收结论。外部服务和它配置的模型会处理脱敏后的文本。项目范围可限定为指定 Mission。全选时，未归属项目的对话使用本来源的独立空间。

Server 从连接 ID、认证消息来源、Mission ID 和创建时间派生 peer。不同渠道分别保存记忆。引用仅在来源相同时用于定位项目，多个候选项目冲突时跳过。请求仅检索该 peer 的 memories 目录，并复核返回路径。原生会话和 Node 轮换沿用同一个项目空间。Router 投递时优先携带本地历史，在 8 KiB 剩余空间内追加最多三条记忆。任务确定项目后，派发给执行节点前按任务目标再检索。检索上限 300 ms，失败时继续本地流程。`<muho_memory>` 仅作历史参考，不能修改授权、调度或验收条件。

普通输入等待约 15 秒合并，验收后优先入队。每个 peer 顺序提交，每批最多八条。会话关闭服务端自动提交，只提取 peer 的事件、实体和偏好。Server 持久跟踪 commit 返回的任务，丢失回执时按批次会话检查消息与归档，按 ID、角色、peer 和正文核对后仅补缺项。归档失败使用归档摘要核对后重试。关闭或修改连接会中止在途请求。同步完成代表归档任务结束，实际提取数量取决于模型。

#### 执行机 OpenViking 插件

「设置 → 记忆」支持在所选执行机检测与安装 ov、OpenViking Server 和官方记忆插件。Codex 通过插件清单与 TOML 启用标志检测，Claude Code 通过原生插件列表检测，其他受支持的 Agent 通过插件目录或 Hook 登记检测安装。实际 Hook 加载与信任状态以 Agent 为准。首次接入按 Agent、连接和跨会话示例引导。用户选择 Agent 并点击安装后，按检测结果将所缺插件和 CLI 一起交给 OpenViking 官方安装器，允许它补齐依赖。安装中断时重新检测，保留可用组件。可选火山引擎托管连接、自定义地址或在所选机器部署。安装服务端后由用户在执行机运行 `openviking-server init`、`doctor`、启动服务。接入使用执行机自己的 ov 用户配置。新建连接由用户指定目标机器与地址并显式激活。

默认沿用插件配置。选择按 Mission 或共享模式后，Server 在准备新启动和恢复的受管 Agent 环境时注入 `OPENVIKING_PEER_ID` 与 `OPENVIKING_RECALL_PEER_SCOPE=actor`，保留个人记忆。只有支持相应环境变量的插件可应用策略。自定义凭据来源、项目配置或第三方插件版本可能影响解析。过滤开关在进程环境中设置 `OPENVIKING_CAPTURE_FILTERS` 和 `OPENVIKING_RECALL_QUERY_FILTERS`，按开头的 Muho 信封或批次前缀跳过整条输入，包括批次内转交的用户消息。仅用户输入模式关闭助手和工具回显采集。过滤可避免节点间转述混入记忆，适用于自动采集与查询，主动工具调用另行处理。Bot 仍通过原始用户条目和验收流程写入。受管模式下 Router、关闭模式以及名单外节点请求插件跳过自动处理。纯 Terminal 和已经运行的进程保持原环境。

### 7.2 会话轮换

默认每完成 40 个前台对话批次，在终端空闲、队列已排空时切换会话。计数与处理结果同时持久化，工具旁白和后台回调不单独计数。切换会话、停止后恢复均可从上述记录续接。全局 `MEMORY.md` 保留人工维护的长期笔记，自动轮换期间不会被截断或追加聊天摘录。

### 7.3 委派与验收

启动或恢复 Router 时，Server 在原有 AGENTS.md 外追加任务指示。原生 Harness 负责理解语义、区分查询与委托、确认工作范围、选择项目和推荐相关节点。前台优先用一两次只读查询核对。明确且可验证的委托通过 `muho superagent task route -` 异步执行。回复指向原输入，任务回调验收后使用带事件 ID 的静默确认。相同交付物续办时按原会话、归档原生恢复、镜像交接的顺序保留上下文。
