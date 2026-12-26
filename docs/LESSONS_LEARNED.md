# Muho 工程教训与避坑手册（`LESSONS_LEARNED.md`）

本文档沉淀 Muho 开发与发版过程中真实踩过的 P0/P1 事故，以及已经落地的自动化防线。**每次改动前端、桌面端、磁盘写入逻辑或发布流程前，必须核对以下条目。**

---

## 1. 前端空态、编译盲区与无声白屏

### 1.1 `noUncheckedIndexedAccess` 关闭导致 0-Mission 渲染期白屏（v1.1.0–v1.1.1）
- **症状**：已有历史 Mission 的开发机运行正常；全新机器（`~/.muho/missions/` 为空）打开 `Muho.app` 直接纯白屏。
- **根因**：
  1. `apps/web/tsconfig.app.json` 曾未开 `noUncheckedIndexedAccess`，`missions[0]` 被推断为非空 `Mission`，导致 `useCallback(..., [activeMission.id])` 在 `setMissions([])` 后的下一帧同步抛出 `TypeError`；
  2. 初始状态用非空 `SEED_MISSIONS` 掩盖了空态分支；
  3. 缺少 React `ErrorBoundary` 与预挂载兜底脚本，异常发生后整棵树卸载为纯白屏且无任何日志入口；
  4. `bun run test` 与发布 preflight 曾只跑 `packages/`，完全跳过 `apps/web`。
- **铁律**：
  - **永不关闭** `apps/web/tsconfig.app.json` 中的 `"noUncheckedIndexedAccess": true`；
  - 任何数组首项访问（`arr[0]`）、枚举字典查表（`MAP[key]`）、API 响应数组/嵌套字段、以及 `JSON.parse()` 结果（**注意 `JSON.parse("null") === null` 不抛错！**）必须有显式空值兜底；
  - 每次新增顶层页面、弹窗、Tab 或状态映射，必须在 `apps/web/src/emptyStateRender.test.tsx` / `apps/web/src/api/daemonClient.test.ts` 中覆盖「0 Mission / 0 Node / 未知枚举 / 缺字段载荷」的 `renderToStaticMarkup` 冒烟测试；
  - 连接真实 Server 返回空列表时，必须同步清空残留的 Demo ID（`activeMissionId` / `selectedNodeId` / `diffNodeId` / `openNodeTabs`）。
- **已落地防线**：`noUncheckedIndexedAccess: true` + `AppErrorBoundary` + `apps/web/index.html` 预挂载错误与 8s 超时兜底 + `emptyStateRender.test.tsx` + `daemonClient.test.ts` + `bun run test` 纳管 `apps/web` + `.github/workflows/ci.yml`。

### 1.2 树形递归布局必须防御环路
- **根因**：手改 `mission.yaml` 可能让节点 `parent` 构成环或自引用，无 `visited` 集合会在渲染期触发栈溢出。
- **铁律**：所有节点树/DAG 遍历（如 `LeftRail`、`TopologyConsoleTab`、`kanbanDagLayout`）必须带 `visited` / 栈检测，遇环自动断开降级为根节点。

---

## 2. 磁盘写入、软链与用户配置安全

### 2.1 绝不向 `Muho.app` 内部建软链，绝不穿透软链覆写文件（v1.1.0 损坏 `muho-daemon`）
- **症状**：首次启动后，`Muho.app/Contents/MacOS/muho-daemon` 被覆盖为精简版 thin-client 脚本，二次启动报 `MUHO_NODE_TOKEN is not set on this remote node`。
- **根因**：安装脚本曾用 `ln -sf .../Muho.app/Contents/MacOS/muho-daemon ~/.local/bin/muho`，随后 `ensureLocalCliBin()` 使用 `writeFileSync(path)` 直接穿透软链覆写了目标二进制。
- **铁律**：
  - 所有 CLI 入口（`install.sh --desktop`、`ensure_muho_bin_symlink`、`ensureLocalCliBin`）**严禁创建指向 `.app` 内部二进制的软链**，统一写入独立的 `#!/bin/sh\nexec '...' "$@"\n` wrapper 脚本；
  - 所有写入本地/远端可执行文件、凭据、状态文件的操作，**必须采用「同目录随机临时文件 + `chmod 0600/0755` + 原子 `rename`」**（`rename` 只替换路径本身，绝不穿透软链）；
  - 远端推送 thin-client（`pushThinClientIfChanged`）前必须探测目标，遇软链或已有完整 `muho` 拒绝覆盖；
  - 本地 Harness Hook 同步（`ensureLocalHarnessHooks`）必须跳过软链，保护 dotfiles 管理工具（GNU Stow / Nix）。

