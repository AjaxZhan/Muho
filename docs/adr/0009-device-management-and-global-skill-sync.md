---
status: accepted
date: 2026-12-09
version: v1.0+
---

# ADR-0009: 顶层设备管理域（Machines）与跨机全局 Skill 精选同步机制

## 1. 背景与痛点

Muho 的核心差异化场景是**跨机多智能体协作**（例如本地 Mac 负责规划/写作，远端 Linux/GPU 服务器负责构建与实验）。在真实使用中，我们遇到两个紧密关联的基础设施缺口：

1. **多机 Skill 环境漂移（痛点 P7 深化）**：
   - 用户经常在 GitHub 发现优秀 Skill（例如 `git@github.com:cathrynlavery/diagram-design.git`），或者希望把自己本机最核心的 1–2 个 Skill 同步到第二台机器的所有 Coding Harness（Codex / Claude Code / AGY / Pi / OpenCode / Kimi Code）中调用；
   - 目前 Muho 仅硬编码同步单文件 `skills/muho/SKILL.md`，不支持多文件 Skill 资源包（例如 `diagram-design` 位于子目录 `skills/diagram-design/`，包含 `SKILL.md` + `assets/` + `references/` + `scripts/` 共 339 个文件、约 6.17 MB），且远端 GPU 机器常缺乏 GitHub SSH Key 或外网代理，无法直接从 GitHub 拉取；
   - 同时，用户本机可能已有几十个存量 Skill，并不需要全部同步——只需要一个**轻量、精选、主节点单向分发**的同步机制。
2. **缺乏独立的顶层「设备（Machines）」管理域**：
   - 目前机器列表只零散出现在设置页和节点创建弹窗中，不成体系；
   - 跨机 Skill 同步本质上属于**设备级基础设施能力**，而非绑定在某个特定 Mission 上；
   - 后续 Muho 还将继续承接**多机指定文件/目录同步、GPU 显卡显存与利用率监测、内存/CPU/温度监控与在线状态检测**等能力，使 Muho 真正成为完整的多机协作工作台。因此需要提前确立顶层「设备」架构域与模块化边界，避免将基础设施能力塞进 `Mission` 或 `Settings`。

本 ADR 严格遵守既有护栏（ADR-0001 ~ ADR-0008）：不覆盖 `CODEX_HOME`、不引入 FUSE、不引入 MCP Server、所有写操作经中心 Daemon 鉴权并受 Operator 权限约束。

---

## 2. 架构权衡（Considered Options）

### 2.1 功能归属：Mission vs 设置页 vs 顶层「设备」域

| 方案 | 与业务解耦度 | 未来扩展性（文件同步 / GPU / 内存监控） | 结论 |
| :--- | :--- | :--- | :--- |
| **方案 A：挂在每个 Mission 下（`missions/<id>/skills/`）** | 差：同一台机器跨 Mission 重复配置，心智负担重 | 差：硬件监控与通用文件同步无法归属单一 Mission | 否决（Mission 专属 Skill 暂不纳入本期） |
| **方案 B：全部塞在「设置 → 规则与 Skill」内** | 中 | 差：设置页仅适合低频配置，不适合承载多机实时状态、同步运维与未来遥测面板 | 否决 |
| **方案 C：新增顶层「设备（Machines）」管理域（采纳）** | 极佳：全局 Skill 同步与 Mission 彻底解耦 | 极佳：一期承接设备概览 + Skill 同步，后续自然演进文件同步与硬件遥测 | **采纳** |

### 2.2 纳管范围与本机导入策略

| 维度 | 否决方案 | 采纳方案 |
| :--- | :--- | :--- |
| **本机 Skill 纳管范围** | 自动全量接管/同步本机 `~/.agents/skills/` 全部 Skill（噪声大、易误推不需要的本地实验 Skill） | **显式精选纳管**：仅同步用户主动添加/勾选的 Skill（默认含内置 `muho`） |
| **本机已有 Skill 导入方式** | 导入后把用户原目录（如 `~/skills/<name>`）替换为指向 `~/.muho/skills/<name>` 的反向软链接（具侵入性，删除托管项易误伤原目录） | **纯复制入库（零侵入）**：整目录复制到 `$MUHO_HOME/skills/<name>/`，**完全不动用户原目录** |

