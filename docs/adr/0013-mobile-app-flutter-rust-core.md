---
status: proposed
date: 2026-12-14
version: v1.3
---

# ADR-0013: Muho Mobile 移动端客户端架构（Flutter + 共享 Rust Core）

## 1. 背景、定位与非目标

随着 [ADR-0010](./0010-client-server-multi-server.md)（纯 Client / Server 分层与多 `Muho Server` 切换）、[ADR-0011](./0011-global-superagent-router-and-quiet-comm.md)（全局常驻 `SuperAgent` 与 `Live Attention` 活体待办）及 [ADR-0012](./0012-mission-read-only-files-viewer.md)（Mission 只读文件浏览器）的落地，Muho 已经具备完整的「随时在线控制面 + 跨机执行机池」底座。

但当用户离开电脑（通勤、外出、在家休息）时，仍缺少一款好用的手机客户端来连接家里的 Mac Mini、实验室服务器或云主机进行远程开发、审批阻塞与语音派单。结合对 **Herdr Mobile**、**Orca（`stablyai/orca`）**、**Multica（`multica-ai/multica`）** 与 **Paseo** 的深度调研，本 ADR 确定 **Muho Mobile** 的技术栈、网络模型、交互范式与分阶段实施计划。

### 1.1 产品定位
- **纯 Layer 1 `Muho Client`**：严格遵循 [ADR-0010](./0010-client-server-multi-server.md) 的无环三层架构（`Muho Client → Muho Server → Execution Machines`）。手机端只保存 `Server Profile` 与凭据，**永不存储 Mission 业务真值，永不充当跨设备同步中介**。
- **继承 Muho「统筹与直控双轨并存」哲学**：
  - **统筹优先（Inbox-First & Chat-First）**：打开即见跨 Server 聚合的 `Live Attention` 待办与 `SuperAgent` 类 IM 对话舱，支持语音/文字 `@node` 派单、审批阻塞、查看精简 `Kanban`、审阅 `Diff` 并发表行级批注、只读浏览文件；
  - **直控逃生舱（Terminal Escape Hatch）**：保留直连任意 `Agent Node` 与 `Pure Terminal Node` 真实 PTY 终端的能力，并默认保护桌面端排版不被手机小屏挤变形。
- **平台节奏**：架构与 FFI 契约 **iOS + Android 双端对齐**；**Phase 1 优先在 Android 真机/模拟器跑通 MVP 闭环**（零 Apple 开发者账号与签名门槛），随后开启 iOS 构建与 TestFlight/App Store 分发。

### 1.2 明确的非目标（Non-Goals）
为控制初期复杂度与包体，本架构明确**不做**以下内容：
- **不在手机端运行 `Muho Server` 或本地 `hc-core`**：手机端仅连接远端/局域网的 `Muho Server`，不提供“手机本地新建并托管本地 Agent 进程”的能力；
- **不做移动端完整代码编辑器 / 内置 IDE**：文件浏览延续 [ADR-0012](./0012-mission-read-only-files-viewer.md) 的严格只读定位，代码修改由 Agent 执行，人只做指令下发、Diff 审阅与行级批注；
- **不直接把 `apps/web` 桌面多栏 UI 缩小套壳到手机**：窄屏交互独立设计，严禁复用桌面 DOM 组件；
- **Phase 1 不自建托管云中转服务器或中心账号体系**：保持 Muho「零隐私中间商、零强制账号」的安全基线（免 VPN P2P 穿透留作 Phase 3 通过纯 Rust `iroh` 插件化引入）。

---

## 2. 两层网络模型澄清与技术栈比选

### 2.1 正交拆分：网络可达层（怎么到达家里电脑） vs 应用传输层（连上后说什么协议）

