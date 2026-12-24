# 远端执行机与多 Server

Muho 清晰拆分了**执行机（Layer 3，运行 Agent 与终端）**、**Muho Server（Layer 2，控制面真值）**与**Muho 客户端（Layer 1，桌面/Web/CLI 外壳）**。你既可以从笔记本直连多台 GPU 服务器，也可以在常在线的 Mac Mini 或 Linux 主机上部署无头 Muho Server 供多台电脑共享。

## 管理远端执行机（`muho machine`）

执行机属于顶层 **设备（Machines）** 基础设施域，在同一 Muho Server 下的所有 Mission 间共享：

```sh
# 查看所有设备在线态、已安装 Harness 与 Skill 同步摘要
muho machine ls --refresh

# 添加 SSH 执行机，并在缺失时自动安装 Herdr Core
muho machine add gpu-box --name gpu1 --install

# 查看实时硬件、GPU 显存/温度/功耗、磁盘与高占用进程遥测
muho machine info gpu1 --refresh

# 重连、重命名（自动联动更新 Mission 节点与 Skill 目标）或推送本机 hc 更新
muho machine connect gpu1
muho machine rename gpu1 gpu-a100
muho machine update-hc gpu-a100
```

### 跨机精选全局 Skill 同步

在 Server 主节点统一纳管精选 Skill，增量同步至所有在线执行机（先按 `tree_hash` 差量分发至 `~/.muho/skills/<id>/`，再软链至各已安装 Harness 目录，绝不覆盖用户原有未纳管的本地 Skill）：

```sh
muho skill add https://github.com/org/my-skills --subpath skills/review --name review
muho skill ls
muho skill sync
```

## 自动推送薄客户端与三模式自适应回连隧道

远端执行机**无需**安装 Bun、Node.js、SQLite，也无需手动安装 `muho`。

1. **零依赖 POSIX `muho` 薄客户端**：在接入设备或 `muho reconcile` / `muho sync` 时，Muho Server 按 SHA-256 差量校验，经 `hc file.write` 自动将单文件零依赖 POSIX 薄客户端推送到远端 `~/.muho/bin/muho`，并自动注入受管终端 `PATH`。
2. **三模式自适应回连隧道（`TunnelManager`）**：远端节点调用 `muho send`、`muho shared`、`muho kanban` 时，携带节点级 `MUHO_NODE_TOKEN` 根据网络条件自动选路回连 Server：

| 模式 | 适用场景 | 原理 |
| :--- | :--- | :--- |
| **`direct`** | Tailscale 或可达内网 | 通过私网直连 `MUHO_HUB_URL`。 |
| **`ssh-reverse`**（SSH 机器默认） | 常规 SSH 远端执行机 | Server 为每台 SSH 主机监督反向隧道，支持 TCP 转发（`-R 127.0.0.1:<rport>:127.0.0.1:3721`）或 **Unix Domain Socket**（`-R /tmp/muho-<m>.sock:...`，配合 Codex `--add-dir` 甚至可在严格禁网沙箱内穿透回连）。 |
| **`hc-relay`**（兜底） | `--via` 非标准通道或禁用 SSH 端口转发的主机 | 借 `hc-core` 文档与事件通道中继 RPC，无需额外开放端口。 |

## 纯客户端与多 Muho Server 架构

笔记本合盖会休眠，但把 Muho Server 部署在常开主机（如 Mac Mini 或 Linux 工作站）后，多台电脑都可以作为纯客户端连入同一份强一致工作台。

### 1. 启动常驻无头 Muho Server

在常开主机上启动：

```sh
muho serve --headless --display-name "Lab Mac Mini"
```

也可一键生成/安装用户级后台服务（`launchd` / `systemd`）：

```sh
muho server install-service --write
```

### 2. 通过零暴露 `ssh -L` 隧道连接（推荐）

在客户端登记一个 **Server Profile**（保存在 `$MUHO_HOME/servers.yaml`，桌面版与 CLI 共享），全程走 `ssh -L` 转发，无需向公网暴露任何端口：

```sh
muho server add lab-mini --ssh-host mini.tailnet --remote-port 3721 --name "Lab Mac Mini" --use
muho server ls
```

### 3. 通过可吊销 `muho-pair://` HTTPS 配对连接

若远端 Server 已通过 HTTPS（或 Tailscale Serve）可达，可在 Server 主机签发一次性、5 分钟有效期的高熵配对串：

```sh
# 在 Server 主机执行
muho server pair --public-url https://muho.example.ts.net
```

在客户端完成配对：

```sh
# 在本机执行
muho server add lab-mini --pair "muho-pair://..." --use
```

配对后客户端将获得独立的可吊销 **`client_token`**。随时可查看或吊销令牌（吊销瞬间即以 `4001` 断开该令牌名下所有活跃 WebSocket）：

```sh
muho server token ls
muho server token revoke <token_id>
```

使用 `--server` / `-S <id>` 可在命令行按次切换 Server；在 Muho 桌面版中，更可单窗口切换或多窗口并行连接多个 Server——每个连接由独立端口（`47200–48199`）的 `LoopbackProxy` 实施 `Host`、`Origin` 与端口专属 Cookie 三重隔离。

## 客户端端口转发（Client Port Forwarding）

无论开发服务器、TensorBoard 还是 Jupyter 跑在远端 Muho Server 宿主机（**Layer 2**）上，还是跑在更下游的 SSH GPU 执行机（**Layer 3**）上，都可以通过经鉴权的 Raw TCP-over-WebSocket（`WS /ws/ports/tunnel`）一键转发到本机 `http://localhost:<port>`：

```sh
# 扫描目标 Server 宿主机（或下游执行机）上的回环监听端口
muho port listening
muho port listening --machine gpu1

# 将 gpu1 上的 6006 端口（如 TensorBoard）转发到本机 localhost:6006
muho port forward 6006 --machine gpu1 --local 6006
```

在 Muho 桌面版中，也可以直接在 **端口（Ports）** 面板一键开关转发并在本机浏览器打开。

> [!IMPORTANT]
> 端口转发仅允许 Operator / 可吊销 `client_token` 原生 Bearer 凭证（严禁 `MUHO_NODE_TOKEN`），拒绝浏览器 `Origin` 防跨站劫持，且仅限拨号回环端口，拒绝任意第三方主机地址。
