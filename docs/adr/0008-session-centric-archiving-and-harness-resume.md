---
status: accepted
date: 2026-12-09
version: v1.0+
diagram: ../diagrams/08-session-archive-and-settings.html
---

# ADR-0008: 会话级归档（只归档会话、不归档节点）与多 Harness 原生 Resume 适配

## 1. 背景与痛点

在科研与工程协作中，用户经常临时启动一个 Agent Node 处理偶发任务（例如“帮导师起草申报书”或“临时排查某个线上脚本”），或者由 ADR-0007 看板自动调度派生出 `lifecycle: ephemeral` 的临时执行节点。任务完成后，用户面临两难：

- **保留节点**：持续占用 `mission.yaml` 节点树与 UI 空间，时间一长拓扑树杂乱不堪；
- **直接删除（`node rm`）**：虽然清爽了拓扑树，但用户下次想续写同一件事情时，必须退回传统方式，去各个机器、各个 Coding Agent（Codex / Claude Code / AGY / Pi）原生 CLI 的历史会话里大海捞针。

同时，Muho 是一层多 Harness 异构控制面，不同 Coding Agent 的会话恢复 CLI 语法互不相同（如 Codex 使用 `codex resume <id>`，Claude Code 使用 `claude --resume <id>`，AGY 使用 `--conversation <id>` 等）。需要一套统一且低侵入的归档与复活机制。

---

## 2. 架构权衡（Considered Options）

| 方案 | 拓扑洁净度 | 历史可找回性 | 跨机/跨 Harness 弹性 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **方案 A：节点级归档**（在 `mission.yaml` 中保留节点并加 `archived: true`） | 差：`mission.yaml` 不断膨胀，Reconciler 每次需过滤大量历史节点 | 中：依赖旧节点 ID 与坐标 | 差：恢复时被旧 `parent` / `tag` / `node_id` 强绑定 | 否决 |
| **方案 B：彻底删除节点，依赖各 Harness 自带历史检索** | 好 | 极差：跨机器、跨工具割裂，违背 Muho 统一控制面定位 | 差 | 否决 |
| **方案 C：会话级归档（只归档会话，不归档节点）+ Adapter 原生 Resume（采纳）** | 极佳：`mission.yaml` 始终仅描述活跃期望拓扑 | 极佳：中心 `archived_sessions` 支持跨 Mission 检索与一键复活 | 好：恢复时按需重建新节点，支持原生 Resume 与上下文降级恢复 | **采纳** |

---

## 3. 核心设计决策

### D1. 解耦“物理节点”与“逻辑会话记忆”

归档的本质是**回收物理节点资源（PTY、`mission.yaml` 槽位、并发配额），但将逻辑会话资产提升为控制面一等可检索记录**：

1. **适用对象**：仅面向 `Agent Node`（`agent !== null`）。`Pure Terminal Node` 无 Agent Session，仅支持关闭或删除。
2. **归档执行流（`muho node archive <node_id>` / Web 节点操作 / `ephemeral` 自动清理）**：
   - **Step 1（确定性捕获）**：若 `session_id` 尚未绑定，先触发 `HarnessAdapter.discoverSessionFallback()`；随后触发 `SessionCollector` 强制增量同步最后一截对话至 `.muho/missions/<id>/sessions/<session_id>.jsonl`；
   - **Step 2（生成归档索引）**：写入 SQLite `archived_sessions` 表（同时落盘可读镜像 `.muho/missions/<id>/sessions/archives/<archive_id>.yaml`），记录用户/自动标题、一句话摘要、标签、原节点与坐标信息；
   - **Step 3（释放活跃节点）**：终止对应 `hc` PTY，从 `mission.yaml` 活跃 `nodes` 中原子移除（保留注释），记录 `node.archived` 审计事件；**绝不修改 `mission.yaml` 堆放归档历史**。

### D2. `archived_sessions` 数据模型（SQLite + 可读 YAML 镜像）

```yaml
archive_id: ARC-20261209-a1b2
mission_id: icse27-rebuttal            # 所属 Mission（支持全局跨 Mission 检索）
title: "导师国家自然基金申报书初稿"
summary: "已完成立项依据与技术路线草稿，产出位于 ~/docs/nsfc-draft.md"
tags: ["proposal", "temporary"]
origin_node_id: proposal_helper
kanban_card_id: null                   # 若源自看板任务则记录 KB-xx
client: agy                            # codex | claude | agy | pi
session_id: "conv_01J..."              # 原生会话标识（未捕获时为 null）
rollout_path: "~/.agy/..."             # 原生会话路径（可选）
mirror_path: "sessions/conv_01J....jsonl"
machine: local                         # 原运行机器（原生 Resume 强相关）
workspace_path: "~/docs/nsfc-2027"
effective_workspace_path: "~/docs/nsfc-2027"
isolation: none                        # none | git-worktree
worktree_preserved: false
model: "gemini-4-neon"
effort: high
resume_mode: native                    # native | snapshot_only
archived_at: "2026-12-09T11:00:00+08:00"
```

### D3. 恢复流（Restore as New Node）与多 Harness 原生 Resume 适配

用户从 **Mission 归档抽屉** 或 **全局设置 → 会话归档搜索** 中找到历史会话并点击“恢复为节点”（或执行 `muho archive restore <archive_id>`）：

1. **重建节点**：弹窗/参数默认预填原 `machine`、`workspace_path`、`client`、`model`、`effort` 与建议新节点 ID（如 `proposal_helper_r1`），允许用户自由重新指定 `parent`、`tag`、甚至挂入当前任意 Mission。
2. **多 Harness 原生 Resume 语法收口于 `HarnessAdapter.buildResumeArgv`**：
   - 上层 Daemon、UI 与 CLI **完全不感知各家 CLI 语法差异**，全部委托 `HarnessAdapter` 生成启动参数：

