---
status: accepted
date: 2026-12-14
version: v1.2
diagrams:
  - ../diagrams/12-port-forwarding-architecture.html
  - ../diagrams/13-port-forwarding-sequence.html
---

# ADR-0014: 客户端端口转发（Client Port Forwarding）与多 Server 安全隔离架构

## 1. 背景、痛点与网络心智模型

### 1.1 真实研发场景

用户在 MacBook Air（`Muho Client`）上切换到家里或机房的 Mac mini（远端 `Muho Server`）进行开发时，经常在远端终端启动本地开发服务（例如 Vite `5173`、Next.js `3000`、FastAPI `8000`、Jupyter `8888`）。这类 dev server 默认只监听在 Mac mini 的本机回环地址 `127.0.0.1`（或 IPv6 回环 `::1`）上。

如果不做端口转发，在 MacBook Air 的浏览器里访问 `http://localhost:5173` 只会访问到 **MacBook Air 自己**，必然报错 `ERR_CONNECTION_REFUSED`；即使在终端里 `Cmd+Click` 打印出来的 `http://localhost:5173`，也无法打开远端页面。

### 1.2 通俗网络心智模型（先对齐概念，再看工程边界）

为了确保团队在网络细节上完全对齐，先把 4 个最容易混淆的基础概念说清楚：

1. **`127.0.0.1` / `localhost`（回环地址）只属于单台机器自己**：
   - Mac mini 的 `127.0.0.1:5173` 是 Mac mini 屋内的 5173 号内门，外网和 MacBook Air 根本看不见它；
   - 端口转发的本质，是在 **MacBook Air 屋内开一扇临时门**（比如 `localhost:5173` 或避让后的 `localhost:15173`），把进这扇门的所有原始字节流，通过加密管道原封不动送到 **Mac mini 屋内的 5173 号内门**。
2. **为什么选「原始 TCP 转发」而不是「HTTP 反向代理」？**
   - 开发服务不只是普通 HTTP 网页，还包含 **Vite HMR WebSocket、Next.js Fast Refresh、SSE、gRPC、PostgreSQL/Redis** 等协议；
   - **原始 TCP（Layer 4）转发**对上层协议完全透明，不改写 `Host` / `Origin` / 路径前缀，任何基于 TCP 的服务一次打通，零兼容性魔改。
3. **为什么不能直接照搬 VS Code 的“单窗口单 SSH 端口转发”？**
   - VS Code 是 `1 窗口 = 1 SSH Host`；而 Muho 采用 [ADR-0010](./0010-client-server-multi-server.md) 的三层无环架构：
     ```text
     [Layer 1: Muho Client (MacBook Air)]
            │   ssh-tunnel  OR  direct (HTTPS / Tailscale)
            ▼
     [Layer 2: Muho Server (Mac mini / Company / Local)]
            │   local loopback  OR  hc-core (SSH / relay)
            ▼
     [Layer 3: Execution Machines (Mac mini 本机，或挂在它下面的 GPU 机)]
     ```
   - Muho 的客户端支持 **多 Server 切换 + 多窗口并行 + 两种连接模式（`ssh-tunnel` 和无 SSH 的 `direct` HTTPS）**，且同一个远端 Server 可能被多台电脑同时连接。如果不把归属边界、端口命名空间和传输通道设计干净，极易出现多 Server 串台、端口误抢、直连模式不可用和休眠假死。
4. **为什么不做“全自动无脑转发所有端口”？**
   - Mac mini 上往往常驻 Ollama（`11434`）、PostgreSQL（`5432`）以及多个不同 Mission 的服务。若像 VS Code 默认行为那样自动把远端所有监听端口全转到 MacBook Air，会立刻和笔记本本机服务撞车。
   - 因此 Muho 采用**「半自动、零惊喜」**策略：**手动输入转发 + 远端监听端口扫描一键转发 + 终端 `Cmd+Click` 回环链接智能引导/自动重写**。

### 1.3 明确的非目标（Phase 1 Non-Goals）

