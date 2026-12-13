---
status: accepted
date: 2026-12-13
version: v1.1
diagrams:
  - ../diagrams/09-client-server-architecture.html
  - ../diagrams/10-server-connect-and-routing-workflow.html
  - ../diagrams/11-remote-server-sequence.html
---

# ADR-0010: 纯 Client / Server 分层与多 Muho Server 切换架构

## 1. 背景与架构反思

Muho v1.0 将桌面客户端（`apps/desktop`）与控制面进程（`muho serve`）隐式绑定在同一台本机 `127.0.0.1:3721` 上。当用户在**多台常用电脑 + 无 GUI 服务器**（例如家里常开的 Mac Mini、公司电脑、外出笔记本、以及实验室/公司 Linux 服务器）上协同使用时，存在三大缺口：

- 希望在多台安装了 Muho Desktop 的电脑上看到**完全一致的 Mission 清单、看板、Inbox 与终端状态**；
- 服务器上只运行 headless 服务端，不安装窗口桌面端；
- 公司环境与个人环境需要**清晰、诚实、无隐式穿透**的隔离边界。

### 1.1 为什么否决「多 Hub 联邦 + Group + `private/shared`」与「纯 Vault 同步」？

| 候选方案 | 架构评估 | 结论 |
| :--- | :--- | :--- |
| **多 Hub 联邦聚合 + 自定义 Group + `private/shared`** | ① **概念回环（Circular Model）**：`Mission` 底层绑定 `Machine`，顶层又靠 `Machine` 当 Hub 互相聚合同步 `Mission`，实体职责重叠；② **虚假安全感**：同 OS 用户下 Agent 与终端可通过 `hc` / Shell 互访，API 层 `private` 无法提供真正的 OS 安全边界；③ **隐式网络穿透**：为同步清单顺带把一方机器变成另一方不可达内网的隐式跳板；④ 需额外维护跨 Hub 主键碰撞、权限矩阵与复杂聚合层 | **否决** |
| **纯文本 Vault（Git/网盘）同步 + 本机直连 `hc`** | 无回环、零代理穿透，但与 Muho 核心有状态控制面冲突：远端 Agent 需通过 `MUHO_HUB_URL` 回连唯一 Daemon 执行 `muho send` / `kanban` / 异步队列与自动调度，多机各跑 Daemon 会导致回调漂移与调度脑裂 | **否决** |
| **纯 Client / Server 分层 + 多 Muho Server 切换（采纳）** | **严格无环三层直线**：`Muho App / CLI（纯客户端）→ Muho Server（独立控制面）→ hc Machines（执行机）`。零概念回环、零脑裂、零虚假 `private` 承诺、权限边界与所连 Server 100% 透明对齐、完美复用现有 HTTP/WS 底座 | **采纳** |

---

## 2. 严格无环三层领域模型与规范命名

遵循 [GLOSSARY.md](../../GLOSSARY.md) 词汇红线（严禁使用 `Workspace` 作为顶层域名称，亦避免与现有 7 个 CLI 命令的 `--workspace <path>` 参数冲突），Layer 2 控制面实体统一命名为 **`Muho Server`**（客户端登记项称 **`Server Profile`**）：

```text
  [Muho App / CLI / 浏览器]   ────────▶   [Muho Server]   ────────▶   [hc Machines]
  纯客户端外壳（可装 N 台）                  控制面大脑（本机或远端）        纯执行机器（仅需 hc）
```

| 层级 | 规范术语 | 唯一职责 | 数量与边界 |
| :--- | :--- | :--- | :--- |
| **Layer 1 · 客户端层** | **`Muho App`（Desktop / Web） & `muho` CLI** | 展示 UI、承载本机交互能力（剪贴板、本地打开、系统通知），按用户选定的 `Server Profile` 发起连接 | 可安装在任意多台电脑上；**不存储业务真值，不充当其他设备的同步中介** |
| **Layer 2 · 控制面层** | **`Muho Server`**（由 `muho serve` 驱动） | 唯一控制面大脑：独占管理该实例的 SQLite、`mission.yaml`、`shared/`、`kanban/`、Reconciler、异步投递队列、调度器、Skills 与模型目录 | 每个独立信任域/环境 1 个（如 `Local`、`Mac Mini`、`Company`）；可本机按需启动，也可在 Linux/Mac 服务器上 `muho serve --headless` 常驻 |
| **Layer 3 · 执行层** | **`hc` Machines（设备池）** | 通过 `hc-core` 运行 Agent Node 与 Pure Terminal 的物理/虚拟机器 | 永远只位于所属 `Muho Server` 下游；不反过来向其他 Server 同步 Mission |

