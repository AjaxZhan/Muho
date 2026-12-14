---
status: accepted
date: 2026-12-14
version: v1.2
---

# ADR-0012: Mission 只读文件浏览器（Files Viewer）与跨机文本 / Markdown 预览

## 1. 背景与痛点复盘

在多节点并行研发与科研协作场景下，用户经常需要在不离开 Muho 工作台的前提下快速翻阅项目目录结构、设计文档、配置文件与协作产物。借鉴 **Herdr App**（`mods/files` / `herdr-file-viewer`）直观的「文件树 + 只读预览」体验，并复盘 Muho 当前架构现状，存在三类明确痛点：

1. **现有「改动（Diff）」视图仅覆盖未提交变更，缺少全局静态视角**：
   - `DiffReviewTab` 只展示 Turn / Task 级别的 Git Diff，无法浏览仓库完整目录树、既有 `README.md` / `docs/` / `AGENTS.md`、未修改源码文件，以及 Mission 内置的 `shared/` 共享区产出（实验表格、审稿回复、看板卡片、`glossary.md` 等）。
2. **跨机与远端 `Muho Server` 场景下，终端路径点击无法直接预览**：
   - Muho 采用纯 Client / Server / Execution Machine 三层架构（[ADR-0010](./0010-client-server-multi-server.md)）。当桌面端通过 SSH/HTTPS 连接远端 `Muho Server`，或某个 Node 运行在远端执行机（如 `gpu-box`）时，用户在终端 `Cmd/Ctrl+Click` 一个文件路径，当前只能降级为「复制路径到剪贴板」（见 `XtermCanvas.tsx`），无法直接阅读目标文件内容。
3. **Muho 与 Herdr App 的结构差异决定了不能照搬本地单目录方案**：
   - Herdr 的 Files 面板围绕单一本机 Workspace 构建；而 Muho 的单个 Mission 下存在 **多个跨机 Node（各自拥有独立 `machine` 与 `effectivePath` / `git-worktree`）+ `shared/` 共享目录**，同时主窗口已包含常驻 `LeftRail` 与可停靠右侧的 `SuperAgent` 侧边栏（[ADR-0011](./0011-global-superagent-router-and-quiet-comm.md)），空间与安全边界都必须针对性设计。

### 明确的非目标（Non-Goals）

为保持产品克制、控制包体与复杂度并遵守既有 ADR 红线，本决策明确**不做**以下内容：

- **严格只读**：不提供在线代码编辑、文件新建/重命名/删除、文件上传或内置 IDE 能力；
- **严禁向上跳出沙箱**：不允许用户在文件浏览器中跳出所选 Node 工作目录或 `shared/` 目录去浏览整台机器文件系统；
- **大文件不在线渲染**：超过预览阈值的文件直接提示「文件过大」并给出路径/机器信息，由用户自行前往对应机器查看，不引入复杂的流式分页、虚拟滚动日志引擎或 Tail 订阅；
- **不引入 FUSE 挂载或源码投影**：严格遵守 [ADR-0002](./0002-minimal-muho-tree-no-fuse.md)，所有文件浏览均通过 `Muho Server` 按需代理读取；
- **Phase 1 不引入重型扩展渲染器**：Markdown 先完整支持标准 GFM 与相对图片/内链，暂不强制引入 Mermaid 或 LaTeX 渲染依赖（留作 Phase 2 按需懒加载）。

---

## 2. 方案比选

### 2.1 UI 入口与布局形态比选

| 候选方案 | 架构与体验评估 | 结论 |
| :--- | :--- | :--- |
| **方案 A：仅新增顶栏独立「文件」Tab** | 视野宽敞、不挤压终端与 SuperAgent 侧栏，但用户在终端里看输出时缺少直达文件的快捷链路 | 部分采纳 |
| **方案 B：仅在工作台终端旁内嵌常驻分屏抽屉** | 贴近 Herdr 单窗分屏直觉，但在 Muho 已存在 `LeftRail` + `SuperAgent` 侧边栏的布局下，四栏并排会导致水平空间严重拥挤 | **否决** |
| **方案 C（采纳）：顶栏独立「文件」Tab 为主阵地 + 工作台节点快捷入口 & 终端 `Cmd+Click` 直开联动** | 兼顾宽屏深度阅读体验与高频工作流效率：日常阅读有充足双栏空间，同时可从任意节点终端一键进入该节点目录，或 `Cmd+Click` 终端内的本机/远端路径直接定位打开并高亮行号 | **采纳** |