在移动端远程连接家里电脑的场景中，必须把**两层完全正交的概念**拆开理解：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer A · 网络可达层（L3/L4：手机如何路由到家里 NAT 后的电脑？）             │
│   • 家庭局域网 Wi-Fi（直连局域网 IP）                                       │
│   • Tailscale / WireGuard / ZeroTier（为家里电脑提供可路由虚拟内网 IP）     │
│   • 公网 IP / 端口映射 / FRP / 公司跳板机                                   │
│   • [Phase 3] iroh QUIC P2P（App 内嵌 NAT 打洞 + E2EE Relay，免装 VPN）     │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer B · 应用传输协议层（L7：到达家里电脑后，手机与控制面如何安全通信？）   │
│   • Mode A · ssh-tunnel（进程内 russh，连 22 端口隧道直达 127.0.0.1:3721）  │
│   • Mode B · direct（直连 Muho Server HTTP/HTTPS + WS，如 Tailscale/HTTPS） │
│   • [Phase 3] Mode C · iroh（QUIC 多路复用流承载 HTTP/WS）                  │
└────────────────────────────────────────────────────────────────────────────┘
```

#### 为什么 Herdr 强依赖 SSH，而 Muho 可以同时提供 `ssh-tunnel` 与 `direct`？

| 维度 | **Herdr Mobile** | **Muho Mobile（本 ADR 采纳双模）** |
| :--- | :--- | :--- |
| **主机侧入口** | `herdr-core` (`hc`) 仅监听本机 Unix Socket，**不开 HTTP/WS 端口**，远程只能经 SSH 登录执行 `ssh host hc connect` | `Muho Server` 原生就是 HTTP + WebSocket 控制面（默认安全绑定 `127.0.0.1:3721`，也可按需 `--host` 绑定 Tailscale IP 或挂 `tailscale serve`） |
| **Mode A：`ssh-tunnel`（`russh` 进程内 SSH）** | Herdr 的唯一主路径 | **与 Herdr 体验 100% 等价**：家里电脑无需改 `muho serve` 启动参数（仍只监听 `127.0.0.1:3721`、零防火墙开孔、零 TLS 证书配置），手机经 Tailscale/局域网/公网 IP 用 **`russh`** 连上 `22` 端口，既可建 `direct-tcpip` 隧道访问 `127.0.0.1:3721`，又能经 SSH 自动执行 `muho server token create` **免扫码一键配对**！ |
| **Mode B：`direct`（直连 HTTP/WS）** | 需额外装社区插件 `herdr-mobile-relay` | **Muho 原生自带**：若家里电脑通过 Tailscale IP / `tailscale serve` / 局域网 HTTPS 暴露 `Muho Server`，手机扫 `muho-pair://` 二维码即可直连——**免开电脑 SSH 服务、免管理 SSH 密钥、省去 SSH 二次加密与握手延迟，切网重连更快** |

> **关键工程约束**：Desktop 端 [tunnel.rs](../../apps/desktop/src-tauri/src/tunnel.rs) 通过 `std::process::Command::new("ssh")` 拉起系统 OpenSSH 子进程；**Android 与 iOS 沙箱均无法调用系统 `ssh` 二进制或 fork 子进程**。因此在共享 Rust 核心中引入纯 Rust 异步 SSH 库 **`russh`**，不仅让移动端具备与 Herdr 同等的纯 SSH 隧道能力，未来还可反哺 `apps/desktop` 消除宿主机 OpenSSH 差异。

### 2.2 移动端技术栈比选

结合本仓库真实代码分布（`packages/shared/src/` 仅 **971 行** TS；而 `apps/desktop/src-tauri/src/` 已有 **5,748 行** Rust 生产代码）以及竞品实测教训，对五条技术路线评估如下：