### 2.1 真实使用拓扑与安全边界（显式、诚实、零意外穿透）

- **个人多机协同（家里 Mac Mini + 外出笔记本 + 实验室 GPU）**：Mac Mini 常驻运行 `Muho Server`（挂接实验室 GPU 等 `hc` 机器）；Mac Mini 与外出笔记本的 `Muho App` 均连接至同一个 `Mac Mini` Server → **Mission 清单、看板、Inbox、终端、归档 100% 强一致**。
- **服务器纯后台托管**：Linux/云主机仅运行 `muho serve --headless`（不装桌面端），任意多台电脑的 `Muho App` 或浏览器均可直接连接。
- **公司与个人严格物理隔离**：公司机运行独立的 `Company` Server，家里运行独立的 `Mac Mini` Server；公司电脑上的 `Muho App` 仅配置 `Company` Server（不登记个人 Server）；外出笔记本可按需在 `Local`、`Mac Mini`、`Company` 之间切换（或开独立窗口）；**网络穿透边界 100% 显式透明**，等价于主动登录对应跳板机/VS Code Remote。
- **笔记本断网自治**：随时切回内置 `local` Server（拉起本机轻量 Daemon）离线工作，与远端 Server 互不干扰。

---

## 3. 核心设计决策

### D1. 服务端稳定身份与客户端 `servers.yaml`（向后 100% 兼容）

1. **服务端稳定身份（`$MUHO_HOME/identity.json`，Daemon 首次启动自动生成）**：
   ```json
   {
     "server_id": "srv_01jfa9k2x7...",
     "machine_id": "m_01jfa9k2x7...",
     "display_name": "zhan-mac-mini"
   }
   ```
   - **消除 `"local"` 坐标歧义**：`mission.yaml` 与 SQLite 保持 `hc_machine: "local"` 不变以 100% 向后兼容；Server 在 `/api/ui/system/info`、`/api/ui/machines` 与节点 DTO 中额外返回 `server_machine_id` 与 `server_display_name`。远端连接时 UI 自动将 `"local"` 渲染为 **`zhan-mac-mini (Server)`**，且目录选择器（`GET /api/ui/fs/dirs`）标题栏明确标注当前浏览的是 `<display_name> (Server)` 磁盘。

2. **客户端 Server 登记表（`$MUHO_HOME/servers.yaml`，Desktop 与 CLI 共享）**：
   ```yaml
   version: 1
   active_server: mac-mini
   servers:
     - id: local
       name: 本机 (Local)
       kind: local                     # 内置项，不可删除；使用本机 daemon.json
     - id: mac-mini
       name: 家里 Mac Mini
       kind: remote
       transport:
         mode: ssh-tunnel              # ssh-tunnel | direct
         ssh_host: mac-mini            # 复用 ~/.ssh/config，零公网暴露
         remote_port: 3721
       credential_ref: cred_mac_mini   # 仅存索引，令牌存 0600 文件或 macOS Keychain
     - id: cloud-dev
       name: 云端开发机
       kind: remote
       transport:
         mode: direct
         url: https://dev-box.tailnet.ts.net:3721
         tls_sha256: null              # 可选：私有自签证书指纹 pinning
       credential_ref: cred_cloud_dev
   ```
   - 凭据独立存放于 `$MUHO_HOME/server-credentials.json`（强制 `0600` 权限，macOS 可选系统 Keychain），YAML 不含明文令牌。

### D2. 传输通道、`LoopbackProxy` 三重防线与 Cookie 隔离

结合现有代码（[capabilities/default.json](../../apps/desktop/src-tauri/capabilities/default.json) 与 [auth.ts](../../packages/core/src/daemon/auth.ts)），Desktop 统一采用 **「每窗口独立的 Tauri 本机回环代理（`LoopbackProxy`）」** 架构，**并严格封堵跨站 WebSocket 劫持（CSWSH）与同 Host 跨端口 Cookie 泄露**：

