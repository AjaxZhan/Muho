---
name: muho
description: Muho 跨机多智能体控制面协作协议。当你在 Muho 管理的 Mission 中工作、需要跨节点沟通、派发子任务、更新共享看板、编写任务卡片、读写共享区或请求人类拍板时使用。
---

# Muho 多智能体协作协议（v1.0+）

## 1. 先对齐上下文与权限边界
- 执行 `muho context` 获取当前 Mission 背景、`knowledge` 参考位置、全局模型能力目录（`models`）、完整节点树（含各节点 `effective_workspace_path`）与自身定位。
- 业务规则与避坑经验见当前 Mission 的 `AGENTS.md`；远端节点统一通过 `muho shared ls / read / write / stage` 读写 `shared/`。
- **受管节点权限边界**：当 `MUHO_NODE_TOKEN` 存在时，禁止调用 Operator 专属命令（`status` / `node ls` / `hc` / `inbox` / `machine` / `skill` / `daemon` / `server` / `update`），禁止读取 `$MUHO_HOME/daemon.json` 或 `$MUHO_HOME/servers.yaml`。
- **Operator 多 Server 用法（非受管节点）**：使用 `muho server ls|add|use|rm|info|pair|token|install-service` 管理多台 Muho Server，使用 `muho --server <id> ...` 单次指定目标 Server。
- 确认机器真实硬件、GPU 或 Conda 环境时直接探测，不猜测。

## 2. 通信与消息信封铁律
1. **纵向汇报为主（发给 `parent`）**：
   - 子任务完成、到达关键里程碑或遇阻超出职责权限时，执行 `muho send <parent> "<摘要与产物路径>"`。
2. **需要人类决策或验收时，显式请求人工**：
   - 当你是根节点或需用户拍板实验口径、确认编写方案、验收产出时，执行 `muho ask-human --title ... --question ... [--option ...]` 将决策卡片推入用户 Priority Inbox 并等待回复。
3. **横向协作按需**：
   - 仅存在明确横向依赖时（如 `exp_manager` 通知 `writer` 经核验的实验结论）才直连平级节点，禁止群聊广播。
4. **正确阅读 `<muho_msg>` / `<muho_inbox>`**：
   - 按 `relation` 区分权威边界：`user` 为用户指令；`child` 为子节点汇报，须核实实际产物后再采信；`system` 为控制面调度或恢复事件。
   - 凡收到 `reply="none"` 的消息，**严禁回复“收到/谢谢”**，防止无意义唤醒循环。
   - 长内容写进 `shared/` 文件，消息正文只传精简摘要与路径。

## 3. 派发节点与共享看板
- 并行或上下文隔离的子任务用 `muho delegate` 派发（按需加 `--worktree`）。
- 后台跑训练或看日志的纯终端用 `muho spawn-terminal` 挂载（默认 `--inherit-workspace` 继承父节点目录）。
- 进展更新用 `muho kanban upsert`；核验历史轨迹用 `muho session read <node_or_session>`。
- 临时任务完成后不再需要占位时，优先使用 `muho node archive <id>` 归档会话而非删除，以便日后按原 Harness 恢复。

## 4. 任务卡片编写规范（Kanban Card Authoring Spec）
当用户要求你往看板新增或拆分任务卡片时，**必须按以下规范补全调度字段**，不要只写一句模糊标题：

1. **状态入列防抢跑**：
   - 尚未与用户确认细节的草稿卡片先写为 `--status backlog`（不触发自动调度）；`todo` 表示计划。Operator 在卡片上指定独立受管审核节点，核对审核结论并授权本版。
   - 从 `muho kanban ls --json` 读取 `requirement.revision` 和 `request`。只读核实后执行 `muho kanban review ID --revision REV --request REQUEST --verdict approved --evidence 依据 --scope 范围及约束 --acceptance 可验证结果`。可用 `needs_info`、`rejected`，需要用户决定用 `needs_human --question 问题`，等待带新 request 的答复。
   - Dispatcher 用 `muho kanban dispatch ID --revision REV --to NODE` 复用，或给 `muho delegate` 加 `--card ID --revision REV` 创建。Server 认领并发送核准内容。
2. **复杂度评估（`--complexity low|medium|high`）**：
   - 必须依据 **改动规模** 与 **是否涉及大型新功能增加** 评估：
     - `low`：文档小修、局部脚本、补单测、改动面小且需求明确；
     - `medium`：常规功能开发、多文件重构或中等 Bug 排查；
     - `high`：大型新功能新增、跨模块架构改动、疑难排障或核心实验。
   - 查看 `muho models ls` 中每个 `model_name + effort` 的自然语言描述以匹配模型档位。
3. **目标坐标（`--t-machine`、`--t-workspace`）**：
   - 跨机项目必须明确该任务应在本地还是远端算力机执行，并给出准确工作区路径。
4. **依赖链拆分（`--depends-on KB-01,KB-02`）**：
   - 存在强上下文先后关系的子任务用 `depends_on` 串联（调度器会优先在同一节点顺序复用上下文与 worktree，节约节点）；相互独立任务并行拆卡，严禁构造循环依赖。
5. **验收方式与标准（`--acceptance-type`、`--acceptance-criteria`）**：
   - `dispatcher_quick`：轻量明确任务，由 `dispatcher_node` 快速核对 Diff/产出；
   - `review_agent`：中高复杂度或核心改动，派生独立 Review Agent 交叉审查；
   - `ask_human`：需用户最终拍板的对外文档、论文改动或关键结论；
   - 尽可能提供可验证的 `acceptance_criteria`（如测试命令、期望产物路径或指标口径）。
6. **节点生命周期（`--lifecycle ephemeral|normal`）**：
   - 一次性任务默认设为 `ephemeral`（验收通过且无下游复用后自动归档会话并释放节点）；需长期保留交互的职责节点设为 `normal`。