| 候选技术栈 | 核心优劣评估（针对 Muho 场景） | 结论 |
| :--- | :--- | :--- |
| **路线 A：Tauri v2 Mobile + 复用 `apps/web`** | 最快出原型，但 `WKWebView` / Android WebView + `xterm.js` 在软键盘遮挡、中文 IME 组合输入吞字/重复字、触摸滚动、iOS 后台回收白屏上存在结构性天花板，且桌面多栏 React UI 无法直接适配窄屏 | **否决** |
| **路线 B：Flutter + `flutter_rust_bridge` v2 + 共享 Rust Core** | ① **Rust 集成最顺滑**：Dart FFI ↔ Rust 两层直连，原生映射 `async Future` / `Stream` 与复杂 Enum，无需在 Expo Prebuild / C++ JSI / Gradle 间折腾三层桥接；② **终端生态成熟**：`xterm.dart` 直接跑在 Impeller Canvas 上，完整支持 VT100/ANSI/中文 IME/自定义快捷键条（规避 Orca 在 RN 里用 WebView `xterm.js` 的延迟坑）；③ **Android & iOS 双端像素级一致**，与 Phase 1 Android 优先、后续平滑扩 iOS 的节奏完美契合 | **采纳** |
| **路线 C：Expo (React Native) + `uniffi-bindgen-react-native` + Rust Core** | 对纯看板/聊天类应用（Multica/Paseo）很顺手，但一旦塞入 `russh`/`iroh` Rust 原生库便立刻脱离 Expo Go；且 RN 缺少高性能跨平台原生终端组件（Orca 被迫退回 WebView `xterm.js`）；Muho `packages/shared` 仅 971 行，TS 复用收益远小于 Rust 桥接成本 | **否决** |
| **路线 D：SwiftUI (iOS) + Jetpack Compose (Android) + `UniFFI` + Rust Core** | 原生手感天花板，但需长期维护两套独立 UI 代码，对小团队/个人双端推进人力成本翻倍 | **否决** |
| **路线 E：纯 Rust UI（Dioxus Mobile / Makepad / Slint）** | Dioxus Mobile 仍依赖 WebView；Makepad / Slint 在移动端中文 IME、软键盘联动、相册/语音/扫码/推送等系统生态补齐成本过高 | **否决** |

---

## 3. 核心设计决策

### D1. Monorepo 目录规划与 Rust 共享核心分层

为保证 **Desktop 既有构建与 CI 缓存零回退**（遵守 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §5：Desktop `Cargo.toml` 保持 `crate-type = ["rlib"]`，不混入移动端 `cdylib`/`staticlib`），采用**共享业务库 + 独立移动 FFI 壳**的分层结构：

```text
muho/
├── crates/
│   └── muho-client-core/            # 纯 Rust 平台无关客户端核心（Desktop & Mobile 共享）
│       ├── Cargo.toml               # crate-type = ["rlib"]，零 Tauri / 零 Flutter 依赖
│       └── src/
│           ├── lib.rs
│           ├── model.rs             # ServerProfile / ServerIdentity / PairingPayload / DTOs
│           ├── pairing.rs           # muho-pair:// 解析、POST /api/auth/pair、SSH 自动签发令牌
│           ├── tls.rs               # rustls + tls_sha256 证书指纹 Pinning（从 proxy.rs 抽离）
│           ├── transport/
│           │   ├── mod.rs           # 统一 MuhoTransport trait（Direct | SshTunnel | [预留 Iroh]）
│           │   ├── direct.rs        # HTTP/HTTPS + WS 直连（tokio + hyper/reqwest + tokio-tungstenite）
│           │   └── russh_tunnel.rs  # 纯 Rust 进程内 SSH 客户端与 direct-tcpip 隧道管理
│           ├── api.rs               # 强类型 REST 客户端（Attention/SuperAgent/Mission/Node/Kanban/Diff/Files）
│           ├── stream.rs            # WS 管理器（superagent/stream, missions/:id/events, nodes/:nid/terminal）
│           └── diag.rs              # 内存环形脱敏诊断日志（严禁落入 token / code / 私钥）
├── apps/
│   ├── desktop/                     # 既有 Tauri v2 桌面端（逐步复用 crates/muho-client-core）
│   ├── web/                         # 既有 React 19 Web 工作台
│   └── mobile/                      # 新增 Flutter 移动端工程（Android + iOS）
│       ├── pubspec.yaml             # flutter_rust_bridge, riverpod, go_router, xterm, flutter_secure_storage...
│       ├── rust/                    # muho-mobile-ffi（cdylib + staticlib，依赖 crates/muho-client-core）
│       │   ├── Cargo.toml
│       │   └── src/api/             # FRB v2 暴露给 Dart 的极简异步函数与 Stream
│       ├── lib/
│       │   ├── src/rust/            # flutter_rust_bridge_codegen 自动生成的 Dart 绑定
│       │   ├── core/                # 主题、安全存储、生命周期监听、空态/错误边界
│       │   └── features/
│       │       ├── attention/       # Tab 1: 跨 Server Live Attention 收件箱
│       │       ├── superagent/      # Tab 2: Global SuperAgent 对话舱（语音/传图/@node）
│       │       ├── missions/        # Tab 3: Mission 列表、Node 树、Kanban、Diff、Files Viewer
│       │       ├── terminal/        # 真实 PTY 逃生舱（xterm.dart + 快捷键栏 + 原生指令底栏）
│       │       └── servers/         # Tab 4: 多 Server 切换、扫码配对、SSH 配置、设备遥测
│       ├── android/                 # Phase 1 首期验证与打包目标
│       └── ios/                     # 保持工程对齐，Phase 2 真机签名与上架
```