### 2.2 后端路径定位与安全模型比选

| 候选方案 | 安全性与跨机适配评估 | 结论 |
| :--- | :--- | :--- |
| **方案 1：通用任意路径接口 `GET /api/ui/fs/list?machine=&root=&path=`** | 虽有 Operator 鉴权，但服务端无法从协议层面强制保证「不允许向上跳出节点目录或 `shared/`」，且需要前端自行拼接跨平台绝对路径 | **否决** |
| **方案 2（采纳）：Mission 语义化沙箱接口 `GET /api/ui/missions/:id/files/*?scope=node:<nid>\|shared&path=<rel>`** | 前端仅传业务定位符 `scope` 与相对路径 `path`，由 `Muho Server` 从权威 `mission.yaml` 解析真实 `(machine, rootAbsPath)` 并执行严格 `realpath` 沙箱边界校验，从架构层杜绝越界访问 | **采纳** |

---

## 3. 核心设计决策

### D1. 交互形态与工作流联动（方案 C）

1. **顶栏新增 Mission 级 Tab「文件」**：
   - 在 `ConsoleHeader` 顶栏新增「文件」Tab（建议顺序：`工作台 (1)` · `看板 (2)` · `改动 (3)` · `文件 (4)` · `通信 (5)`，紧邻「改动」形成「看 Diff ↔ 看完整文件」的自然动线）。
   - `ConsoleTab` 类型扩展为 `'topology' | 'kanban' | 'diff' | 'files' | 'audit'`。
2. **双栏主体布局（与常驻 `LeftRail` 及右侧 `SuperAgent` 侧栏和谐共存）**：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ ConsoleHeader: Muho-Dev | 工作台 2 | 看板 | 改动 | 文件 | 通信 8  [...操作] │
├──────────────────────────────┬─────────────────────────────────────────────┤
│ 根目录切换器 (Node / shared) │ 面包屑: docs / adr / 0012-xxx.md            │
│ ▾ developer (local)          │ [预览 | 源码] [换行] [复制路径] [刷新] [终端]│
│   /Users/.../tools/muho      ├─────────────────────────────────────────────┤
│   • developer-2 (local)      │                                             │
│   • trainer (gpu-box)        │  只读内容预览区                             │
│   • shared/ (Mission 共享区) │  • Markdown: 标准 GFM 渲染 / 源码一键切换   │
│ ──────────────────────────── │  • 文本/代码: 行号 + 轻量高亮 + 行定位高亮  │
│ [过滤当前树] [隐藏文件开关]  │  • 图片: 居中自适应缩放预览                 │
│ ▾ docs/                      │  • 大文件 / 二进制 / 离线: 清晰引导卡片     │
│   ▾ adr/                     │                                             │
│     📄 0012-files.md  (选中) │                                             │
│   ▸ architecture/            │                                             │
│ ▸ packages/                  │                                             │
│ 📄 README.md         19.6 KB │                                             │
└──────────────────────────────┴─────────────────────────────────────────────┘
```

   - 左侧文件树支持**拖拽调整宽度**（默认 `264px`，范围 `200px`–`420px`，双击重置）与**一键收起/展开**，确保在右侧同时打开 `SuperAgent` 侧边栏或较窄窗口下预览区仍具备良好阅读宽度。
3. **两处高频快捷联动入口**：
   - **工作台节点顶栏直达**：在 `NodeTerminalPanel` 顶栏右侧增加轻量「文件」入口按钮；点击后切至「文件」Tab 并自动锁定 `scope = node:<nodeId>`。在「文件」Tab 预览栏右侧同样提供「回到终端」按钮（当选中某 Node 时），一键切回对应节点窗口。
   - **终端 `Cmd/Ctrl+Click` 沙箱路径直开**：
     - 保持 `http(s)://` 外链一律在当前客户端本机浏览器打开（[ADR-0010](./0010-client-server-multi-server.md)）；
     - 点击终端中的文件路径（包括相对路径、绝对路径、折行回退路径及 `:line` / `:line:col` 后缀）时，先尝试匹配当前节点工作目录（`effectivePath ?? path`）或当前 Mission `shared/`；
     - 若路径落在上述沙箱内，直接切至「文件」Tab，自动定位根目录、逐级展开父目录、打开该文件并**滚动高亮目标行号**（彻底解决连接远端 `Muho Server` 或远端执行机时路径无法打开的痛点）；
     - 若路径落在沙箱之外但属于终端中明确提及的绝对路径（`/...`、`file:///...`）或 `~/...` 路径（如 Agent 写入的 `/tmp/plan.md`、`~/.gemini/.../report.md`），左侧文件树依然锁定在原目录不变，右侧预览区以「**外部文件**」只读单文件模式直接打开（同样受 512 KiB 限额、二进制探测、非普通文件拒绝、敏感文件遮罩保护；外部目录返回 `400 is_a_directory`，绝不放开任意目录遍历）。

