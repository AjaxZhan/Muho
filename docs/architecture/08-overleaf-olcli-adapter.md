---
version: v1.1+
status: verified-isolated
implements: [KB-119, KB-120, KB-121, KB-122, KB-123, KB-124]
related_cards: [KB-117, KB-118, KB-119, KB-120, KB-121, KB-124, KB-125]
---

# 08 · Overleaf `olcli` 运行时适配、认证隔离与故障恢复规范（KB-119）

本文档记录 KB-119 对 `@aloth/olcli@1.4.0` 的运行时兼容性实测结论、`packages/core/src/overleaf/` 适配层架构契约、凭据与权限边界以及故障恢复分支，为 KB-120（科研 Mission 绑定与 `ol-maintainer`）与 KB-121（OT 同步、冲突合并与历史回读）提供直接可调用的底层能力。

---

## 1. 基线版本、许可与接口支持范围

| 项目 | 结论 |
| :--- | :--- |
| 基线依赖 | `@aloth/olcli@1.4.0`（精确锁版本于 `packages/core/package.json`） |
| 开源许可 | **MIT License**（`Copyright (c) 2026 Alexander Loth`）；项目名称与品牌视觉资产为 All Rights Reserved（见 `@aloth/olcli` `LICENSE` 与 `README.md`）。允许在 Muho 中按 MIT 要求保留版权声明并嵌入/调用代码。 |
| 上游运行要求 | `package.json` `engines.node >= 22.0.0`（浏览器登录依赖全局 `WebSocket` 进行 Chrome DevTools Protocol 通信）。 |
| 包导出边界 | `exports` 仅导出包根 `.`（`OverleafClient`、`merge3Way`、`config` 等）与 `./cli`，**未导出** `browser-auth`、`errors`、`exit-codes` 与 `resolveSessionCookie`。Muho 不深层导入私有 `dist/*` 路径，在 `packages/core/src/overleaf/` 中独立实现隔离浏览器登录、错误分类与凭据存储。 |
| 协议本质 | Overleaf 对免费账号无公开 REST API；`@aloth/olcli` 模拟已登录浏览器会话（Session Cookie + 页面抓取 CSRF Token + Socket.IO 0.9 `xhr-polling` 协作通道 + CLSI 编译接口）。该接口无上游版本 SLA，可能随 Overleaf 前端升级变化。 |

### 云端使用条件