- **一期仅覆盖 Layer 2（远端 `Muho Server` 本机回环 `127.0.0.1` / `::1`）**：数据模型和 API 预留 `machine: "local"` 字段，Layer 3（下游 `hc-core` Execution Machine 如实验室 GPU 机）放 Phase 2；
- **纯会话态（不落盘持久化）**：转发规则仅存在于桌面端内存，退出重开即清空，避免下次打开自动悄悄抢占本机端口；
- **一期不包含 CLI 子命令**：`muho --server <id> port forward ...` 放 Phase 2；
- **严禁做内网任意主机代理（No Arbitrary Host Proxy）**：只允许访问目标机回环地址，绝不开放任意内网 IP/域名转发（防 SSRF，严守 ADR-0010 零隐式穿透承诺）；
- **默认不对外暴露（No `0.0.0.0` Bind）**：本机监听器仅绑定回环接口，不对局域网/公网开放。

---

## 2. 方案比选：传输通道选型

| 候选方案 | `ssh-tunnel` | `direct` (HTTPS/Tailscale) | 令牌吊销联动 | 休眠恢复与进程卫生 | Layer 3 扩展性 | 结论 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **方案 A：独立 `ssh -N -L` 子进程 / ControlMaster** | 支持 | **完全不可用**（配对串模式无需 SSH） | 吊销 `client_token` 无法切断已有 SSH 转发 | 多端口需多进程或受 macOS 104B `ControlPath` 限制，易遇 2FA/MaxSessions | 需客户端直连 GPU 机 SSH | **否决** |
| **方案 B（采纳）：Server 中继 Raw TCP-over-WebSocket（`WS /ws/ports/tunnel`）** | **支持**（复用已有控制隧道，零二次加密） | **原生支持**（复用已有 HTTPS+TLS+Pinning） | 纳入 `socketsByTokenId`，**吊销瞬间 `4001` 全量断连** | 零额外子进程；本地监听始终存活，断网恢复后刷新浏览器即通 | 客户端协议零改动，仅 Server 侧多一跳拨号 | **采纳** |

---

## 3. 核心设计决策

### D1. 真值归属与模块职责（Client 独占，Rust 单例托管）

1. **Client-Only 状态边界**：
   - 本地监听端口、转发规则和实时连接统计**只归属当前 `Muho Client`**，绝不写入远端 Server 的 SQLite 或 `mission.yaml`。两台电脑（如 MacBook Air 与 iMac）同时连 Mac mini 时，各自决定转不转、转到本机哪个端口，完全隔离。
2. **Rust 主进程单例托管（`apps/desktop/src-tauri/src/port_forward.rs`）**：
   - `PortForwardManager` 挂载在 `DesktopServerHub` 内（与 `proxies`、`tunnels`、`notify_cancels` 平级），**不挂在单个 WebView 窗口里**：
     - 同一 Server 打开两个窗口时，共享同一份转发状态，绝不重复监听；
     - WebView 刷新或切换 Mission 不中断本机端口监听；
     - 每次转发增删或健康状态变化，通过 Tauri 全局事件 `muho://port-forwards-changed` 广播给所有窗口同步 UI。
   - **零新增 Rust 外部依赖**：完全复用 [Cargo.toml](../../apps/desktop/src-tauri/Cargo.toml) 既有的 `tokio`、`tokio-tungstenite`、`tokio-rustls`、`rustls-platform-verifier`（支持企业 CA 与 `tls_sha256` pinning）和 `futures-util`。

---

### D2. 多 Server 命名空间、后台保活与资源生命周期协同

1. **复合逻辑主键（彻底杜绝多 Server 串台）**：
   - 每条转发规则的逻辑键为 **`(server_id, target_machine, target_port)`**（一期 `target_machine` 固定为 `"local"`，代表该 `Muho Server` 宿主机）。
   - 若用户对同一个 `(server_id, "local", 5173)` 重复点击转发，幂等返回已有转发条目，不创建重复监听。