---

### D2. 浏览范围与严格沙箱边界（Scope & Security Boundary）

1. **可选根目录（Scope）**：
   - **Mission 下任意节点工作目录（`scope = node:<nodeId>`）**：列出当前 Mission 全部 `nodes`（含 Agent Node 与 Pure Terminal Node），展示节点显示名、实时状态灯、执行机简称（`shortHost(node.hc.machine)`）及工作路径（优先 `node.workspace.effectivePath`，缺省回退 `node.workspace.path`，天然兼容 `git-worktree` 隔离目录）。
   - **Mission 共享空间（`scope = shared`）**：始终提供独立选项指向当前 Mission 的 `shared/` 目录（位于 `Muho Server` 本机 `$MUHO_HOME/missions/<mission-id>/shared/`，归属 `machine = 'local'`），即使 Mission 下尚有 `0` 个节点，用户依然可以正常浏览 `shared/`。
   - **默认选中策略**：首次进入「文件」Tab 时，优先选中当前工作台活跃节点（`selectedNodeId`）；若无活跃节点则选中第一个节点；若为 0-Node Mission 则自动选中 `shared/`。
2. **禁止向上跳出（No Parent Escape）**：
   - UI 侧**不提供**返回上级目录（`..`）按钮或可编辑的任意路径地址栏；
   - 服务端严格拒绝任何包含绝对路径前缀、`\0` 空字节、或规范化后产生 `..` 逃逸的 `path` 参数；
   - 服务端执行 **`realpath` 边界校验**（复刻 `SharedSpaceService.resolveSafePath` 的安全模型）：目标解析后的真实路径必须满足 `realTarget === realRoot || realTarget.startsWith(realRoot + '/')`。
3. **软链（Symlink）处理策略**：
   - 目录列表使用 `lstat` 识别条目本身类型；
   - 若软链指向沙箱内部，正常展示并允许只读浏览（前端树展开状态维护路径层级，防循环展示）；
   - 若软链指向沙箱外部（或为悬空软链），目录树中仍可展示该条目并标注 `外部软链` / `失效软链` 视觉标识，但**禁止展开或读取内容**，服务端返回 `403 symlink_outside_root`（或 `404 broken_symlink`），从根源阻断软链逃逸与软链成环。

---

### D3. 后端 REST 契约与跨机执行机制

全部端点挂载于 **`/api/ui/*`**，强制执行 Operator Cookie / 可吊销 `client_token` 鉴权与 `Origin` 白名单校验，**严禁暴露给受管节点的 `/api/agent/*`**。

#### 1. REST API 契约

| 端点 | 用途 | 关键行为与约束 |
| :--- | :--- | :--- |
| `GET /api/ui/missions/:id/files/list?scope=<scope>&path=<rel>&hidden=0\|1` | 按目录懒加载单层文件与子目录列表 | 排序规则：目录在前、文件在后，同类按自然字母序；默认隐藏 `.` 开头文件（`hidden=1` 可显式展示）；单目录上限 **`1000` 项**，超出时截断并返回 `truncated: true` 与 `totalCount` |
| `GET /api/ui/missions/:id/files/read?scope=<scope>&path=<rel>` | 单文件有界只读读取与类型判定 | 严格按「沙箱校验 → `stat` 体积判定 → 图片判定 → 前 8 KiB 二进制探测 → UTF-8 文本返回」五步流水线执行；文本上限 **`512 KiB`** |
| `GET /api/ui/missions/:id/files/raw-image?scope=<scope>&path=<rel>` | 沙箱内图片二进制流代理（服务图片直览与 Markdown 相对配图） | 复用既有 `detectImageMime` 魔数校验（仅允许 PNG/JPEG/GIF/WEBP，上限 `16 MiB`），响应头强制带 `X-Content-Type-Options: nosniff` 与 `Cache-Control: private, max-age=60` |

#### 2. 响应数据结构

