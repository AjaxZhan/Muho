---
status: accepted
date: 2026-12-14
version: v1.3
---

# ADR-0013: Muho Mobile 移动端客户端架构（Flutter + 共享 Rust Core）

## 1. 背景、核心场景与极简 MVP 边界

随着 [ADR-0010](./0010-client-server-multi-server.md)（纯 Client / Server 分层与多 `Muho Server` 切换）的落地，用户可以在家里 Mac Mini 或常在线服务器上运行 `muho serve --headless` 托管多台执行机（`Execution Machines`）和 Mission。

移动端首期不追求“把桌面端搬进手机”，而是聚焦一个最高频、最刚需的真实场景：
> **「在地铁 / 通勤 / 外出弱网环境下，用手机连上家里或服务器的某个 `Muho Server`，查看执行机与 Mission 状态，进某个 Mission 创建新 Node、给指定 Node 派发任务，并实时查看/操作它的终端。」**

### 1.1 产品定位与分期边界
- **纯 Layer 1 `Muho Client`**：严格遵循 [ADR-0010](./0010-client-server-multi-server.md) 无环三层架构（`Muho Client → Muho Server → Execution Machines`）。手机端仅保存 `Server Profile` 与加密凭据，**永不存储 Mission 业务真值，永不充当跨设备同步中介**。
- **Phase 1 MVP 极简域边界（只做 5 个核心实体）**：
  1. **`Muho Server`**：添加/切换多台 Server（支持 `ssh-tunnel` 与 `direct`）、查看连接状态、弱网自动重连；
  2. **设备（`Machines`）**：查看当前 Server 纳管的执行机列表、在线/离线状态、基础遥测（CPU/内存/GPU）与一键重连；
  3. **`Mission`**：浏览 Mission 列表与详情（按需支持创建轻量 Mission）、触发 `Reconcile` 对齐；
  4. **`Node`**：浏览 Node 树与实时状态灯、**一键创建 Agent Node / Pure Terminal Node（支持附带首条任务 Prompt 一步派活）**、给任意 Node 发送任务/命令、复活已退出节点；
  5. **终端（`Terminal`）**：实时查看与交互任意 Node 的真实 PTY（默认保护桌面端排版），配套地铁友好的**原生底栏发任务输入框**与**移动端快捷键栏**。
- **平台节奏**：架构与 FFI 契约 **Android + iOS 双端对齐**；**Phase 1 优先在 Android 真机/模拟器跑通 MVP 闭环**（零 Apple 开发者账号与签名成本），Phase 2 开启 iOS 适配与构建。

### 1.2 明确的非目标与延后项（MVP 坚决砍掉）
为确保 Phase 1 在 **3–4 周内高质交付且零服务端阻塞**，以下功能明确**移出 Phase 1**：
- **Phase 1 不做（延后至 Phase 2+）**：`SuperAgent` 总控对话舱、`Live Attention` 跨服收件箱、`Kanban` 看板、`Diff` 审阅与行级批注、只读 `Files Viewer`、Skills 管理、归档中心、离线语音模型、E2EE Push Gateway 与 `iroh` 免 VPN P2P；
- **永久非目标**：不在手机端运行 `Muho Server` 或本地 `hc-core`；不做移动端代码编辑器/IDE；不直接套壳复用 `apps/web` 桌面多栏 DOM 界面。

---

## 2. 两层网络模型澄清与技术栈比选