| Harness (`client`) | `buildResumeArgv` 适配策略 | 备注 |
| :--- | :--- | :--- |
| **`codex`** | `codex --no-daemon ... resume <session_id>` | 已实现（见 `CodexAdapter`），严禁覆盖 `CODEX_HOME`（ADR-0004） |
| **`claude`** | `claude --resume <session_id> ...` | 在原 `effective_workspace_path` 启动以确保命中 `~/.claude/projects/` 会话索引 |
| **`agy`** | `agy --conversation <session_id> ...` | Adapter 支持自定义 `resumeFlag`，同步 `~/.gemini/config/hooks.json` |
| **`pi`** | `pi --session <rollout_path_or_id> ...` | 支持按路径或 ID 续接，使用 `--thinking` 映射 effort |
| **`opencode`** | `opencode --session <session_id> ...` | 通过 `OPENCODE_CONFIG_CONTENT` 注入规则文件，兜底查询 `opencode.db` |
| **`kimi`** | `kimi --session <session_id> ...` | 不与 `--agent-file` 混用，同步 `~/.kimi-code/config.toml` `[[hooks]]`，兜底 `kimi session list --json` + `wire.jsonl` |

3. **双轨降级策略（Context-Bootstrap Fallback）**：
   - 当出现以下任一情况，无法执行原生 CLI Resume 时：
     - 目标 Harness `capabilities.supportsResume === false`；
     - 归档记录为 `resume_mode: snapshot_only`（归档时未能捕获原生 `session_id`）；
     - 原生会话文件已被清理，或用户在恢复时**主动切换了 `machine` 或切换了 `client`**（例如上次用 Codex，本次改用 Claude 继续）；
   - Daemon 自动降级为**上下文引导恢复**：在目标机器新建普通会话，并将 `mirror_path` 的最近若干轮结构化摘要 + 原工作区路径作为首条 `<muho_msg kind="task">` 注入，确保历史永不“打不开”。

### D4. 关键物理约束与防坑护栏

1. **机器与目录强绑定提示**：
   - 原生 Coding Agent 会话文件落在原 `machine` 本机磁盘，且部分工具强依赖原 `cwd`。UI 在恢复弹窗中默认锁定原 `machine` 与 `workspace_path`；用户解锁修改时实时提示“将自动切换为镜像摘要降级恢复（Context-Bootstrap）”。
2. **`git-worktree` 隔离目录处理**：
   - 若被归档节点处于 `isolation: none`（普通目录，如写申报书目录）：归档**绝不删除**工作区文件，仅停 PTY；
   - 若被归档节点处于 `isolation: git-worktree`：归档时先检测是否存在未提交变更，提供选项：
     - **保留 worktree 目录**（默认有未提交改动时推荐，确保原生 Resume 命中同一目录）；
     - **清理 worktree 目录**（标记 `worktree_preserved: false`，下次恢复时自动切回主仓库目录或重建新 worktree，并按需走降级恢复）。
3. **与 ADR-0007 `ephemeral` 临时任务节点联动**：
   - 看板自动调度创建的 `lifecycle: ephemeral` 执行节点，在验收通过且确认无下游 `depends_on` 节点复用后，默认执行**自动归档会话（而非静默销毁）**——既保持拓扑树清爽，又允许用户在未来随时一键复活该任务当时的完整执行上下文。

---

## 4. CLI 与 API 草案

```text
# 归档当前 Mission 中某个活跃 Agent 节点（终止 PTY、保留会话资产、移出活跃节点树）
muho node archive <node_id> [-m <id>] [--title <title>] [--summary <text>] [--tag <t>]... [--drop-worktree]

# 全局或按 Mission 检索归档会话
muho archive ls [-m <id> | --all] [--q <keyword>] [--client codex|claude|agy|pi|opencode|kimi] [--tag <t>]

# 预览归档会话轨迹
muho archive show <archive_id> [--tail 20]

# 基于归档会话重建新节点并按 Harness 语法原生 Resume（或降级恢复）
muho archive restore <archive_id> [--mission <id>] [--node-id <new_id>] [--parent <pid>] \
  [--machine <m>] [--workspace <path>] [--client <c>] [--fallback-bootstrap]
```

REST API 对应新增：
- `POST /api/ui/missions/:id/nodes/:nid/archive`
- `GET /api/ui/archives?mission=<id>&q=<keyword>&client=<c>`
- `GET /api/ui/archives/:archiveId`
- `POST /api/ui/archives/:archiveId/restore`
- `DELETE /api/ui/archives/:archiveId`（彻底清除归档记录）

---

## 5. Consequences & 后续落盘清单

1. `packages/core/src/db/schema.ts` 新增 `archived_sessions` 表及全文/索引字段；
2. `packages/core/src/harnesses/` 补齐 `ClaudeAdapter`、`AgyAdapter`、`PiAdapter` 的 `buildResumeArgv` 实机参数适配与能力探测；
3. Web 工作台在节点悬停菜单增加【归档】按钮（与编辑/删除并列），并在 Orca 风格全局设置界面的【会话归档搜索】页与 Mission 顶栏抽屉提供统一检索与一键恢复入口；
4. 草案确认后同步更新 `docs/architecture/01-domain-and-data.md`、`04-harness-and-muho-skill.md`、`06-web-api-and-security.md`、`07-cli-spec.md` 与 `docs/README.md`。
