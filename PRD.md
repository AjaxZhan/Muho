# Muho 产品需求文档（PRD）

- **产品名称**：Muho
- **文档版本**：v1.0（基于 V3 架构定稿）
- **创建日期**：2026-12-08
- **定位**：面向跨机异构工作流的 Multi-Agent Mission Control（多智能体任务控制面）

---

## 1. 产品概述与定位

### 1.1 一句话定位
**Muho** 是一层构建在 **Herdr（`hc-core`）** 与原生 CLI Coding Harness（**Codex / Claude Code / AGY / Pi** 等）之上的**跨机多智能体任务控制面（Mission Control）**。它不修改底层 `agent-loop`，不引入冗余协议层，而是将分散在多台机器、多个工作区的 Agent 组织为**上下文一致、通信结构化、全程可审计、人类注意力单一聚焦**的协同团队。

### 1.2 目标用户与切入场景
- **核心种子用户**：
  1. **AI/ML 科研人员**：论文写作、Rebuttal 冲刺、多机多卡并行消融实验与结果汇总。
  2. **跨环境算法 / Infra 工程师**：本地 Mac 负责规划/文档/审阅，远端 Linux 服务器负责构建、压测与长耗时任务。
- **差异化空白**：现有编排工具（Vibe Kanban、Conductor、Codex App、Gas Town 等）高度聚焦于“单机 + 1 Git Branch → 1 PR”模式，无法优雅承接“本地写文档 + 远端 GPU 并行跑实验”的**跨机异构工作流**；而 Herdr 等终端复用层虽具备跨机 PTY 能力，仍停留在“窗口/会话”原语。Muho 正好补齐两者之间的语义控制面。

### 1.3 核心架构原则（不可妥协的边界）
1. **零侵入原生 Harness**：绝不篡改 Codex / Claude Code / AGY / Pi 的原生 `agent-loop`，保留用户原有交互体验与各家新特性。
2. **原生复用 `hc-core`，不引入 ACP**：直接复用 `hc-core` 的跨机 PTY 常驻、跨机文件/命令执行、状态检测（`working / blocked / idle / done`）、`Space / Tag / Pane / Parent-Child` 拓扑及原生 Steer；语义协作统一走标准 **MCP + Skill + Hooks**。
3. **无 FUSE、无冗余远端源码投影**：本地控制树只存跨机共享的小体量元信息与账本；远端业务代码与数据目录只在配置中记录指针，Agent 与 UI 需要时经 `hc` 按需读取实时真值。

---

## 2. 背景与核心痛点

### 2.1 必须完整保留的既有优势
- **多 Agent 协同本质优势**：
  - **上下文隔离**：写作 Agent 始终专注写作，实验 Agent 始终专注编码与实验，上下文纯净连贯。
  - **多路并行性**：可在多台机器或多个隔离工作区并行运行多个实验，大幅缩短周期。
- **Herdr 既有优势**：后台常驻（类 Tmux 体感）、跨机读文件与执行 bash 获取结果、读取其他窗口状态、向其他窗口发消息（Steer）、`space-tag-窗口-父子`层级关系、超越单工作区的跨机多工作区能力。

### 2.2 待解决的 7 大核心痛点
| 编号 | 痛点描述 |
| :--- | :--- |
| **P1** | **手工维护上下文一致性**：对于一个任务，需人工约定 A 机 A' 目录与 B 机 B' 目录，每次起新会话都要反复复述背景与路径。 |
| **P2** | **会话混乱，无统一管理层**：会话靠人工命名，Codex 窗口随意开启且不与任务绑定，日久繁乱且难以复用。 |
| **P3** | **通信能力过于基础**：仅支持类似 Steer 的直接窗口发消息，容易打断正在执行的工具调用，缺乏结构化协作原语。 |
| **P4** | **缺乏可审计性**：无法回溯何时哪个 Agent 给哪个 Agent 发了什么消息，历史散落在各机器客户端中。 |
| **P5** | **会话隔离但缺乏共享**：关键执行轨迹难以跨会话/跨机器复用，无法节省人工转述背景的成本，且人工命名负担重。 |
| **P6** | **实验监控与代码改动观测缺失 + 注意力碎片化**：多智能体并行时，缺乏统一的改动观测机制，人类不得不在多个窗口间频繁跳转。|
| **P7** | **缺乏团队记忆/经验库与统一 Skill 库**：各机器上的 Codex 配置与 Skill 漂移不一致，踩过的坑无法跨会话沉淀。 |

---

## 3. 产品形态矩阵（1 Core + 4 Surfaces）