#### 对现有 `apps/desktop` 的零破坏演进
- Phase 0 新建 `crates/muho-client-core`，先把 `servers.rs` 的数据结构/配对解析与 `proxy.rs` 的 `tls_sha256` 校验器抽为干净、带完整单测的独立库；
- `apps/desktop/src-tauri` 保持稳定，可在独立重构 PR 中切换引用 `muho-client-core`，**绝不在移动端初期改动中破坏桌面端发版基线**。

---

### D2. 可插拔 `MuhoTransport` 与进程内 `russh` 隧道设计

#### 1. 统一传输抽象
```rust
pub enum TransportConfig {
    /// Mode B: 直连 Muho Server（局域网 / Tailscale IP / Tailscale Serve HTTPS / 公网反代）
    Direct {
        url: String,
        tls_sha256: Option<String>,
    },
    /// Mode A: 纯 Rust 进程内 SSH 隧道（对齐 Herdr / ADR-0010，远端 Server 仅监听 127.0.0.1）
    SshTunnel {
        host: String,           // IP 或域名（如 100.x.y.z / mac-mini.tailnet.ts.net）
        port: u16,              // 默认 22
        username: String,
        remote_port: u16,       // 远端 Muho Server 端口，默认 3721
        auth: SshAuthMethod,    // App 本地生成的 Ed25519 Key | 导入私钥 | 密码
        host_key_sha256: Option<String>, // 首次连接 TOFU 确认并持久化防 MITM
    },
    // [Phase 3 预留]
    // Iroh { endpoint_id: String, relay_url: Option<String> },
}
```

#### 2. `russh` 进程内隧道工作流（Phase 1 原生支持）
1. **密钥管理**：App 首次使用 SSH 模式时在 Rust 侧生成专属 Ed25519 密钥对，私钥存入系统安全存储（Android Keystore / iOS Keychain），UI 提供一键复制公钥（可粘贴至远端 `~/.ssh/authorized_keys`）与密码兜底；
2. **主机指纹安全（TOFU）**：首次连接某 SSH 主机时校验 `host_key_sha256` 并弹窗确认，后续严格校验防中间人攻击；
3. **SSH 一键自动配对（复刻 ADR-0010 D2 §5）**：用户填入 SSH 地址并认证成功后，Rust 通过 SSH exec channel 执行：
   ```sh
   PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" \
   muho --server local server token create --name '<device-name>' --client-machine-id '<mobile-id>' --json
   ```
   自动签发可吊销 `client_token` 并拉取 `ServerIdentity`（`server_id` / `display_name`），全程无需手动复制粘贴 Token；
4. **本地端口/流转发**：`russh` 在 App 进程内建立轻量 `127.0.0.1:0`（仅进程内使用的随机回环端口）或自定义 `hyper` / `tungstenite` 内存流桥接到远端 `127.0.0.1:<remote_port>`，并内置 SSH Keepalive（10s 探测，2 次超时快速判定死链），**在手机切网或前后台切换时 <1s 主动重建隧道**。

#### 3. 客户端连接状态机与安全护栏
- **鉴权与 CSWSH 对齐**：所有 REST 请求与 WS 握手均通过 `Authorization: Bearer <client_token>` 认证，不依赖 Cookie（与 `Muho Server` 既有鉴权策略天然兼容）；
- **吊销立即止损**：收到 HTTP `401` 或 WS 关闭码 `4001`（`token_revoked`）时，状态机立即转入 `AuthRevoked` 终态，**停止重连风暴**并提示用户重新配对（遵守 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §4）；
- **严格区分「手机断网」与「远端节点死亡」**：切后台/切网络后恢复前台，只重建 Transport + 重新订阅 WS（携带稳定 `window_id` 继承终端控制权），**绝不自动调用服务端 `ensureAgentNodeAlive`**；
- **多 Server 隔离**：支持同时登记多个 `Server Profile`（如「家里 Mac Mini」「实验室 GPU」「公司 Server」），切换 Server 时彻底清空当前内存中的 Mission/Node 活跃选中态，杜绝跨 Server ID 串台。