### 2.1 正交拆分：网络可达层（怎么到达家里电脑） vs 应用传输层（连上后说什么协议）

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer A · 网络可达层（L3/L4：手机如何路由到家里 NAT 后的电脑？）             │
│   • 家庭局域网 Wi-Fi（直连局域网 IP）                                       │
│   • Tailscale / WireGuard / ZeroTier（给家里电脑提供可路由虚拟内网 IP）     │
│   • 公网 IP / 端口映射 / FRP / 公司跳板机                                   │
│   • [Phase 3] iroh QUIC P2P（App 内嵌 NAT 打洞 + E2EE Relay，免装 VPN）     │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer B · 应用传输协议层（L7：到达家里电脑后，手机与控制面如何安全通信？）   │
│   • Mode A · ssh-tunnel（进程内 russh，连 22 端口隧道直达 127.0.0.1:3721）  │
│   • Mode B · direct（直连 Muho Server HTTP/HTTPS + WS，如 Tailscale/HTTPS） │
│   • [Phase 3] Mode C · iroh（QUIC 多路复用流承载 HTTP/WS）                  │
└────────────────────────────────────────────────────────────────────────────┘
```

#### Herdr vs Muho 连接机制对比（为什么 Phase 1 值得双模并存）

| 维度 | **Herdr Mobile** | **Muho Mobile（Phase 1 双模并存）** |
| :--- | :--- | :--- |
| **主机侧入口** | `herdr-core` (`hc`) 仅监听本机 Unix Socket，**不开 HTTP/WS 端口**，远程只能走 `ssh host hc connect` | `Muho Server` 原生是 HTTP + WebSocket 控制面（默认安全绑定 `127.0.0.1:3721`，也可绑定 Tailscale IP 或挂 `tailscale serve`） |
| **Mode A：`ssh-tunnel`（纯 Rust `russh`）** | 唯一主路径 | **体验与 Herdr 完全对齐**：家里电脑无需改 `muho serve` 配置（仍只监听 `127.0.0.1:3721`、零防火墙暴露、零证书配置），手机经 Tailscale/局域网/公网 IP 用 **`russh`** 连 `22` 端口建 `direct-tcpip` 隧道，并自动经 SSH 执行 `muho server token create` **一键免拷贝配对** |
| **Mode B：`direct`（直连 HTTP/WS）** | 需额外装社区插件 `herdr-mobile-relay` | **地铁切网恢复最快**：若家里电脑已通过 Tailscale IP / `tailscale serve` 暴露 `Muho Server`，手机粘贴/扫描 `muho-pair://` 配对串即可直连——**免开电脑 SSH、免二次加密握手** |

> **关键约束**：Desktop 端 [tunnel.rs](../../apps/desktop/src-tauri/src/tunnel.rs) 通过 `Command::new("ssh")` 拉起系统 OpenSSH 子进程；**Android / iOS 沙箱均无系统 `ssh` 且禁止 fork 外部二进制**。在共享 Rust 核心中使用纯 Rust 异步 **`russh`** 既解决移动端 SSH 隧道，未来也可反哺 Desktop。

### 2.2 技术栈选型：Flutter + `flutter_rust_bridge` v2 + 共享 Rust Core

结合本仓库真实代码分布（`packages/shared/src/` 仅 **971 行** TS，而 `apps/desktop/src-tauri/src/` 已有 **5,748 行** Rust 生产代码）与竞品实测教训：

| 候选路线 | 核心评估（针对本 MVP：Server/设备/Mission/Node/终端） | 结论 |
| :--- | :--- | :--- |
| **Flutter + `flutter_rust_bridge` v2 + Rust Core** | ① **Rust 集成最顺滑**：Dart FFI ↔ Rust 两层直连，原生映射 `Future`/`Stream`；② **终端体验无短板**：`xterm.dart` 直接跑在 Impeller 120Hz Canvas，完整支持 VT100/ANSI/中文 IME/快捷键条；③ **Android 首期与后续 iOS 像素级一致** | **采纳** |
| **Expo (RN) + `uniffi-bindgen-react-native`** | 引入 Rust 即脱离 Expo Go 且需三层桥接（JS↔C++↔Rust）；RN 无成熟原生终端组件（Orca 被迫用 WebView `xterm.js` 导致小屏打字延迟） | **否决** |
| **Tauri v2 Mobile + 复用 `apps/web`** | WebView + `xterm.js` 在移动端软键盘遮挡、中文 IME 吞字、后台切回白屏上坑极深，桌面多栏 UI 无法直接缩进手机 | **否决** |
| **纯 Rust UI（Dioxus / Makepad / Slint）** | 移动端中文输入法、软键盘联动、原生系统权限/扫码等生态缺口过大 | **否决** |

---

## 3. 核心设计决策

### D1. Monorepo 目录与 Rust 共享核心分层