Muho 采用“**统一控制面内核 + 四种触达形态**”的产品策略，兼顾极客零迁移接入与人类注意力聚焦：

| 形态 | 定位与目标受众 | 推出阶段 | 核心能力 |
| :--- | :--- | :--- | :--- |
| **1. Web 工作台**（后续可封装 Desktop） | 用户的**交互式 UI 入口与单一注意力聚焦点** | **第一阶段** | 交互式向导初始化、Mission管理视图、每个Mission为一个单独的多智能体控制台、支持查看每个具体的hc窗口、支持展示hc窗口之间的拓扑关系树、支持内嵌看板视图（即任务认领模式）、支持查看每个窗口的Agent改动审查、支持审查Agent之间的通信记录 |
| **2. CLI 工具**（`muho`） | **自然语言 → Agent 调用入口** & 脚本自动化运维 | **第一阶段** | 支持用户用自然语言向 Agent 描述需求，由 Agent 调用 `muho` CLI 完成 `.muho/` 控制树与 `mission.yaml` 的初始化、拓扑对齐、会话生命周期管理与状态查询（具体子命令命名于详细设计阶段确定）。 |
| **3. Harness 插件**（Codex / Claude / AGY / Pi） | 让 Agent 自身与重度 CLI 用户直接驱动跨机协同 | **后续扩展** | 打包为标准 `SKILL.md` + 中心 MCP Server 配置 + 生命周期 Hooks，使原生 Agent 天然拥有读写任务表、发异步信箱、跨机委托、查团队记忆与反查历史轨迹的能力。 |
| **4. Herdr 原生插件**（`herdr-plugin.toml`） | 存量 Herdr 终端用户的零迁移入口 | **后续扩展** | 嵌入 Herdr 侧边栏与快捷键，提供 Mission 视图、自动命名打标、跨机 Inbox 汇总、受管 Task 一键 Spawn 与 Diff 批注。 |

---

## 4. 核心领域模型与 `.muho/` 本地控制树

### 4.1 领域对象
- **Mission**：一次需要协调多 Agent 的任务（可能跨机器）。例如，一次论文Rebuttal任务。一个 Mission 类似于一个项目，包含**项目背景与共用知识、跨机节点拓扑（`nodes`）、共享数据区（`shared/`）、团队规则、审计流程**等。
- **Node（拓扑节点，含智能体节点与纯终端节点）**：Mission 拓扑中的最小基本单元。**每个 Node 唯一对应一个 `hc` 窗口坐标 `(machine, space, tag, pane_id)`，并至多挂载 1 个 Agent**：
  - 当挂载 `agent` 时，为**智能体节点（Agent Node）**，与唯一的 Agent Session 严格 1:1 绑定（关闭或重建后通过原生 `--resume` 恢复同一 Session），是任务认领、跨机通信与改动审查的主体；
  - 当不挂载 `agent`（`agent: null`）时，为**纯 Terminal 节点**（如专门用于跑长耗时训练脚本、看日志、当 `tmux` 使用的实验容器窗口），同样纳入拓扑树与 Web 工作台统一查看。
- **Topology（动态可变的跨机节点树 / Node Tree）**：静态结构本质上是由 Mission 下全部 **Node** 通过 `parent` 指针构成的**跨机树形层级（允许多个 `parent: null` 根节点构成森林）**，直接对应 Herdr 的父子窗口关系与默认汇报路径；节点间的横向协作在运行期按需通信，无需在 `mission.yaml` 中预设复杂网状连线（不同机器可各自拥有独立的 `hc.space`）。**节点树在 Mission 执行过程中支持随时动态增删改，但必须确保 `mission.yaml` 与实际 `hc-core` 的运行状态保持一致**（通过 Reconcile 机制同步校验与对齐）。
- **Shared（共享区）**：`shared/` 是一个 Mission 下所有智能体均可访问的共享数据、资料与状态空间。Muho **不强加固定业务子目录**，内部结构完全由用户按具体 Mission 自行设计；系统至少内置一个 **`kanban/`**（支撑内嵌任务看板与任务认领模式，字段可按需定制，具体存储实现待详细设计阶段确定）。
- **Event Ledger**：中心化 Append-Only 审计账本（SQLite + JSONL），记录所有智能体节点之间的通信记录、委托、共享区变更、拓扑变更、状态变迁、审批与产物提交。

### 4.2 极简 `.muho/` 本地控制树

1 个 Mission = 1 个清晰目录；只存放共享控制面小文件与账本，绝不克隆或 FUSE 挂载远端业务大目录：