```ts
export type MissionFileScope = 'shared' | `node:${string}`;

export interface MissionFileEntry {
  name: string;
  /** POSIX-normalized path relative to scope root (e.g. "docs/adr/0012.md") */
  path: string;
  type: 'dir' | 'file' | 'symlink';
  symlinkTargetKind?: 'dir' | 'file' | 'broken' | 'outside_root';
  size: number;
  mtimeMs: number;
  readable: boolean;
}

export interface MissionFileListResponse {
  scope: MissionFileScope;
  machine: string;
  rootPath: string;
  path: string;
  entries: MissionFileEntry[];
  truncated: boolean;
  totalCount: number;
}

export type MissionFileReadStatus = 'ok' | 'too_large' | 'binary' | 'image';

export interface MissionFileReadResponse {
  scope: MissionFileScope;
  machine: string;
  path: string;
  /** Canonical absolute path on target machine (for copy / manual opening) */
  absPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  maxPreviewBytes: number; // 524288 (512 KiB)
  status: MissionFileReadStatus;
  isMarkdown?: boolean;
  language?: string;
  lineCount?: number;
  content?: string; // Present only when status === 'ok'
}
```

#### 3. 本机 vs 远端执行策略（攻克 Linux / macOS 跨平台差异）

- **本机路径（`machine === 'local'` 或 `scope === 'shared'`）**：
  - 由 `MissionFilesService` 直接调用 Node/Bun 原生文件系统 API（`realpathSync`、`lstatSync`、`readdirSync`、`openSync`/`readSync`），毫秒级响应，零子进程开销。
- **远端执行机（`machine !== 'local'`）**：
  - 统一通过 `hc.machineExec({ on: machine, argv, timeout: 10 })` 执行，**所有路径均通过位置参数 `argv` 传递，严禁 shell 字符串插值**。
  - **跨平台元数据探测双层策略**：
    - **主路径（优先 `python3`）**：由于 GNU `stat -c` 与 macOS/BSD `stat -f` 参数不兼容，且文件名可能含空格、Unicode、制表符甚至换行符，优先在远端用一段零外部依赖的内联 `python3` 脚本通过 `os.lstat` / `os.path.realpath` / `os.scandir` 输出结构化 JSON（对 `read` 接口在校验 `realpath` 与 `size <= 512 KiB` 后，直接在 Python 内完成前 8 KiB NUL 字节二进制探测并输出 base64/UTF-8 载荷，单次 RPC 即可闭环，省去多次往返 RTT）。
    - **兜底路径（目标机无 `python3` 时自动降级 POSIX `sh`）**：利用 `cd && pwd -P` 验证沙箱、`[ -L ] / [ -d ] / [ -r ]` 探测类型与权限、`wc -c` 获取字节数；读取小文本时在确认大小与非二进制后安全回传内容（或结合 `hc.fileRead` 读文本）。
  - **离线与错误映射**：统一规范化错误码 `permission_denied (403)`、`symlink_outside_root (403)`、`not_found (404)`、`not_a_directory / is_a_directory (400)`、`machine_offline (503)`、`timeout (504)`，确保前端展示可理解的中文诊断提示。

---

### D4. 文件预览规则、Markdown 渲染与大文件处理

#### 1. 分类预览策略

| 文件判定条件 | 服务端返回状态 | 前端展示方式 |
| :--- | :--- | :--- |
| **Markdown 文件**（`.md` / `.markdown` / `.mdx`，且 `≤ 512 KiB`、非二进制） | `status: 'ok'`, `isMarkdown: true` | 默认展示 **渲染预览（Preview）**，顶部工具栏支持一键切换 **源码视图（Source）** |
| **其余所有文本文件**（**不设扩展名白名单**，只要 `≤ 512 KiB` 且通过二进制探测，含无后缀文件如 `Makefile`、`Dockerfile`、`LICENSE` 及任意 `.log` / `.txt` / `.yaml` / 源码） | `status: 'ok'`, `isMarkdown: false` | 等宽字体 + 左侧行号列 + 轻量语法高亮（未知扩展名自动降级纯文本）+ 自动换行（Soft Wrap）开关 + 一键复制全文 / 复制路径 |
| **常见图片文件**（魔数验证为 PNG / JPEG / GIF / WEBP 且 `≤ 16 MiB`） | `status: 'image'` | 复用受沙箱保护的 `raw-image` 端点拉取 Blob 居中缩放预览（透明背景配棋盘格底纹） |
| **超大文件**（`size > 512 KiB`，非支持图片） | `status: 'too_large'`（**服务端不读取内容**） | 展示简洁的「文件过大，暂不预览」提示卡片：展示文件体积、修改时间、所属机器与完整路径，并提供一键「复制路径」与远端「复制 SSH 查看命令」，引导用户前往对应机器自行打开 |
| **二进制文件**（前 8 KiB 检测到 `\x00` 空字节或非法二进制特征，且非支持图片，如 `.pt`、`.safetensors`、`.pdf`、`.zip`、可执行文件） | `status: 'binary'`（**服务端不回传正文**） | 展示「二进制文件暂不支持文本预览」提示卡片 + 文件元数据 + 一键复制路径 |