### 2.3 跨机传输与 Harness 分发方式

| 方案 | 针对 `diagram-design`（339 文件 / 6.2 MB）表现 | 远端依赖 | 结论 |
| :--- | :--- | :--- | :--- |
| **逐文件 `hc file.write` 校验+写入** | 约 678 次串行 RPC/机器，极慢且易超时 | 仅 `hc` | 否决 |
| **在远端机器直接执行 `git clone`** | 快 | 强依赖远端 `git`、GitHub SSH Key 与外网代理（科研内网 GPU 机器普遍不可用） | 否决 |
| **主节点拉取 + `tree_hash` 差量 + `tar.gz` 经 `hc` 推送 + 设备内 Harness 目录软链（采纳）** | 1 次探测 RPC；无变更 0 字节跳过；有变更打包压缩后（通常 < 1 MB）经 `hc` 原子解压，设备内 O(1) 软链映射到各 Harness | 仅依赖 `hc` 与远端基础 POSIX `tar` | **采纳** |

---

## 3. 核心设计决策

### D1. 顶层「设备（Machines）」架构域与分阶段演进路线

- **术语映射**：遵循 `GLOSSARY.md` 既有坐标术语，**中文 UI 统一称「设备」**，代码、REST API 与 CLI 统一沿用 **`machine`**（与 `hc.machine`、`hc machine ls`、`t_machine` 保持一致）。
- **顶层导航位置**：在 Web 工作台 `LeftRail` 顶部导航新增与「总控台」「全部 Missions」平级的一等入口 **「设备」**（展示在线/总设备数角标）。
- **后端模块化边界**（便于后续平滑演进而不重构）：
  - `packages/core/src/machines/machine-service.ts`：设备域聚合入口（整合 `hc.machineList()`、主节点识别、活跃 Muho 节点统计、已安装 Harness 探测、Skill 同步摘要）；
  - `packages/core/src/skills/skill-registry.ts`：主节点权威库 `$MUHO_HOME/skills/` 与 `registry.yaml` 管理、Git 扫描导入/更新、本机精选纯复制导入、`tree_hash` 计算；
  - `packages/core/src/skills/skill-sync.ts`：两段式跨机同步与设备内 Harness 映射引擎。
- **演进路线边界**：
  - **Phase 1（本期范围）**：`设备概览`（机器列表、在线态、已安装 Harness、活跃节点数、Skill 同步健康度与单机一键同步）+ `Skill 同步`（精选权威库导入、管理与跨设备同步）。
  - **Phase 2（后续演进，架构与 UI 预留扩展位，本期不堆空壳）**：多机指定目录/文件同步（`machines/file-sync.ts`）、设备硬件遥测监测（`machines/telemetry.ts`：GPU 显存/利用率/温度、CPU/内存占用与离线/异常告警）。

### D2. 主节点权威库（`$MUHO_HOME/skills/` + `registry.yaml`）与三种导入源

主节点 `$MUHO_HOME/skills/` 作为全局精选 Skill 的**唯一权威源（Single Source of Truth）**：

```text
$MUHO_HOME/skills/
├── registry.yaml                   # 托管清单与元数据（原子写回）
├── muho/                           # 系统内置协作 Skill（builtin: true，不可删除，可编辑）
│   └── SKILL.md
└── diagram-design/                 # 用户导入的 Skill 完整目录包（不含 .git/）
    ├── SKILL.md
    ├── assets/
    ├── references/
    └── scripts/
```

`registry.yaml` 规范：

```yaml
version: 1
skills:
  - id: muho
    name: muho
    description: Cross-machine multi-agent coordination protocol using the unified muho CLI.
    builtin: true
    enabled: true
    source:
      type: builtin                 # builtin | git | local_copy | manual
    file_count: 1
    total_bytes: 4120
    tree_hash: "<sha256>"
    target_machines: all            # "all" | string[]（默认 all，支持按需指定设备子集）
    updated_at: "2026-12-09T23:00:00+08:00"

  - id: diagram-design
    name: diagram-design
    description: Create branded architecture, flowchart, sequence...
    builtin: false
    enabled: true
    source:
      type: git
      repo_url: "git@github.com:cathrynlavery/diagram-design.git"
      subpath: "skills/diagram-design"
      ref: "main"
      commit: "28471cd234817497e551aac4bbbdd4120ea800ef"
    file_count: 339
    total_bytes: 6168113
    tree_hash: "<sha256>"
    target_machines: all
    updated_at: "2026-12-09T23:10:00+08:00"
```

