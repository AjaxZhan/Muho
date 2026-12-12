---
status: proposed
date: 2026-12-13
version: v1.1
diagrams:
  - ../diagrams/09-multi-desktop-group-architecture.html
  - ../diagrams/10-group-acl-and-routing-workflow.html
  - ../diagrams/11-multi-desktop-federation-sequence.html
---

# ADR-0010: 多 Muho Desktop 联邦协同、自定义 Group 可见域与 Owner Hub 代理架构

## 1. 背景与问题剖析

Muho v1.0 隐式假设「只有 1 台主力电脑运行 Muho Desktop + 本地 Daemon，其余机器均为纯 `hc` 从节点」。但在真实的多设备工作流中，用户往往同时使用多台电脑与服务器：

- **公司电脑**：装有 Muho Desktop + 本地 Daemon，连接公司内网机器，存在严格的隐私与合规边界；
- **外出笔记本**：随身携带，可能既连接公司环境又连接家庭/实验室环境，经常合盖或断网；
- **家里 Mac Mini**：常在线主力机，挂着个人/实验室 GPU 服务器，同时可能承载多个不同项目圈的任务；
- **远端服务器**：无 GUI，仅按需运行 headless `muho daemon` 或作为纯 `hc` 从节点提供算力。

### 1.1 为什么不能照搬 Herdr，也不能做多主双向同步？

| 方案 | 本质特征 | 在 Muho 中会遇到的问题 | 结论 |
| :--- | :--- | :--- | :--- |
| **Herdr 全量按设备裸透传** | 一等公民是物理 Device，每台 `hc-core` 独立存 `"herdr-app"` 文档，无跨机业务状态 | Muho 的一等公民是跨机 **Mission**；若无差别同步所有会话，会导致公司/个人隐私混杂、临时草稿污染侧边栏 | 不可直接照搬，但可借鉴其聚合视图与 `hc doc` 发现机制 |
| **每台电脑独立 Daemon + SQLite/CRDT 多主双向同步** | 多台机器同时作为同一 Mission 的控制面主脑 | **主动引擎脑裂**：`Reconciler`、异步投递队列、看板自动调度、断网恢复不能双写；SQLite 高频状态与实时 PTY 流同步复杂度爆炸 | **否决** |
| **单 Mission 唯一 Owner Hub + 自定义 Group 共享 + 多 Hub 联邦聚合（采纳）** | 每个 Mission 仅由唯一 Owner Hub 运行控制面；默认 `private`，按需设为 `shared` 并归属用户自定义 Group；任意 Desktop 按授权聚合多 Hub 清单 | 零脑裂、隐私严格隔离、支持单台 Hub 同时托管多个自定义 Group、且天然解决跨机非对称可达问题 | **采纳** |

---

## 2. 五元正交概念模型（彻底防混乱）

当一个 Mission 的不同 Node 分布在多台机器上时，只要严格恪守下面五元正交边界，**节点、任务、设备、Hub、组**绝不会产生概念混淆：

| 概念 | 所在层次 | 唯一职责（回答什么问题） | 归属与基数约束 |
| :--- | :--- | :--- | :--- |
| **Machine（设备）** | 物理执行层（`hc`） | 进程、终端、Git 仓库和文件系统**物理跑在哪台机器**？ | 物理存在，**不归属于某个 Group**；可被任意有权限的 Hub 通过 `hc` 连接 |
| **Hub（Daemon 实例）** | 控制面宿主层 | **谁是该 Mission 的唯一大脑**（SQLite / Reconciler / 队列 / 调度器）？ | 1 台设备最多运行 1 个 Hub Daemon（纯算力服务器可为 0 个） |
| **Mission（任务/项目）** | 业务编排层 | **围绕同一目标协同的一组节点、看板、共享区与账本** | **严格 1:1 归属唯一 Owner Hub**；可横向调度该 Hub 可达的多台 Machine |
| **Node（节点）** | 执行单元层 | Mission 树中的一个 Agent 或纯 Terminal | 严格属于 1 个 Mission；物理落在某 1 台 Machine 的 1 个 `hc` 坐标 |
| **Group（自定义分组）** | 视图与访问控制层（ACL） | **哪些已配对的 Muho Desktop 可以看到并操作这个共享 Mission**？ | **用户完全自由定义名称**（绝不硬编码 Personal/Work）；仅作用于 Mission（及可选 Operator）的可见域，**单台 Hub 可同时托管 `private` 与任意多个不同 Group** |