```text
.muho/
├── AGENTS.md                       # Muho 全局行为规范（告知 Agent 处于 Muho 体系下的通用工作原则，无需在每个 Mission 重复说明）
├── skills/                         # 全局共用 Skill 库（自动同步到所有节点）
│   └── muho/                       #   内置全局 Muho Skill（第一版核心打磨：如何感知全局信息、使用 shared/kanban 与跨机协作）
└── missions/
    └── <mission-id>/
        ├── mission.yaml            # 项目背景、共用知识引用、跨机 Agent 拓扑（与 hc-core 保持一致）
        ├── AGENTS.md               # 本 Mission 专属业务规则与沉淀经验（不重复写 Muho 通用协议）
        ├── skills/                 # 本 Mission 专属 Skill
        ├── sessions/               # 各机器原生会话 JSONL 增量镜像，Agent可自行通过session_id阅读。
        └── shared/                 # 共享区：所有 Agent 可访问的数据、资料与状态（用户可自由组织结构）
            ├── kanban/             # 内置默认看板数据（支撑任务认领模式，字段可定制，具体实现待设计阶段定）
            └── ...                 # 其他资料、状态与产出由用户按业务自行设计（如论文场景可自建 reviews/、artifacts/ 等）
```

### 4.3 `mission.yaml` 结构草案（以论文Rebuttal为例）

```yaml
version: 1
mission:
  id: icse27-rebuttal
  name: "my-icse27-rebuttal"
  background: |
    完成ICSE2027的Rebuttal，最大化论文被接受的概率。
    论文的名字是：xxx，编号是：xxxx，overleaf链接是xxx。
  knowledge:                      # 可选：集中声明共享参考资料/上下文位置（避免 Agent 自己四处查找；AGENTS.md 自动生效无需在此声明）
    - name: "审稿评分与意见全文"
      location: shared/reviews/
    - name: "Overleaf 论文链接"
      location: "https://www.overleaf.com/project/xxxx"
    - name: "实验代码 GitHub 仓库"
      location: "https://github.com/org/icse27-code"
    - name: "参考论文目录"
      location: ~/papers/references/

# 扁平化的跨机拓扑节点列表（通过 parent 直接构成拓扑树；动态可改，Muho 负责与 hc-core 实际运行态保持一致）
# 每个 Node 唯一对应一个 hc 窗口坐标 (machine, space, tag, pane_id)，至多挂载 1 个 Agent（也可为纯 Terminal 节点）
nodes:
  - id: writer
    description: "本机论文写作节点（专心论文修订与 Rebuttal 撰写）"
    parent: null                  # 根节点 1（允许多个根节点构成森林；human 由 hc 原生 need_human 状态承载，不单独抽象节点）
    hc:
      machine: local              # 所在 hc-core 机器
      space: icse27-rebuttal      # 该机器上的 Herdr space（不同机器各自独立）
      tag: writing
      pane_id: null               # 运行期由 Muho 与 hc-core 同步维护，保持一致
    workspace:
      path: ~/papers/icse27-rebuttal
      description: "论文 LaTeX 原文、源码备份与 rebuttal.md"
    agent:                        # 可选：0 或 1 个 Agent（1:1 绑定 Session）
      client: codex               # Harness 类型: codex / claude / agy / pi
      session_id: null            # 1:1 绑定的 Harness 原生会话 ID
      role: "负责论文修订与 Rebuttal 撰写，在用户确认后编写并验收后更新看板"
      config:
        model: gemini-4-neno
        effort: high

  - id: exp_manager
    description: "实验总管节点（对接看板、调度并行实验、迭代决策与结果核验）"
    parent: null                  # 根节点 2：与 writer 平级隔离，专注实验管理
    hc:
      machine: local              # 也可部署在 machine-1
      space: icse27-rebuttal
      tag: exp-mgmt
      pane_id: null
    workspace:
      path: ~/papers/icse27-rebuttal
      description: "统筹实验计划、跟踪进度并同步看板与共享区结论"
    agent:
      client: codex
      session_id: null
      role: "接收用户实验目标，分派并行 executor 执行并按需指派 verifier 验证指导，完成后更新看板并通知 writer"

  - id: exp_executor_r2
    description: "远端 R2 消融实验执行节点"
    parent: exp_manager           # 父节点为 exp_manager，构成多层级节点树
    hc:
      machine: gpu1.tailnet
      space: icse27-rebuttal      # 远端机器上的 space
      tag: exp-r2
      pane_id: null
    workspace:
      path: /data/work/icse27-code
      isolation: git-worktree     # 按需选用: none / git-worktree
      description: "论文实验代码主仓库"
    agent:
      client: codex
      session_id: null
      role: "负责 R2 核心消融实验代码修改与运行，定期向 exp_manager 回传进度"

  - id: exp_runner_r2
    description: "R2 消融训练纯终端节点（当 tmux 跑训练脚本与实时看日志）"
    parent: exp_executor_r2       # 挂在 executor 下的纯 Terminal 子节点
    hc:
      machine: gpu1.tailnet
      space: icse27-rebuttal
      tag: exp-r2
      pane_id: null
    workspace:
      path: /data/work/icse27-code
      description: "与 exp_executor_r2 共用的实验目录"
    agent: null                   # 纯 Terminal 节点，不运行 Agent

  - id: exp_executor_r3
    description: "远端 R3 长序列推理延迟与显存评测执行节点"
    parent: exp_manager
    hc:
      machine: gpu1.tailnet
      space: icse27-rebuttal
      tag: exp-r3
      pane_id: null
    workspace:
      path: /data/work/icse27-code
      isolation: git-worktree     # 按需选用: none / git-worktree
      description: "论文实验代码主仓库"
    agent:
      client: codex
      session_id: null
      role: "负责 R3 长序列推理延迟与显存评测，定期向 exp_manager 回传进度"

  - id: exp_verifier
    description: "远端实验验证与指导节点（按需由 exp_manager 派发）"
    parent: exp_manager           # 独立校验子节点
    hc:
      machine: gpu1.tailnet
      space: icse27-rebuttal
      tag: verify
      pane_id: null
    workspace:
      path: /data/work/icse27-code
      description: "核查实验代码改动、运行日志与结果产出"
    agent:
      client: codex
      session_id: null
      role: "验证 executor 实验结果是否正确、总结执行是否符合预期并提出指导建议"

shared:
  dir: shared                     # 所有 Agent 可访问的共享区；内置 kanban/，其余子目录与数据结构由用户自行设计
```