#### 三种导入入口
1. **Git 仓库导入（核心路径）**：
   - 支持 SSH（`git@github.com:owner/repo.git`）、HTTPS（`https://github.com/owner/repo`）及简写 `owner/repo`；
   - **两步预检 → 确认导入**：主节点在临时目录执行 `git clone --depth 1`（复用主节点 SSH Key / 代理），自动扫描所有 `SKILL.md`（优先识别根目录、`skills/*/SKILL.md`、`.agents/skills/*/SKILL.md` 及常见子目录，最大遍历深度受控），解析 YAML frontmatter 的 `name` / `description`、文件数与体积；
   - 仅提取所选 Skill 子目录（剔除 `.git` 及无关仓库文件）拷入 `$MUHO_HOME/skills/<id>/` 并计算 `tree_hash`；支持后续一键「拉取更新」。
2. **本机精选纯复制导入**：
   - 扫描本机常见 Skill 目录（`~/.agents/skills/`、`~/.claude/skills/`、`~/.gemini/config/skills/`、`~/.pi/agent/skills/`、`~/.config/opencode/skills/`、`~/.kimi-code/skills/`，按 `realpath` 去重）并排除已纳入 Muho 托管的项，列出候选清单；
   - 用户手动勾选 1–N 个核心 Skill（或自定义本机目录路径）后，**直接整目录复制到 `$MUHO_HOME/skills/<id>/`**，**绝不修改或替换用户原始目录**。
3. **新建空白 Skill**：
   - 输入名称与 `SKILL.md` 内容直接落盘至 `$MUHO_HOME/skills/<id>/SKILL.md`。

> **内置 `muho` Skill 收口**：将原本在 `harnesses/index.ts` 中硬编码常量同步的 `GLOBAL_MUHO_SKILL_MD` 与 `server.ts` 中单独维护的 `syncLocalMuhoSkill()` 统一收口到 `SkillSyncService`，消除双轨维护与“编辑后未同步到远端”的隐患。

### D3. 两段式跨机同步协议与零侵入安全护栏

同步严格采用 **主节点单向推送（Hub → Device Cache → Harness Symlinks）**：

```text
主节点权威库:  $MUHO_HOME/skills/<id>/
      │
      │  Stage 1（跨机差量分发）
      │  - local 设备：直接复用 $MUHO_HOME/skills/<id>/（零拷贝）
      │  - 远端设备：1 次 hc machine.exec 批量校验 ~/.muho/skills/*/.muho-meta.json
      │    * tree_hash 一致 → 跳过（0 字节传输）
      │    * tree_hash 变更 → 主节点 tar.gz 打包 → hc file.write 写入远端临时包 → 原子解压替换
      ▼
设备级缓存:    <machine>:~/.muho/skills/<id>/  (+ .muho-meta.json)
      │
      │  Stage 2（设备内 Harness 映射）
      │  - 对目标设备已安装的 Harness 目录按 realpath 去重后建立 O(1) 目录软链接
      ▼
  ├── ~/.agents/skills/<id>          -> ~/.muho/skills/<id>   (公共规范 & Codex，必同步)
  ├── ~/.claude/skills/<id>          -> ~/.muho/skills/<id>   (若 ~/.claude 存在且 realpath 不重复)
  ├── ~/.gemini/config/skills/<id>   -> ~/.muho/skills/<id>   (若 ~/.gemini/config 存在且 realpath 不重复)
  ├── ~/.pi/agent/skills/<id>        -> ~/.muho/skills/<id>   (若 ~/.pi/agent 存在且 realpath 不重复)
  ├── ~/.config/opencode/skills/<id> -> ~/.muho/skills/<id>   (若 ~/.config/opencode 存在且 realpath 不重复)
  └── ~/.kimi-code/skills/<id>       -> ~/.muho/skills/<id>   (若 ~/.kimi-code 存在且 realpath 不重复)
```