#### 2. Markdown 渲染规范与 XSS 防护

- **依赖选型**：引入标准轻量的 **`react-markdown` + `remark-gfm`**，支持完整 GFM 语法（标题、表格、任务列表、删除线、引用、嵌套列表、代码块语法高亮、自动链接）。
- **XSS 铁律**：
  - **严禁启用 `rehype-raw` 或 `dangerouslySetInnerHTML`**，Markdown 中的原始 HTML 标签一律作为普通文本转义或安全忽略，杜绝恶意仓库 README 注入脚本攻击（尤其在桌面端接入本机/远端权限的上下文下至关重要）；
  - 链接组件（`<a>`）强制白名单校验协议，拦截 `javascript:` / `data:` / `vbscript:`。
- **相对资源智能解析**：
  - **相对图片**（如 `![架构图](./assets/arch.png)`）：根据当前 Markdown 文件所在目录规范化计算出相对 Root 路径，通过 `GET /api/ui/missions/:id/files/raw-image` 以 `fetch(..., { credentials: 'include' })` 加载为 Blob URL 展示（并在组件卸载或切换文件时及时调用 `URL.revokeObjectURL`）；若路径越出当前沙箱则降级显示占位提示。
  - **相对文档链接**（如 `[Web API](./06-web-api-and-security.md)`）：若目标落在当前沙箱内，点击直接在「文件」Tab 内切换打开目标文件（支持 `#heading` 锚点定位）；外链 `http(s)://` 则按 ADR-0010 规则在当前客户端本机打开。

#### 3. 轻量语法高亮与多主题适配

- 为防止前端主包体积膨胀（避免引入数 MB 的全量高亮语言包），采用两层优化：
  1. **Tab 级懒加载**：`FilesTab` 及预览渲染模块使用 `React.lazy` 拆分独立异步 chunk，用户未点击「文件」Tab 时首屏零额外加载成本；
  2. **按需注册核心语言子集**：使用 `highlight.js/lib/core`（仅打包约 20 种高频研发/科研语言：`typescript`、`javascript`、`python`、`rust`、`go`、`c`、`cpp`、`java`、`bash`、`json`、`yaml`、`xml`、`css`、`sql`、`markdown`、`diff`、`dockerfile`、`ini`/`toml`、`latex`、`plaintext`），通过 CSS 变量映射高亮色板，完整兼容 Muho 现有 5 套明暗主题（`obsidian`、`espresso`、`nordic`、`porcelain`、`paper`）。

---

### D5. 工程挑战、风险点与防线对照