1. **确定性优先代理端口（保留 WebView `localStorage`）**：
   - 每个 `server_id` 通过稳定哈希映射到确定性优先端口段 `47200–48200`（端口冲突时回退随机端口），避免每次重启端口变动导致前端 `localStorage`（如展开态、主题偏好）重置与垃圾 Origin 堆积；
   - 基于 `tokio` + `hyper` + `tokio-tungstenite` + `rustls-platform-verifier`（自动信任 macOS Keychain 中的企业私有 CA，并支持可选 `tls_sha256` pinning）实现轻量 HTTP + WebSocket + TLS 转发。

2. **`LoopbackProxy` 入站三重强制防线（杜绝任意浏览器页面跨站 RCE）**：
   - **防线 1（防 DNS Rebinding）**：严格校验入站 `Host === "127.0.0.1:<proxy_port>"`；
   - **防线 2（防跨站 CSRF / CSWSH）**：对所有非安全 HTTP 方法及 `/ws/*` 升级请求，严格校验 `Origin === "http://127.0.0.1:<proxy_port>"`；
   - **防线 3（防同机未授权进程/浏览器蹭端口）**：Tauri 启动 WebView 时导航至 `http://127.0.0.1:<proxy_port>/?__muho_pboot=<32B_random>`，`LoopbackProxy` 一次性消费该引导码并签发**端口专属 Cookie**（`__muho_p_<proxy_port>=<32B_secret>; HttpOnly; SameSite=Strict; Path=/`）。**三道校验全部通过后，`LoopbackProxy` 才向上游注入 `Authorization: Bearer <client_token>`**；任意一项失败即刻返回 `401 / 403`。

3. **严格 Cookie / Header 隔离（防 RFC 6265 同 Host 跨端口泄露 `uiToken`）**：
   - 因为浏览器 Cookie 按 Host (`127.0.0.1`) 共享、**不按端口隔离**，`LoopbackProxy` 必须：
     - 向上游转发前**彻底剥离入站 `Cookie` 与 `Origin` 请求头**（既杜绝本机 `muho_session` 泄露给远端 Server，又使 Server 端无需削弱现有 `Origin` 白名单——实测 `server.ts` 对无 `Origin` 的合法 Bearer 请求天然放行，同时保留纯浏览器 Cookie 会话的严格 CSWSH 防护！）；
     - 将上游响应返回 WebView 前**彻底剥离所有 `Set-Cookie` 响应头**，防止远端 Server 覆写本机 Cookie 罐导致多窗口互踩；
   - 建议本机 `local` Server 在 Desktop 中亦统一经 `LoopbackProxy`（或改用带端口的 Cookie 名），使主 `uiToken` 永不落入 `127.0.0.1` 共享 Cookie 罐；纯浏览器通过 `Direct` HTTPS 登录时，服务端 `Set-Cookie` 强制附加 `Secure` 属性并签发可吊销会话令牌。

4. **两种远端传输模式与真实网络健壮性**：
   - **Mode A · `ssh-tunnel`（默认推荐）**：
     - 远端 Server 继续仅监听 `127.0.0.1:3721`，零防火墙暴露；
     - Tauri 托管 `ssh -N -L 127.0.0.1:<tunnel_port>:127.0.0.1:<remote_port> <ssh_host>`，固定附加非交互参数：`-o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=accept-new`（遇未知主机指纹或私钥密码/2FA 失败时明确弹窗提示 `ssh-add` / `ControlMaster` 或改用 Direct 配对，绝不静默卡死）；
     - Desktop 监听系统睡眠唤醒事件，唤醒后主动探活并快速重建假死隧道（不等 30–45s 超时）。
   - **Mode B · `direct`（Tailscale / LAN / 企业反向代理 HTTPS）**：
     - 服务端 `muho serve --host <ip>` 默认拒绝 `--host 0.0.0.0`（须显式 `--allow-insecure-bind` 并输出风险提示）；
     - 当绑定 `0.0.0.0` 时，`$MUHO_HOME/daemon.json` 的 `url` 仍固定写 `http://127.0.0.1:<port>`（专供本机 CLI/Agent 回连），外部地址单独记录于 `publicUrl`。