> **架构铁律**：`Group` 是**逻辑共享与访问控制标签**，不是物理设备的静态分区。物理设备（如一台实验室 GPU 服务器）可以同时运行属于不同 Mission、不同 Group 的 Node，权限隔离由上层 Owner Hub 的 Group ACL 严格保障。

---

## 3. 跨机多 Node 场景下的 6 大边界情况与防御矩阵

| 编号 | 边界场景 | 潜在风险 | 确定性解法 |
| :--- | :--- | :--- | :--- |
| **E1** | **设备可达性不对称**：Mac Mini（Owner Hub）能连实验室 `gpu-01`，但外出笔记本在咖啡馆直连不上 `gpu-01` | 笔记本打开该 Mission 时能否看 `gpu-01` 终端？新建节点时选错不可达机器怎么办？ | **Owner Hub 全代理**：Desktop 所有 REST/WS/PTY 流量发往 Owner Hub，由 Owner Hub 经 `hc` 转发至 `gpu-01`，笔记本零直连要求。新建节点弹窗的「可选设备」永远展示**当前 Mission 所属 Owner Hub 可达的 `hc` 设备池**，彻底杜绝死坐标。 |
| **E2** | **单台 Hub / 单台 GPU 同时承载多个 Group**：`mac-mini` 同时有 `M1(work-core)`、`M2(icse-lab)`、`M3(private)`，且 M1 与 M2 都用了 `gpu-01` | 仅获授权 `work-core` 的公司 Desktop 调 `GET /api/ui/hc/terminals` 或 `GET /api/ui/archives` 时侧信道窥见 M2/M3 | **两级远端权限隔离**：远端接入默认是 **`Scoped Group Peer`**——只返回授权 Group 下的 `shared` Missions、其下 Nodes/Inbox/Events/Archives，以及脱敏的可用机器名列表（严禁暴露全量裸终端列表、跨组活跃节点统计或未授权归档）；仅用户显式信任的自有主力机才可授予 **`Full Hub Admin`**。 |
| **E3** | **`"local"` 相对坐标错位**：`mac-mini` 上的节点存 `hc_machine = "local"`，在外出笔记本上看容易误判为笔记本本机 | 在笔记本上对远端节点 `Cmd+Click` 文件路径，误在本机找不存在的文件；剪贴板误写到远端 Hub | 引入 **`Canonical Machine Identity`**（`~/.muho/identity.json` 持久化不可变 `machine_id` 与可读名）。对外展示自动将 Hub 的 `"local"` 解析为真实设备名（如 `zhan-mac-mini`）；Desktop 持有自身 `client_machine_id`，精确分流本机动作与远端动作。 |
| **E4** | **多个 Hub 共用同一自定义 Group 名或碰撞 `mission_id`** | 两个 Hub 都有 `ai-lab` 组且碰巧都有 `demo` Mission ID，前端状态与路由串台 | Group 采用 `(group_slug, display_name)` 聚合展示；前端与路由层全局唯一主键统一为 **`${hub_id}:${mission_id}`**，侧边栏在 Mission 副标题轻标 Owner Hub 名称，彻底消除碰撞。 |
| **E5** | **运行时热变更可见性**：将 `shared` 改为 `private`，或把 Mission 从 Group A 移到 Group B | 已经打开该 Mission 终端标签的远端 Desktop 继续偷看 PTY 或发送键盘输入 | 变更 `visibility` / `group_id` 时**无需重启底层 Agent**，但 Hub 立即扫描活跃 WS 会话，**强制断开失权连接**（`/ws/missions/:id/events`、`/ws/nodes/:nid/terminal`）并经 `/ws/system/events` 广播移除事件，远端即时退出该视图。 |
| **E6** | **某台 Owner Hub 关机/休眠或笔记本断网** | 单台电脑离线导致整个 Muho Desktop 不可用或列表闪烁丢失 | Desktop 维护轻量本地 Metadata Cache（仅缓存 Mission 标题/Group/Owner Hub，不落盘敏感终端内容）。离线 Hub 的 Mission 置灰提示「Owner Hub 离线」，其他在线 Hub 与本机 `private` Mission 100% 正常自治。 |