遵守 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §5（Desktop `Cargo.toml` 保持 `crate-type = ["rlib"]`，不干扰现有 Desktop CI 与缓存）：

```text
muho/
├── crates/
│   └── muho-client-core/            # 纯 Rust 平台无关客户端核心（零 Tauri / 零 Flutter 依赖）
│       ├── Cargo.toml               # crate-type = ["rlib"]
│       └── src/
│           ├── lib.rs
│           ├── model.rs             # ServerProfile / ServerIdentity / PairingPayload / Mission / Node / Machine DTOs
│           ├── pairing.rs           # muho-pair:// 解析、POST /api/auth/pair、SSH 自动签发 client_token
│           ├── tls.rs               # rustls + tls_sha256 证书指纹 Pinning（从 proxy.rs 抽离）
│           ├── transport/
│           │   ├── mod.rs           # 统一 MuhoTransport trait（Direct | SshTunnel | [预留 Iroh]）
│           │   ├── direct.rs        # HTTP/HTTPS + WS 直连（tokio + hyper + tokio-tungstenite）
│           │   └── russh_tunnel.rs  # 纯 Rust 进程内 SSH 客户端 + direct-tcpip 隧道 + 快速死链探测
│           ├── api.rs               # MVP 强类型 REST 客户端（Server/Machines/Missions/Nodes/Dirs/Harnesses/Send）
│           ├── stream.rs            # WS 管理器（missions/:id/events, nodes/:nid/terminal，含心跳与 4001 止损）
│           └── diag.rs              # 512 KiB 脱敏环形诊断日志（绝不记录 token / code / 私钥）
└── apps/
    └── mobile/                      # Flutter 移动端（Phase 1 聚焦 Android，保持 iOS 工程对齐）
        ├── pubspec.yaml             # flutter_rust_bridge, riverpod, go_router, xterm, flutter_secure_storage, connectivity_plus
        ├── rust/                    # muho-mobile-ffi（cdylib + staticlib，薄封装 crates/muho-client-core）
        └── lib/
            ├── src/rust/            # FRB v2 自动生成 Dart 绑定
            ├── core/                # 主题、安全存储、地铁网络状态监听、空态/错误边界
            └── features/
                ├── missions/        # Tab 1: Mission 列表 → Node 树/状态 + 创建节点抽屉
                ├── terminal/        # Node 终端 + 底部原生发任务栏（核心闭环页面）
                ├── machines/        # Tab 2: 执行机列表、在线状态、遥测、一键重连
                └── servers/         # Tab 3: 多 Server 切换、SSH/Direct 添加、诊断日志
```

---

### D2. 地铁弱网与频繁切网专项设计（Subway Resilience）

地铁环境的真实物理特征是：**每隔 1–3 分钟进出隧道断网 5–20 秒 + 5G/4G/Wi-Fi 切换导致本地 IP 变化**。必须把弱网韧性做进底层状态机，而不是交给用户手动杀 App 重开：

1. **网络变动立即触发快速重连（不等 TCP 60 秒假死超时）**：
   - Flutter 监听 `connectivity_plus` 与 `AppLifecycleState`（切回前台 / 网络恢复），立即通知 Rust 层执行 `poke_reconnect()`；
   - `russh` 启用 **10s Keepalive（连续 2 次无响应主动断链）**，WS 启用 **15s Ping/Pong**（与 `Muho Server` 现行策略对齐）；
   - 隧道或 WS 断开时，界面顶部仅展示非阻塞轻量黄条（`重连中… / 信号恢复后自动续连`），**保留当前屏幕缓存的 Mission 列表、Node 状态与终端滚动历史**，不白屏、不踢出页面。
2. **「发任务」走有回执的 HTTP 队列，绝不靠盲敲终端**：
   - Agent Node 走 `POST /api/ui/missions/:id/nodes/:nid/send`（状态感知投递，返回 `202` + `message_id` + `queued | delivered`）；
   - Pure Terminal Node 走 `POST /api/ui/missions/:id/nodes/:nid/terminal-exec`；
   - **草稿防丢**：若发送时恰好进隧道超时，**输入框内容绝不清空**，按钮变为「重试发送」，出隧道点一下即送达；一旦收到 `202`，即便手机下一秒断网，家里电脑上的 Agent 依然稳稳在后台执行。