| 挑战 / 风险点 | 具体隐患 | 架构防线 |
| :--- | :--- | :--- |
| **1. 路径逃逸与软链穿透** | `../` 拼接或仓库内软链指向 `~/.ssh/id_rsa` / `/etc/passwd` | 服务端由 `missionId + scope` 反查权威根路径 + 严格 `realpath` 前缀校验，拒绝 `symlink_outside_root` |
| **2. 远端主机环境碎片化** | Linux GNU `stat` 与 macOS BSD `stat` 不一致；文件名含空格/中文/换行导致 shell 解析错位 | `argv` 位置传参 + 优先远端 `python3` 输出结构化 JSON + POSIX `sh` 安全降级 |
| **3. 超大目录渲染崩溃** | 展开 `node_modules/` 或包含数万张图片的数据集目录导致 JSON 过大与 DOM 卡死 | 按目录单层懒加载 + 后端单目录硬上限 `1000` 项并标 `truncated: true` + UI 醒目提示截断总数 |
| **4. 大文件 / 二进制文件拖垮内存** | 误点几百 MB 日志或 `.safetensors` 权重文件导致 Daemon OOM 或浏览器卡死 | 后端先 `stat` 后读：`> 512 KiB` 直接短路返回 `too_large` 不读内容；二进制仅探测前 `8 KiB` |
| **5. WKWebView + LoopbackProxy Cookie 丢失** | 见 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §3.1，带 `crossorigin` 的资源请求在 macOS WKWebView 下不携带代理 Cookie | 图片预览与 Markdown 相对配图统一走 `fetch('/api/ui/missions/.../raw-image', { credentials: 'include' })` 转 Blob URL（与现有 Kitty 图片预览机制一致） |
| **6. 远端切换竞态与离线体验** | 快速连续点击多个远端文件时，旧请求慢返回覆盖新选中文件；机器离线时报错刷屏 | 前端请求绑定 `AbortController` + 请求序号守卫；按 `(missionId, scope, path)` 缓存目录树（支持手动刷新）；离线态展示清晰重连提示 |
| **7. 敏感文件误点泄露** | 演示或录屏时误点 `.env`、`*.pem`、`auth.json` 直接暴露明文密钥 | 对常见密钥文件名模式在预览区默认覆盖一层轻量只读遮罩（「疑似敏感配置文件，点击确认查看」），零阻塞且防误操作 |
| **8. 空态白屏与严格索引检查** | 见 [LESSONS_LEARNED.md](../LESSONS_LEARNED.md) §1.1：0 Mission、0 Node、切换 Mission 残留旧状态 | 保持 `noUncheckedIndexedAccess: true`；切换 Mission 时清空已选文件与树缓存；在 `emptyStateRender.test.tsx` 覆盖 0 Mission / 0 Node / 空目录 / 大文件 / 二进制 / 离线态 SSR 冒烟测试 |

---

## 4. 分阶段实施路线与验收清单

### Phase 1 · MVP 核心闭环（本期目标）

1. **后端能力（`packages/core`）**：
   - 新增 `packages/core/src/files/mission-files.ts`（`MissionFilesService`）：统一封装本机与远端（`python3` 优先 + POSIX `sh` 降级）的沙箱路径解析、单层目录列举、512 KiB 有界文本读取、前 8 KiB 二进制探测、以及受沙箱保护的图片魔数代理；
   - 在 `packages/core/src/daemon/server.ts` 注册 `GET /api/ui/missions/:id/files/{list,read,raw-image}`（仅 Operator 鉴权）；
   - 新增完整单测覆盖：本机/远端列表排序与隐藏文件过滤、1000 项截断、`../` 越界拒绝、外部软链拒绝（`403`）、`> 512 KiB` 大文件短路、二进制探测、图片魔数校验、远端离线与超时降级。
2. **前端工作台（`apps/web`）**：
   - 新增 `react-markdown`、`remark-gfm`、`highlight.js`（仅按需 core 子集）并实现 `React.lazy` 懒加载的 `FilesTab` 组件族：
     - 根目录切换器（任意 Node 工作区 + `shared/`）；
     - 懒加载文件树（展开缓存、过滤当前树、隐藏文件开关、可拖拽宽、可收起、大目录截断提示）；
     - 只读预览器（Markdown 渲染/源码切换 + 相对图片/文档内链、全文本/代码带行号轻量高亮 + 换行/复制、图片预览、大文件/二进制/敏感文件遮罩/错误提示卡片）；
   - `ConsoleHeader` 新增「文件」Tab（快捷键 `4`，`通信` 顺延为 `5`）；
   - `NodeTerminalPanel` 顶栏新增「文件」快捷按钮；
   - `XtermCanvas` 终端 `Cmd/Ctrl+Click` 路径解析接入沙箱命中直开（含 `:line` 滚动定位高亮），沙箱外回退既有逻辑；
   - 补齐 `apps/web/src/emptyStateRender.test.tsx` 与 `apps/web/src/api/daemonClient.test.ts` 空态与防御性解析测试。
3. **活文档与规范同步**：
   - 实施落地时同步更新 [docs/architecture/06-web-api-and-security.md](../architecture/06-web-api-and-security.md) 的 REST 契约表，并将本 ADR 状态推进为 `accepted`。

### Phase 2 · 后续体验增强（按需演进）

- 根目录内跨子目录快速文件检索（`⌘P`，Git 仓库内走 `git ls-files`，非 Git 目录走受限深度扫描）；
- 文件树 Git 状态角标（`M / A / U`）以及「文件」↔「改动（Diff）」双向跳转；
- 选中代码片段一键引用（`@file:L10-L25`）插入到 SuperAgent 或目标节点终端；
- Markdown 长文档 TOC 大纲、以及按需懒加载的 Mermaid 图表 / LaTeX 公式渲染。
