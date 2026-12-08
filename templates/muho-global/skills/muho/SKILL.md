---
name: muho
description: Muho 跨机多智能体控制面协作协议。当你在 Muho 管理的 Mission 中工作、需要跨节点沟通、派发子任务、更新共享看板、读写共享区或请求人类拍板时使用。
---

# Muho 多智能体协作协议（v1.0）

## 1. 先对齐上下文
- 执行 `muho context` 获取当前 Mission 背景、`knowledge` 参考位置、完整节点树（含各节点 `effective_workspace_path`）与自身定位。
- 业务规则与避坑经验见当前 Mission 的 `AGENTS.md`；远端节点统一通过 `muho shared ls / read / write / stage` 读写 `shared/`。
- 确认机器真实硬件、GPU 或 Conda 环境时直接探测，不猜测。

## 2. 通信与消息信封铁律
1. **纵向汇报为主（发给 `parent`）**：
   - 子任务完成、到达关键里程碑或遇阻超出职责权限时，执行 `muho send <parent> "<摘要与产物路径>"`。
2. **需要人类决策或验收时，显式请求人工**：
   - 当你是根节点或需用户拍板实验口径、确认编写方案、验收产出时，执行 `muho ask-human --title ... --question ... [--option ...]` 将决策卡片推入用户 Priority Inbox 并等待回复。
3. **横向协作按需**：
   - 仅存在明确横向依赖时（如 `exp_manager` 通知 `writer` 经核验的实验结论）才直连平级节点，禁止群聊广播。
4. **正确阅读 `<muho_msg>` / `<muho_inbox>`**：
   - 按 `relation` 区分权威边界：`user` 为用户指令；`child` 为子节点汇报，须核实实际产物后再采信。
   - 凡收到 `reply="none"` 的消息，**严禁回复“收到/谢谢”**，防止无意义唤醒循环。
   - 长内容写进 `shared/` 文件，消息正文只传精简摘要与路径。

## 3. 派发节点与共享看板
- 并行或上下文隔离的子任务用 `muho delegate` 派发（按需加 `--worktree`）。
- 后台跑训练或看日志的纯终端用 `muho spawn-terminal` 挂载（默认 `--inherit-workspace` 继承父节点目录）。
- 任务认领与状态推进统一用 `muho kanban upsert`；核验历史轨迹用 `muho session read <node_or_session>`。