3. **终端快速首屏快照兜底**：
   - 进隧道重连瞬间，可先用极轻量的 `GET /api/ui/missions/:id/nodes/:nid/terminal-read` 刷出最新屏显，同时后台静默重建 `WS /ws/nodes/:nid/terminal`（携带稳定 `window_id` 自动无缝继承原有控制权，绝不把自己降级或误触发服务端 `ensureAgentNodeAlive`）。
4. **认证吊销即刻止损**：
   - 遇 HTTP `401` 或 WS `4001`（`token_revoked`）立即停止重连风暴并弹出「令牌已失效，请重新配对」。

---

### D3. 极简 3-Tab 信息架构与核心交互流

砍掉所有非核心功能后，移动端缩减为 **3 个底部 Tab + 2 个高频操作页（创建节点抽屉、Node 终端/发任务页）**，地铁单手 3 步触达任意核心操作：

```text
┌─────────────────────────────────────┐
│  家里 Mac Mini (SSH) ▾         [●]  │  ← 顶部常驻：一键切换 Server + 实时连接灯
├─────────────────────────────────────┤
│                                     │
│  Tab 1 · 任务 (Missions)  [默认首页] │
│  ├─ Mission 卡片列表                │  ← 展示 Mission 名、节点数、阻塞/运行徽章
│  └─ 点进 Mission 详情               │
│     ├─ Node 树 / 列表               │  ← 状态灯 (blocked/error 置顶标亮) + 执行机简称
│     ├─ [+ 创建节点] 悬浮按钮         │  ← 弹出精简创建抽屉（30 秒单手建完并可首条派活）
│     └─ 点任意 Node ──▶ 终端与发任务页│
│                                     │
│  Tab 2 · 设备 (Machines)            │  ← 执行机在线/离线、CPU/内存/GPU 遥测、一键重连
│                                     │
│  Tab 3 · 服务端 (Servers)           │  ← Server 列表、添加 (SSH / Direct)、连接诊断日志
│                                     │
├─────────────────────────────────────┤
│    [任务]       [设备]      [服务端] │
└─────────────────────────────────────┘
```

#### 核心流程 1：地铁单手「创建节点 + 一步派活」（Bottom Sheet）
复用现有全部后端接口（**零后端改造**）：
- **数据源**：`GET /api/ui/machines`、`GET /api/ui/harnesses`、`GET /api/ui/models`、`GET /api/ui/dispatch/defaults`、`GET /api/ui/fs/dirs?machine=<m>&path=<p>`；
- **极简表单（智能预填，日常只需填 2 项）**：
  1. **节点类型**：`Agent Node`（默认） / `Pure Terminal`；
  2. **节点名称**（必填，如 `fix-login`）；
  3. **工作目录**（默认一键复用当前 Mission 已有节点的常用路径，也支持点开轻量目录选择器逐层点选，避免在地铁上手敲 `/Users/...` 长路径）；
  4. **首条任务指令（可选，强推荐）**：填一句话，提交后 App 先调 `POST /api/ui/missions/:id/nodes`（`spawn: true`），成功返回后自动紧跟一次 `POST /api/ui/missions/:id/nodes/:nid/send`，**一步完成「建节点 + 派任务」** 并自动跳转进该节点终端页看它开工！
  5. **折叠高级项**：执行机 `machine`（默认 `local`，显示为 `<display_name> (Server)`）、Harness/模型/Effort（自动预填 `dispatch/defaults`）、父节点 `parent`、`git-worktree` 隔离开关。

