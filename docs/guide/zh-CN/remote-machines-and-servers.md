# 远端执行机与多 Server

Muho 把**执行机（跑终端）**、**Muho Server（管状态）**和**客户端（操作界面）**拆得很干净。你可以从笔记本直连几台 GPU 服务器，也可以把 Server 放进常开的 Mac Mini 或 Linux 主机，换哪台电脑连上去看到的都是同一份现场。

## 在桌面端通过 SSH 打开远端 Mission

在远端主机启动 Muho Server 后，展开桌面端左侧栏，点击「本机」旁的「连接 SSH」。填写 Server ID、SSH 主机别名或 `user@host` 和远端端口（默认 `3721`），连接后即可继续使用远端已有的 Mission 和会话。点击左上角的 Server 名称可以切换连接。

连接远端后，Server 名称下方每 2 秒刷新一次连接状态。**ms** 表示本机到 Muho Server 的往返延迟。**↑** 表示本机发往 Server 的速率，**↓** 表示本机从 Server 接收的速率。两项速率统计工作台的实际流量，空闲时接近零。打字回显变慢时，可以同时观察延迟是否升高或出现「超时」。

如果希望当前 Mission 里的某个 Agent 用另一台机器运行，在「设备」里添加执行机，再为节点选择这台机器。

## 把本机文件交给 Agent

在桌面端或浏览器中打开 Agent 节点，将一个或多个文件拖进中间的终端，或点击工具栏的回形针。松开前可以看到目标机器。Muho 把文件上传到该节点所在执行机的临时目录，在光标处插入绝对路径。补充问题后按回车发送。

每个文件最多 16 MiB，支持普通文件。请等路径出现后再切换会话。多文件上传中途失败时，已上传的副本保留在临时目录，需要重新选择文件才能插入整批路径。

## 管理执行机与全局 Skill

执行机在同一个 Muho Server 下跨 Mission 共享；在新建节点、端口转发、记忆插件安装或绑定科研论文目录等流程中，均提供可搜索的执行机下拉框与远端目录选择器。精选全局 Skill 也在顶层统一纳管并增量同步到所有在线机器（绝不覆盖用户自有本地 Skill）：

```sh
muho machine ls --refresh                  # 在线态、已装 CLI 与 Skill 同步情况
muho machine add gpu-box --name gpu1 --install
muho machine info gpu1 --refresh           # 硬件、GPU 显存/温度/功耗与高占用进程
muho machine connect gpu1 && muho machine rename gpu1 gpu-a100 && muho machine update-hc gpu-a100
muho skill add https://github.com/org/my-skills --subpath skills/review --name review && muho skill sync
```

### 手动关闭与开启 SSH 连接

想临时断开一台休眠或维护中的 SSH 执行机，又不想删除它在各 Mission 里的节点？

1. 在 **设备** 列表或设备详情页，点击该 SSH 执行机的 **关闭连接**。
2. Muho 会停止该机器的 SSH 连接、反向回连隧道、重试计时器以及关联的端口转发，同时**完整保留设备和所有节点**。
3. 自动连接会一直保持暂停，**即使重启 Muho 也不会自动重连**，直到你手动点击 **开启连接** 才按原配置恢复（节点保留原终端地址）。
4. 若未能确认 SSH 已彻底断开，界面会提示 **关闭未确认**；点击 **重试关闭** 确认清理完成后再按需重新开启。

## 远端机器零额外依赖

远端执行机**不用装** Bun、Node.js、SQLite，也不用手工装 `muho`。接入或 `reconcile` 时，Server 会把单文件零依赖 POSIX 薄客户端推送到远端 `~/.muho/bin/muho`。

远端节点执行 `muho send`、`muho shared`、`muho kanban` 时，自动选路回连 Server：
- **`direct`**：Tailscale 或可达内网直连。
- **`ssh-reverse`**（SSH 机器默认）：Server 维护反向隧道，支持 TCP 或 Unix Socket（配合 Codex `--add-dir` 在禁网沙箱里也能通）。
- **`hc-relay`**（兜底）：禁用了 SSH 端口转发时，借 `hc-core` 通道中继。

## 常开无头 Server 与多端连接

把 Server 部署在常开主机上，合上笔记本也不中断任务：

```sh
muho serve --headless --display-name "Lab Mac Mini"
muho server install-service --write   # 生成/安装 launchd 或 systemd 用户服务
```

客户端有两条安全连法（书签存在 `$MUHO_HOME/servers.yaml`，桌面版与 CLI 共用）：

- **走 `ssh -L` 零端口暴露（推荐）**：不用对公网开任何端口。
  ```sh
  muho server add lab-mini --ssh-host mini.tailnet --remote-port 3721 --name "Lab Mac Mini" --use
  ```
- **走 HTTPS 一次性配对串**：适合 Tailscale Serve 等 HTTPS 入口（5 分钟过期，换取可随时吊销的 `client_token`）：
  ```sh
  muho server pair --public-url https://muho.example.ts.net     # Server 主机签发
  muho server add lab-mini --pair "muho-pair://..." --use       # 客户端配对
  muho server token ls && muho server token revoke <token_id>   # 查看或立刻吊销
  ```

CLI 里用 `-S <id>` 按次切换 Server；桌面版可以直接多窗口并行连多台 Server，彼此严格隔离。

## 客户端端口转发

无论 TensorBoard、Jupyter 还是开发服务跑在远端 Server 宿主机，还是跑在更下游的 SSH GPU 机器上，都能一键转到本机 `localhost`：

```sh
muho port listening --machine gpu1
muho port forward 6006 --machine gpu1 --local 6006
```

在 Muho Desktop 的 **端口** 面板输入远端端口，展开 **端口高级设置**，打开 **启动时自动转发** 后点击 **转发**。开关默认关闭。下次启动时，Muho 会优先使用指定的本机端口，遇到占用时会在面板显示实际端口。

已转发的端口可以用旁边的图钉开启或关闭自动转发。关闭后，当前转发会持续到手动停止或退出应用。点击停止会同时取消自动转发。

端口转发只认 Operator 凭证、只允许回环端口，受管节点无法调用。

传输安全与多 Server 隔离实现见 [通信与隧道设计](../../architecture/03-comm-mcp-and-tunnel.md) 与 [Web API 与安全模型](../../architecture/06-web-api-and-security.md)。
