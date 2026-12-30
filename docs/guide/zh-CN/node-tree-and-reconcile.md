# 节点树与 Reconcile

一个 Mission 里的所有终端通过 `parent` 连成一棵**节点树**（也支持多个并列根节点）。树上的节点可以跨任意台机器、混用不同编程 CLI，也能夹带跑训练或看日志的普通 Shell。

## 两类节点：智能体 vs. 纯终端

| 类型 | 定位 | 常用操作 |
| :--- | :--- | :--- |
| **智能体节点** | 与单个原生编程 CLI 会话 1:1 绑定，收发结构化消息并追踪 Turn Diff。 | `muho send`、`muho delegate`、`muho session read`、`muho node archive` |
| **纯终端节点**（`--client none`） | 普通 Shell 或长耗时命令（训练、开发服务、`nvidia-smi`），重启时自动重跑 `--cmd`。 | `muho spawn-terminal`、`muho terminal read`、`muho terminal exec`、`muho terminal restart` |

> [!TIP]
> 纯终端不认 `<muho_msg>` 信封。要往纯终端发命令，一律用 `muho terminal exec <node_id> "<cmd>"`。

工作台把同一棵树画成三种视图：**结构图（Hierarchy）** 看父子委托与通信流，**星图（Constellation）** 适合多机大盘子，**甲板（Flight Deck）** 紧凑盯状态。点任意节点直连实时 PTY；多开窗口默认只读观察，防止互相抢窗口尺寸，要敲字时点一下接管就行。

## 切换和修复主会话

在智能体终端里使用编程 CLI 自带的新建、恢复或分支功能。Muho 跟随已确认的主会话。内部子代理可以继续工作。遇到「正在查看子会话」时，回到主会话即可继续自动投递。

如果工作台提示当前绑定了子会话或目标冲突，在编程 CLI 的会话历史中核对主会话 ID，打开终端右上角 **… → 按主会话 ID 重启**。输入 ID 并再次确认。重启会中断这个终端中的任务。Muho 在重启前检查目标记录、工作区及是否被其他节点占用。升级前已启动的终端可在空闲时重启以加载新扩展。

## 在左侧调整节点树

展开 Mission，拖动节点到另一个节点的**行中间**，看到目标行出现边框后松手。目标节点会成为新的父节点，原有子树随节点一起移动。拖到所属 **Mission 标题**可移回根级。要调整同级顺序，拖到同级节点的上边缘或下边缘，看到蓝线后松手。按 Esc 可取消拖动。

## Git Worktree 隔离

多个 Agent 并行改同一个仓库时，加 `--worktree` 在 `<repo>/.muho-worktrees/<mission>/<node>` 切出独立工作树（自动写进 `.git/info/exclude`，不脏 `git status`）；下面再挂纯终端跑训练时加 `--inherit-workspace`，直接跑在父节点的隔离代码上：

```sh
muho node add exp-r2 -m icse27 --parent lead --machine gpu1 --workspace /data/work/repo --client codex --worktree --role "运行 R2 消融实验"
muho spawn-terminal exp-r2-train --inherit-workspace --cmd "python train.py --ablate module_x"
```

## 非破坏性 Reconcile

**Reconcile** 做的事很简单：把 `mission.yaml` 里的声明和 `hc-core` 里活着的终端挨个比对，只补缺失、不乱杀活进程。每个节点会落进六种状态之一：

| 状态 | 含义 | 处理方式 |
| :--- | :--- | :--- |
| **`synced`** | 配置和运行态一致 | 不动 |
| **`missing`** | 声明了但还没起终端 | 按先父后子创建终端并回填地址 |
| **`stopped`** | 进程已退出，或 CLI 掉回裸 Shell | 诚实标停；点进去、发消息或加 `--respawn-stopped` 时原地 `--resume` 拉起 |
| **`drifted`** | 配置改了 | 改 `parent`/`tag`/`space` 热更新不重启；改 `workspace`/`model` 需确认后重启 |
| **`machine_offline`** | 远端机器断网或需要重新登录 | 绝不误判为 `stopped`；暂停投递并提醒重连，恢复后自动重接隧道 |
| **`orphaned`** | 终端还在跑，但已从 `mission.yaml` 删掉 | 绝不静默误杀，显式让你选【收编回来】或【终止】 |

手改过 `mission.yaml` 后，先预览再应用：

```sh
muho reconcile -m first-run --dry-run
muho reconcile -m first-run --apply
```

## 收编已有终端 & 会话级归档

删除节点或归档其会话时，直接子节点会提升一级。如果原节点是根节点，它们将各自成为根节点。每个直接子 Agent 会收到一条身份变更通知，无需操作或回复。

如果 `hc` 里已经有正在干活的终端，不用重启，直接收编进 Mission（解绑时默认只摘标签，不杀原进程）：

```sh
muho hc ls --unmanaged
muho node adopt gpu1/t1r worker1 -m first-run --parent lead --bootstrap
```

干完活想腾位置时，Muho **只归档会话、不归档节点**——节点只是拓扑槽位，值钱的是对话上下文：

```sh
muho node archive exp-r2 -m icse27 --title "R2 消融完成" --summary "结果见 shared/r2.md" --tag ablation
muho archive ls --all --q "ablation"
muho archive restore <archive_id> --mission icse27 --node-id exp-r2-followup
```

同机同 CLI 恢复走原生 `--resume`；换了机器或换了 CLI，自动退回摘要注入续跑。底层协议与对账规则见 [Herdr 桥接与 Reconcile](../../architecture/02-hc-bridge-and-reconcile.md)。
