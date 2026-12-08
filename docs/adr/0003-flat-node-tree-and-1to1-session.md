---
status: accepted
date: 2026-12-08
version: v1.0
---

# ADR-0003: 采用扁平 `nodes` 节点树、1:1 Session 绑定并原生支持纯 Terminal 节点

多台物理机各自拥有独立的 Herdr `space`，且科研/工程场景中除智能体窗口外还大量存在仅用于跑训练与看日志的纯终端窗口。我们决定在 `mission.yaml` 中取消 `machine → workspace → agent` 多层嵌套与全局单 `space` 假设，改用扁平的 `nodes` 列表：每个 `Node` 唯一对应一个 `hc` 坐标 `(machine, space, tag, address)`，至多挂载 1 个 Agent（与原生 `session_id` 严格 1:1 绑定；`agent: null` 即为纯 Terminal 节点），节点间通过 `parent` 构成跨机树/森林。

## Considered Options
- **静态网状图（DAG / Edges）+ 单独抽象 `human` 节点**：增加配置复杂度；而 `hc-core` 原生具备 `blocked`/`need_human` 状态，横向协作在运行期按需发消息并在审计面板展示即可。
- **扁平 `nodes` + `parent` 树（采纳）**：配置极简，直接映射 `hc` 窗口与 Web 工作台拓扑树，天然覆盖纯终端容器与多根节点隔离（如 `writer` 与 `exp_manager`）。

## Consequences
- 由于 `hc-core` 的原生 `Terminal.parent` 一经创建不可修改，Muho 将 `muho.parent` label 与 `mission.yaml`/SQLite 作为唯一逻辑树真值，启动子节点时一律设置 `outlive_parent: true`。