[Overleaf 的 Acceptable Use Policy](https://www.overleaf.com/legal) 限制通过非公开支持的接口访问服务。用户授权访问某个项目与服务提供方允许接入是两个独立问题。当前只验证适配层，云端支持范围仍待确认。自托管环境按实例管理员授权使用。官方 Git 路径见 [Overleaf Git Integration](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration)。

## 2. 运行时与打包

| 环境 | 验证结果 |
| --- | --- |
| Bun 1.4.2 开发态 | 本机回环服务通过会话、项目读取、ZIP、实时文档、OT 预览、PDF 下载与合并测试 |
| Node 24.21.0 隔离进程 | 同一组模拟请求和取消测试通过。需 Node 22+、受信的 worker 文件和匹配的已修补依赖 |
| Bun 单文件编译 | 原版 SDK 会读取不存在的 `/$bunfs/package.json`。应用仓库补丁后，独立编译的适配层在没有可用外部 Node 的条件下通过模拟会话和项目权限检查 |
| Desktop 安装包 | 签名、安装及完整桌面联测待验证。本轮只覆盖 Bun 编译的程序 |
| 实际云端 | 历史 CLI 联测见 KB-98。当前适配层以模拟实例测试，双账号并发和真实传输中断待联测 |

`package.json` 的 `patchedDependencies` 锁定 olcli 1.4.0 的补丁。安装使用 `bun install --frozen-lockfile`。补丁让包版本随构建静态导入，把配置文件初始化延迟到显式配置调用，并在每次 HTTP 请求或重定向前检查目标与授权实例同源。升级 SDK 时重新验证三项行为。依赖许可见 [olcli](https://github.com/aloth/olcli)。

## 3. 运行方式与恢复

- `auto` 优先惰性加载内嵌 SDK。独立 Node 模式需要显式可用的工作脚本，编译态没有默认磁盘脚本。可用模式为空时返回 `runtime_incompatible`。
- 初始登录检查也有超时。嵌入模式超时会结束调用方等待，底层 SDK 网络操作可能仍在收尾。隔离模式通过终止进程结束请求。收到 429 时遵循 SDK 内部退避，错误上报后进入实例冷却。
- 当项目列表为空时再次验证会话，再单独检查项目。仅账号匹配、项目 ID 正确且明确拥有编辑权限时，默认项目校验才成功。只读查看须显式设置 `requireEditPermission: false`。
- 项目 URL 和授权实例必须同源。凭据由执行机按已授权实例选择，禁止以粘贴的项目链接替换凭据来源。工作进程与浏览器登录均只由受信的本地代码配置。登录返回的临时凭据仅供执行机内部使用，向 UI 只传脱敏结果。
- 同一进程内按存储路径串行修改凭据。使用独立的私有目录，写入时拒绝权限过宽的现有目录和直接软链。各执行机由一个负责写入的进程管理。

## 4. 认证流程、凭据隔离与安全边界

1. **日常 Chrome 登录与 `olcli` 会话严格独立**：适配层绝不假设用户浏览器已登录即代表 `olcli` 已授权，也不读取/解密用户日常 Chrome 配置文件。
2. **优先复用已有授权，显式触发登录**：
   - `inspectExistingOlcliCredentials()` 以只读方式按 `OVERLEAF_SESSION` -> `.olauth` -> `olcli-nodejs/config.json` 顺序探测已有授权（默认不读取宿主路径，需显式开启或传入隔离路径，避免测试触碰真实凭据）。
   - `startBrowserLogin()` 仅在用户显式点击后调用，使用 `0700` 临时 profile 目录与 CDP `Network.getCookies({ urls: [<instanceUrl>/] })` 过滤，**绝不读取第三方 SSO Cookie**。支持 `AbortSignal` 随时取消，无论成功、取消、超时还是异常都在 `finally` 中关闭浏览器（`Browser.close` -> `SIGTERM` -> `SIGKILL`）并删除临时目录，取消后保留表单与已有绑定（`preserveForm: true, preserveBinding: true`）。
   - 无图形界面执行机（如 Linux 无 `DISPLAY`/`WAYLAND_DISPLAY`）直接返回 `browser_unavailable`，引导复用目标机已有授权或隐藏输入导入 Cookie。
3. **凭据隔离与落盘安全（遵守 `docs/LESSONS_LEARNED.md §2.1 & §2.2`）**：
   - `OverleafCredentialStore` 按 `(machine, instanceUrl, accountKey)` 三元组隔离存储。
   - 文件后端（`AtomicFileSecretBackend`）强制 `0700` 私有目录、`O_CREAT | O_EXCL` `0600` 临时文件、`fsync` 与原子 `rename`；拒绝覆写软链；区分 `ENOENT` 与 JSON 损坏，**绝不因解析失败用 `{}` 清空凭据**。
   - **同 OS 用户明文风险评估**：本机实测 `olcli` 默认配置权限为 `0644`（父目录 `0755`）；即便收紧到 `0600`，若普通 Agent 与同步进程运行在同一 OS 用户下，Agent 仍可读取明文文件。`OverleafCredentialStore` 已预留 `OverleafSecretBackend`（`kind: 'keyring' | 'file'`）抽象，生产/Desktop 应优先接入系统密钥链（macOS Keychain / Linux Secret Service / Windows Credential Manager）或使用独立 OS 身份运行同步进程。
4. **全链路脱敏**：
   - `SanitizedOverleafAccount` 与错误对象永不携带原始 Cookie（仅保留长度与末 4 位掩码 + SHA-256 账号指纹）。
   - `packages/core/src/storage/redact.ts` 与 `packages/core/src/overleaf/credentials.ts` 同步覆盖 `overleaf_session2`、`overleaf.sid`、`sharelatex.sid`、`OVERLEAF_SESSION`、`OVERLEAF_PASSWORD`、`sessionCookie`、`Cookie:` 与 `X-Csrf-Token:` 脱敏。
   - `isolated-node` 子进程不继承 `OVERLEAF_*` 环境变量，不经 `argv` 传参。
5. **标准项目 URL 强校验（`normalizeOverleafProjectUrl`）**：仅接受标准 `/project/<24-hex-id>` 链接，拒绝分享/邀请链接（`/read/...`、`/edit/...`、`/join/...`）、URL 内嵌凭据、查询参数与非回环明文 HTTP。

---

## 5. 故障分类与恢复分支矩阵

### 5.1 会话与项目校验恢复矩阵（覆盖并扩展 `recovery.mjs`）

| 场景 | 模拟响应 / 触发条件 | `OverleafErrorCode` | `recoveryAction` | 保留绑定 | 需重登 | 恢复后先回读 |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| 正常可用 | 200 + CSRF + 项目 + 可编辑权限 | —（`ok: true`） | `ok` | 是 | 否 | 否 |
| 登录页 / HTTP 401 | `/project` 返回登录表单或 401 | `session_expired` | `reauth_bound_node` | 是 | 是（仅绑定节点） | 是 |
| 会话级 HTTP 403 | `/project` 返回 403 | `session_expired` | `reauth_bound_node` | 是 | 是 | 是 |
| 单项目 HTTP 403 | `/project` 有效，`/project/:id` 返回 403 | `permission_denied` | `reverify_permission` | 是 | 否 | 否 |
| 只读 / 仅审阅协作者 | `permissionsLevel` 为 `readOnly` / `readAndReview` | `permission_denied` | `reverify_permission` | 是 | 否 | 否 |
| 中间页缺 CSRF | HTTP 200 但无 `ol-csrfToken` 且非登录页 | `interstitial_blocked` | `preserve_and_warn` | 是（保留旧会话） | 否 | 是 |
| 中途失效假阳性（`midway`） | 第 1 次 200 正常，第 2 次返回登录页 | `session_expired` | `reauth_bound_node` | 是 | 是 | 是 |
| 真实空项目列表 | 持续 200 + CSRF + `[]` | —（`emptyListSuspicious: true`） | `ok`（仍须单独校验目标项目） | 是 | 否 | 否 |
| 连续限流 HTTP 429 | 6 次请求后耗尽 SDK 内置退避 | `rate_limited` | `cooldown_rate_limit`（外层冷却期内不发新请求） | 是 | 否 | 是 |
| 瞬时 429 后恢复 | 首次 429，SDK 重试后 200（共 3 次请求） | —（`ok: true`） | `ok`（清除冷却） | 是 | 否 | 否 |
| 服务错误 HTTP 503 | `/project` 返回 503 | `server_error` | `wait_network_retry` | 是 | 否 | 是 |
| 断网重置 / 超时 | Socket reset / `Request timeout` | `network_error` / `timeout` | `wait_network_retry`（恢复时单飞合并检查） | 是 | 否 | 是 |
| 重验 / 重登换号 | 实际 `accountUserId` / `accountEmail` 与原绑定不一致 | `account_mismatch` | `pause_account_switch`（暂停并由用户显式选择） | 是 | 否 | 是 |
| 显式取消登录 | `AbortSignal` 触发或用户关闭临时浏览器 | `login_cancelled` | `preserve_and_warn`（保留表单与绑定） | 是 | 否 | 否 |

### 5.2 写入结果未知对账矩阵（覆盖 `reconcile.mjs` 全部 11 分支）

通过 `reconcileUnknownWriteOutcome()` / `adapter.reconcileUnknownWrite()` 实现：丢失回执绝不直接重放，重连后先按远端回读判定：
- 账号或目标项目变化 -> `rebind-required`
- 远端仍不可达（`remote === undefined`）-> `verify-later`
- `remote === approved` 且本地未再改 -> `verified`；本地已有新草稿 -> `verified-new-draft`
- `current !== approved` -> `new-approval`
- `remote === base` 且远端版本未变 -> `offer-retry`；版本已变 -> `new-approval`
- 二进制文件变化 -> `manual-review`
- 可编辑文本 -> 优先使用 `@aloth/olcli` `merge3Way`（不可用时回退内置保守三方合并 `conservativeMerge3Way`）：无重叠/相邻冲突 -> `preview-merge`，否则 -> `conflict`。

---

## 6. 供 KB-120 / KB-121 调用的导出契约（`packages/core/src/overleaf/`）

- `OverleafAdapter`：`probeRuntime`、`verifySession`、`verifyProjectAccess`、`startBrowserLogin`、`getProjectSnapshot`、`downloadProjectZip`、`readDocument`、`planDocumentEdit`、`downloadCompiledPdf`、`reconcileUnknownWrite`、`dispose`
- `OverleafCredentialStore`、`AtomicFileSecretBackend`、`inspectExistingOlcliCredentials`、`redactOverleafSecrets`、`maskOverleafCookie`
- `normalizeOverleafProjectUrl`、`normalizeOverleafInstanceUrl`、`isValidOverleafProjectId`
- `OverleafAdapterError`、`classifyOverleafError`
- `reconcileUnknownWriteOutcome`、`conservativeMerge3Way`
- `runIsolatedBrowserLogin`、`findInstalledBrowser`、`isHeadlessExecutionEnvironment`

## 7. 论文生命周期

首次绑定通过项目 URL 和执行机配置校验实例。登录凭据仅从该机已授权的 olcli 环境或配置、以及 Muho 私有凭据库读取。页面可主动选择独立登录。远端机器先在该机授权。目录预检返回同路径差异和缺失数，绑定时重新校验。模板、节点和代次见 [数据规范](01-domain-and-data.md)，接口见 [Web 契约](06-web-api-and-security.md)。

PaperSyncService 逐文件比对，并在写入前核对版本、文档 ID、批准稿和撤销信号。SDK 补丁在实际发送变更和重试前执行保护。先记录意图，回读核验后更新基线。无回执时重新读取，保留正在产生的新稿。受保护的文本可使用 OT，云端删除、改名与无版本保护的二进制覆盖保留原件，需人工处理。历史接口读取最近 100 项，约 8 MiB 时停止继续添加条目。

PaperController 在 Server 的后台循环中合并到期检查。每个项目独立串行，审批绑定代次和 revision。冲突、换号、过期、远端漂移及后续改稿撤销定时批准，失联后先回读。写入前撤销可阻止派发，已发出时只核对结果。Agent 完成事件用节点、会话和 completion_id 去重，有正文变更时显示内联询问。确认通过 Operator 工作台完成，终端输出不能授权发布。

PaperRemoteTransport 通过已连接执行机的文件和命令通道运行隔离程序。源码态按 Linux 或 macOS 的 arm64、x64 目标生成二进制，编译态可在受信的 MUHO_PAPER_WORKER_DIR 提供 paper-worker-<平台>-<架构>。执行机在私有 .muho-paper-remote 下按 Server 身份隔离数据。请求和响应分别限制 16、32 MiB，按 4 MiB 分片校验，并拒绝凭据字段。远端依赖见 remote-commands.ts。浏览器会话、PDF 与同步回执的实机验证范围以对应测试记录为准。