> **拓扑一致性保障（Topology Reconcile）**：
> - **声明驱动**：用户或 Agent 修改 `mission.yaml`（如新增一个实验 Agent 或新增 `machine-2`）后，通过 `muho` CLI 触发对齐或在 Web 工作台确认，Muho 自动调用 `hc-core` 创建/调整对应 Pane 并回填 `hc_pane_id`。
> - **状态校验**：当 `hc-core` 侧受管 Pane 意外退出或通过控制面增删会话时，Muho 自动校验并同步状态，若检测到配置与运行态漂移则显式提示并提供一键对齐（Reconcile）。

### 4.4 mission级`AGENTS.md`例子

```md
## 论文修订规则
1. 修订分为两个阶段，首先使用`\draft{}`包裹所有修订。当用户同意接受后，将`\draft{}`改成`\major{}`
2. Response Letter内的论文修订内容必须与论文修订版文件夹中保持一致。
```

---

## 5. 功能需求详述（Functional Requirements）

### FR-01：Mission 初始化、动态拓扑与 Node 1:1 生命周期管理（解决 P1、P2）
- **优先级**：P0
- **需求描述**：
  1. **双入口统一初始化**：支持两种入口，底层共用同一套 `.muho/` 控制树与 `mission.yaml` 生成逻辑：
     - **CLI 入口（自然语言 → Agent 驱动）**：用户用自然语言向外部通用 Agent（扮演与 Web UI 平级的外部控制面操作者 / Bootstrap 角色，不作为 Mission 内部特殊对象）描述需求，由其调用 `muho` CLI 初始化 `.muho/missions/<id>/` 与 `mission.yaml`；
     - **Web 工作台入口（交互式 UI 驱动）**：用户通过 Web 工作台的初始化向导创建与编辑 Mission。
  2. **动态拓扑与 `hc-core` 一致性（Reconcile）**：支持在 Mission 执行期间随时增删改扁平 `nodes` 列表（含父子 `parent` 关系）；修改 `mission.yaml` 或通过控制面操作后，自动与 `hc-core` 实际运行态对齐并回填 `pane_id`；若检测到 `hc-core` 侧漂移（如 Pane 意外退出），显式提示并提供一键对齐。
  3. **Node 1:1 托管与可复用生命周期**：
     - 每个受管 `Node` 唯一绑定一个 `hc` 窗口坐标 `(machine, space, tag, pane_id)` 与 `workspace`（可选自动创建 `git worktree` 隔离）；依据节点名称与职责自动命名 Pane 并设置 `space`/`tag`，消除人工命名负担。
     - 挂载 `agent` 时为**智能体节点**，与 Harness 原生 `session_id` 严格 1:1 绑定；窗口关闭或断网重启后，支持一键在原 `(machine, space, tag)` 坐标重建 Pane 并通过原生 `--resume` 恢复原会话。
     - `agent: null` 时为**纯 Terminal 节点**（如跑训练脚本、看日志的容器窗口），同样纳入拓扑树与控制台统一查看。
  4. **低成本上下文对齐**：受管节点启动或唤醒后，无需人工反复复述即可获取当前 Mission 上下文与自身定位（具体采用轻量指针 + 全局 Muho Skill 按需读取，还是预注入索引头，于详细设计阶段确定；节点硬件/Conda 环境由 Agent 经 `hc` 实时探测，不静态写死）。
