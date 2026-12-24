# Mission 与共享上下文

**Mission（任务域）** 是 Muho 最核心的组织单元。与其把提示词和背景散落在十几个毫无关联的终端标签页里，不如围绕一个 Mission 为所有本机和远端 Agent 建立统一的共享大脑：项目背景、知识路径、团队规范、共享目录 `shared/`、任务看板与会话镜像。

## 极简零 FUSE `.muho/` 控制树

Muho 刻意**不引入 FUSE 挂载、NFS 同步或跨机源码投影**。每台执行机保留各自原生的本地 Git 仓库以获得满速磁盘 I/O，而 Muho Server 只在 `$MUHO_HOME`（默认 `~/.muho`）维护一份极轻量的控制树：

```text
$MUHO_HOME/
├── muho.db                         # SQLite WAL 结构化索引与审计账本
├── models.yaml                     # 全局模型能力目录与默认配置
├── AGENTS.md                       # 全局受管 Worker 静默协作规范
├── superagent/                     # 全局常驻 SuperAgent Router 空间（AGENTS.md 与 MEMORY.md）
├── skills/                         # 精选全局 Skill 权威库（registry.yaml + Skill 包）
└── missions/<mission-id>/
    ├── mission.yaml                # 期望拓扑、背景、knowledge[] 与调度配置
    ├── AGENTS.md                   # 本 Mission 专属业务规则与沉淀经验
    ├── skills/                     # 本 Mission 专属 Skill
    ├── events.jsonl                # 脱敏后的不可变审计镜像
    ├── sessions/<session_id>.jsonl # 按行偏移增量镜像的原生会话记录
    └── shared/
        ├── kanban/                 # 内置单卡单文件 DAG 看板
        ├── glossary.md             # 自动同步的本 Mission 术语词库
        └── ...                     # 其余资料由你和 Agent 自由组织
```

### 为什么坚持零 FUSE？
- **零内核依赖**：不依赖 macFUSE 或 Linux root 权限，macOS Apple Silicon 与 Linux 开箱即用。
- **不拖慢编译与训练**：构建、`git` 操作与数据集读取全部直接跑在各自执行机的本地 SSD 上。
- **远端访问干净可控**：远端节点通过自动下发的 `muho shared` CLI 经 Server 路径沙箱读写 `shared/`，大文件按需用 `muho shared stage` 分片拉取。

## `mission.yaml` 里有什么

`mission.yaml` 声明了一个 Mission 的期望状态：

- **`background`**：简明的项目背景与目标，任意节点调用 `muho context` 时都会立刻获取。
- **`knowledge[]`**：所有节点都需要知晓的关键文档、论文、设计规范或远端目录指针。
- **`nodes[]`**：扁平节点列表，通过 `parent` 构成跨机器节点树，每个节点绑定唯一 `hc` 坐标（`machine`、`space`、`tag`、`address`）。
- **`scheduler` 与 `recovery`**：可选的看板自动调度开关（`enabled`、`dispatcher_node`、`max_concurrent`）以及独立生效的断网/休眠自愈配置（`auto_resume`、`max_attempts`）。

每当 Muho 自动更新 `mission.yaml`（如回填 `hc.address` 或写入新委托的子节点）时，都会使用保留注释的 YAML AST 编辑 + 原子重命名，绝不破坏你手工写下的注释与排版。

## 分层规则：全局与项目 `AGENTS.md`

Muho 将“协作纪律”与“业务规范”清晰解耦：

1. **全局 `$MUHO_HOME/AGENTS.md`**：精简（< 18 行）的受管 Worker 协作准则——教每个 Agent 先执行 `muho context`，遵循**产物与看板优先（沉默是金）**，按 `<muho_msg>` 的 `relation` 区分指令与报告，并禁止绕过 Muho。
2. **项目 `missions/<id>/AGENTS.md`**：本项目的活规范——实验口径、代码风格、分支策略或用户拍板后的新约束。

节点启动时，Muho 会将两层规则无损注入（例如 Codex 走 `-c developer_instructions=...`，Claude Code / Pi 走 `--append-system-prompt`，`agy` / `kimi` 走 `SessionStart` Hook）——**绝不污染业务仓库 Git 状态**，也绝不覆写用户本机配置目录。在工作台修改项目 `AGENTS.md` 时，还可一键通知在线节点（`--notify-nodes`）。

## 开放共享区（`shared/`）

`shared/` 是同一 Mission 下所有本机与远端节点共享的文件空间。除了内置的 `shared/kanban/`（以及启用术语学习时自动生成的 `shared/glossary.md`），Muho **不强加任何目录模板**——实验表格、审稿回复、图表或脚本完全按你的项目习惯自由组织。

本机与远端节点使用完全一致的命令读写 `shared/`：

```sh
muho shared ls
muho shared read bench.md --offset 1 --limit 80
muho shared write summary.md - <<'EOF'
# 基线评测汇总
gpu1 上吞吐量提升 18.4%。
EOF
muho shared stage datasets/eval_subset.json --dest /tmp/eval
```

> [!NOTE]
> 所有 `muho shared` 读写都经过严格的 `realpath` 沙箱防越狱校验，并全量记入 Mission 审计账本。

## 只读文件浏览器与跨机会话镜像

即使没有 FUSE，人机两边依然能透明查看跨机进展：

- **只读文件浏览器（桌面版 / Web）**：按需懒加载浏览任意节点（本机或远端）的工作目录与 `shared/`，支持文本/Markdown、图片、安全沙箱 HTML 报告与 `.excalidraw` 图纸预览，并内置按仓库去重的 **Git 变更** 与行级 Diff 批注。
- **跨机会话镜像（`muho session read`）**：Muho 会将各 Agent 节点的原生 JSONL 会话轨迹按行增量镜像到 `missions/<id>/sessions/<session_id>.jsonl`（自动脱敏 Token 与 API Key）。其他节点、Operator 或 Muho Bot 可随时静默读取最近回合，完全不打扰对方执行：

```sh
muho session read bench -m first-run --tail 10
```

## 一条命令完成上下文对齐

每个受管 Agent 节点开工时只需运行 `muho context`（通过 `MUHO_NODE_TOKEN` 自动识别所属 Mission 与身份），即可一次性拿到：
- Mission 的 `background` 与 `knowledge[]` 路径
- 实时 `nodes[]`（含每个节点的 `effective_workspace_path`、`role` 与当前 `hc_status`）
- 全局模型目录（`models.yaml`）
- 自身身份 `{ id, parent, role }`
