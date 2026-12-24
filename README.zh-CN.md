<div align="center">

<img src="./apps/desktop/icon.svg" width="88" height="88" alt="" />

# Muho

**在一个工作台里，调度多台机器上的编程智能体和终端。**

笔记本上的 Codex 写代码，开发机上的 Claude Code 做审查，GPU 服务器跑基准测试。<br />
打开一个窗口，就能跟进进度、审阅改动，随时接手任意终端。

[**下载桌面版**](https://github.com/AjaxZhan/muho/releases/latest) · [快速开始](#快速开始) · [工作原理](#工作原理) · [文档](./docs/README.md) · [English](./README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />
  <img src="./docs/assets/workbench-light.png" width="100%" alt="Muho 按机器展示六个节点。GPU 延迟测试遇到显存不足，审查节点正在核对记录，主控节点等待用户决定。" />
</picture>

<em>演示数据 · 两台机器、五个编程智能体和一个终端</em>

</div>

## 实验跑到一半，显存不够了

图里的基线测试已经完成，延迟测试却在批大小为 64 时耗尽了显存。如果把批大小减半，测出来的结果还能和基线直接比较吗？

- **先看现场。** 点开 `gpu-01` 上的终端，对照基线检查运行记录。切到节点树，还能看出这轮实验是谁派发的。
- **在收件箱里做决定。** 智能体可以用 `muho ask-human` 提问。你在 Inbox 里答复，意见就会回到提问的节点。发给忙碌节点的普通消息会排队等候。
- **把结果交给下一位。** 审查节点把核验过的数字写进 `shared/metrics.md`，另一台机器上的写作节点就能据此更新报告。在「文件」中查看差异，点击具体代码行即可把意见发给对应的智能体。

Muho 把共同目标、智能体、终端、共享文件和看板组织成一个 **Mission**。你可以直接操作其中一个节点，也可以在侧栏里让 **Muho Bot** 跨 Mission 协调工作。

> 哪些实验在等我做决定？先让审查节点确认两种批大小下的数据能不能直接比较，再决定要不要重跑。

## 快速开始

在运行 Muho Server 的机器上安装 [Herdr Core](https://herdr.dev/core/)（`hc`）。在哪台机器上跑智能体，就在哪台机器上装好相应的 CLI 并登录。

**支持的 CLI** · Codex（`codex`）· Claude Code（`claude`）· OpenCode（`opencode`）· Kimi Code（`kimi`）· Antigravity（`agy`）· Pi（`pi`）

### 桌面版

[下载 Muho Desktop](https://github.com/AjaxZhan/muho/releases/latest)。**macOS** 提供 Apple Silicon 和 Intel 版 DMG，**Linux** 提供 x64 版 AppImage 和 DEB。桌面版内置本机 Muho Server。

在 macOS 上，也可以从终端安装并打开桌面版。

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh -s -- --desktop --open
```

> [!IMPORTANT]
> 请选择可信的项目目录。Muho 默认以 `--yolo` 启动 Codex，以 `--dangerously-skip-permissions` 启动 Claude Code。它们可以直接修改文件、执行命令，无需逐次确认。[查看各 CLI 的启动设置](./docs/architecture/04-harness-and-muho-skill.md)

1. 点击「新建 Mission」，填入 ID，例如 `first-run`。
2. 点击「添加节点」，把节点 ID 设为 `lead`，选择本机、项目目录和要使用的 CLI。
3. 在自动打开的终端里输入「找到项目的测试命令，跑一个有代表性的测试，告诉我结果」。也可以再加一个纯终端节点，同时查看日志。

<details>
<summary><strong>CLI 和 Web 工作台</strong> · 适用于 macOS 和 Linux 的 x64、arm64 机器</summary>

在准备运行 Muho Server 的主机上安装 CLI 和 Web 工作台。[安装脚本](./scripts/install.sh) 会校验发布包，默认把 `muho` 安装到 `~/.local/bin`。

```sh
curl -fsSL https://raw.githubusercontent.com/AjaxZhan/muho/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
muho serve
```

打开终端输出的一次性登录链接，保持服务运行。如果想用命令行创建同样的 Mission，在这台主机的可信项目目录下另开一个终端。下面以 Codex 为例。

```sh
muho mission create first-run --name "First run"
muho node add lead -m first-run --machine local --workspace "$PWD" --client codex
muho reconcile -m first-run --apply
muho send lead -m first-run "找到项目的测试命令，跑一个有代表性的测试，告诉我结果。"
```

在工作台打开 `first-run → lead` 就能跟进会话。想先预览 Muho 将启动哪些终端，可以把 `--apply` 换成 `--dry-run`。

</details>

## 工作原理

```mermaid
flowchart LR
    client["桌面端 · Web · CLI"] --> server["Muho Server"]
    server --> local["本机 · 智能体和终端"]
    server -->|SSH| remote["远端 · 智能体和终端"]
```

**Muho Server** 保存 Mission 状态、消息队列和共享文件。**Herdr Core** 在各台执行机上托管终端。只要主机和进程持续运行，关掉工作台之后再连回来，就能接着看原来的会话。

| 想做什么 | 在 Muho 里怎么做 |
| --- | --- |
| 同时修两个问题 | 为每个智能体分配独立的 Git worktree，在「文件」里对比分支改动。 |
| 接手已有工作 | 把正在运行的 Herdr 终端纳入 Mission，延续原来的会话。 |
| 跨机器交接 | 各台机器使用自己的代码目录，通过 `shared/` 传递选定的文件，用看板上的依赖关系安排先后顺序。 |
| 换台设备继续工作 | 把 Muho Server 放在常开主机上，通过 SSH 接入，还能把远端开发服务的端口转发到本机。 |

### 加一个远端终端

在「设备」中添加 SSH 主机。回到 `first-run`，在 `lead` 下添加一个纯终端节点，选择刚接入的机器和远端已有的目录。

用 CLI 操作时，将 `gpu-box` 换成 Muho Server 能通过 SSH 访问的主机，将 `/srv/project` 换成远端目录。`--install` 会请求在远端安装 Herdr Core。

```sh
muho machine add gpu-box --name gpu --install --no-sync
muho node add bench -m first-run --parent lead --machine gpu --workspace /srv/project --client none
muho reconcile -m first-run --apply
```

打开 `lead` 下的 `bench` 就能运行基准测试。如果远端已经配置好 Claude Code，也可以在添加节点时指定 `--client claude`。

## 从源码运行

安装 [Bun](https://bun.sh/) 后，可以先在浏览器里体验示例 Mission。

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
bun run dev:web
```

打开 Vite 输出的地址。工作台连不上本机 Muho Server 时会展示演示数据。要使用真实会话，在另一个终端运行 `bun run packages/cli/src/bin.ts serve`，再到工作台输入一次性登录码。

## 参与贡献

提交 PR 前请阅读[仓库指南](./AGENTS.md)和[术语表](./GLOSSARY.md)，并运行 `bun run typecheck`、`bun run test` 和 `bun run build` 检查改动。

[文档目录](./docs/README.md) · [CLI 参考](./docs/architecture/07-cli-spec.md) · [架构概览](./docs/architecture/00-system-overview.md) · [反馈问题](https://github.com/AjaxZhan/muho/issues)