- **验收标准**：在 `local` 与 `machine-1` 拉起新 Codex 节点，无需人工输入背景提示即可准确掌握论文/代码路径与分工；中途新增实验 Agent 或纯 Terminal 子节点时，`mission.yaml` 与 `hc-core` 保持一致；关闭远端 Pane 后可一键恢复原 Codex 会话。

### FR-02：`shared/` 共享区与内置 `kanban/`（替代飞书多维表格，解决 P2、P6）
- **优先级**：P0
- **需求描述**：
  1. **开放自由的 `shared/` 空间**：`shared/` 表达“同一 Mission 下所有 Agent 均可访问的共享数据、资料与状态”，框架不强加固定的业务子目录，内部文件与目录结构完全由用户/Agent 按项目自行设计。
  2. **内置可定制的 `kanban/`**：系统至少内置 `shared/kanban/` 模块，支撑 Web 工作台的**内嵌看板视图（任务认领模式）**；提供默认基础字段（如标题、状态、优先级、认领节点等），支持用户按业务自由增删改字段（如 Rebuttal 场景增加“所属审稿人”维度）。底层存储与同步实现留待详细设计阶段确定。
  3. **人机共用**：Web 工作台内嵌展示 `kanban/` 视图并支持交互编辑；各智能体节点通过统一接口认领任务、更新状态并关联共享区产出。
- **验收标准**：用户可在 `shared/` 下自由组织业务资料并在 `kanban/` 扩展字段；远端实验节点认领并完成任务后，Web 工作台内嵌看板实时更新，无需人工手动同步。

### FR-03：基于 `hc` 的统一跨机通信机制（解决 P3）
- **优先级**：P0
- **需求描述**：在底层 `hc` 通信之上封装一个**统一的通信 MCP Server**（所有通信强制经此通道并自动落盘审计），提供两个核心通信原语，配合 `shared/` 共享区与三条协作原则（写入全局 Muho Skill）实现有序协作：
  1. **消息发送（状态感知投递，统一异步与 Steer）**：
     - **默认不打断模式**：Server 经 `hc` 感知目标窗口状态——若对方处于 `idle`/`done` 则直接投递唤醒；若对方正在 `working` 则暂存待收队列，待其空闲后自动投递（或由对方主动拉取），避免粗暴打断正在执行的工具调用。
     - **紧急 Steer 模式**：允许在人类插话、交互确认或紧急纠偏时跳过队列，直接经 `hc` 注入目标窗口。
  2. **节点级委托（Node-Level Handoff & 自动订阅）**：支持一个智能体节点发起同机或跨机委托，由控制面经 `hc-core` 创建（或复用）子 `Node`（自动设置 `parent` 并同步写入 `mission.yaml`、可选创建 Worktree 隔离），同时自动建立父节点对该子节点完成/阻塞通知的订阅关系。
  3. **极简协作原则（约束发信时机，避免无效广播）**：
     - **纵向汇报为主（发给 `parent`）**：子任务完成、遇阻需超出权限决策、或出现关键阶段性发现时，默认向 `parent` 汇报（无 `parent` 则冒泡至用户 Priority Inbox）。
     - **横向协作按需（发给其他节点）**：仅在存在明确横向依赖时按节点 ID 直连沟通，禁止无意义群聊广播。
     - **公共状态入 `shared/`**：多人共用的任务状态、结论与产物直接写入 `shared/`（含 `kanban/`），不靠传话。
- **验收标准**：`local` 写作节点可跨机委托 `machine-1` 拉起实验子节点并自动接收其完工/阻塞通知；双方通信全部经统一 MCP Server 落盘可审计，且未发生打断远端运行中命令的误注入。