---

## 4. 核心设计决策

### D1. 数据模型与配置 Schema 增量（向后 100% 兼容）

1. **本机设备规范身份（`$MUHO_HOME/identity.json`，首次启动自动生成）**：
   ```json
   {
     "machine_id": "m_01jfa9k2x7...",
     "display_name": "zhan-mac-mini",
     "hub_id": "hub_01jfa9k2x7..."
   }
   ```
2. **Mission 可见性与分组字段（`mission.yaml` & SQLite `missions` 表）**：
   - `visibility`: `'private' | 'shared'` — **严格默认 `'private'`**（兼容所有存量 Mission，零意外泄露）；
   - `group_id`: `string | null` — 用户自定义的 Group 标识（如 `icse-lab`、`work-core`、`side-proj`）；当 `visibility === 'private'` 时可为空或仅作本机视觉分组，不对外共享。
3. **Hub 侧 Group 与配对表（SQLite 新增两张表）**：
   - `groups`: `(id PK, slug UNIQUE, name, color, description, created_at, updated_at)` — 完全由用户自由增删改，无内置硬编码分类；
   - `hub_peers`: `(peer_id PK, name, peer_machine_id, role ['scoped_peer' | 'hub_admin'], allowed_groups_json, token_hash, last_seen_at, revoked_at)` — 记录已配对的远端 Desktop 凭证与授权 Group 列表。
4. **Desktop / CLI 侧远端 Hub 登记表（`$MUHO_HOME/hubs.yaml`）**：
   ```yaml
   version: 1
   active_cli_hub: local
   hubs:
     - id: hub_mac_mini
       name: Mac Mini
       transport:
         mode: direct              # direct | ssh-tunnel
         url: https://zhan-mac-mini.tailnet.ts.net:3721
         # ssh_host: mac-mini      # mode=ssh-tunnel 时由 Tauri 自动托管 ssh -L
       token_ref: peer_tok_xxx     # 存 0600 凭据文件
       role: hub_admin             # scoped_peer | hub_admin
       subscribed_groups: [icse-lab, side-proj]
     - id: hub_office_pc
       name: 公司电脑
       transport:
         mode: ssh-tunnel
         ssh_host: office-mac
         remote_port: 3721
       token_ref: peer_tok_yyy
       role: scoped_peer
       subscribed_groups: [work-core]
   ```

### D2. 三层鉴权边界与侧信道防御

- **Layer 1 · Local Loopback Operator**：来自 `127.0.0.1` 且持有本机 `auth.json` Cookie / Local Token → 完整访问本机所有 `private` 与 `shared` Mission、设备管理、Skills 与总控台。
- **Layer 2 · Remote `Full Hub Admin`**：来自远端已配对的自有设备（显式授予 `hub_admin`）→ 可访问设备遥测、Skills、Operator 与授权 Group 的 `shared` Mission；默认仍隐藏 `private` Mission（除非单条 Mission 显式允许 admin 远程可见，默认 `false`）。
- **Layer 3 · Remote `Scoped Group Peer`（默认安全级）**：仅允许访问 `visibility === 'shared' && group_id ∈ peer.allowed_groups` 的 Mission 及其子资源（Nodes / Kanban / Shared / Inbox / Events / 所属 Archives）；请求任意未授权或 `private` Mission 统一返回 **`404 Not Found`**（防枚举探测），并禁止访问全量 `/api/ui/hc/terminals` 与跨组归档。

### D3. 传输通道与零配置发现

沿用 Muho 零公网暴露安全基线（参考 [ADR-0005](./0005-three-mode-remote-mcp-transport.md)）：
1. **Mode A (`direct`)**：Tailscale / WireGuard / 可信内网直连 Hub HTTP/WS，全程携带 `Authorization: Bearer <peer_token>` + 严格 Origin 校验。
2. **Mode B (`ssh-tunnel`，默认兜底)**：Tauri Desktop 侧内置轻量 `HubTunnelSupervisor`，按需拉起 `ssh -N -L 127.0.0.1:<local_ephemeral_port>:127.0.0.1:<remote_port> <ssh_host>` 并监督重连，远端 Hub Daemon 甚至无需监听非回环网卡。
3. **可选 `hc doc` 发现**：运行 Hub Daemon 的机器可选择向本机 `hc-core` 写入脱敏的 `"muho-hub"` 元数据文档（仅含 `hub_id`、`display_name`、`canonical_machine_id` 与配对引导提示，**不含任何 `private` Mission 信息**），让同网已配 `hc` 的新 Desktop 发现后一键发起配对。