5. **可吊销客户端令牌（`client_tokens`）与高熵配对**：
   - SQLite 新增 `client_tokens(id PK, name, client_machine_id, token_hash, created_at, last_used_at, revoked_at)`；32-byte 随机令牌经 `SHA-256` 哈希落盘；
   - **SSH 一键配对**：Desktop 通过 SSH 执行 `PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" muho --server local server token create --name '<desktop>' --client-machine-id '<id>' --json` 自动获取专属令牌；
   - **Direct 高熵配对**：服务端 `muho server pair` 生成 **≥128-bit 一次性配对串**（`muho-pair://<base64url({url, code, server_id, tls_sha256?})>`）；`POST /api/auth/pair` 强制**单次消费 + 5 分钟 TTL + 单码累计失败 3 次即作废 + IP 限流 + 默认仅允许 `https://` / 回环 / Tailscale CGNAT (`100.64.0.0/10`)**（明文 LAN HTTP 需服务端显式 `--allow-insecure-http`）；
   - **吊销即时断连**：`WsData` 增加 `clientTokenId?: string`，`MuhoDaemon` 维护 `socketsByTokenId: Map<string, Set<ServerWebSocket<WsData>>>`，调用 `muho server token revoke <id>` 后立即遍历 `ws.close(4001, 'token_revoked')` 并释放该连接的 `terminalControllers` 控制权。

### D3. 多窗口能力、版本偏斜兜底与本机能力分流

1. **Tauri 多窗口注册表与能力配置**：
   - 更新 [capabilities/default.json](../../apps/desktop/src-tauri/capabilities/default.json) 的 `"windows"` 为 **`["main", "server-*"]`**，并按最小权限显式声明新增命令；
   - Rust 主进程维护 `window_label ↔ { server_id, proxy_port, tunnel_handle }` 注册表，消除 `lib.rs` 与 `notifications.rs` 中对 `"main"` 单窗口的硬编码。

2. **Tauri 壳 ↔ 远端 Server `web-dist` 版本偏斜防护**：
   - WebView 直接加载目标 Server 提供的 `web-dist`（确保 Web UI 与 Server API 100% 版本一致）；
   - Tauri 通过 `initialization_script` 向页面注入能力桥 `window.__MUHO_DESKTOP_BRIDGE__ = { apiVersion, clientMachineId, activeServerId, isRemoteServer, capabilities: [...] }`，前端按能力探测平滑降级；
   - **原生菜单栏兜底**：macOS 顶部菜单栏常驻 `Server → 切换 Server / 新建窗口 / 切回本机 (Cmd+Shift+K)`，即便连上无切换器的旧版 Server（如 v1.0）或远端页面异常，用户也随时有 100% 可用的逃生与切换入口；
   - 远端失联或收到 `401` 时，`LoopbackProxy` 拦截并返回本地 `splash/` 恢复与切换页，支持自动重连或一键切回 `local`。

3. **Desktop 本机能力 vs Server 能力精确分流**：
   - **剪贴板写入**：Desktop 环境下首选 Tauri 原生 `write_local_clipboard`（优于易在 WKWebView 异步失败的 `navigator.clipboard`）；**仅当 `isRemoteServer === false` 时才允许回退 `POST /api/ui/clipboard`**，杜绝静默写入远端 Mac Mini 剪贴板或在无 GUI Linux Server 上报 500；
   - **`Cmd+Click` 打开 URL**：`http(s)://` 链接无条件由当前操作机本机 Tauri `open_local_url` 或浏览器打开；
   - **`Cmd+Click` 打开文件路径**：仅对文件路径比对 `node.canonical_machine_id === desktop.client_machine_id`（一期精确覆盖 `hc_machine === 'local'` 映射到 `server_machine_id`；下游 `hc` 远端机器默认按远端处理，后续可扩展按需探测）。命中本机时由 Rust `open_local_path` 复刻 [open-target.ts](../../packages/core/src/system/open-target.ts) 的 `~/`、`cwd` 相对路径、`:line:col` 与折行 `fallbackTarget` 解析并本地打开；未命中则提示远端位置并提供复制路径 / 只读预览；
   - **原生系统通知去重**：Tauri 环境下由 **Rust 主进程唯一持有 `?desktop_notify=1` 订阅**（默认覆盖已打开窗口的 Server + 用户显式勾选后台通知的 Server），WebView 检测到桥接标志后不再重复触发 `send_desktop_notification`；点击通知按 `userInfo.serverId` 精准聚焦对应窗口（或切窗）并定位至 `(missionId, nodeId)`；
   - **远端更新与重启防误操**：当 `isRemoteServer === true` 时，[SettingsView.tsx](../../apps/web/src/components/SettingsView.tsx) 严禁调用本地 `relaunch_desktop_app`（避免给 Mac Mini 升级后误重启笔记本 App），统一走远端 `POST /api/ui/system/daemon/restart`，并在设置页清晰区分「当前远端 Server 更新」与「本机 Desktop App 更新」。