### FR-04：全链路审计账本与跨机会话镜像/共享（解决 P4、P5）
- **优先级**：P0（审计账本与 `sessions/` 增量镜像为 P0；摘要蒸馏与原生 Fork 封装为 P1）
- **需求描述**：
  1. **中心化事件账本（Event Ledger）**：所有跨机信箱、任务认领/变更、结构化委托、拓扑变更及经由控制面触发的 `hc-core` 操作，均以不可变事件写入中央 SQLite + JSONL 账本，支持按时间、节点、通信双方回溯审计。
  2. **跨机会话增量镜像与按需阅读（解决 P5）**：各节点轻量 Collector 基于 **byte-offset 断点续传**，将本地 Harness 原生 `*.jsonl` 会话日志增量镜像至 `.muho/missions/<id>/sessions/`；保持不同节点上下文纯净隔离的同时，其他 Agent 可直接按 `session_id` 按需阅读历史轨迹，避免人工复述过程。
  3. **进阶轨迹共享（P1）**：支持同机原生 Session Fork 封装，以及自动蒸馏会话摘要（`*.digest.md`）与按需轨迹问答，避免长日志直接污染上下文。
- **验收标准**：可在 Web 工作台完整审查节点间所有通信与委托记录；`local` 写作节点可直接按 `session_id` 查阅 `machine-1` 实验节点的执行记录，无需用户手工转述。

### FR-05：Web 工作台与多智能体控制台（解决 P4、P6）
- **优先级**：P0（以下 1–5 项为 P0；第 6 项实验监控面板为 P1 增强）
- **需求描述**：
  1. **Mission 管理视图与独立控制台**：提供顶层 Mission 管理视图与交互式初始化向导；进入任一 Mission 即为独立的多智能体控制台，作为用户的单一注意力聚焦点。
  2. **`hc` 窗口查看与拓扑关系树**：支持直接查看每个节点（含智能体节点与纯 Terminal 节点）对应的具体 `hc` 窗口，并以可视化**拓扑关系树**展示各 `hc` 窗口之间的跨机归属与父子层级关系。
  3. **内嵌看板视图（任务认领模式）**：在控制台中内嵌 `shared/kanban/` 看板，支持用户指派或智能体节点主动认领任务，实时联动节点运行状态。
  4. **单窗口 Agent 改动审查**：选中任一智能体节点/窗口时，由 Server 经 `hc` 按需实时拉取目标节点的 `git diff`（非 Git 目录支持轻量 Shadow Git），支持按最新一轮 / 全量范围查看，并支持批注一键发回对应 `hc` 窗口。
  5. **通信记录审查与 Priority Inbox**：内置通信审查面板，集中查看节点间经统一通信 MCP Server 产生的消息、委托与紧急 Steer 记录；提供 Priority Inbox 聚合 `hc-core` 状态流（`blocked` / `awaiting_input` / `done` / `error`）与异常告警，仅将需用户决策的事项置顶为快捷处理卡片，回复后经 `hc-core` 回注对应窗口。
- **验收标准**：同时运行 `local` 写作节点与 `machine-1` 多个实验/纯终端节点时，用户停留在一个 Mission 控制台内即可查看拓扑树、切看任意 `hc` 窗口、通过内嵌看板跟踪认领进度、审查单窗口代码改动与节点间通信记录，并处理阻塞告警。

### FR-06：全局 Muho Skill、团队记忆与跨机配置零漂移同步（解决 P7）
- **优先级**：P0（全局 Muho Skill 与跨机 Skill/配置同步为 P0；自动经验蒸馏与混合检索为 P1）
- **需求描述**：
  1. **内置全局 Muho Skill 与 `.muho/AGENTS.md`（第一版核心打磨）**：在 `.muho/` 顶层维护系统级协议，随节点同步自动下发给所有受管 Agent，明确告知 Agent 正运行在 Muho 体系内、如何读取 `mission.yaml` 与拓扑、如何使用 `shared/kanban/` 与通信机制及查阅 `sessions/`；彻底解耦系统规范与单个 Mission 的 `AGENTS.md` 业务规则。
  2. **跨机 Skill & 配置零漂移**：以 `.muho/skills/` 与 `.muho/missions/<id>/skills/` 为唯一权威源，按目标节点 Harness 类型原子下发（Codex 通过隔离 `CODEX_HOME` 或工作区 `.agents/skills`，不污染宿主全局配置；Claude/Pi/AGY 同步至对应标准目录）。
  3. **中心化 MCP Gateway**：共享工具与第三方 API Key 统一托管在中心控制面 MCP 网关，远端节点仅配置网关地址，杜绝密钥与本地配置散落漂移。
  4. **分层团队记忆与防投毒治理**：静态规则与经验沉淀在 Mission 级 `AGENTS.md`（用户可直接审阅编辑）；P1 阶段支持任务结束自动提炼原子化经验候选，经用户在 Inbox 确认后入库并提供混合检索。