---

### D3. 移动端信息架构与四大核心页面（原生窄屏重构）

```text
┌─────────────────────────────────────┐
│  Muho · 家里 Mac Mini (SSH) ▾  [●]  │  ← 顶部 Server 切换器 + 连接状态徽章
├─────────────────────────────────────┤
│                                     │
│   主内容区（按底部 4 Tab 切换）      │
│                                     │
│   1. 待办 (Attention)               │  ← 默认首页：聚合阻塞审批/提问/离线告警
│      • 一键批准 / 快捷回复 / 已读   │
│                                     │
│   2. 总控 (SuperAgent)              │  ← 类 IM 对话舱：@node / 投递卡撤回 /
│      • 语音转文字 + 拍照传图        │    折叠工具调用 / Markdown 原生渲染
│                                     │
│   3. 任务 (Missions)                │  ← Mission 列表 → Node 树 + 精简 Kanban
│      • Node 详情: Diff / Files / >_ │    + 原生 Diff 批注 + 只读文件浏览
│                                     │
│   4. 服务端 (Servers)               │  ← 扫码添加 / SSH 添加 / 设备遥测 /
│      • 诊断日志一键复制             │    推送配置 / 令牌管理
│                                     │
├─────────────────────────────────────┤
│  [待办 2]  [总控]  [任务]  [服务端]  │
└─────────────────────────────────────┘
```

#### 真实终端逃生舱（`xterm.dart`）的 3 项移动端铁律
1. **默认只读 + 虚拟宽屏（绝不破坏桌面端排版）**：
   - 打开任意节点的 `>_` 终端时，默认以 `observe=true` 建立 `WS /ws/nodes/:nid/terminal`，**保持桌面端原有列宽（或虚拟 90–120 列）不发 `resize`**，支持双指缩放与平滑横滑查看；
   - 仅当用户主动点击顶部「**接管并重排**」按钮时，才发送 `takeover` 与手机实际 `cols×rows`。
2. **原生底栏指令输入框（解决中文输入法终极方案）**：
   - 终端页底部默认提供**原生多行输入框**（支持系统中文拼音/手写/语音听写、粘贴多行文本、选图上传），点击发送后直接调用 Muho **State-Aware Delivery** 接口将指令安全投递至该 Node，无需逐字节往 PTY 敲中文；
   - 只有需要操作 TUI 菜单（`y/n`、方向键选择、`Ctrl+C` 中断、交互式命令）时，才切到直敲模式。
3. **专属键盘快捷键条（Accessory Bar）**：
   - 直敲模式下在软键盘上方常驻横向快捷键栏：`Esc`、`Tab`、`Ctrl`（单次/锁存开关）、`↑` `↓` `←` `→`、`/`、`-`、`|`、`Enter`、一键粘贴。

---

### D4. `Muho Server` 最小增量契约（100% 向后兼容）

现有 `/api/ui/*` 与 `/ws/*`（见 [06-web-api-and-security.md](../architecture/06-web-api-and-security.md)）已覆盖移动端约 **85%** 能力。为补齐移动端闭环，仅需对服务端做 **4 项增量扩展**：

