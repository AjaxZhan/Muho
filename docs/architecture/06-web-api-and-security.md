---
version: v1.0
status: draft
implements: [FR-01, FR-05]
related_adrs: [0001, 0005, 0009, 0010, 0011, 0015]
---

# 06 · Web 工作台前后端契约、CLI 与安全鉴权（v1.0）

## 1. 安全鉴权与防 CSWSH（必须内建于 v1.0）
WebSocket PTY 代理具备完整键盘注入权限，即使仅绑定 `127.0.0.1`，若无鉴权仍会遭遇跨站 WebSocket 劫持（CSWSH）：
- **Web / REST / WS 鉴权**：Daemon 首次启动生成高熵 `ui_token`、`cookie_secret` 与独立作用域的 SuperAgent 令牌 `superagent_token`（`msa1_*`，`0600` 存于 `$MUHO_HOME/auth.json`，损坏时拒绝静默覆盖），通过一次性 `?bootstrap=<code>` 换取 `HttpOnly; SameSite=Strict`（HTTPS 下附带 `Secure`）Cookie；所有 `/api/ui/*` 与 `/ws/*` 强制校验 Cookie（或 Local / 可吊销 `client_token` Bearer）+ 严格 `Origin` 白名单（动态绑定实际端口后自动移除初始占位端口源）；全部 `/api/*` 响应附带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`（`/api/auth/*` 额外附带 `Cache-Control: no-store`）并强制请求体上限（认证端点 `8 KiB`、常规 JSON `4 MiB`、整体上传 `24 MiB`）。
- **SuperAgent 令牌最小权限（`msa1_*`）**：SuperAgent 终端启动时注入 `MUHO_SUPERAGENT_TOKEN`（`msa1_*`），服务端完全依据密码学校验后的令牌角色（`role: 'superagent'`）而非客户端自报 `X-Muho-Actor` 请求头判定 Router 身份与暂停门禁；SuperAgent 令牌严禁访问 `/server/tokens`、`/server/pair`、`/superagent/{stop,resume,restart,messages,openviking*}`、`PUT /superagent/config`、`/feishu/*` 写操作、`/system/restart` 及 `/ws/ports/tunnel`，且人工 Operator 亦不可通过请求头或 `from` 字段伪造 `operator:superagent` 或 `system:*` 发送方。
- **多 Desktop `LoopbackProxy` 三重防线与可吊销配对（ADR-0010）**：
  - Desktop 为每个连接中的 Server 分配确定性优先回环代理端口（`47200–48199`），强制校验入站 `Host === 127.0.0.1:<port>`、`Origin === http://127.0.0.1:<port>` 及端口专属 Cookie `__muho_p_<port>`；转发上游前**剥离 `Cookie` 与 `Origin`** 并注入可吊销 `Bearer <client_token>`，回传前**剥离上游 `Set-Cookie`**，彻底杜绝 CSWSH 与 RFC 6265 同 Host 跨端口 Cookie 串泄；
  - `POST /api/auth/pair` 实施 ≥128-bit 一次性配对串（`muho-pair://`）、5 分钟 TTL、3 次错码熔断、有界 IP 限流（可信回环反代下取最右 `X-Forwarded-For` 且缺失 `X-Forwarded-Proto: https` 时默认 fail-closed）与 HTTPS/回环/Tailscale 传输限制；吊销令牌时立即按 `clientTokenId` 以 `4001` 断开全部活跃 WebSocket（并拒绝含路径穿越的原始 WS URL，对终端尺寸、单帧 `1 MiB`、待处理队列与背压施加上限）。
- **Agent 节点级最小权限（`/api/agent/*`）**：每个 Node 独立签发带代际号（`tokenGeneration`）的 `MUHO_NODE_TOKEN`（自动由薄客户端 `muho` CLI 读取并放入 `Authorization: Bearer`），服务端每次请求均核验节点仍存活且代际一致（归档或删除节点即刻失效），仅允许访问所属 `mission_id` 的 `/api/agent/*` 接口，无权调用管理端 `/api/ui/*` 或冒充其他 `from_node`；节点派生/开终端默认仅限自身所在执行机（`permissions.spawn_machines: "self"`，仅 Operator 可在节点配置或 `mission.yaml` 中授予指定设备列表或 `"all"`，且子节点不可提权），`shared/stage` 锁定在节点工作区内，`hook/session-start` 拒绝控制面凭据路径与跨节点会话抢占，禁止直接写 `shared/.messages/` 与 `shared/kanban/`，`/api/agent/ask-human` 实施每节点每分钟 12 次速率限制。
- **脱敏**：所有写入 `events.jsonl`、`sessions/*.jsonl` 与 `terminal/read` 的内容自动脱敏 Bearer / Basic、Muho 令牌（`mct1_` / `mn1.` / `mn2.` / `msa1_` / `muho-pair://` / `muho_session` / `uiToken` / `cookieSecret`）、私钥块及常见 API Key。

### 1.1 客户端界面语言

Web 和 Desktop 按浏览器源保存 `muho_language_v1`。显式选择支持 `en` 和 `zh-CN`，移除偏好时跟随系统。中文语言环境使用简体中文，其余使用英语。切换时原地更新 React 界面及文档语言，同源标签页通过 storage 事件同步。语言只作用于内置文案，终端输出、用户输入、文件和消息保留原文。

Desktop 冷启动使用系统语言。Web 界面挂载或切换语言时，通过 Tauri IPC `set_ui_locale({ locale })` 同步已解析的 `en` 或 `zh-CN`。命令验证当前窗口绑定的回环代理地址与端口，每个窗口独立记忆语言，前台窗口控制应用菜单。移动端使用独立偏好 `muho_mobile_language_v1`（`system`、`en`、`zh`）。界面语言不参与 Server 请求与 Agent 指令的解析。

### 1.2 Desktop 远端连接状态

连接 SSH 或 Direct 远端 Server 时，展开的左侧栏每 2 秒通过已鉴权的 `/ws/system/events` 发送 `{"type":"ping","id":1}`。Server 仅对当前连接回复 `{"type":"pong","id":1}`，id 为安全整数。客户端按同一连接和 id 计算应用层往返时间。4 秒未收到匹配回复时显示超时。隐藏页面、收起侧栏或断开连接时停止采样，恢复后重新建立基线。

Desktop 能力 `proxy_traffic` 对应只读 IPC `get_proxy_traffic()`。命令按已验证的窗口绑定选择 Server，返回该 LoopbackProxy 的累计字节数 `{sent, received}`。统计上游 HTTP 和 WebSocket 在 SSH 或 TLS 封装前的字节，包含协议头。各 Server 独立计数，独立的原生通知和端口转发连接在统计范围外。前端按两次读数差和实际间隔计算本机上行、下行速率，旧版 Desktop 仅显示延迟。

### 远程工作台增量同步

`GET /api/ui/missions` 省略查询参数时仍返回完整的 `{missions}`。工作台首次请求携带 `?sync=`，后续以逗号连接上次各位置的 cursor。返回 `{changes}`，数组顺序和长度代表全部可见 Mission。每项为 `{cursor, patch}` 或表示沿用原快照的 null。patch 按顶层字段替换，包含空数组时清空对应字段。每个字段的指纹包含 Server 实例、Mission ID 和字段名。位置变更或重启后返回相应完整项。旧 Server 返回完整列表时沿用原刷新方式。

`/ws/system/events` 推送 `mission.node_status` 和 `mission.changed`，工作台直接合并其他 Mission 的状态，合并处理其他变更通知。当前 Mission 沿用专属事件通道。可见页面每 30 秒进行增量校准，重连或回到前台也会校准。列表与详情的大型 JSON 响应按请求协商 gzip。终端仍用独立的二进制 WebSocket，支持协商 permessage-deflate，对至少 1 KiB 的 PTY 输出启用压缩。

节点快照的 `idle_released_at` 表示空闲回收时间。工作台显示「已休眠」，打开节点时通过现有 `ensure-alive` 恢复原生会话。

### 1.3 Desktop 端口转发的启动偏好（ADR-0014 后续扩展）

Desktop 提供 `port_forward_auto_start` 能力。`start_port_forward` 接收可选的 `autoStart`，新建时默认关闭。重复转发复用已有监听，传入 `true` 可开启自动转发。`set_port_forward_auto_start({id, enabled})` 修改已有转发并返回当前条目。两者均校验窗口来源及 Server 归属。`list_port_forwards` 和 `muho:port-forwards-changed` 的条目包含 `autoStart`，旧版缺省时按关闭显示。

仅在本机 `$MUHO_HOME/port-forwards.json` 保存已开启的规则，键为 `(server_id, target_machine, target_port)`，另存配对身份 `server_identity`、首选本机端口 `local_port` 和初始标签 `label`。Desktop 冷启动时为匹配当前 Server Profile 和配对身份的规则恢复回环监听，沿用端口冲突避让策略。每次 TCP 连接动态解析上游和凭据。关闭开关保留当前监听，显式停止、停止该 Server 全部转发或删除 Server Profile 时清除相应规则，退出应用仅释放监听。

## 2. Web 工作台核心 REST & WebSocket 契约

### Mission 归档与恢复

- `GET /api/ui/missions` 和全局待办默认只显示未归档的 Mission。`GET /api/ui/archived-missions` 按归档时间倒序返回 `{missions: [{id, name, nodeCount, archivedAt}]}`，时间为 Unix 毫秒。
- 人工 Operator 使用 `POST /api/ui/missions/:id/archive` 和 `POST /api/ui/missions/:id/restore`，返回 `{id, archivedAt}`，恢复后时间为 null。两个操作均可重复，状态变化时写入审计账本，并向 Mission 和系统事件流广播 `mission.archived` 或 `mission.restored`（含 missionId）。未知 ID 返回 404。SuperAgent 令牌调用变更接口返回 403。
- 归档期间保留控制目录、节点绑定、会话及运行中的终端。相同 ID 无法覆盖创建。常规 `/missions/:id` 及下级工作台接口返回 409 `mission_archived`，恢复后重新开放。调度行为见 [Mission 看板调度](05-shared-and-kanban.md)。

### 工作台接口

Windows Desktop 在 `GET /api/ui/system/update/status` 的 `ready_to_restart` 状态提供可选的 `installerSha256`。Server 先核对 Release 的 SHA-256 清单。用户确认重启后，桌面端从本机已鉴权的 Server 读取摘要，在禁止写入和删除的文件句柄下重新核验固定位置的 NSIS 安装包，通过后启动安装程序并退出。Windows 独立版返回 `canSelfUpdate: false`，通过 ZIP 更新。
| 端点 | 用途 |
| :--- | :--- |
| `GET / POST /api/auth/bootstrap?code=<code>`, `POST /api/auth/pair` | 一次性 Bootstrap Code 换取 `HttpOnly; SameSite=Strict` 会话 Cookie；ADR-0010 高熵一次性配对串换取可吊销 `client_token` |
| `POST /api/ui/fs/dirs` | 工作目录选择器提交 `{machine, parent, name}`。在指定执行机的现有绝对路径 `parent` 下立即创建单层子目录，返回 201 和 `{machine, path}` 供表单选中。仅限 Operator，目录名拒绝路径分隔符、控制字符、首尾空白及 `.`、`..`。重名（含文件和软链）返回 409，权限不足返回 403，父目录失效返回 404。取消节点创建时保留已创建的目录。 |
| `GET /api/ui/server/identity`, `GET / POST /api/ui/server/tokens`, `DELETE /api/ui/server/tokens/:id`, `POST /api/ui/server/pair` | ADR-0010 服务端规范身份（`server_id`/`machine_id`/`display_name`）、可吊销客户端令牌列表/签发/吊销（即时 `4001` 断连）与一次性配对串生成 |
| `GET /api/ui/health`, `GET /api/ui/activity/24h?mission=<id>`, `POST /api/ui/clipboard`, `POST /api/ui/open`, `GET /api/ui/fs/dirs?machine=<m>&path=<p>`, `GET /api/ui/fs/image?machine=<m>&path=<p>`, `GET /api/ui/hc/terminals` | Daemon/hc 探活、过去 24 小时按小时聚合活跃时长与健康度（融合 `activity_hourly` 实时 `working` span 与本地镜像 `sessions/*.jsonl` 时间戳重建的真实忙碌时长与用户回合，支持全局或单 Mission 筛选）、Operator 剪贴板写入兜底（支撑远端 OSC 52 复制）、终端 `Cmd/Ctrl+Click` 外部 URL 与本地路径（`http(s)://`/`file://`/`~/...`/相对路径与折行回退）安全直开、Herdr Space 发现、现有活跃 `hc` 终端列表、本机/远端工作目录层级浏览与 Kitty Graphics Protocol (`t=f`) 图片代理读取（仅允许 PNG/JPEG/GIF/WEBP 且限 16 MiB） |
| `GET /api/ui/system/info`, `POST /api/ui/system/daemon/restart`, `GET /api/ui/system/hc/check`, `POST /api/ui/system/hc/{update,restart}`, `GET /api/ui/system/harnesses/check`, `POST /api/ui/system/harnesses/:client/{update,refresh-nodes}`, `GET /api/ui/system/update/status`, `POST /api/ui/system/update/{check,apply}`, `PUT /api/ui/system/update/config`, `GET / PUT /api/ui/system/notifications`, `POST /api/ui/system/notifications/test` | 系统生命周期、更新与系统通知（仅 Operator）：Daemon 运行时元信息与无感重启；`hc-core` 最新版检测、本机无损更新/重启与远端漂移同步；本机六大 Agent Harness CLI（Codex / Claude Code / AGY / Pi / OpenCode / Kimi）版本与上游更新检测、按安装方式（npm/pnpm/Bun/Homebrew/uv/原生）就地升级，以及旧版本运行中节点（含 SuperAgent）追踪与一键无损刷新会话；基于 `AjaxZhan/muho` GitHub Releases 的检测（ETag 缓存）、SHA-256 校验、原子替换与 100% 就绪后由用户决定立即/稍后重启；以及系统通知（Muho 桌面端在线时经 `WS /ws/system/events?desktop_notify=1` 由桌面端投递，缺少桌面连接时非 headless Server 在 macOS 使用 `osascript`、在 Windows 使用 `windows_sound` 播放本机系统提示音，静音时返回 `skippedReason: muted`）开关、提示音、按事件粒度配置与测试通知 |
| `GET / POST /api/ui/missions`, `GET / PATCH / DELETE /api/ui/missions/:id`, `GET /api/ui/git/sync-status?mission=<id>&fetch=0\|1` | Mission 列表、向导初始化（支持 `mission.template`：`general\|research`，缺省 `general`；重复或已归档 ID 返回 `409`）、完整编辑（含 `name/template/background/knowledge/scheduler/recovery`，保留 `mission.yaml` 注释且 ID 不可变）、安全删除（含 `kill_terminals/archive_sessions/purge_files`）与跨节点 Git 仓库本地分支落后/领先远程计数查询（按 `(machine, cwd)` 去重缓存与可选按需 `git fetch`。每个 `byNode` 条目返回工作区所属仓库根目录 `repoRoot`、最近成功获取上游的时间 `fetchedAt` 与最近一次获取失败标志 `fetchFailed`。离线执行机省略条目，获取失败时按本地跟踪引用计算并标明缓存） |
| `GET / POST / PUT / DELETE /api/ui/models`, `GET / PUT /api/ui/dispatch/defaults` & `GET /api/agent/models` | 全局 `$MUHO_HOME/models.yaml` 模型目录与 Dispatcher 默认配置（默认 Harness / `model` / `effort`） |
| `GET / PUT /api/ui/global/agents-md`, `GET / PUT /api/ui/global/skill`, `GET /api/ui/harnesses`, `GET /api/ui/harnesses/models?client=<c>` | 全局规则、内置 Muho Skill 编辑、多 Harness 能力探测与本机可用模型/Effort 动态探测 |
| `POST /api/ui/machines/:name/disable`, `POST /api/ui/machines/:name/enable` | Operator 关闭或开启 SSH 执行机连接。成功返回 `{ok:true}`，开启另含 `machine`。设备与 Skill 列表的 `connection_control` 可为 `enabled`、`disabled`、`unconfirmed`，缺省隐藏开关。后两者沿用 `state: unreachable`，重连、更新和遥测返回 409。未确认关闭时可重试，确认后才能手动开启。 |
| `GET / POST /api/ui/machines`, `GET /api/ui/machines/ssh-hosts`, `PATCH / DELETE /api/ui/machines/:name`, `POST /api/ui/machines/:name/{connect,update-hc,sync-skills}`, `GET /api/ui/machines/:name/telemetry` | ADR-0009 顶层「设备」管理域：设备聚合列表、SSH 配置主机发现、添加/重连/重命名（含 Mission 节点与 Skill 目标联动）/更新远端 `hc`/安全删除、单设备 Skill 同步，以及跨平台实时硬件与进程遥测（型号、CPU、内存、GPU/显存/温度/功耗、磁盘与高占用进程） |
| `GET /api/ui/skills`, `GET /api/ui/skills/local-candidates`, `POST /api/ui/skills/{inspect-git,import,sync}`, `GET / PATCH / DELETE /api/ui/skills/:id`, `POST /api/ui/skills/:id/update` | ADR-0009 全局精选 Skill 同步库：Git 仓库扫描/导入/拉取更新、本机候选纯复制导入、启停与内容编辑、安全删除与跨设备两段式差量同步 |
| `GET / PUT /api/ui/superagent/config`, `GET /api/ui/superagent/state`, `GET /api/ui/superagent/{entries,history}`, `POST /api/ui/superagent/messages`, `POST /api/ui/superagent/{rotate,restart,ensure-alive}`, `GET /api/ui/attention` | **ADR-0011 全局常驻 SuperAgent 会话舱与跨 Mission Live Attention**：托管唯一常驻本机 `hc-core` Harness 进程（`$MUHO_HOME/superagent/`），支持携带 `{ focusMissionId, focusNodeId, mentions, replyToId }` 发送 `@` 调度对话、读取主干提纯的富交互时间线（折叠中间工具循环与 `[SILENT_ACK]`）、按关键词或 `entry_id` 链式检索历史（`history`）、保 Prefix Cache 无感轮转底层会话（`rotate`）以及聚合当前 Server 下全部经防抖确认且存活的 Live Attention 条目（向下兼容保留 `/api/ui/operators*` 底层接口） |
| `GET / PUT /api/ui/glossary/defaults`, `GET / POST /api/ui/glossary`, `PATCH / DELETE /api/ui/glossary/:itemId`, `POST /api/ui/glossary/{explain,clear-basket}` & `POST /api/agent/glossary/{search,get}` | 终端划词术语清单、用户可修订词库与单轮只读批量解释引擎：在设置中独立配置解释 Harness/模型/Effort 与触发快捷键，已收录词条自动同步至 `shared/glossary.md` 并对同 Mission 受管节点开放只读检索 |
| `GET /api/ui/missions/:id/nodes/:nid/worktree-status`, `POST /api/ui/missions/:id/nodes/:nid/archive`, `GET / DELETE /api/ui/archives/:archiveId`, `POST /api/ui/archives/:archiveId/restore` | ADR-0008 worktree 脏状态预检、会话级归档、跨 Mission 全局归档搜索与多 Harness 原生 Resume / 降级恢复 |
| `GET /api/ui/missions/:id/scheduler/status`, `POST .../scheduler/tick`, `POST .../recovery/trigger` | Mission 自动调度状态查询、手动触发巡检与断网/休眠恢复触发 |
| `POST /api/ui/missions/:id/reconcile?dry_run=true\|false` | Reconcile 干跑预览与一键对齐 |
| `POST /api/ui/missions/:id/nodes`, `POST .../nodes/adopt`, `POST .../nodes/reorder`, `PATCH /DELETE .../nodes/:nid`, `POST .../nodes/:nid/{resume,ensure-alive}`, `GET .../nodes/:nid/terminal-read` | 动态派生、批量无损接入已有 `hc` 终端、保持注释写回 `mission.yaml` 的节点顺序重排、编辑、安全解绑/删除节点、一键 `--resume` 复活、Agent Node 按需健康检查与掉线/裸 Shell 退化自动恢复（`ensure-alive`，含并发去重、远端离线护栏与连续退出熔断，Pure Terminal 不触发）与实时读屏 |
| `GET /api/ui/missions/:id/git/{overview,commit,diff}?scope=node:<nid>` | 面向 `文件` 页签内「Git 变更」视角的真实 Git 仓库检查（按 `(machine, workspace)` 去重）：`overview` 返回当前分支、未提交文件（`git status --porcelain=v1 -uall -z` + `--numstat`）、最近提交记录（`git log --shortstat`）与相对主干分支差异；`commit` 返回单次提交元信息与文件列表；`diff` 按需懒加载单文件 `working`/`commit`/`branch` 补丁（未跟踪文件有界直读合成 unified diff，绝不触碰 `GIT_INDEX_FILE`） |
| `GET .../nodes/:nid/diff?scope=last_turn\|full` | 兼容保留的旧版节点级 Diff 端点（前端已迁移至 `文件 -> Git 变更`） |
| `POST .../nodes/:nid/diff-comments` | 行级 Diff 批注格式化并走状态感知投递回注目标节点 `hc` 窗口 |
| `GET /api/ui/missions/:id/files/{list,read,raw-image,raw-html}?scope=node:<nid>\|shared&path=<rel>` | **ADR-0012 Mission 文件浏览器**：按 Mission 权威根路径锁定节点工作目录或 `shared/` 沙箱（严禁向上逃逸与外部软链穿透），跨本机/远端执行机懒加载单层目录（上限 `1000` 项）、有界读取文本/Markdown（上限 `512 KiB`，超限与二进制短路不回传正文）、安全代理沙箱图片流（PNG/JPEG/GIF/WEBP，`nosniff`）以及独立 HTML 网页预览载荷（`raw-html` 上限 `16 MiB`，以 `application/json` 返回杜绝代理同源脚本执行，前端在无 `allow-same-origin` 的沙箱 `iframe` 内渲染并支持经 Desktop 自动清理临时目录一键系统浏览器打开）；`read`、`raw-image` 与 `raw-html` 同时支持终端 `Cmd+Click` 显式传入的 `external_path` 单文件只读直览（不放开任意目录列举） |
| `PUT /api/ui/missions/:id/files/write` | **Mission 沙箱内联文本/代码编辑保存**：仅人工 Operator 可调用（拒绝 `MUHO_NODE_TOKEN` 与 `msa1_*` SuperAgent 令牌，禁止写外部路径、`shared/.messages/`、Server 凭据文件、目录、越界/悬空软链与含 NUL 字节载荷，上限 `512 KiB`）。接收 `{scope, path, content, expectedMtimeMs?, force?}`，在目标执行机同目录写入 `.tmp.muho-edit-*` 临时文件并保留原始权限后原子 `rename` 替换（远端执行机经 `machineExec` 预检 + `hc file.write` 暂存 + `machineExec` 复核原子替换）。未设 `force: true` 时核验 `expectedMtimeMs`，若文件在磁盘上被外部（如 Agent）修改则返回 `409 conflict` 供前端提示覆盖或重新加载 |
| `GET /api/ui/missions/:id/files/raw-excalidraw?scope=node:<nid>\|shared&path=<rel>` | 在「文件」中按需读取最多 16 MiB 的 `.excalidraw` 或 `.excalidraw.json` 图纸，沿用工作区沙箱与终端链接 `external_path` 单文件限制。校验图纸类型和元素数组，返回 `{content,name,size,absPath,machine}`（JSON、`no-store`、`nosniff`）。小文件可复用已读取的文本。Desktop 通过 `save_excalidraw_copy` 在本机下载文件夹独占创建副本，重名自动编号，再调用 `open_local_path`。浏览器下载副本，本机编辑仅影响副本。 |
| `GET /api/ui/missions/:id/files/download?scope=node:<nid>\|shared&path=<rel>` | **远端文件下载到本机**：沿用工作区沙箱、凭据文件保护与 `external_path` 单文件限制，以 `application/octet-stream` + `Content-Disposition: attachment`（含 RFC 5987 UTF-8 文件名、`X-Muho-Filename`、`X-Muho-Total-Size`）下载任意普通文件（Server 本机流式读取上限 `100 MiB` 并支持 HTTP `Range` `206 Partial Content` 分片下载，下游远端 `hc` 执行机上限 `16 MiB`，禁止下载目录与越界软链）。前端在检测到远端连接（Desktop SSH/Direct 远端 Server、远端浏览器或 `machine !== 'local'` 节点）时展示「下载到本机」并按 `1 MiB` 分片显示实时进度条、速度与取消按钮；Desktop 先经 `pick_download_destination` 打开系统原生保存对话框（macOS `NSSavePanel` / Windows `SaveFileDialog` / Linux `zenity`/`kdialog`）签发一次性目标令牌，再经 `write_download_chunk`（`MHD2` 原始字节流式写入 `.tmp` 并在末片原子 `rename`，取消自动清理临时文件）落盘并支持一键打开文件/目录；浏览器端支持 `showSaveFilePicker` 流式保存或常规下载。 |
| `POST /api/ui/missions/:id/nodes/:nid/attachments` | Agent 终端拖放或选取本机文件。仅 Operator，单次上传一个原始二进制文件，限 16 MiB。`X-Muho-Filename`、`X-Muho-Machine`、`X-Muho-Address` 分别携带百分号编码的文件名、预期执行机和终端地址。Server 按节点记录选路，目标变化返回 409，非法文件名返回 400，超限返回 413。Server 宿主机用系统临时目录，下游执行机经 `hc file.write` 暂存到 `/tmp`。每个文件使用独立的 `muho-attach-*` 私有目录，清理文件名后以 0600 原子重命名，返回 201 和 `{ok, path, machine, bytes}`。客户端整批成功后在原会话一次粘贴绝对路径，切换会话或断开连接时停止回填。 |
| `POST /api/ui/missions/:id/nodes/:nid/paste-image` | **跨机终端截图粘贴**：接收客户端剪贴板图片（PNG/JPEG/GIF/WEBP，魔数校验且限 `16 MiB`），原子落盘至目标节点所在执行机临时目录（本机直写 `$TMPDIR/muho-paste/`，远端经 `hc file.write` 写 `/tmp/muho-paste/`）并返回目标机绝对路径供终端经 bracketed paste 注入 |
| `GET /api/ui/ports/listening?machine=local\|<m>` | **ADR-0014 远端回环监听端口只读发现**：按需扫描目标 `Muho Server` 宿主机（`machine=local`，macOS `lsof` / Linux `ss`）或下游已连接 `hc` 执行机（Layer 3，经 `hc.machineExec`）监听在回环/通配地址上的 TCP 端口，自动过滤 Muho 与 `hc-core` 及桌面系统噪声，不支持时平滑降级空列表（严禁 `MUHO_NODE_TOKEN`） |
| `GET/POST/PATCH .../kanban/cards`, `PATCH .../kanban/schema` | 看板卡片增删改拖放与自定义字段扩展 |
| `GET .../messages`, `POST /api/ui/messages/:messageId/cancel`, `GET .../events`, `POST .../inbox/:itemId/resolve`, `POST .../inbox/read-all`, `DELETE .../inbox/:itemId`, `DELETE .../inbox?scope=resolved\|all` | 通信审计、排队未送达消息一键撤回（`cancelled`，支撑 SuperAgent 流内投递追踪卡撤回）、全局事件流与 Live Attention / Inbox 一键回复、静默已读、删除与清空（状态型阻塞在节点恢复时自动 `auto_resolved`） |
| `GET/PUT .../agents-md` | 在线查看与编辑项目 `AGENTS.md` 并实时推送至活跃节点 |
| `POST /api/agent/{context,send,ask-human,delegate,spawn-terminal,kanban/*,shared/*,session/*,terminal/read,hook/*}` | 受管节点薄客户端 `muho` CLI 统一调用入口（`MUHO_NODE_TOKEN` 鉴权 + 强制审计） |
| `WS /ws/system/events?desktop_notify=1` | 全局系统事件流（更新进度 + 桌面端原生系统通知派发；在线桌面端开启 `desktop_notify=1` 时由 Tauri 通过 macOS 通知中心或 Windows Toast 接管并携带 `missionId`/`nodeId` 点击跳转。Windows 将空字符串映射为静音，Ping、Pop、Hero、Submarine 分别映射为即时消息、邮件、提醒、短信，其余值使用系统默认音） |
| `WS /ws/missions/:id/events` | 实时推送节点状态、队列、看板、Inbox 与 Reconcile 变更 |
| `WS /ws/nodes/:nid/terminal?mission=<id>&cols=<c>&rows=<r>&history=500&observe=true&window_id=<wid>` | 双向桥接 `hc` `terminal.attach` PTY 字节流（默认 `observe: true` 只读与 `takeover` 单控接管；含 15s Ping/Pong 心跳与同 `window_id` 断线重连无缝继承控制权。观察端的 `attached.cols/rows` 和后续 `resize` 反映控制端网格，观察端仅在本地缩放显示。鼠标、滚轮、焦点与自动应答均不申请接管） |
| `WS /ws/superagent/stream`, `WS /ws/superagent/terminal?cols=<c>&rows=<r>&history=500&observe=false` | **ADR-0011 SuperAgent 双通道实时桥接**：`stream` 实时推送结构化对话增量、工具动作卡片、投递回执跳变与跨 Mission Live Attention 自动消解事件；`terminal` 为右上角 `>_` 引擎盖逃生舱提供底层 `hc-core` PTY 直连（同时向后兼容 `/ws/operators/:id/terminal`） |
| `WS /ws/ports/tunnel?machine=local\|<m>&port=<1..65535>` | **ADR-0014 客户端端口转发 Raw TCP-over-WebSocket 中继**：仅 Operator / 可吊销 `client_token` 原生 Bearer 可用（拒绝 Cookie 与浏览器 `Origin` 防跨端口 CSWSH、严禁 `MUHO_NODE_TOKEN`、拒绝任意 `host` 与 Server 自身控制端口）；`machine=local` 直拨本机回环（`127.0.0.1 → ::1`），`machine=<m>` 经 SSH `ssh -W` 复用 ControlMaster 拨号下游执行机回环（Layer 3，零中间监听端口）；Binary 帧透传原始 TCP 流、Text 帧同步 `ready`/`eof`/`error`，纳入 `socketsByTokenId` 实现吊销即 `4001` 断连 |

`DELETE /api/ui/missions/:id/nodes/:nid` 和 `POST /api/ui/missions/:id/nodes/:nid/archive` 将直接子节点挂到原父节点的上级，移除根节点时将其直接子节点提升为根节点。一次写回 `mission.yaml` 完成提升和移除，更新 SQLite，停用涉及已移除节点的订阅并热更新子节点的 `muho.parent`。Agent 端的 `terminal/rm`、`node/archive` 沿用相同处理和各自的子树权限检查。

`PATCH /api/ui/missions/:id/nodes/:nid` 修改工作目录或隔离方式后，已绑定终端的节点会返回 `needsRestart: true`。指定 `restart: true` 时，Server 直接按新配置启动，成功后返回 `restarted: true`。

「文件」页支持右键图片或文件树中的图片文件，选择「在本机打开」。预览区复用已加载的原图，文件树按所在节点或 `shared` 从 `raw-image` 读取。Desktop 通过 `open_temp_image` 接收原始字节，校验 16 MiB 上限及 PNG、JPEG、GIF、WebP 文件签名，在本机应用缓存内创建临时副本并交给系统看图应用。每次打开时清理超过 24 小时的副本，最多保留 30 张。Web 端在新标签页中显示原图。

`POST /api/agent/context` 可携带 `{"delivery":"M-…"}` 单独获取 `delivery: {id, from, relation, kind, reply, body}` 和 `_state`。仅向令牌所属 Mission 的目标节点返回已进入投递的消息。无效格式返回 400，其他节点、排队、撤回或版本复核失败统一返回 404。

### 科研 Mission 与论文工作区

创建与编辑 Mission 时在请求顶层传可选 `overleaf`，仅限 Operator，参考 [绑定字段](01-domain-and-data.md)。快照在 `mission.overleaf` 返回状态，首次拉取保留的本地差异另见 `overleafDifferences`。仅绑定节点加载论文工具。沿用鉴权、Origin、归档校验，拒绝受管 Agent 和 SuperAgent 代为绑定、编译、读取历史或批准。

| 路由 | 契约 |
| --- | --- |
| `POST /api/ui/overleaf/verify`、`POST /api/ui/overleaf/login` | 接收 projectUrl、machine 和可选 directory。前者验证已有会话，后者由用户发起独立浏览器登录，仅支持有图形环境的本机。返回项目名和可选目录差异。 |
| `GET /api/ui/missions/:id/overleaf/compile`、`POST .../compile` | 读取最后成功结果或用 source（local 或 cloud）、rootDoc 编译，返回 revision、success、diagnostics、log。缺少旧结果返回 404。 |
| `GET .../pdf`、`POST .../synctex` | 按 revision 读取 PDF。定位用 file、line 或 page、x、y，页行从 1 开始，坐标为左上原点的 PDF 点。 |
| `GET .../sync/status`、`POST .../sync/dismiss`、`POST .../sync/cancel` | 状态包含 connection、pending、revision、changed、lastCheck、scheduled、intervalMinutes、autoSync。稍后操作携带待办 revision，取消撤销待执行的定时同步。 |
| `POST .../sync/preview`、`POST .../sync/publish` | 返回版本摘要与各文件的本地、远端、基线及可选合并稿。用户提交 revision、files、可选 resolutions 和 schedule。立即执行返回逐文件 results，定时返回 scheduled，版本漂移要求重新审阅。 |
| `GET .../sync/history`、`POST .../sync/restore` | 返回近期历史，按 id 恢复为本地稿。 |

绑定后的 GET 查询和 POST 请求体都必须携带 generation。仅绑定可用且节点实际目录、机器和代次一致时执行。WS 事件 `paper.changed` 提示客户端刷新，正文和 PDF 单独按需获取。编译使用 Tectonic 离线包、隔离工作目录和系统沙箱，失败保留上一版。浏览器按需加载 PDF.js 同源模块和 .mjs worker。

### OpenViking 连接

- `GET /api/ui/superagent/openviking` 返回 `mode, configured, enabled, endpoint, capture, recall, filter, revision, hasKey, needsReview, invalid, pending, lastSync, syncError, recallError`，时间为毫秒。`configured` 表示已保存有效的个人配置，关闭后仍为 true。首次接入和旧配置确认使用「保存并启用」，后续开关即时保存，界面以 Server 回执为准。密钥留在 Server。
- `PUT /api/ui/superagent/openviking` 保存 `mode, enabled, endpoint, capture, recall, filter, revision, apiKey?` 并热应用。mode 固定为 personal，采集、召回和内部消息过滤为独立开关。旧版写请求需升级客户端以明确确认个人记忆。省略密钥仅在地址相同时沿用，空字符串清除。revision 取自最近读取结果。陈旧配置、无效参数或无法安全写入返回 400。
- `POST /api/ui/superagent/openviking/test` 接收同一结构，只请求健康、就绪和固定文本检索，成功返回 version。测试与保存限用户，使用既有 UI 鉴权。回环地址允许 HTTP，远端需 HTTPS，拒绝跳转和内嵌凭据。

- `POST /api/ui/superagent/openviking/tools` 仅人工 Operator。请求含 `machine` 和 `action`。inspect 探测 CLI 版本、服务健康、插件与安装依赖。install 额外指定 target（cli、server、codex、claude、agy、opencode、kimi、pi、mcode），通过固定命令调用官方安装器或 uv。Agent 目标可附加 `includeCli: true` 同批安装 ov。可选 `withDependencies: true` 允许官方安装器补齐依赖，自建服务路径缺少 uv 时使用 Astral 的安装器。connect 提交 endpoint 与 apiKey，cloud 只提交非空 apiKey 并使用 `ov config add ov-service`，均通过 ov CLI 标准输入传入用户密钥并激活新连接。每台机器串行修改，安装或连接后重新检测。返回 `{machine,hasCli,hasNode,hasUv,hasServer,version,endpoint,online,plugins}`，插件状态为 installed、enabled、disabled、missing、unknown 或 unavailable。命令输出与密钥仅用于执行，响应只包含状态字段。
- `GET /api/ui/superagent/openviking/locations` 限人工 Operator，保留兼容接口，只返回个人目录 `viking://~/memories/`。界面由 Server 地址构造 Studio 链接，远端回环地址要求已建立对应端口转发。用户在 Studio 独立认证。
- `POST /api/agent/context` 普通请求可附带 `personal_memory` 和 `mission_notes`。前者仅发给当前 Server 启动的受管 Agent，后者来自当前 Mission 的共享文件。带 delivery 的请求只读已授权消息。在 Mission 的「文件 → shared/」查看 `MEMORY.md`。

### 2.1 Bot 引用与人工决定（ADR-0015）

操作员可从节点菜单显式接管任务。向 `POST /api/ui/missions/:id/nodes/:nid/delivery-hold` 提交 `{"action":"take"}`，节点快照返回 `delivery_hold` 标识。接管期间该节点的消息排队，紧急投递返回冲突。核对待发指令后提交 `{"action":"release","hold_id":"…"}` 回交。过期回交或会话、工作区发生变化且仍有待发消息时返回 409。单独打开终端或取得 PTY 输入权不触发任务接管。

工作台可引用原始请求、派发回执或结果。发送时传递原消息的 `reply_to_id`，以引用目标的 Mission 和 Node 解析简写提及。引用可取消，发送失败保留草稿与引用。

跨端答复同一 Inbox 条目时，Server 只接受第一次针对 `open` 条目的决定。决议和消息入队在同一 SQLite 事务内完成。重复提交、向原生 `blocked_dialog` 投递文本均返回 HTTP 409，客户端刷新当前待办，原生弹窗从对应终端处理。`read-all` 只关闭运行告警，保留 `need_human` 供单独答复或显式关闭。

### 2.2 SuperAgent 收件与派发回执（ADR-0015）

- `state.epoch_turns` 统计本会话已完成的前台对话批次，`auto_rotate_turns` 控制空闲切换阈值。工作台在底层终端提供可选的「新开会话」。`POST /api/ui/superagent/rotate` 在忙碌、暂停或有待处理消息时返回 409，显式传递 `summary` 时才追加长期笔记。自动接续见 [Router 记忆与会话](04-harness-and-muho-skill.md#71-自动接续)。

- `GET /api/ui/superagent/state` 的 `state` 提供 `pause_id` 和 `queued_prompts`（待处理输入和回调数）。旧版 Server 缺少 `pause_id` 时隐藏停止控件。
- 工作台通过 `POST /api/ui/superagent/stop` 传入当前 `hc_address`。操作独立于对话队列。地址已变化或终端归属核验失败时返回 409。若进程退出尚未确认，保持暂停并允许重试。通过 `POST /api/ui/superagent/resume` 提交本次 `pause_id` 恢复，旧标识返回 409。两者都需要操作员权限，成功后广播最新状态。
- 已经执行的任务从对应节点菜单「接管任务并暂停投递」进入手动控制。节点工作时可发送一次 Ctrl+C，是否中断以原生 Harness 的反馈为准。

- `POST /api/ui/superagent/messages` 接受 `text`、`focus_mission_id`、`focus_node_id`、`mentions`、`reply_to_id` 和可选 `idempotency_key`（也接受 `Idempotency-Key` 请求头）。Server 按渠道和已认证 Operator 的客户端标识划分来源。响应 201 返回 `entry`、`entry_id`、`idempotency_key`、兼容字段 `delivery`、`prompt_status`、`target_turn` 和 `error`。重试复用同一键可读取原回执。同来源同键请求内容不同返回 409。
- Router 通过 `POST /api/ui/missions/:id/nodes/:nid/send` 的 `origin_entry_ids: string[]` 表明覆盖的输入，可带 `idempotency_key`。只有当前批次仅含一项且来源唯一时可省略输入 ID。无效或歧义来源在投递前返回 400。响应 202 在原消息回执上增加 `entry_id`（投递卡）、`track_id` 与 `origin_entry_ids`。重复请求返回原回执及当前状态。其他 Router 工具通过 `X-Muho-Origin-Entry-Ids` 传递逗号分隔的来源列表。
- 时间线的 `reply_to_id` 保留主引用，`meta.origin_entry_ids` 保存完整来源。引用回复的 `meta.referenced_origin_entry_ids`、回调的 `meta.items` 与结论的 `meta.event_ids` 可沿原条目检索关联信息。

### 2.3 飞书私聊状态（ADR-0015）

`GET /api/ui/superagent/state` 的 `feishu` 只返回 `state`（`disabled | invalid_config | idle | connecting | connected | reconnecting | failed`）与启用后的 `pending`、`unconfirmed` 计数。工作台在设置中显示状态，在用户气泡标识飞书来源。旧 Server 可缺省此字段。绑定和密钥由 [Server 本地文件](03-comm-mcp-and-tunnel.md#7-飞书私聊adr-0015-5) 管理，文件预览拒绝访问。SDK 日志关闭。Web 和 CLI 消息的来源由 Server 根据认证身份生成，客户端提交的 `source` 无效。

### 主会话确认与修复

Mission 快照节点新增 `session_binding_state`（可空，值为 `confirmed`、`pending_new`、`child_view`、`conflict`、`invalid_child`）和 `binding_version`。以运行时 `session_id` 为准，空值表示尚无恢复目标。`session.bound` 事件含 nodeId、sessionId、state、bindingVersion，工作台重读快照并清理旧镜像。

`POST /api/agent/hook/session-start` 保留各 CLI 原生 JSON，带启动标识的节点须匹配 `X-Muho-Launch-Id`。按发起方检查 `X-Muho-Hook-Client` 或 `muho_client`。前台扩展上报 `muho_foreground`、`muho_sequence`，以及 `session_id`、`source`、可选日志路径与前序 ID，或 `muho_pending_new` / `muho_viewing_child`。旧代次或内部事件返回空对象。非法转录路径返回 403。

`POST /api/ui/missions/:id/nodes/:nid/resume` 支持 `{sessionId, bindingVersion}` 指定主会话，与 `fresh: true` 互斥。仅接受单个 ID，核验目标执行机、工作区、原生记录及占用，拒绝路径。参数错误返回 400，版本过期、冲突、找不到可核实主记录时返回 409，并保留原终端。归档遇到绑定冲突返回 409。

## 3. 统一 `muho` CLI 规范
完整的 `muho` CLI 语法、双模式权限（Operator vs Node）、Mission 自动推断、管道输入 `-`、标准退出码与远端 Thin Client 契约已独立成篇，详见：[07-cli-spec.md](./07-cli-spec.md)。

## 4. 需求审核（ADR-0015）

- Mission 快照、看板列表与 `POST /api/agent/kanban/ls` 在卡上返回只读 `requirement`，含 revision、request、reviewer、review、answer、inboxId、approved、reason、claim 与 history。
- Operator 通过 `POST /api/ui/missions/:id/kanban/cards/:cardId/requirements` 提交当前 revision 和 action。request 附 reviewer，authorize 附已通过的 request ID，withdraw 撤回，release 附 claimId 和 verification。SuperAgent 可发起送审。受管节点令牌拒绝进入此接口。
- `POST /api/agent/kanban/review` 接收 id、revision、request、verdict、evidence 和可选 scope、acceptance、question。通过须填写范围和验收，needs_human 必须有问题。身份取自节点令牌。原 Inbox resolve 只处理一次有效答复。
- `POST /api/agent/kanban/dispatch` 接收 id、revision、to。`POST /api/agent/delegate` 自动派发时接收 card_id、revision，Server 生成实际任务。调度开启后，开发委派统一由 Dispatcher 派发。权限错误返回 403，过期或已认领返回 409，配额耗尽的派生返回 429。
- Operator 对 `POST /api/ui/missions/:id/kanban/cards/:cardId/reject` 提供 revision、claimId 和 feedback。返工请求绑定已投递的上一轮，延迟重放会因认领变更被拒绝。

## 5. Bot 任务 API（ADR-0015）

- `GET /api/ui/superagent/tasks` 返回 `{tasks}`。每项包含 missionId、cardId、roundId、originEntryIds、goal、acceptance、targetNode、reason、status、pending 和 missing，以及可用的 receipt、messageId、targetTurn、turn、conclusion 和 evidence。保留所有进行中任务与最近 30 项终态，存在未决引用时也显示旧任务。工作台可打开卡片、终端、引用续办和撤回待发消息。
- `POST /api/ui/superagent/tasks/{route,verify,progress,context,cancel}` 使用 [CLI 任务参数](07-cli-spec.md) 中的 JSON。经过 Operator 身份验证后，前四种操作需要 Router 标识。Router 不能通过 messages 模拟用户输入。无权限返回 403，同键冲突、过期委派、遗漏要求或约定文件缺失返回 409。cancel 和既有 message cancel 都只撤回尚未投递的指令。
- `POST /api/agent/kanban/return` 接受 `{id,claimId,reason}`。Server 按 Node 身份、会话和已送达认领验证退回。

## 6. 全 Harness 节点 `done` 已读变灰契约
- Mission 快照返回顶层 `daemon_instance_id` 以及每节点只读字段 `completion_id`、`seen_completion_id`、`completion_pending`、`status_version` 与 `last_turn`。`GET` 保持严格只读；若绑定地址不一致、查询回退或 `completion_id` 尚未落盘，快照返回 `completion_pending: true` 与 `completion_id: null` 暂停前端自动确认并调度合并补查。
- `POST /api/ui/missions/:id/nodes/:nid/seen`（同义注册于 `/api/missions/:id/nodes/:nid/seen`）仅允许人类 Operator/UI 调用（拒绝 Node 与 SuperAgent Router 令牌返回 `403`）。请求体必填 `{ completionId }`（1–128 位可打印非空字符，非法返回 `400`），后端执行单条原子条件 `UPDATE ... WHERE mission_id=? AND id=? AND completion_id=? AND (seen_completion_id IS NULL OR seen_completion_id != ?)`：
  - 命中更新时向 Mission WS 广播 `node.seen`，并仅向 `system` WS 频道广播 `mission.node_seen` 实现跨 Mission 多端同步；
  - 重复确认返回 `200 { ok: true, alreadySeen: true }`（零广播）；过期/跨代 ID 返回 `200 { ok: false, stale: true }`（零广播）；节点不存在返回 `404`。
- 全部 3 处 `node.status` WS 广播携带 `hcAddress`、`completionId`、`seenCompletionId`、`statusVersion`、`daemonInstanceId`。前端保留业务 `node.status` 不变，统一通过 `getNodeDisplayStatus(node)` 将已读 `done` 渲染为灰色 `idle`，仅在前台聚焦、可见聚焦窗格且 PTY 已附着匹配终端地址并渲染可读内容后自动确认（切入 400ms / 前台看跑完 1500ms / 真实输入或主动切离立即确认）。