- **验收标准**：新拉起任意机器上的 Codex 时，无需在 Mission `AGENTS.md` 中重复解释 Muho 规则即可按规范工作与协作；中心更新 Skill 或团队规则后，下次派发自动同步生效。

---

## 6. 基准端到端验收场景：论文 Rebuttal（`icse27-rebuttal`）

以真实 ICSE 2027 论文 Rebuttal 冲刺作为第一阶段（Milestone 1）的核心 E2E 集成验收用例：

### 前置拓扑（双根节点森林：写作与实验管理彻底隔离）
- **`writer`（`local` 根节点）**：负责论文修订与 Rebuttal 编写，上下文纯净，不掺杂实验调试细节。
- **`exp_manager`（实验总管根节点）**：对接 `shared/kanban/`，负责下发并行实验给 `exp_executor_r2` / `exp_executor_r3`（按需选用 `git-worktree`，其下可挂纯 Terminal 节点 `exp_runner_*` 跑训练与看日志），并在必要时派发 `exp_verifier` 验证与指导。
- **用户参与机制**：由于 `hc-core` 天然支持 `need_human`（等待人工输入/确认）状态，**不单独抽象 `human` 节点**；任意节点需要用户拍板、反馈或验收时，直接进入 `need_human` 状态并冒泡至 Web 工作台 Priority Inbox。

### 端到端验收流程

1. **Mission 初始化与看板就绪（验证 FR-01 / FR-02 / FR-06）**
   - **动作**：用户在任意客户端用自然语言指示外部通用 Agent 调用 `muho` CLI 初始化 `icse27-rebuttal`（或通过 Web 工作台向导创建），将审稿意见放入 `shared/`，在 `mission.yaml` 声明初始根节点 `writer` 与 `exp_manager`，并在内置 `shared/kanban/` 中建立初始任务卡片（此时实验均未开始）。
   - **验收**：生成标准 `.muho/missions/icse27-rebuttal/` 控制树；`hc-core` 自动创建对应窗口并回填 `pane_id` 与 `session_id`；两节点依托全局 Muho Skill 无需人工复述即可掌握项目背景、修订规则（如 `\draft{}` / `\major{}`）与共享参考位置。

2. **下发并行实验与多级节点树扩展（验证 FR-01 / FR-03 / FR-05）**
   - **动作**：用户在 `exp_manager` 下发实验需求；`exp_manager` 通过统一通信 MCP 并行委托 `exp_executor_r2` 与 `exp_executor_r3`（`parent: exp_manager`）在 `machine-1` 同时推进两个可并行的实验；`exp_executor_r2` 在自身之下挂载纯 Terminal 子节点 `exp_runner_r2` 挂起训练与看日志。
   - **验收**：`mission.yaml` 与 `hc-core` 实时对齐；控制面自动同步全局 Muho Skill 与项目 `AGENTS.md`（按需启用 `git-worktree`）；Web 工作台节点树清晰展示 `writer` 与 `exp_manager → exp_executor_r2 → exp_runner_r2` / `exp_executor_r3`，点击任意节点均可直接查看对应 `hc` 窗口。

3. **阶段进度回传与 Verifier 验证指导（验证 FR-03 / FR-04 / FR-05）**
   - **动作**：两个执行节点在关键里程碑向 `exp_manager` 回传实验进度；必要时 `exp_manager` 派发 `exp_verifier` 独立检查执行节点的代码改动、运行日志（可按 `session_id` 查阅 `.muho/.../sessions/` 镜像）与实验结果是否正确，并向 `exp_manager` 汇报验证总结与指导建议。
   - **验收**：`exp_manager` 随时掌握并行实验的真实进展与可信度，避免盲信单一执行节点的输出。

4. **实验迭代与 `need_human` 反馈闭环（验证 FR-03 / FR-05）**
   - **动作**：若发现实验结果不如意或遇到异常（如 CUDA OOM），`exp_manager` 思考迭代策略；当涉及实验口径或需用户决策时，节点进入 `need_human` 状态并冒泡至 Web 工作台 Priority Inbox；用户在控制台审阅对应窗口的代码 Diff 与进展并给出反馈，驱动继续迭代直至实验满意。
   - **验收**：用户全程停留在单个 Mission 控制台即可完成改动审查、策略拍板与经验沉淀（如将避坑规则写入项目 `AGENTS.md`），无需切终端轮询。

