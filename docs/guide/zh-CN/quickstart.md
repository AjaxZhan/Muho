# 快速开始

接下来用 5 分钟带你创建一个 Mission、拉起本机主节点、接入远端 SSH 执行机、派生跨 Harness 子节点、完成 Reconcile 对齐，并体验不打断的跨机通信。

## 1. 创建首个 Mission 与本机节点

### 使用桌面版 / Web 工作台

1. 打开 Muho 桌面版（或打开 `muho serve` 输出的一次性登录链接）。
2. 点击 **新建 Mission**，输入 ID，例如 `first-run`。
3. 点击 **添加节点**：
   - **节点 ID**：`lead`
   - **执行机**：`local`
   - **工作目录**：选择一个可信的本机 Git 仓库
   - **客户端**：选择已安装的编程 CLI（如 `codex` 或 `claude`）
4. 在自动打开的实时终端中输入：
   > *「找到项目的测试命令，跑一个有代表性的测试，并总结结果。」*
5. 你还可以顺手在同一节点树里添加一个**纯终端节点**，并排查看日志或跑开发服务器。

### 使用 `muho` CLI

在运行 Muho Server 的主机上，进入一个可信项目目录并执行：

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
```

先用 `--dry-run` 预览将启动哪些终端，确认无误后再用 `--apply` 对齐：

```sh
muho reconcile -m first-run --dry-run
muho reconcile -m first-run --apply
```

向 `lead` 发送首条结构化任务：

```sh
muho send lead -m first-run "找到项目的测试命令，跑一个有代表性的测试，并总结结果。"
```

在桌面版或浏览器中点开 `first-run → lead` 即可实时跟进会话。

## 2. 接入一台远端执行机

将 Muho Server 可通过 SSH 访问的主机接入为执行机（请将下方 `gpu-box` 替换为你的 SSH 别名或 `user@host`，将 `/srv/project` 替换为远端目录）。

- **界面操作**：在左侧栏打开 **设备（Machines）**，点击 **添加设备**，从本机 SSH Config 选择主机（或手动填入目标），按需勾选自动安装 Herdr Core。
- **CLI 操作**：

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho machine ls
```

> [!TIP]
> `--install` 会在远端缺少 `hc-core` 时自动安装。如果希望接入时顺带同步已托管的全局 Skill，去掉 `--no-sync` 即可。

## 3. 派生跨 Harness 远端子节点

现在在 `lead` 下创建一个跑在 `gpu` 上、使用另一种编程 CLI（例如 `opencode` 或 `codex`）的子节点 `bench`，并开启独立 Git Worktree 隔离（`--worktree`）：

```sh
muho node add bench -m first-run \
  --parent lead \
  --machine gpu \
  --workspace /srv/project \
  --client opencode \
  --worktree \
  --role "运行远端基准实验"

muho reconcile -m first-run --apply
```

Muho 会在后台自动完成三件事：
1. 在远端创建隔离工作树 `/srv/project/.muho-worktrees/first-run/bench`。
2. 自动推送零依赖 POSIX `muho` 薄客户端到远端 `~/.muho/bin/muho`。
3. 建立带节点级 `MUHO_NODE_TOKEN` 鉴权的反向回连隧道（自适应选择 `direct` / `ssh-reverse` / `hc-relay`）。

你还可以挂一个纯终端节点实时盯 GPU 显存：

```sh
muho spawn-terminal gpu-logs -m first-run \
  --machine gpu \
  --workspace /srv/project \
  --cmd "nvidia-smi -l 5"
```

## 4. 跨机通信、看 Diff 与处理 Live Attention

查看跨机节点树实时状态、排队数与漂移概览：

```sh
muho status -m first-run
```

给 `bench` 发消息（若它正处于 `working`，消息会自动排队，回合结束后无打断送达）：

```sh
muho send bench -m first-run "运行基线评测，并将结果写入 shared/bench.md。"
```

无需切来切去 SSH，就能在一个界面里检查所有产出：

- **文件与 Git 变更**：在工作台打开 **文件（Files）** 页签，免 FUSE 浏览 `local` 与 `gpu` 各自的工作目录，预览 Markdown / 图片 / HTML / Excalidraw，查看按仓库去重的 **Git 变更**，并直接在 Diff 行上写批注回注给对应 Agent。
- **共享空间（`shared/`）**：通过 `muho shared ls -m first-run` 与 `muho shared read bench.md -m first-run` 直接查看远端节点写入的结果。
- **Live Attention / Inbox**：当 Agent 发起 `muho ask-human` 请示或持续 `blocked` 时，可在顶部 **Live Attention** 栏一键拍板，或运行 `muho inbox ls -m first-run` 处理。

## 5. 体验 Muho Bot（可选）

不想逐条敲命令时，打开 **Muho Bot** 总控台或右侧伴随侧栏，直接用自然语言统筹：

```text
@bench 看看基线评测跑完没有，跑完了让 @lead 把核心结论汇总到 shared/summary.md
```

Muho Bot 会先静默查询节点状态，再异步委派重活，只在阶段性完工或需要你拍板时再打扰你。

## 下一步

- 了解零 FUSE 统一上下文的设计原理：[Mission 与共享上下文](./missions-and-context.md)。
- 掌握节点树、Worktree 与非破坏性对齐：[节点树与 Reconcile](./node-tree-and-reconcile.md)。
- 深入状态感知通信与 DAG 看板：[节点通信与看板](./messaging-and-kanban.md)。