#### 强制安全与防误删护栏
1. **`realpath` 去重**：兼容用户已将多个 Harness 目录软链至同一公共目录（例如本机 `~/.agents/skills -> ~/skills` 且 `~/.claude/skills -> ~/skills`）的真实配置，解析规范父目录后去重，绝不重复写入或自冲突。
2. **绝不覆盖非托管真实目录**：若目标 Harness 目录下已存在同名**真实目录**（非指向 `~/.muho/skills/<id>` 的软链接，例如用户从本机复制导入的原始 Skill 目录），**默认跳过保留原目录**，在同步结果中记录状态 `local_unmanaged`（本机已有/保留原目录），仅当用户显式发起 `force: true`（覆盖接管）时才替换为托管链接。
3. **安全清理边界**：停用或删除托管 Skill 时，仅移除目标设备 `~/.muho/skills/<id>/` 以及**解析目标指向 `~/.muho/skills/<id>` 的软链接**，绝不删除任何用户自建的真实目录或其他未纳管的 Skill。
4. **单包传输安全**：
   - `tree_hash` 按相对路径排序拼接文件相对路径 + 文件内容 SHA-256 计算，确保确定性；
   - 打包与解压强制拒绝包含 `..`、绝对路径或逃逸出 Skill 根目录的软链接（防 tar-slip）；
   - 设置合理单 Skill 体积上限保护（默认 50 MB，超限时前端/CLI 明确告警拒绝，防止误把大型代码库当 Skill 推送）。

### D4. 同步触发时机与离线设备追平

1. **事件自动触发**：新增导入、拉取更新、编辑 `SKILL.md`、启停开关或删除托管 Skill 后，后台异步向所有在线 `hc` 设备执行增量同步并广播 WebSocket 状态更新。
2. **节点生命周期兜底**：每次节点 `Spawn` / `Resume` / `Reconcile` 调用 `prepareCommonRemoteAssets` 时，自动对目标机器触发一次轻量化哈希校验与按需补齐（原本离线的设备在重新上线并启动节点时自动追平，无需人工干预）。
3. **显式手动触发**：Web 工作台（全量同步 / 单设备同步）与 `muho skill sync` 随时可手动触发并实时返回每台设备 × 每个 Harness 的明细结果。
4. **运行态生效预期**：文件与软链接落盘即刻生效；已在运行中的 Agent 会话若在启动时缓存了 Skill 清单，需在新建或 Resume 会话时加载新增 Skill（UI 给温和提示）。

### D5. Web 工作台 UI 规范

1. **`LeftRail`**：顶部新增「设备」一等导航项（展开态带在线数角标，折叠态配服务器图标）。
2. **`MachinesView`（双 Tab，沿用 Orca 极简视觉与 `ConsoleHeader` 48px 顶栏）**：
   - **Tab 1 · 设备概览**：展示所有设备卡片（`local` 标注「主节点 · Hub」，远端标注连接态），含已安装 Harness 标签、活跃节点数、Skill 同步计数、单机「同步」与「详情」操作；卡片结构为后续 GPU/内存/温度遥测条预留自然插槽。
   - **Tab 2 · Skill 同步**：顶部设备状态胶囊 + 搜索栏 +「同步全部」+「+ 添加 Skill」；下方展示托管 Skill 列表（含置顶内置 `muho`、来源徽章、文件数与体积、在线设备同步进度、启停开关、更新/查看/删除操作）。
   - **「+ 添加 Skill」弹窗**：3 个轻 Tab（`Git 仓库` / `从本机导入` / `新建空白`），支持 Git 扫描预览后一键导入并同步。
   - **右侧详情抽屉**：查看单个 Skill 的 `SKILL.md` 预览/编辑、文件树摘要、以及「设备 × Harness」映射状态明细（含冲突提示与覆盖接管按钮）；或查看单台设备的 Harness 探测与 Skill 明细。
3. **`SettingsView` 职责收口**：`Agent / 规则与 Skill` 保持专注于 `.muho/AGENTS.md` 与内置 `muho` 协作协议编辑，并提供快捷入口跳转至「设备 → Skill 同步」。

