# 快速开始

用 5 分钟走一遍完整闭环：建 Mission → 起本机节点 → 接一台远端 SSH 机器 → 派生带 Worktree 的跨 CLI 子节点 → 不打断传话与验收。

## 1. 建一个 Mission，起本机主节点

在桌面版里点 **新建 Mission**，选择 **通用** 模板（做实验与论文协同可选 **科研**），输入名称（Muho 会自动建议唯一 ID；展开 **Mission ID 与更多设置** 可自定义 ID、任务背景和参考资料），点击 **创建 Mission**。接着点 **添加节点**（`lead`、`local`、选一个可信 Git 仓库和已装的 CLI），打开终端就能直接聊。

习惯命令行的，在项目目录里执行：

```sh
muho mission create first-run --name "First run" --template general
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --dry-run   # 先看计划起哪些终端
muho reconcile -m first-run --apply     # 真正对齐
muho send lead -m first-run "找到项目的测试命令，跑一个有代表性的测试，并总结结果。"
```

## 2. 接一台远端执行机

把你能 SSH 连上的机器加进来（下面 `gpu-box` 换成你的 SSH 别名或 `user@host`）。界面里走 **设备 → 添加设备**，命令行直接跑：

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho machine ls
```

`--install` 会在远端没装 `hc-core` 时自动补装；想顺带把托管的全局 Skill 一起推过去，去掉 `--no-sync` 就行。

## 3. 派远端子节点 + 挂盯日志终端

在 `lead` 下起一个跑在 `gpu` 上的子节点 `bench`，换用另一种 CLI（比如 `opencode`）并开 `--worktree` 隔离改动，再顺手挂个纯终端盯显存：

```sh
muho node add bench -m first-run \
  --parent lead --machine gpu --workspace /srv/project \
  --client opencode --worktree --role "运行远端基准实验"
muho reconcile -m first-run --apply
muho spawn-terminal gpu-logs -m first-run --machine gpu --workspace /srv/project --cmd "nvidia-smi -l 5"
```

Muho 会自动在远端切出隔离工作树 `/srv/project/.muho-worktrees/first-run/bench`、往 `~/.muho/bin/muho` 推送零依赖薄客户端，并建好反向回连隧道。

## 4. 跨机传话、看 Diff、处理请示

```sh
muho status -m first-run
muho send bench -m first-run "运行基线评测，把结果写到 shared/bench.md。"
muho shared read bench.md -m first-run
```

对方正在干活时，`muho send` 不会往终端硬塞键盘，而是排好队等回合结束一起送达。

在工作台里不用切 SSH 就能完成验收：
- **文件与 Git 变更**：切到 **文件** 页签直接浏览 `local` 和 `gpu` 的目录、看按仓库去重的 Diff，还能在代码行上写批注直接回发给对应 Agent。
- **Live Attention**：Agent 发来 `muho ask-human` 请示或卡住时，顶部栏会亮起，点进去拍板（或命令行跑 `muho inbox ls -m first-run`）。

## 5. 用科研模式启动实验与论文协同

如果你的项目同时包含远端跑实验和写论文，可以直接用 **科研** 模板建 Mission：

1. 点击 **新建 Mission**，选择 **科研** 模板，填入名称（例如 `ICSE 论文修订`）。
2. 按需在创建向导里绑定论文项目（也可以稍后在 **编辑 Mission** 里补绑），点击 **创建 Mission**。
3. 在同一个 Mission 里同时挂上远端 GPU 实验节点与论文写作/审阅节点，让实验数据、图表和笔记经 `shared/` 顺畅流转。

命令行创建方式：

```sh
muho mission create icse27-paper --name "ICSE 论文修订" --template research
muho mission show -m icse27-paper
```

已有 Mission 也能随时在 **编辑 Mission** 或用 `muho mission edit -m <id> --template research` 切换模式。完整的科研协作、论文同步与编译流程请看 [科研工作流](./research-workflow.md)。

## 6. 懒得敲命令？直接找 Muho Bot

打开 **Muho Bot**（或右侧伴随侧栏），直接用自然语言安排——它会先静默查状态、把重活异步派下去，有结果或需要拍板时再找你：

```text
@bench 看看基线评测跑完没，跑完让 @lead 把核心结论汇总到 shared/summary.md
```

继续阅读：[科研工作流](./research-workflow.md) · [Mission 与共享上下文](./missions-and-context.md) · [节点树与 Reconcile](./node-tree-and-reconcile.md) · [节点通信与看板](./messaging-and-kanban.md)。