#### 核心流程 2：「Node 终端 + 底部发任务栏」二合一页面
```text
┌─────────────────────────────────────┐
│ ← App_dev  ● working   [观察▾] [⋮]  │  ← 顶栏：节点名/状态 + 观察/接管切换 + 复活/删节点
├─────────────────────────────────────┤
│  ⚠ 重连中…（仅弱网断连时出现）       │
│                                     │
│  xterm.dart 实时 PTY 画面           │  ← 默认 observe=true + 虚拟宽屏（不改写电脑列宽）
│  （支持双指缩放、上下滚动、横滑）     │    点击「接管并重排」才发 takeover + 手机 cols×rows
│                                     │
├─────────────────────────────────────┤
│ 模式切换: [💬 发任务] | [⌨️ 直敲终端] │
├─────────────────────────────────────┤
│ [💬 发任务模式 · 默认]               │
│ ┌──────────────────────────┐ [发送] │  ← 原生多行输入框（完美支持中文 IME/语音/断网保草稿）
│ │ 帮我跑一下 cargo test…    │ [⚡]  │    普通发送=状态感知排队；⚡=紧急 Steer 插队
│ └──────────────────────────┘        │
│                                     │
│ [⌨️ 直敲终端模式 · 按需切换]         │
│ [Esc][Tab][Ctrl][↑][↓][←][→][y][↵]  │  ← 键盘上方常驻快捷键条，处理交互式 TUI / Ctrl+C
└─────────────────────────────────────┘
```

---

### D4. 现有 `Muho Server` 接口复用清单（Phase 1 服务端 0 改动即可跑通！）

经核对 [server.ts](../../packages/core/src/daemon/server.ts)，Phase 1 MVP 所需全部能力均已由现有 `/api/ui/*` 与 `/ws/*` 提供：

| 移动端能力 | 对应现有 `Muho Server` 端点 | 备注 |
| :--- | :--- | :--- |
| Server 探活与身份识别 | `GET /api/ui/health`、`GET /api/ui/server/identity`、`GET /api/ui/system/info` | 含 `server_display_name`，用于将 `local` 渲染为 `<name> (Server)` |
| 配对鉴权 | `POST /api/auth/pair`（`direct`）；SSH 执行 `muho --server local server token create --json`（`ssh-tunnel`） | Bearer Token 认证，支持吊销即时 `4001` 断连 |
| 设备列表、重连与遥测 | `GET /api/ui/machines`、`POST /api/ui/machines/:name/connect`、`GET /api/ui/machines/:name/telemetry` | 完整覆盖「设备」Tab |
| Mission 列表、详情、新建与对齐 | `GET /api/ui/missions`、`GET /api/ui/missions/:id`、`POST /api/ui/missions`、`POST /api/ui/missions/:id/reconcile` | 完整覆盖「任务」Tab |
| 创建节点前置选项 | `GET /api/ui/harnesses`、`GET /api/ui/harnesses/models`、`GET /api/ui/models`、`GET /api/ui/dispatch/defaults`、`GET /api/ui/fs/dirs` | 智能预填 + 远端目录点选 |
| 创建、编辑、删除、复活节点 | `POST /api/ui/missions/:id/nodes`（`spawn: true`）、`DELETE .../nodes/:nid`、`POST .../nodes/:nid/{resume,ensure-alive}` | 建节点即拉起终端与 worktree |
| 给节点发任务 / 跑命令 | `POST /api/ui/missions/:id/nodes/:nid/send`、`POST .../nodes/:nid/terminal-exec` | 返回 `202` 队列回执，地铁断网安全 |
| 实时事件与 PTY 终端 | `WS /ws/missions/:id/events`、`WS /ws/nodes/:nid/terminal`、`GET .../nodes/:nid/terminal-read` | 支持 `observe=true`、`takeover`、15s 心跳与同 `window_id` 继承 |

> **可选小加分项（不阻塞 MVP）**：后续可在 `muho server pair` 补一个终端二维码输出，方便 `direct` 模式直接扫码替代粘贴 `muho-pair://` 字符串。

---

### D5. 安全存储、空态容错与工程护栏（对齐 `LESSONS_LEARNED.md`）

