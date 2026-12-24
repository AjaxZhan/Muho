# 节点树与 Reconcile

一个 Mission 的运行态拓扑被称为**节点树（Node Tree）**：一组通过 `parent` 字段相连的扁平节点，可自由跨越任意数量的执行机与不同编程 CLI（也支持多根节点森林）。

## 智能体节点 vs. 纯终端节点

每个节点唯一映射到一个 `hc-core` 终端坐标 `(machine, space, tag, address)`，分为两类：

| 类型 | `agent` 字段 | 行为特征 | 常用交互命令 |
| :--- | :--- | :--- | :--- |
| **智能体节点（Agent Node）** | 编程 CLI（`codex`、`claude`、`opencode`、`kimi`、`agy`、`pi`） | 与单个可恢复原生 Agent Session **严格 1:1 绑定**；收发结构化 `<muho_msg>` 信封并追踪 Turn Diff。 | `muho send`、`muho delegate`、`muho session read`、`muho node archive` |
| **纯终端节点（Pure Terminal Node）** | `null`（`--client none`） | 在同一节点树中运行普通 Shell 或长耗时命令（训练脚本、开发服务、`nvidia-smi`、盯日志）；支持将 `--cmd` 持久化到 `mission.yaml` 供重启恢复。 | `muho spawn-terminal`、`muho terminal read`、`muho terminal exec`、`muho terminal restart`、`muho terminal rm` |

> [!TIP]
> 纯终端节点绝不接收 `<muho_msg>` XML 信封。如果你或 Agent 需要向纯终端下发命令，请使用 `muho terminal exec <node_id> "<command>"`（直接发送原始 Shell 命令并落盘审计）。

## 节点树三种视图

工作台为同一份实时拓扑提供三种视角：

- **结构图（Hierarchy）**：自顶向下的树形布局，清晰呈现父子委托关系、所属机器标签、实时运行状态以及带动画的跨节点虚线通信流。
- **星图（Constellation）**：空间关系图布局，适合多根节点或跨多机的大型 Mission。
- **甲板（Flight Deck）**：紧凑型运行总览，聚焦实时状态、活跃回合、Worktree 标识与快速切入终端。

在任意视图中点击节点即可直连实时 PTY 终端。多个浏览器窗口默认以只读观察模式（`observe: true`）连接，避免多端窗口尺寸互相拉扯；需要键盘输入时点击接管控制权即可。

## Git Worktree 隔离与工作目录继承

当多个 Agent 需要在同一仓库（甚至同一台远端服务器）并行改代码时，启用 `--worktree`（`isolation: git-worktree`）：

```sh
muho node add exp-r2 -m icse27 \
  --parent lead \
  --machine gpu1 \
  --workspace /data/work/repo \
  --client codex \
  --worktree \
  --role "运行 R2 消融实验"
```

Muho 会自动完成三件事：
1. 在 `<repo>/.muho-worktrees/<mission_id>/<node_id>` 创建独立 Git Worktree（并登记到 `.git/info/exclude`，绝不污染 `git status`）。
2. 将该隔离路径记录为节点的 **`effective_workspace_path`**。
3. 当该节点通过 `--inherit-workspace` 挂载纯终端子节点时，纯终端自动落在父节点的隔离 Worktree 内，确保训练脚本跑的是 Agent 刚改过的代码，而不是主仓库旧版本：

```sh
muho spawn-terminal exp-r2-train --inherit-workspace --cmd "python train.py --ablate module_x"
```

## 非破坏性 Reconcile（对账对齐）

**Reconcile** 会将 `mission.yaml` 中声明的期望拓扑与 `hc-core` 中的实时终端逐一比对，将每个节点归类为六种状态之一：

| 对账状态 | 判定含义 | 默认对齐策略 |
| :--- | :--- | :--- |
| **`synced`** | 声明与 `hc` 活终端坐标、标签完全一致 | 无需操作 |
| **`missing`** | `mission.yaml` 已声明，但 `hc-core` 中尚无终端 | 按先父后子拓扑顺序创建终端，并自动回填 `hc.address` |
| **`stopped`** | 进程已退出，或 Agent 节点的 `keep: true` 终端在重启后退化为裸 Shell | 诚实标为 `stopped`（绝不假报 `idle`）。点击进入节点、消息投递前或执行 `--respawn-stopped` 时，原地重建并原生 `--resume` |
| **`drifted`** | 配置与运行态存在偏差 | **热变更**（`parent`、`tag`、`space`）通过 `terminal.label` 零重启对齐；**冷变更**（`workspace`、`model`）需确认后重启 |
| **`machine_offline`** | 远端 `hc` 设备离线或需要重新认证（`needs_login`） | **绝不标为 `stopped`**。暂停投递与镜像，在 Live Attention 推送 `hc machine login` 提示，机器恢复后自动重连隧道 |
| **`orphaned`** | `hc` 中存在带 `muho.mission` 标签的活终端，但已从 `mission.yaml` 删除 | **绝不静默误杀**——显式提供【收编回 yaml】或【终止】选项 |

手工编辑过 `mission.yaml` 后，建议先干跑预览再应用：

```sh
muho reconcile -m first-run --dry-run
muho reconcile -m first-run --apply
```

## 无损收编已有 Herdr 终端

如果 Herdr（`hc`）里已经有正在跑的编程 Agent 或开发服务，无需重启即可无损收编到当前 Mission 中：

```sh
# 发现跨机器尚未纳管的活跃 hc 终端
muho hc ls --unmanaged

# 收编单个终端（自动识别运行中的 CLI 客户端与前景工作目录）
muho node adopt gpu1/t1r worker1 -m first-run --parent lead --bootstrap

# 批量收编整个 Herdr Space 或按拓扑 JSON 规划收编
muho node adopt --space my-space --machine local -m first-run
muho node adopt --plan topology.json -m first-run --bootstrap
```

被收编的节点标记为 `ownership: adopted`，完整保留原有的 `herdr.space` / `herdr.tab` 归属。Muho 会为其生成受限权限的 `$MUHO_HOME/node-env/<mission>/<node>.env`（可通过 `muho --as <mission>/<node>` 身份运行命令）；解绑或删除 Mission 时默认只剥离 `muho.*` 标签，原进程继续安稳运行。

## 会话级归档与多 Harness 原生 Resume

节点只是轻量的拓扑槽位，真正宝贵的是**会话（Session）**。Muho 坚持**只归档会话、不归档节点**：

```sh
# 归档当前节点会话（可选顺带清理临时 worktree）
muho node archive exp-r2 -m icse27 \
  --title "R2 消融实验完成" \
  --summary "去掉 Module-X 后 F1 下降 3.2 个点，结果见 shared/r2.md" \
  --tag ablation

# 跨 Mission 全局搜索归档会话
muho archive ls --all --q "ablation"

# 原生 --resume 恢复（跨机或换 CLI 时自动降级 Context-Bootstrap）
muho archive restore <archive_id> --mission icse27 --node-id exp-r2-followup
```

在同机器、同 CLI 下恢复时，Muho 直接调用对应 CLI 的原生恢复参数（`codex resume`、`claude --resume`、`opencode --session`、`kimi --session`、`agy --conversation`、`pi --session`）；若跨机器或更换了另一种 CLI，则自动切换为 **Context-Bootstrap** 降级模式，将脱敏后的历史会话摘要注入新会话无缝续跑。