| 编号 | 增量项 | 范围与契约 | 所属期 |
| :--- | :--- | :--- | :--- |
| **S1** | **`muho-pair://` 二维码输出** | `muho server pair` 在终端输出 ASCII/UTF-8 二维码，Web 设置页同步展示二维码卡片，不改变 `muho-pair://` 载荷格式 | Phase 1 |
| **S2** | **移动端图片附件上传** | 新增 `POST /api/ui/attachments`（`multipart/form-data`，限 PNG/JPEG/WEBP、≤10 MiB，魔数校验，落盘 `$MUHO_HOME/attachments/<mission-or-superagent>/<uuid>.<ext>`），返回 `{ path, size, mime }` 供手机选图/拍照后自动附路径发给 Agent | Phase 1 |
| **S3** | **轻量推送通知扩展（Webhook / Bark / ntfy）** | 扩展 `GET / PUT /api/ui/system/notifications` 支持自定义 Webhook URL（含 Bark / ntfy 模板），`Live Attention` 触发时附带 Deep Link `muho://open?server=<sid>&mission=<mid>&node=<nid>`；Android 另可结合可选前台服务/通知渠道 | Phase 1 |
| **S4** | **Node 结构化会话流 + E2EE Push Gateway** | ① 新增 `GET /api/ui/missions/:id/nodes/:nid/transcript` 复用 SuperAgent JSONL 提纯器，为移动端提供类似 Herdr Chat 的节点结构化会话视图；② 规划开源无状态 Push Gateway（FCM / APNs + E2EE Sealed Push，中转不看明文） | Phase 2 |

---

### D5. 安全存储、空态容错与工程防线（对齐 `LESSONS_LEARNED.md`）

1. **零明文凭据落盘**：`client_token`、SSH 私钥、SSH 密码统一存入 `flutter_secure_storage`（Android 使用 Keystore 加密存储，iOS 使用 Keychain `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`）；配置文件仅存 `credential_ref` 索引。
2. **空态与容错基线**：
   - Flutter Widget 测试必须覆盖 **0 Server / 0 Mission / 0 Node / 未知 `NodeState` 枚举 / 断网失联 / `401` 令牌吊销** 六类边界态，确保任何情况下不出现红屏或白屏；
   - Node Tree 渲染必须携带 `visited` 集合防环路栈溢出。
3. **诊断可观测性**：Rust `diag.rs` 维护 512 KiB 内存/本地环形脱敏日志（正则过滤 `Bearer`、`muho-pair://`、`code=`、私钥头），在「服务端 → 诊断」页一键复制上报。
4. **独立 CI 边界**：新增独立工作流验证 `crates/muho-client-core`（`cargo test`）与 `apps/mobile`（`flutter test` + Android debug APK），不干扰现有 `release.yml` 与 Desktop 缓存策略。

---

## 4. 分阶段工程实施计划（Phase 0 → Phase 3）

### 环境前置准备（当前本机缺口清单）
当前开发机已具备 `rustc` / `cargo`（`aarch64-apple-darwin`）与 `xcodebuild`。进入 Phase 1 前需一次性安装 Android + Flutter 工具链：
- Flutter SDK（含 Dart）
- Android SDK（Command-line Tools + Platform-Tools `adb` + NDK）与 Rust 交叉编译目标：`rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android`
- `cargo-ndk` 与 `flutter_rust_bridge_codegen`

### Phase 0 · 共享 Rust 核心抽离与协议基座（约 1–1.5 周）
- **交付物**：
  1. 初始化 Cargo Workspace 成员 `crates/muho-client-core`：抽离 `ServerProfile` / `ServerIdentity` / `PairingPayload`、`tls_sha256` 校验器，编写单元测试；
  2. 实现 `TransportConfig::Direct`（REST + WS 客户端，含 `4001` 断连止损与心跳）与 `TransportConfig::SshTunnel`（纯 Rust `russh` 进程内 Ed25519 / 密码认证 + Host Key TOFU + `direct-tcpip` 转发 + SSH 自动签发令牌）；
  3. 用真实本机/远端 `Muho Server` 跑通 `crates/muho-client-core` 端到端集成测试（不依赖任何移动端 UI 即可 100% 验证网络与鉴权逻辑！）。
- **验收标准**：`cargo test -p muho-client-core` 全绿，验证同时经 `direct` 和 `russh` 隧道连上 `muho serve --headless` 完成配对、拉取 Missions/Attention、收发 SuperAgent 消息与 attach PTY。

### Phase 1 · Android MVP 闭环（约 3–4 周）
- **服务端轻量增量（S1 + S2 + S3）**：
  - `muho server pair` 二维码输出、`POST /api/ui/attachments` 有界图片上传、Webhook/ntfy/Bark 推送配置与 Deep Link。