### D4. Desktop 本机能力分流与 CLI 多 Hub 上下文

1. **Desktop 本机能力分流**（见流程图 [10-group-acl-and-routing-workflow.html](../diagrams/10-group-acl-and-routing-workflow.html)）：
   - **剪贴板写入**：固定由当前操作机前端 / Tauri 本地完成，不转发给远端 Hub；
   - **`Cmd+Click` URL**：固定在当前操作机默认浏览器打开；
   - **`Cmd+Click` 文件路径**：比对 `node.canonical_machine_id === desktop.client_machine_id`，一致则在当前机 Finder/编辑器直开，不一致则展示所属设备名并提供复制路径或经 Owner Hub 只读预览；
   - **原生系统通知**：Desktop 可同时订阅多个在线 Hub 的 `/ws/system/events?desktop_notify=1`，通知卡片携带 `(hub_id, mission_id, node_id)`，点击自动切换对应 Hub 与 Mission，并支持跨端已读状态同步。
2. **CLI 上下文（类似 `kubectl context`）**：
   - 新增 `muho hub ls / add / pair / use <hub> / rm` 与全局参数 `--hub <id>`，确保在任意电脑终端敲 `muho mission ls` 与 Desktop 视图一致。

### D5. Web 工作台 UI 交互规范

1. **左侧导航（`LeftRail`）**：
   - 顶部提供轻量的 **Group 筛选/专注切换胶囊**（`全部` / `仅本机` / 各自定义 Group），支持一键隐藏无关 Group（开会投屏防社死）；
   - Mission 列表按自定义 Group 清晰分组展示，每个共享 Mission 附带轻量的 **Owner Hub 徽标**（如 `Mac Mini`、`公司电脑`）与在线态圆点；
   - 本机 `private` Mission 收纳在独立的「本机私有」区（带锁形图标），绝不与远端共享混淆。
2. **新建 Mission 向导**：
   - 当 Desktop 连有多个 Hub 时，新增 **「托管 Hub（Owner）」** 选择项（默认当前机或上次选择，选常在线 Mac Mini/服务器即可实现笔记本合盖不中断）；
   - **「可见性」默认锁定为 `仅本机 (Private)`**，勾选「共享到自定义 Group」后可选择已有 Group 或现场新建自定义 Group 名称。
3. **热切换开关**：Mission 设置页与标题栏快捷菜单支持一键在 `Private` 与 `Shared (指定 Group)` 之间零重启切换，切回 `Private` 时提示「将立即断开当前已连接的远端桌面视图」。

### D6. 分阶段演进路线

- **Phase 1（底座解耦）**：实现 `identity.json`（Canonical Machine ID）、Desktop 连接单个远端 Hub（`direct` + Tauri `ssh -L`）、以及本机能力分流（剪贴板/打开/通知）。覆盖「服务器跑 headless Daemon + 多台电脑连单一 Hub」。
- **Phase 2（自定义 Group + 多 Hub 联邦聚合）**：落地 `missions.visibility`（默认 `private`）、`groups` / `hub_peers` 表与 Group ACL 门控、WS 失权即时断连、前端 `HubRouter` 多 Hub 联邦聚合与自定义 Group 侧边栏。
- **Phase 3（低频显式主权迁移）**：提供 `muho mission migrate <id> --to <hub>`，支持将某台笔记本上创建的 Mission 显式交接给常在线 Mac Mini / 云服务器托管（暂停调度 → 打包控制树与 DB 切片 → 目标 Hub 接管并映射设备别名）。

---

## 5. 架构图与参考产物

- **总体架构图**：[09-multi-desktop-group-architecture.html](../diagrams/09-multi-desktop-group-architecture.html)
- **鉴权与分流流程图**：[10-group-acl-and-routing-workflow.html](../diagrams/10-group-acl-and-routing-workflow.html)
- **端到端联邦与权限回收时序图**：[11-multi-desktop-federation-sequence.html](../diagrams/11-multi-desktop-federation-sequence.html)