5. **实验收口、通知写作与用户验收闭环（验证 FR-02 / FR-03 / FR-05）**
   - **动作**：实验满意后，`exp_manager` 更新 `shared/kanban/` 记录实验完成并将结论写入 `shared/`，同时通过统一通信 MCP 横向通知 `writer` 可以开始编写该部分内容；`writer` 收到通知后先向用户确认编写方案（触发 `need_human`），用户确认没问题后 `writer` 完成 `rebuttal.md` 与论文修订；用户验收通过后指示 `writer` 更新 `shared/kanban/` 写作卡状态。
   - **验收**：若 `writer` 收到通知时正处于 `working`，消息自动排队待其空闲后经 `hc` 投递，绝不打断当前工具调用；看板状态随实验完成与写作验收准确闭环。

6. **断线复活与全链路审计（验证 FR-01 / FR-04 / FR-05）**
   - **动作**：模拟关闭 `exp_executor_r2` 的远端 `hc` 窗口并在 Web 工作台点击“恢复会话”；随后在工作台打开通信审查面板。
   - **验收**：远端节点在原 `(machine, space, tag)` 坐标一键重建并 `--resume` 原 Codex 会话；Web 工作台可完整回溯 `exp_manager ↔ exp_executor ↔ exp_verifier` 纵向协作、`exp_manager → writer` 横向通知以及各窗口代码变更的全部记录。

---

## 7. 里程碑规划与非目标（Non-Goals）

### 7.1 分阶段里程碑
| 阶段 | 核心交付 | 闭环目标 |
| :--- | :--- | :--- |
| **Milestone 1：Web 工作台 + 核心外层能力 + CLI** | 1. `.muho/` 控制树、`mission.yaml` 生成与拓扑 Reconcile 引擎、双入口初始化（供 Agent 调用的 `muho` CLI + Web 工作台初始化向导）<br>2. **内置全局 Muho Skill 与全局 `AGENTS.md` 打磨**（确保各节点 Agent 理解 Muho 体系、全局信息与协作原则）<br>3. 控制面内核：SQLite 账本（Agent Nodes / Mailbox / Events）、`shared/` 与内置 `kanban/`、内置 Streamable HTTP MCP、轻量小文件与 `sessions/*.jsonl` 同步<br>4. `hc-core` 跨机桥接：受管 Spawn / 自动命名 / Worktree / Resume / Steer / Skill 与配置零漂移下发<br>5. **Web 工作台**：Mission 管理视图 + 每个 Mission 独立的多智能体控制台（查看具体 `hc` 窗口、`hc` 窗口拓扑关系树、内嵌 `kanban/` 看板与任务认领模式、单窗口 Agent 改动审查、Agent 间通信记录审查、Priority Inbox） | 一次性解决 **P1、P2、P3、P4、P6、P7**；通过 Web 工作台 + CLI 跑通论文 Rebuttal 完整闭环，实现用户单一注意力聚焦点 |
| **Milestone 2：深度轨迹共享与团队经验沉淀** | 1. `sessions/*.digest.md` 自动蒸馏与 `ask_session` 跨机轨迹反查<br>2. 同机原生 Fork 封装<br>3. 后台团队经验自动提炼确认入库与混合检索 MCP、增强型实验对比图表 | 彻底补齐 **P5** 与跨任务长期记忆复用能力 |
| **Milestone 3：插件生态自然延展** | 1. 基于稳定内核打包 **Harness 插件**（Codex / Claude Code / AGY / Pi 的 Skill + MCP + Hooks）<br>2. 打包 **Herdr 原生插件**（`herdr-plugin.toml`）<br>3. 按需封装独立 Desktop 端 | 自然延展完成 **1 Core + 4 Surfaces** 完整产品生态 |

### 7.2 明确的非目标（Non-Goals）
- 不自研底层 LLM Agent Loop 或替代 Codex / Claude Code / AGY / Pi。
- 不重写 Herdr（`hc-core`）的 PTY 复用与终端渲染引擎。
- 不实现跨机全量文件系统的双向 FUSE 挂载。
- 不在首版支持多人 SaaS 云端多租户协同。

### 7.3 待详细设计阶段重点攻关的议题
1. **如何可靠确保 Agent 严格按照 Muho 原则工作与通信**：仅靠 Prompt/Skill 软引导在长上下文下可能发生遗忘或绕过（例如私自直接向其他窗口发消息、忘记更新看板或忽略信箱），需在详细设计阶段结合全局 Muho Skill、Harness 生命周期 Hooks、MCP 工具引导与偏离检测机制形成可靠的约束闭环。
2. **`shared/kanban/` 的具体存储、并发写入与双向同步实现**：确定文件形态（Markdown/YAML/JSONL）与 SQLite 索引的权威关系及冲突处理。
3. **`muho` CLI 子命令体系与交互协议**：确定面向 Agent 自然语言调用的精简 CLI 接口设计与机器可读输出格式。