1. **凭据加密存储**：`client_token`、SSH Ed25519 私钥与可选密码一律存 `flutter_secure_storage`（Android Keystore / iOS Keychain），配置文件仅存 `credential_ref`；解析失败绝不回退 `{}` 清空用户配置。
2. **SSH 主机指纹校验（TOFU）**：`russh` 首次连接记录 `host_key_sha256` 并弹窗确认，后续严格校验防中间人攻击。
3. **空态与环路防线**：Flutter Widget 单测覆盖 **0 Server / 0 Mission / 0 Node / 未知枚举 / 断网失联 / `401` 吊销**；Node Tree 渲染强制带 `visited` 集合防环路。
4. **脱敏诊断日志**：Rust `diag.rs` 屏蔽 `Bearer`、`muho-pair://`、私钥内容，支持在「服务端」Tab 一键复制诊断日志排查地铁连网问题。

---

## 4. 极简分阶段实施计划

### 环境准备（进入 Phase 1 前一次性安装）
当前本机已有 `rustc`/`cargo`（`aarch64-apple-darwin`）与 `xcodebuild`。运行 Android MVP 需补装：
- Flutter SDK + Android SDK（`adb` / NDK）
- Rust Android 编译目标：`rustup target add aarch64-linux-android x86_64-linux-android`
- `cargo-ndk` 与 `flutter_rust_bridge_codegen`

### Phase 0 · 共享 Rust 核心 `crates/muho-client-core`（约 1 周，本机立即可开工）
- 抽离 `ServerProfile` / `ServerIdentity` / `PairingPayload` 与 `tls_sha256` 校验；
- 实现 `TransportConfig::Direct` 与 `TransportConfig::SshTunnel`（纯 Rust `russh`：Ed25519 生成/加载、密码认证、TOFU、SSH 自动签发令牌、`direct-tcpip` 隧道、10s Keepalive 快速死链重建）；
- 实现 MVP REST API 客户端与 WS 管理器（`missions/:id/events`、`nodes/:nid/terminal`）；
- **验证基线**：`cargo test -p muho-client-core` 全绿，实测不借助任何移动端 UI 即能通过 `direct` 和 `russh` 隧道连上 `muho serve --headless`，完成配对、查设备、建节点、发任务与 PTY 读写。

### Phase 1 · Android MVP 闭环（约 2–3 周）
- 搭建 `apps/mobile`（Flutter + `apps/mobile/rust` FRB v2 + Android `cargo-ndk` 构建）；
- 落地 3 个 Tab + 2 个核心交互页：
  1. **服务端（Servers）**：SSH 一键配对添加 + `direct` 粘贴/扫码添加、多 Server 切换、诊断日志；
  2. **设备（Machines）**：执行机列表、在线状态、遥测、一键重连；
  3. **任务（Missions）**：Mission 列表、Node 树状态灯、**创建节点抽屉（支持首条 Prompt 一步派活）**；
  4. **Node 终端与发任务页**：`xterm.dart`（默认 `observe=true` 虚拟宽屏）+ 底部「发任务（状态感知排队/Steer）/ 直敲终端（快捷键条）」双模式切换 + 地铁弱网自动重连与草稿保护；
- **端到端实机验证**：在 Android 真机用移动网络（模拟切换 Wi-Fi / 飞行模式断网恢复）通过 Tailscale 分别用 `ssh-tunnel`（`russh`）与 `direct` 连接家里电脑的 `Muho Server`，跑通「连接 Server → 查设备 → 进 Mission → 创建新 Node 并下发首条任务 → 实时看终端输出 → 断网恢复自动续连 → 发送追问指令 → 切换直敲模式按 `Ctrl+C`/确认」全流程。

### Phase 2 · 增强体验与 iOS 适配（MVP 跑顺后再展开）
- iOS 真机构建（CocoaPods + XCFramework + Keychain）与 TestFlight；
- 视实际使用反馈按需逐步加回：`Live Attention` 收件箱 + 锁屏推送（Webhook/ntfy/Bark 或 E2EE Push Gateway）、`SuperAgent` 语音总控、Diff / 只读 Files Viewer、节点图片上传（复用 `POST .../paste-image`）。

### Phase 3 · 免 VPN 穿透与全端统一（按需）
- 在 `crates/muho-client-core` 接入 **`iroh`（纯 Rust QUIC P2P + NAT 打洞 + Multipath）**，彻底实现免 Tailscale 地铁无缝切网；
- 将 `apps/desktop/src-tauri` 逐步迁移复用 `crates/muho-client-core`。