### 2.2 绝不因瞬时读取失败或 JSON 损坏清空用户配置与凭据
- **铁律**：
  - 合并第三方工具配置（Claude / Codex / AGY / Kimi hooks）或读写 `server-credentials.json` 时，**严格区分 `ENOENT`（文件不存在）与读错/解析错**；解析失败或瞬时 RPC 错误必须中止并告警，**严禁回退为 `{}` 覆写磁盘**；
  - 同一 `(machine, path)` 的远端 Hook 合并必须串行化；凭据文件写入必须加进程内互斥锁、`O_CREAT | O_EXCL`（`create_new(true)`）+ `0600` + `sync_data()`。

### 2.3 Desktop 打包环境严禁走 Standalone 自更新
- **铁律**：只要检测到 `desktopAppPath !== null`（运行在 `.app` / AppImage 内），更新器必须强制走 `runDesktopUpdate()`，绝不允许用 standalone 二进制原地替换 `.app/Contents/MacOS/muho-daemon`；同时预检 `/AppTranslocation/` 与 `/Volumes/` 只读卷。

---

## 3. macOS WKWebView、打包签名与可观测性

### 3.1 Vite `crossorigin` 静态资源在 WKWebView 下不携带 Cookie（v1.1.0 白屏）
- **根因**：Vite 生成的 `<script type="module" crossorigin>` 与 `<link rel="stylesheet" crossorigin>` 在 macOS WKWebView 中默认以 `credentials: omit` 请求，不发送代理会话 Cookie；同时 `SameSite=Strict` + `302` 跨 `tauri:// -> http://127.0.0.1` 存在 Cookie 未落盘风险。
- **铁律**：
  - `LoopbackProxy` Bootstrap 必须使用 `SameSite=Lax` + `200 OK` HTML JS 跳转；
  - 仅对 `/api/*`、`/ws/*` 及所有写方法强制校验代理 Cookie 并注入上游 `Authorization: Bearer`；对只读静态前端资源允许无 Cookie 访问且**绝不注入 Bearer**。

### 3.2 Apple Silicon 未签名 App 提示「已损坏」
- **铁律**：macOS CI 打包 `.app` 后、压 `.app.tar.gz` 和 `.dmg` 前，必须先签内嵌 `Contents/MacOS/muho-daemon`，再对整个 `Muho.app` 执行 `codesign --force --deep --sign -` 与 `codesign --verify --deep --strict`，并用 `COPYFILE_DISABLE=1 tar --no-mac-metadata` 和 `ditto` 规避扩展属性污染。

### 3.3 永远保证「哪怕页面全白也能拿到日志」
- **铁律**：
  - Desktop 持续将脱敏事件（**严禁记录 `?__muho_pboot=`、token、cookie**）写入 `~/.muho/logs/desktop.log`（自动轮转上限 512 KiB）；
  - 原生菜单栏必须始终保留「帮助 → 复制诊断日志（`⌘⇧D`）/ 打开日志文件夹」「显示 → 重新加载窗口（`⌘R`）」与「服务端 → 切回本机（`⌘⇧L`）/ 重启本机服务并重连」。已连接本机时，「切回本机」显示为「重新连接本机」。即使前端白屏也能操作。