- **Flutter + FRB 客户端（`apps/mobile/`）**：
  1. 建立 `apps/mobile/rust`（`muho-mobile-ffi`）+ `flutter_rust_bridge` v2 自动绑定 + Android `cargo-ndk` 构建脚本；
  2. **Servers Tab**：扫码 `muho-pair://` 添加 `direct` Server、表单添加 `ssh-tunnel`（`russh`）Server（支持本机生成 Ed25519 公钥复制与自动签发令牌）、多 Server 切换、设备遥测卡片；
  3. **Attention Tab（默认首页）**：跨 Server 聚合 `Live Attention`，支持一键回复/处理/已读与 Deep Link 直达；
  4. **SuperAgent Tab**：接入 `WS /ws/superagent/stream`，原生 Markdown/代码块渲染、折叠工具调用、`@node` 快捷提及、投递状态卡与撤回、系统语音输入、相册/拍照上传图片；
  5. **Missions Tab + 真实终端逃生舱**：Mission 列表 → Node 树状态灯 / 精简 Kanban / 原生 Diff Viewer + 行级批注 / 只读 Files Viewer；右上角 `>_` 进入 `xterm.dart` 终端（默认 `observe=true` 虚拟宽屏 + 快捷按键栏 + 原生指令底栏）。
- **验收标准**：在 Android 真机上通过 Tailscale（分别实测 `ssh-tunnel` 连家里默认 `127.0.0.1:3721` 的 `Muho Server` 与 `direct` 扫码连 Server），完成「锁屏收到 ntfy/Webhook 提醒 → 点击直达 Attention 回复 → 在 SuperAgent 语音/发图派单给家里电脑 Agent → 审阅 Diff 提批注 → 切进终端观察输出不打乱电脑排版 → 切换 Wi-Fi/5G 自动重连」全链路闭环。

### Phase 2 · iOS 适配、结构化节点会话与原生推送（约 3–4 周）
- **交付物**：
  1. 补齐 iOS 构建（CocoaPods + `aarch64-apple-ios` / `aarch64-apple-ios-sim` XCFramework）、iOS Keychain、FaceID 解锁与 TestFlight 内测；
  2. 服务端落地 S4（`GET .../nodes/:nid/transcript` 节点 JSONL 结构化会话流），移动端支持在「Chat 视图 ↔ Raw 终端」间一键切换；
  3. 端侧离线语音输入增强（集成 Whisper / Parakeet 端侧模型，支持弱网与技术词精准口述）；
  4. 开源无状态 **Muho Push Gateway**（FCM + APNs + iOS Notification Service Extension E2EE Sealed Push）。

### Phase 3 · 免 VPN 零配置穿透与平板生产力（按需演进）
- **交付物**：
  1. 在 `crates/muho-client-core` 与 `Muho Server` 侧接入 **`iroh`（纯 Rust QUIC P2P + NAT 打洞 + Multipath + 自建/公共 E2EE Relay）**，用户无需装 Tailscale 即可扫码直连家里电脑且 Wi-Fi↔5G 无感漫游；
  2. 将 `apps/desktop/src-tauri` 迁移复用 `crates/muho-client-core` 的 `russh` 与 `iroh` 能力，实现全端连接能力大一统；
  3. Android 平板 / iPadOS 双栏自适应布局与外接蓝牙键盘快捷键支持。

---

## 5. 待同步活文档清单（实施 Phase 0/1 时同步更新）

遵循 [AGENTS.md](../../AGENTS.md) 规范，本 ADR 批准并进入实施阶段时须同步更新：
1. [GLOSSARY.md](../../GLOSSARY.md)：在 `Muho Client` 词条中补充 `Muho Mobile`；
2. [docs/architecture/00-system-overview.md](../architecture/00-system-overview.md)：在 Monorepo 目录与客户端入口层补充 `crates/muho-client-core` 与 `apps/mobile`；
3. [docs/architecture/06-web-api-and-security.md](../architecture/06-web-api-and-security.md)：补充 `POST /api/ui/attachments`、推送 Webhook 字段与可选 `transcript` 端点契约；
4. [docs/architecture/07-cli-spec.md](../architecture/07-cli-spec.md) 与 `packages/cli/src/runner.ts`：补充 `muho server pair` 的 `--qr` / 二维码输出说明。