### D6. REST API、Operator CLI 与权限边界

所有设备与 Skill 管理接口**仅限 Operator 模式（Web UI Cookie / Local Token）访问**，受管节点（`MUHO_NODE_TOKEN`）调用返回 `403 / 退出码 4 (forbidden)`：

- **Web REST API**：
  - `GET /api/ui/machines` — 设备聚合列表（在线状态、主节点标记、活跃节点数、已探测 Harness、Skill 同步摘要）
  - `POST /api/ui/machines/:name/sync-skills` — 对单台设备执行增量同步（支持 `{ force?: boolean }`）
  - `GET /api/ui/skills` — 托管 Skill 列表与各设备同步状态矩阵
  - `GET /api/ui/skills/local-candidates` — 扫描本机未纳管候选 Skill（供精选复制导入）
  - `POST /api/ui/skills/inspect-git` — 主节点临时浅克隆并扫描仓库内全部 `SKILL.md`（不落盘）
  - `POST /api/ui/skills/import` — 执行 Git / 本机纯复制 / 空白新建导入（可选 `sync: true`）
  - `GET /api/ui/skills/:id` — 查看单个 Skill 详情（`SKILL.md`、文件清单、设备×Harness 同步明细）
  - `PATCH /api/ui/skills/:id` — 修改启停状态、目标设备范围或编辑 `SKILL.md`
  - `POST /api/ui/skills/:id/update` — 从上游 Git 拉取最新版本并重算 `tree_hash`
  - `DELETE /api/ui/skills/:id` — 移除托管 Skill 并安全清理各设备缓存与软链接（`builtin` 禁止删除）
  - `POST /api/ui/skills/sync` — 触发全量或指定 `skill_id` / `machine` 的增量同步
- **Operator CLI**：
  ```text
  muho machine ls
  muho skill ls
  muho skill add <git-url-or-local-path> [--subpath <dir>] [--name <id>] [--no-sync]
  muho skill update [skill_id] [--no-sync]
  muho skill sync [--machine <m>] [--skill <id>] [--force]
  muho skill rm <skill_id>
  ```

---

## 4. 影响面与落盘清单（Consequences）

1. **文档同步（本阶段已完成/同步）**：
   - 更新 `docs/README.md`、`docs/architecture/01-domain-and-data.md`、`docs/architecture/04-harness-and-muho-skill.md`、`docs/architecture/06-web-api-and-security.md`、`docs/architecture/07-cli-spec.md`。
2. **核心与后端实现**：
   - `packages/shared/`：新增 `ManagedSkill`、`MachineOverview`、`SkillSyncState` 等领域类型；
   - `packages/core/src/skills/` & `packages/core/src/machines/`：实现 `SkillRegistry`、`SkillSyncService`、`MachineService`，并统一替换 `harnesses/index.ts` 与 `daemon/server.ts` 中旧的单文件 Skill 同步逻辑；
   - `packages/core/src/daemon/server.ts`：注册 `/api/ui/machines*` 与 `/api/ui/skills*` 端点；
   - `packages/cli/src/runner.ts` 与 `GLOBAL_MUHO_SKILL_MD` / `GLOBAL_AGENTS_MD`：补齐 `muho machine ls`、`muho skill ...` 子命令及对应 `--help`。
3. **Web 工作台实现**：
   - `apps/web/src/components/LeftRail.tsx` & `apps/web/src/App.tsx`：接入顶层 `machines` 视图；
   - 新增 `apps/web/src/components/MachinesView.tsx`（设备概览 + Skill 同步 + 导入弹窗 + 详情抽屉）并精简 `SettingsView.tsx` 跳转链接。
4. **验证基线**：
   - 单元测试覆盖 `tree_hash` 确定性、Git 子目录扫描、本机纯复制不破坏原目录、`realpath` 去重与 `local_unmanaged` 冲突保护、安全删除不误删用户目录；
   - 实机端到端验证：导入 `git@github.com:cathrynlavery/diagram-design.git`（339 文件 / 6.2 MB），验证本机与远端设备两段式差量同步与各 Harness 目录软链接正确性。