### 3.4 Tauri v2 远端回环代理页调用自定义 IPC 必须声明应用级 ACL（v1.1.2 `Command add_server_ssh not allowed by ACL`）
- **症状**：Desktop 窗口导航至 `http://127.0.0.1:<proxy_port>` 后，点击「连接远端 Server」报错 `Command add_server_ssh not allowed by ACL`。
- **根因**：Tauri v2 对 `tauri://` 本地页默认放行自定义 `#[tauri::command]`，但对 `remote.urls`（`http://127.0.0.1:*`）强制校验 ACL；若未在 `apps/desktop/src-tauri/permissions/muho-commands.toml` 声明命令并在 `capabilities/default.json` 中显式授权，全部自定义 IPC 均会被拦截。
- **铁律**：每新增任何 `#[tauri::command]` 并注册到 `generate_handler![]`，**必须同步加入** `apps/desktop/src-tauri/permissions/muho-commands.toml` 的 `commands.allow` 列表（已由 Rust 单测 `all_ipc_commands_are_permitted_for_loopback_proxy_acl` 强制校验）。

---

## 4. 内存、FD、子进程与轮询生命周期

- **WebSocket / PTY**：在异步 `terminalAttach` 完成前检测 `ws.data.closed`，防止快速断开泄漏 `hc` attach stream；`server.stop()` 必须清理全部活跃流；前端收到 `4001`（令牌吊销）或 PTY `error` 必须立即停止重连风暴。
- **子进程与管道**：外部命令超时必须并发排空有界 stdout/stderr（防 64 KiB 管道死锁），杀子进程先 `SIGTERM` 等待再 `SIGKILL`，清理旧 PID 前必须先健康探活防 PID 复用误杀；后台 `open` 子进程必须异步 `wait` 防僵尸进程；macOS Tokio 线程调用 `objc2` 必须包裹 `objc2::rc::autoreleasepool`。
- **SSH 隧道与 Finder 环境**：GUI 启动的 `Muho.app` 缺失 Homebrew PATH，所有 `ssh` 调用必须注入 `enriched_path()`；隧道监控线程绝不持锁执行 `kill`/`wait`/`spawn`。
- **编译版 Bun 自重启**：`Bun.build --compile` 产物的 `process.argv` 可能含 `/$bunfs/` 虚拟路径，自重启前必须剥离，避免把虚拟路径传给新进程。

---

## 5. 发布与 CI 规范（Clean-Room 验收）

- **CI 缓存陷阱**：
  - GitHub Actions 缓存按 git ref 隔离，tag 触发的 `release.yml`（`refs/tags/v*`）**无法读取上一个 tag 保存的缓存**，只能命中当前 ref 或默认分支（`main`）的缓存。因此必须在 `Swatinem/rust-cache@v2` 中使用 `shared-key: desktop-${{ matrix.target }}`（去掉默认 job-id 绑定），由 `main` 分支上的 `.github/workflows/warm-desktop-cache.yml`（按 `Cargo.{toml,lock}` 路径触发 + 每周定时保活）预热缓存，而 `release.yml` 在 tag 上设 `save-if: ${{ github.ref == 'refs/heads/main' }}` 避免白白花 20–30s 上传孤儿 tag 缓存；
  - 纯桌面 Tauri 项目的 `Cargo.toml` 只保留 `crate-type = ["rlib"]`（删除移动端 `staticlib`/`cdylib`）；Linux `apt-get install` 加 `--no-install-recommends`，AppImage 打包加 `NO_STRIP=true`。
- **发版前 Clean-Room 检查清单**（每发 minor/major 或改动登录/启动/前端状态流时必做）：
  1. `bun run typecheck && bun run test && bun run build && (cd apps/desktop/src-tauri && cargo test)` 全绿；
  2. 用干净临时目录 `MUHO_HOME=$(mktemp -d)` 启动一次验证 **0 Mission 首屏 → 打开设置/机器/总控台 → 按 `⌘K` → 新建 0-node Mission → 删除最后一个 Mission 回到空态**。