4. **断连自动恢复分层与同窗口 PTY 控制权继承**：
   - **区分「客户端↔Server 断连」与「Server↔终端死亡」**：笔记本合盖唤醒或切换网络时，远端 Server 上的 Agent 终端依然存活；Tauri 优先重建 `ssh -L` 隧道，WebView `XtermCanvas` 仅重新 `attach` 既有 PTY，**绝不因客户端网络抖动误触发服务端 `ensureAgentNodeAlive` 复活或消耗熔断配额**；
   - **PTY WebSocket 心跳与同窗口重连继承控制权**：Server 侧对 PTY WebSocket 实施轻量 `15s` Ping/Pong 心跳以快速清理半开僵尸连接并释放 `terminalControllers`；客户端 `attach` 携带稳定 `window_id`（每窗口独立），**同一窗口断线重连时直接顶替自身旧连接继承交互控制权（`observe: false`）**，防止笔记本合盖唤醒后“自己把自己降级成只读观察”。

### D4. Headless Server 模式与 CLI 多 Server 上下文

1. **对齐现有 `muho serve` 体系（不造冲突命令）**：
   - 扩展现有 `muho serve --headless [--host 127.0.0.1] [--port 3721] [--allow-insecure-bind]`（`--headless` 自动关闭服务端 `osascript` 通知兜底、`/api/ui/open` 与 `/api/ui/clipboard`）；
   - 新增服务端运维与令牌命令：`muho server info`、`muho server pair`、`muho server token ls|create|revoke`、`muho server install-service`（生成 Linux `systemd --user` / macOS `launchd` 常驻模板）。
2. **CLI 多 Server 上下文（零冲突）**：
   - 新增客户端登记管理：`muho server ls|add|use|rm`；
   - 新增全局标志 **`--server <id>`**（短选项 `-S`）与环境变量 **`MUHO_SERVER`**（完全避开现有 `--workspace <path>` 与 `muho context`）；
   - 更新 [context.ts](../../packages/cli/src/context.ts) `resolveCliContext()` 优先级：
     1. **受管 Agent 节点模式（`MUHO_NODE_TOKEN` 存在）**：**严格最高优先级**，仅使用注入的 `MUHO_HUB_URL` / `MUHO_HUB_SOCK` / `hc-relay`，**绝对忽略 `servers.yaml` 与 `MUHO_SERVER`**；
     2. **Operator 模式**：`--server` > `MUHO_SERVER` > `servers.yaml.active_server` > 本机 `daemon.json`；
   - 修正 `muho daemon restart` 重启后轮询探活复用当前 `ServerContext`（不再硬编码读取本机 `daemon.json`）；
   - `ssh-tunnel` 模式下，Desktop 将活跃隧道记录于 `$MUHO_HOME/tunnels.json`（含 `{ pid, local_port, server_id, started_at }`），CLI 复用前先做 `kill(pid, 0)` + 轻量 `/api/ui/system/info` 校验防陈旧文件；Desktop 未运行时 CLI 使用 `ssh -o ControlMaster=auto -o ControlPersist=5m` 按需转发，杜绝孤儿进程。

### D5. UI 渐进显露（单机用户 0 感知）

- 未配置远端 Server 时，界面仅在 `LeftRail` 顶部显示极轻的 `本机 ▾` 与「+ 连接远端 Server」入口；
- 添加 1 个以上远端 Server 后，支持单窗口一键切换与「在新窗口打开」，连接远端 Server 时顶部标题栏展示轻量环境徽章（如 `Mac Mini · SSH`）防止误操作。

---

## 4. 分阶段实施路线、文档同步与验证基线

