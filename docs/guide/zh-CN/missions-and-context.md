# Mission 与共享上下文

**Mission（任务域）** 就是同一批本机与远端 Agent 共用的大脑。Muho 不搞跨机源码同步，也不依赖 FUSE 挂载：每台机器照旧在自己本地硬盘上跑编译和训练，只有背景、规范、共享文件和看板收拢在 `~/.muho/missions/<id>/` 里。

## Mission 模板（通用与科研）

新建 Mission 时（工作台向导或 CLI），按场景二选一：

- **`general`（通用，默认）**：日常工程开发与多智能体协作。
- **`research`（科研）**：把跨机实验、论文写作、PDF 预览与安全同步整合进同一个 Mission（详见 [科研工作流](./research-workflow.md)）。

```sh
muho mission create icse27 --name "ICSE 论文修订" --template research
muho mission edit -m icse27 --template general   # 随时切换；切回通用会暂停论文同步，保留本地草稿和历史
```

使用 `muho mission create --from-file <mission.yaml>` 导入时，直接在 YAML 中写 `mission.template`（与 `--template` 参数互斥）。

## 归档与恢复

在侧边栏或 Mission 总览中，将鼠标移到某个 Mission 上，点击归档图标，核对名称和 ID 后确认。归档会从日常列表和全局待办中隐藏这个 Mission，同时完整保留节点、会话、共享文件、看板和工作区。原有终端会继续运行，自动调度、自动续跑以及科研论文同步会暂停（已撤销的自动派单需重新送审，论文绑定需在恢复后重新验证）。

点击侧边栏 Missions 旁的归档图标或首页的 **已归档的 Mission**，按名称或 ID 搜索，点击 **恢复**。恢复后沿用先前的运行或暂停状态；归档期间该 ID 仍归原 Mission 占用。

命令行操作（仅人工 Operator）：

```sh
muho mission archive first-run
muho mission ls --archived
muho mission restore first-run
```

## 为什么不要 FUSE

- **零系统依赖**：不用装 macFUSE，也不用 Linux root 权限，开箱就跑。
- **磁盘满速**：`git`、编译、读数据集都在各执行机的本地 SSD 上原生运行。
- **跨机干净可控**：远端节点通过自动下发的 `muho shared` 命令读写共享区，大文件需要落盘时再按需拉取。

控制树长这样（默认在 `$MUHO_HOME`，即 `~/.muho`）：

```text
$MUHO_HOME/
├── muho.db                  # 运行状态、队列与审计索引
├── models.yaml              # 全局模型目录
├── openviking.json          # 可选的个人记忆连接与开关（0600）
├── AGENTS.md                # 全局协作纪律（所有受管节点通用）
├── superagent/              # Muho Bot 空间（AGENTS.md 与 MEMORY.md）
├── skills/                  # 托管全局 Skill 库
└── missions/<mission-id>/
    ├── mission.yaml         # 节点拓扑、模板、项目背景、knowledge[] 与调度配置
    ├── AGENTS.md            # 本项目专属规范
    ├── sessions/<id>.jsonl  # 脱敏后的原生会话增量镜像
    └── shared/
        ├── MEMORY.md        # 可选的 Mission 笔记（首次保存时创建）
        ├── kanban/          # 单卡单文件 DAG 看板
        ├── glossary.md      # 本 Mission 术语词库（自动同步）
        └── ...              # 其余实验表格、文档、脚本随你组织
```

## `mission.yaml` 与两层 `AGENTS.md`

`mission.yaml` 声明一个 Mission 应该长什么样：项目背景（`background`）、必读资料路径（`knowledge[]`）、节点树（`nodes[]`），以及可选的自动调度和断网自愈开关。你随时可以手改它——Muho 回写地址或新增节点时会保留你的注释和格式。

规范刻意拆成两层，互不打架：
1. **全局 `$MUHO_HOME/AGENTS.md`**：教 Agent 怎么在 Muho 里好好协作（先看 `muho context`、写产出别刷屏、别绕过 Muho 乱调底层）。
2. **项目 `missions/<id>/AGENTS.md`**：放你这个项目的规矩——实验口径、代码风格、拍板后的新约束。在界面改完可以勾选通知在线节点。

两层规则都在启动 CLI 时动态注入，**不会污染你仓库的 `git status`**。

## 开放共享区 `shared/`

除了内置的 `kanban/` 和 `glossary.md`，`shared/` 不强加任何目录结构。本机和远端节点用同一套命令读写：

```sh
muho shared ls
muho shared read bench.md --offset 1 --limit 80
muho shared write summary.md - <<'EOF'
# 基线评测汇总
gpu1 吞吐量提升 18.4%。
EOF
muho shared stage datasets/eval_subset.json --dest /tmp/eval
```

## 不靠 FUSE 也能看跨机文件与会话

- **文件浏览器、Diff 与 Mission 笔记（`shared/MEMORY.md`）**：在工作台的 **文件** 页签里按需浏览任意本机或远端节点的工作区和 `shared/`，直接预览 Markdown、图片、HTML 和 `.excalidraw`，查看按仓库去重的 Git 变更，并直接在 Diff 行上写批注发给对应 Agent。项目级笔记保留在 **文件 → `shared/MEMORY.md`**（首次保存时创建）；受管节点运行 `muho context` 时会自动收到摘要（`mission_notes`，文件 ≤ 256 KiB 时展示前 4000 字符），完整内容用 `muho shared read MEMORY.md` 查看。
- **静默读会话镜像**：各节点的原生对话会脱敏镜像到 `sessions/<id>.jsonl`。你、Muho Bot 或其他节点随时可以用 `muho session read bench -m first-run --tail 10` 看对方最近干了什么，完全不打扰对方。
- **一条命令对齐上下文**：受管节点开工时跑 `muho context`，就能一次拿到项目背景、`knowledge[]`、全树节点位置与实时状态、模型目录、自身角色，以及可选的 `mission_notes` 与 `personal_memory` 参考字段。

想了解数据结构和权限沙箱实现，见 [领域模型与数据层](../../architecture/01-domain-and-data.md) 与 [共享区与看板设计](../../architecture/05-shared-and-kanban.md)。