2. **本地端口分配与冲突避让策略（绝不静默抢占）**：
   - **优先同号绑定**：默认优先尝试 `local_port = requested_local_port.unwrap_or(target_port)`；
   - **保留端口黑名单**：拒绝分配 `0`、Muho 默认端口 `3721`、`LoopbackProxy` 保留段 `47200..=48199`、以及当前活跃的 `SshTunnelSupervisor` 本地端口；
   - **冲突不抢占，明确溯源**：若目标 `local_port` 绑定失败（`AddrInUse`），先检查是否被**本进程内另一条转发**占用（记录 `conflict_owner: Some("Mac mini")`），否则标记为**本机外部进程占用**；随后自动从避让段（优先 `10000 + target_port` 若合法，否则 OS 分配临时端口 `127.0.0.1:0`）绑定可用端口，并在返回 DTO 中附带 `reassigned_from` 与 `conflict_reason`，在 UI 上醒目标注（如 `5173 → 15173（原端口正被 Mac mini 占用）`）。
   - **禁止无意义自环**：当 `server_id == "local"` 且 `target_machine == "local"` 时，IPC 直接拒绝并返回清晰提示（“当前已在本机，无需端口转发”）。
3. **单窗口切走后台保活（选项 A）与 `DesktopServerHub` 联动**：
   - 单窗口从 `Mac mini` 切回 `本机` 或切到 `Company` 时，**保留 `Mac mini` 的活跃端口转发不中断**，让本机浏览器里的开发页面持续可用；
   - **关键工程防线——改造 `cleanup_unused_server_resources`**（见 [lib.rs](../../apps/desktop/src-tauri/src/lib.rs#L1222-L1239)）：
     - 现有实现只要某个 `server_id` 没有打开窗口，就会连同 `SshTunnelSupervisor` 一起停掉；
     - 改造后按资源粒度拆分引用计数：
       - `open_windows(server_id) == 0`：可安全停止该 Server 的 `LoopbackProxy` 与通知订阅（无 UI 窗口需要它们）；
       - `open_windows(server_id) == 0 && active_forwards(server_id) > 0`：**必须保活该 Server 的控制隧道**（`SshTunnelSupervisor`），供端口转发继续拨号；
       - 当用户停止该 Server 的**最后一条**活跃转发且此时 `open_windows(server_id) == 0` 时，立即触发清理停掉空闲控制隧道。
   - **动态上游解析（防休眠重建隧道后端口漂移）**：
     - `PortForwardManager` **绝不在创建转发时把上游 `base_url` 或 `bearer_token` 写死在闭包里**；
     - 每次本机收到新的 TCP 入站连接，实时向 `DesktopServerHub::resolve_live_upstream(server_id)` 查询最新 `(base_url, bearer_token, tls_sha256)`。即使 `SshTunnelSupervisor` 在 MacBook Air 休眠唤醒后重建了隧道并换了新本地端口，活跃转发依然无缝衔接。
   - **强清理钩子**：
     - `remove_server(server_id)`：先原子停掉该 `server_id` 下全部活跃转发，再移除配置；
     - `RunEvent::Exit` / `shutdown_all()`：广播 `CancellationToken` 立即释放所有 `TcpListener` 和中继任务。

---

### D3. 线协议与双向流控（`WS /ws/ports/tunnel`）

#### 1. 端点与鉴权
- 路径：`GET /ws/ports/tunnel?machine=local&port=<1..65535>`
- 鉴权：严格校验 Operator / 可吊销 `client_token`（`Authorization: Bearer <token>`）；
  - **受管节点 `MUHO_NODE_TOKEN` 严格禁止**（返回 `403`）；
  - 升级成功后立即调用 `this.registerTokenSocket(ws)` 注册入 `socketsByTokenId`，确保 `muho server token revoke <id>` 瞬间以 `4001` 断开所有正在传输的端口转发流。

#### 2. 极简混合帧协议（Binary 数据 + Text 控制）
为了兼顾**零字节封装开销**与**正确的 TCP 半关闭（Half-Close）语义**：

| WebSocket 帧类型 | 方向 | 语义与格式 |
| :--- | :--- | :--- |
| **Binary 帧** | 双向 | 纯原始 TCP 字节流（Desktop Rust 按 `32 KiB` 分片读取发送，Server 透传至 `Bun.connect` TCP Socket） |
| **Text 帧（`ready`）** | Server → Client | `{"type":"ready","resolvedHost":"127.0.0.1"\|"::1"}` — 远端 TCP 握手成功，Client 开始转发已接受的本地数据 |
| **Text 帧（`eof`）** | 双向 | `{"type":"eof"}` — 发送端读到 TCP `EOF`（`FIN`），通知对端执行写方向半关闭（Rust `tcp_write.shutdown()` / Bun `socket.end()`），**保持另一方向继续读完剩余响应**，防止 `curl`/HTTP/1.0 请求提前被掐断 |
| **Text 帧（`error`）** | Server → Client | `{"type":"error","code":"connection_refused"\|"forbidden_port"\|"limit_exceeded"\|"dial_timeout","message":"..."}` — 紧随自定义关闭码断开 |

- **自定义 WebSocket Close Codes**：
  - `4001`：`token_revoked`（令牌被吊销 → Desktop 标记该 Server 认证失效并暂停该 Server 的转发或标红告警）；
  - `4020`：`remote_refused`（远端 dev server 未启动或刚重启 → Desktop 断开本次浏览器 TCP 连接，**保持本地 `TcpListener` 存活**，并将条目状态更新为 `waiting`）；
  - `4021`：`limit_exceeded`（超过并发连接上限）；
  - `4022`：`backpressure_exceeded`（单连接缓冲超限保护断开）。

#### 3. IPv4 / IPv6 回环双栈兼容（攻克 macOS Vite / Node 18+ 暗坑）
- **远端拨号（Server 侧，Bun）**：
  - 在 macOS 上，Vite / Node 18+ 常只监听 `[::1]:5173`，而 Python / Go 常只监听 `127.0.0.1:8000`；
  - Server 侧封装 `connectLoopback(port, timeoutMs = 5000)`：先尝试 `127.0.0.1:<port>`，若遇 `ECONNREFUSED` 立即无缝回退尝试 `[::1]:<port>`（两个地址都拒绝才返回 `connection_refused`）。
- **本机监听（Client 侧，Rust）**：
  - 必选绑定 `127.0.0.1:<local_port>`；
  - 随后**尽力绑定**同端口 `[::1]:<local_port>`（若 `[::1]` 绑定失败不阻塞成功，但若成功则双栈并行 `accept`）。这保证用户在浏览器或 `curl` 访问 `http://localhost:<local_port>` 时，无论系统先解析 IPv6 还是 IPv4 都能 0ms 直连，不卡 200ms 超时。

#### 4. 背压与资源上限（防 OOM 与 FD 耗尽）
- **并发连接配额**：
  - Desktop Rust 侧：单条转发通过 `Arc<tokio::sync::Semaphore>` 限制最大并发连接 `128`；
  - Muho Server 侧：全局活跃 `port_tunnel` 连接上限 `256`（防止恶意或失控脚本把 Server FD 打满）。
- **双向内存背压**：
  - `TCP → WS`（Server 到 Client）：`Bun.serve` 设置 `backpressureLimit = 4 * 1024 * 1024`（4 MiB），同时在收到 `tcpSocket.data` 时若 `ws.getBufferedAmount() > 2 MiB` 触发流控保护或熔断，绝不无限堆内存；
  - `WS → TCP`（Client 到 Server）：Server 为每个 `TCPSocket` 维护有界待写队列（上限 `2 MiB`），当 `socket.write(chunk) < chunk.byteLength` 时缓存剩余切片并在 `socket.drain(socket)` 回调中继续排空；超过上限则优雅断开并回报 `4022`。
- **连接清理与反泄漏**：
  - 任意一侧异常断开（浏览器关闭 Tab、TCP Reset、WS Error），立即 `abort` 对应双向读写任务并关闭两端 Socket，确保 `active_connections` 计数精确归零、无半开泄漏。

---

### D4. 安全红线与 RFC 6265 Cookie 防串泄

1. **Server 侧严格目标白名单（Anti-SSRF）**：
   - `machine` 一期仅允许 `"local"`；
   - 目标主机写死仅限回环（`127.0.0.1` / `::1`），**HTTP/WS 参数根本不接受 `host` 字段**，从协议层彻底封死任意主机 SSRF；
   - `port` 严格校验为 `1..=65535` 整数，且**禁止等于 `MuhoDaemon` 自身监听端口**（防自环放大）。
2. **Client 侧仅监听回环 + 仅开放给 Tauri ACL 授权命令**：
   - 仅绑 `127.0.0.1`（+ 尽力 `[::1]`），不监听 `0.0.0.0`；
   - 所有新增 `#[tauri::command]` 必须同步登记在 `apps/desktop/src-tauri/permissions/muho-commands.toml` 并纳入 `all_ipc_commands_are_permitted_for_loopback_proxy_acl` 单测覆盖（见 [LESSONS_LEARNED.md §3.4](../LESSONS_LEARNED.md#L66-L69)）。
3. **防同 Host 跨端口 Cookie 串泄**：
   - 浏览器 Cookie 按 Host 共享、不按端口隔离。若用户曾用外部浏览器打开本机 Muho Web（`http://127.0.0.1:3721`），浏览器会把 `127.0.0.1` 域下的 `muho_session` Cookie 带给同一 Host 的任意其他端口（如 `http://127.0.0.1:5173`）；
   - **强制规范**：UI 上的「在浏览器打开」按钮、复制链接按钮与终端 `Cmd+Click` 重写 URL，**统一使用 `http://localhost:<local_port>`**（`localhost` 与 `127.0.0.1` 属于相互隔离的 Cookie 域），从源头隔离本机 Muho 会话 Cookie。

---

### D5. 远端监听端口发现、终端 `Cmd+Click` 联动与交互设计

#### 1. 远端监听端口只读发现（`GET /api/ui/ports/listening?machine=local`）
- 仅 Operator 鉴权，只读、短超时（`2.5s`）、失败平滑降级返回 `{ ports: [], supported: false }`（绝不阻塞页面）：
  - **macOS**：`lsof -nP -iTCP -sTCP:LISTEN -F pcn`（安全读取当前用户可见的监听 TCP 端口，结构化字段解析，无正则脆弱性）；
  - **Linux**：`ss -tlnpH`（按固定列解析监听端口与进程名）；
- **过滤规则**：
  - 仅保留绑定在 `127.0.0.1`、`::1`、`0.0.0.0`、`[::]` 或 `*` 的 TCP LISTEN 端口；
  - 自动剔除 Muho Server 自身监听端口（`this.port`）、`hc-core` 自身进程、以及系统内置低危干扰项（如 mDNS / AirPlay ControlCenter），按端口号去重合并（同时监听 IPv4/IPv6 只显示一条）并附带进程名（如 `node`、`python3`、`bun`）。

#### 2. 终端 `Cmd+Click` 回环链接智能联动（[XtermCanvas.tsx](../../apps/web/src/components/XtermCanvas.tsx)）
当 `isRemoteServer === true` 且用户在终端中 `Cmd/Ctrl+Click` 一个 `http(s)://localhost:<port>...` 或 `http(s)://127.0.0.1:<port>...` 链接时：
1. 查询当前活跃转发列表：
   - **已转发**：自动将主机与端口改写为 `http(s)://localhost:<local_port><原始path+query+hash>`，直接调用 `open_local_url` 在本机浏览器打开；
   - **未转发**：弹出轻量确认浮层（“检测到远端端口 `:<port>` 尚未转发，是否转发 `<ServerName>:<port>` 到本机并打开？”），用户点一次确认 → 调用 `start_port_forward` → 立即用分配后的 `localhost:<local_port>` 打开浏览器。

#### 3. Tauri IPC 契约（全部同步加入 `permissions/muho-commands.toml`）
- `list_port_forwards() -> Vec<PortForwardItem>`（返回**所有 Server** 的活跃转发，前端按 `activeServerId` 分组为「当前 Server」与「其他 Server」）
- `start_port_forward(args: { serverId, targetPort, localPort?, label? }) -> PortForwardItem`
- `stop_port_forward(args: { id }) -> ()`
- `stop_server_port_forwards(args: { serverId }) -> ()`

#### 4. UI 呈现（[StatusBar.tsx](../../apps/web/src/components/StatusBar.tsx) 轻量渐进显露）
- 连接本机 `local` Server 且其他 Server 均无活跃转发时：**完全隐藏**，对单机用户零打扰；
- 连接远端 Server（或虽在本机但后台仍有其他 Server 的活跃转发）时，底部状态栏显示 `Ports` 胶囊（如 `Ports · 1` 或 `Ports · 1 (+1 后台)`）：
  - **区域 1 · 当前 Server 活跃转发**：手动输入端口 + 表格列出 `远端端口 → localhost:<local_port>`、状态灯（`active` / `waiting` / `reconnecting`）、冲突避让提示、活跃连接数、浏览器直开/复制/停止按钮；
  - **区域 2 · 远端正在监听的端口**（手动刷新/打开面板时拉取）：列出如 `5173 (node)`、`8000 (python3)`，未转发条目提供一键「转发」按钮；
  - **区域 3 · 其他 Server 后台转发**（仅存在时显示）：醒目标注所属 Server 徽标（如 `Mac mini`），支持一键直开或「停止该 Server 全部转发」，彻底杜绝“忘关/串台”。

---

### D6. 异常与故障模式全矩阵（Failure Mode Matrix）

| 场景 / 故障模式 | 预期系统行为 | 防止的 Bug |
| :--- | :--- | :--- |
| **1. 两个 Server 都要转发 `:5173`** | 先开的保留 `localhost:5173`，后开的自动避让到 `localhost:15173` 并明示 `5173 正被 Mac mini 占用` | 多 Server 互相顶掉或静默访问错服务 |
| **2. MacBook Air 本机进程已占 `:5173`** | 绑定 `5173` 报 `AddrInUse`，自动避让至空闲端口并标注 `原端口被本机进程占用` | 启动转发失败报错死胡同 |
| **3. Mac mini 上 Vite `Ctrl+C` 重启** | 本机 `TcpListener` 保持存活；期间访问返回 `4020` 并在 UI 显示 `waiting`；Vite 重启后刷新浏览器立即可用 | 每次重启 dev server 都要重配转发 |
| **4. MacBook Air 合盖休眠 / 切 Wi-Fi** | 本地 `TcpListener` 不掉；`SshTunnelSupervisor` 重建隧道后，新请求经 `resolve_live_upstream` 自动走新隧道，刷新浏览器即恢复 | 休眠唤醒后转发永久假死 |
| **5. 单窗口从 `Mac mini` 切回 `本机`** | 保留 `Mac mini` 的端口转发与底层 SSH 隧道；停止 `Mac mini` 闲置的 UI Proxy/通知监听；状态栏高亮 `后台转发中` | 切窗口查一下本机就把浏览器 dev 页杀断 |
| **6. 远端吊销 `client_token`** | Server 通过 `socketsByTokenId` 立即以 `4001` 切断全部端口流；Desktop 停止对应 Server 的转发并弹窗提示重新配对 | 吊销凭据后数据面仍可偷跑 |
| **7. Mac mini Vite 只监听 `[::1]:5173`** | Server 拨 `127.0.0.1` 遇拒后自动回退 `[::1]:5173` | macOS 上最常见的 Vite 转发连不上 |
| **8. `curl` 发送完请求立刻 `FIN` 半关闭** | Rust 发 Text `{"type":"eof"}` → Server `socket.end()`，继续读完完整 HTTP 响应再关连接 | 响应体被半路截断 |
| **9. 慢浏览器下载 500MB 大文件** | Server 端 4 MiB WS 背压限制 + 2 MiB TCP 队列上限触发限流/保护断开 | 拖垮 Muho Server 进程 OOM |
| **10. 删除 `Server Profile` 或退出 App** | `CancellationToken` 原子释放全部 `TcpListener` 与中继任务；无残留端口和僵尸进程 | 退出后端口仍被占用 |

---

## 4. 分阶段实施路线与验收基线

### Phase 1 · Layer 2 端到端闭环（本期目标）
1. **服务端中继与端口探测（`packages/core`）**：
   - 新增 `packages/core/src/ports/port-tunnel.ts`：封装 `connectLoopback`（IPv4/IPv6 双栈回退）、有界写队列背压、半关闭 `eof` 语义、全局并发配额与 `listListeningPorts`（macOS `lsof` / Linux `ss`）；
   - 在 `packages/core/src/daemon/server.ts` 注册 `WS /ws/ports/tunnel`（接入 `socketsByTokenId`）与 `GET /api/ui/ports/listening`（严禁 `MUHO_NODE_TOKEN`）；
   - 补全核心单测（回环透传、半关闭、IPv6 回退、自环端口拦截、Node Token 403、吊销 4001 断连、并发上限）。
2. **桌面端 Rust 端口转发引擎（`apps/desktop/src-tauri`）**：
   - 新增 `apps/desktop/src-tauri/src/port_forward.rs`：`PortForwardManager`（双栈回环监听、端口冲突探测与避让、保留端口过滤、`Semaphore` 限流、动态上游解析、`tokio-tungstenite` + `rustls` TLS/Pinning 中继、`eof` 半关闭、全局事件推送）；
   - 更新 `apps/desktop/src-tauri/src/lib.rs`：接入 `DesktopServerHub`、改造 `cleanup_unused_server_resources` 拆分窗口与转发引用计数、联动 `remove_server` 与 `shutdown_all`；
   - 同步更新 `permissions/muho-commands.toml` 与 Rust 单测（含 ACL 测试、冲突避让测试、半关闭与端到端回环中继测试）。
3. **前端工作台与终端联动（`apps/web`）**：
   - 在 `desktopBridge.ts` 新增 IPC 包装与能力探测 `port_forwarding`；
   - 新增 `PortsPopover` 组件并接入 `StatusBar.tsx`（含 3 区域展示与跨窗口实时事件同步）；
   - 在 `XtermCanvas.tsx` 接入远端回环 URL `Cmd+Click` 自动重写与一键转发引导；
   - 补齐 `emptyStateRender.test.tsx` 与 `daemonClient.test.ts` 空态/降级冒烟测试。
4. **活文档同步**：
   - 实施时同步更新 [docs/architecture/06-web-api-and-security.md](../architecture/06-web-api-and-security.md) 的 REST/WS 契约表，并将本 ADR 推进为 `accepted`。

### Phase 2 · Layer 3 下游执行机与 `muho port` CLI（已完成）
- **Layer 3 下游执行机转发**：扩展 `WS /ws/ports/tunnel?machine=<name>&port=<p>` 与 `GET /api/ui/ports/listening?machine=<name>` 支持已连接的 SSH `hc` 执行机——Server 侧经 `ssh -W`（复用受限 `0700` ControlMaster，满足 macOS 104B `sun_path` 安全裕度并附加 `ClearAllForwardings=yes`、`PermitLocalCommand=no`、`RequestTTY=no`、`EscapeChar=none`）零中间端口拨号下游执行机回环（自动 `127.0.0.1 → [::1]` 回退），监听发现经 `hc.machineExec` 兼容 `ss -tlnp` / `lsof`；
- **Desktop / Web Layer 3 联动**：本机 `local` Server 与远端 Server 均支持在 `PortsPopover` 切换目标执行机并转发其回环端口，终端 `Cmd+Click` 自动覆盖 Layer 2 与 Layer 3 回环链接；
- **`muho port` CLI（Operator-Only）**：新增 `muho [--server <id>] port listening|ls [--machine <m>] [--json]` 与前台 `muho [--server <id>] port forward <remote_port> [--local <p>] [--machine <m>] [--json]`（含 `allowHalfOpen` 双栈回环监听、强制 `tls_sha256` 证书指纹校验、与受管节点退出码 `4 (forbidden)` 严格隔离），同步更新 `GLOBAL_MUHO_SKILL_MD`、`GLOBAL_AGENTS_MD`、`--help` 与 [07-cli-spec.md](../architecture/07-cli-spec.md)。

---

## 5. 关联可视化架构图

- **总体架构、多 Server 隔离与安全边界图**：[12-port-forwarding-architecture.html](../diagrams/12-port-forwarding-architecture.html)
- **端到端请求流、切 Server 保活与异常保护时序图**：[13-port-forwarding-sequence.html](../diagrams/13-port-forwarding-sequence.html)