### 4.1 分期实施
- **Phase 1 · 服务端身份、可吊销令牌与 CLI 上下文（`packages/core` + `packages/cli`）**：
  - 实现 `identity.json`、`client_tokens` 表、`WsData.clientTokenId` 吊销断连、`POST /api/auth/pair`（高熵 + 限流 + 3 次熔断）、`muho serve --headless`、`--host 0.0.0.0` `daemon.json.url` 修正；
  - 实现 `servers.yaml`、`muho server ls|add|use|rm|info|pair|token`、`--server` / `MUHO_SERVER` 及 `resolveCliContext()` 优先级（含 `MUHO_NODE_TOKEN` 隔离单测）。
- **Phase 2 · Tauri 回环代理、隧道监督与多窗口（`apps/desktop`）**：
  - 引入 `tokio` / `hyper` / `tokio-tungstenite` / `rustls-platform-verifier`，实现 `ServerManager`、`SshTunnelSupervisor`（含睡眠唤醒探活）、`LoopbackProxy`（三重入站防线 + Cookie/Origin 剥离 + 确定性优先端口）；
  - 更新 `capabilities/default.json` 支持 `["main", "server-*"]`，落地多窗口注册表、原生菜单栏兜底、Rust 主进程唯一通知订阅与 `open_local_path` 路径解析对齐。
- **Phase 3 · Web 工作台适配（`apps/web`）**：
  - 接入 `window.__MUHO_DESKTOP_BRIDGE__` 能力探测、`LeftRail` Server 切换器、远端环境徽章、`"local"` → `<display_name> (Server)` 渲染、剪贴板/链接本机分流及远端重启/更新分流。

### 4.2 强制同步的活文档与协议资产（遵循 `AGENTS.md`）
实施 Phase 1–3 时必须同步更新：
1. [GLOSSARY.md](../../GLOSSARY.md)：新增 `Muho Server` / `Server Profile` 规范词条，继续保留 `Workspace` 为禁用词；
2. `packages/core/src/storage/mission-store.ts`：更新 `GLOBAL_MUHO_SKILL_MD` 与 `GLOBAL_AGENTS_MD`；
3. `packages/cli/src/runner.ts`：同步 Operator/Node 模式感知与子命令 `--help`；
4. `docs/architecture/`：`00-system-overview.md`、`01-domain-and-data.md`（`client_tokens`、`identity.json`、`servers.yaml`）、`06-web-api-and-security.md`（`POST /api/auth/pair`、`LoopbackProxy` 安全契约）、`07-cli-spec.md`（`muho serve --headless`、`muho server` 与 `--server`）。

### 4.3 核心验证基线
- **安全门禁**：恶意网页跨站连 `ws://127.0.0.1:<proxy_port>/ws/...` 被 `LoopbackProxy` 的 `Origin` + 代理 Cookie 校验拦截返回 `403`；本机 `127.0.0.1:3721` 的 Cookie 绝不被透传给远端 Server；远端响应 `Set-Cookie` 不影响其他窗口；`POST /api/auth/pair` 连续 3 次错码自动作废；`revoke` 后活跃 WS 立即 `4001` 断连；
- **CLI 与兼容门禁**：`muho --server mac-mini node add n1 --machine gpu1 --workspace /data/repo` 零参数冲突；节点内 `MUHO_NODE_TOKEN` 不受 `servers.yaml` 影响；存量 `mission.yaml`（`hc.machine: local`）零迁移兼容；
- **端到端实机验证**：Mac Mini 跑 `muho serve --headless`，外出笔记本经 `ssh-tunnel` 与 `direct` 连接，验证多端 Mission 清单一致、远端重启不误重启笔记本 App、剪贴板/URL 走本机、休眠唤醒自动恢复与失联一键切回 `local`。

---

## 5. 关联交互架构图

- **三层无环总体架构图**：[09-client-server-architecture.html](../diagrams/09-client-server-architecture.html)
- **连接选路、回环代理防线与本机能力分流流程图**：[10-server-connect-and-routing-workflow.html](../diagrams/10-server-connect-and-routing-workflow.html)
- **配对、代理握手、远端 PTY 与失联回退时序图**：[11-remote-server-sequence.html](../diagrams/11-remote-server-sequence.html)
