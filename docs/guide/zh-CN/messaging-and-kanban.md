# 节点通信与看板

Muho 通过两套互补机制完成跨机器团队协作：面向定向指令与汇报的**状态感知投递（State-Aware Delivery）**，以及面向持久任务拆解与并发认领的**单卡单文件 DAG 看板（`shared/kanban/`）**。

## 原生 5 态生命周期与状态感知投递

Muho 直接继承 **`hc-core`** 原生终端状态，不另造一套平行状态机：

- **`idle`** — 空闲，可立即接收输入
- **`done`** — 上一回合已结束，等待下一条指令
- **`working`** — 正在推理或执行工具调用
- **`blocked`** — 停在原生交互弹窗（`permission`、`question` 或 `auth`）
- **`error`** — 出现运行错误

当 Operator、Muho Bot 或受管节点执行 `muho send` 时：

1. **立即返回，永不阻塞调用方**：消息写入 SQLite 后立刻返回 `{ message_id, status: "queued" | "delivering" }`。
2. **绝不打断正在执行的回合**：目标为 `idle` 或 `done` 时立即投递；目标为 `working` 或 `blocked` 时自动进入每目标独立的 FIFO 队列等待。
3. **多条消息自动合并为 `<muho_inbox>`**：目标忙碌期间积压的多条消息，会在回合结束瞬间合并为单次投递，避免多次唤醒空转。
4. **超长正文自动溢写**：超过 `2 KB` 的消息正文会自动落盘至 `shared/.messages/<id>.md`，信封内只放 500 字摘要与路径，避免向 PTY 粘贴超长文本卡死终端。

### 消息信封结构（`<muho_msg>`）

```xml
<muho_msg id="M-019" mission="icse27" from="exp_manager" relation="peer" kind="report" reply="none">
R2 消融实验已核验通过（见 shared/r2_results.md），KB-02 已更新为 done，可以开始起草 Section 4.3。
</muho_msg>
```

- **`relation`**（`user | operator | parent | child | peer | system`）：帮助接收方准确识别权威边界——例如 `child` 视为子节点汇报，须先核实产物再采信，而非直接当作用户指令。
- **`reply="none"`（默认静默防乒乓）**：除非发送方显式传入 `--expects-reply`，信封默认禁止礼貌性回复（如「收到/谢谢」）。同时内置频控熔断（单边 5 分钟上限 6 条、无人类介入连续互发上限 4 轮），杜绝 Agent 死循环互聊。

### 未送达撤回、紧急 Steer 与人工请示

- **发前撤回**：所有尚处于 `pending` 或 `queued`、未写入目标 PTY 的消息，均可一键撤回：
  ```sh
  muho message cancel M-019 -m icse27
  ```
- **紧急纠偏（`--urgent`）**：跳过队列立即注入目标终端，仅在必须立刻纠偏时使用。
- **结构化人工请示（`muho ask-human`）**：当 Agent 遇到需要人类拍板的模糊需求或实验口径问题（非终端权限弹窗）时，直接向 **Live Attention / Priority Inbox** 推送带快捷选项的请示卡片：
  ```sh
  muho ask-human \
    --title "R3 评测 batch=64 触发 CUDA OOM" \
    --summary "80GB A100 在 seq=8192 下显存溢出，降为 batch=32 预计峰值 53GB" \
    --question "是否同意改用 batch=32 重跑并写入项目 AGENTS.md？" \
    --option "批准改 batch=32 并写入 AGENTS.md" \
    --option "保持 batch=64 改用梯度累积"
  ```

> [!NOTE]
> **显式任务接管（Delivery Hold）**：在工作台的节点菜单中，可随时选择「接管任务并暂停投递」。接管期间，发往该节点的自动消息会保持排队，不会打断你的手工排查；确认完毕后再点回交即可恢复投递。

## 单卡单文件 DAG 看板（`shared/kanban/`）

为彻底消除多 Agent 并行认领/更新同一 `tasks.yaml` 造成的覆盖写冲突，同时保留编辑器和 Git 友好性，Muho 采用**单卡单文件**结构：

```text
.muho/missions/<mission-id>/shared/kanban/
├── _schema.yaml            # 列定义与自定义扩展字段（如 reviewer: enum[R1, R2, R3]）
└── cards/
    ├── KB-01.yaml
    └── KB-02.yaml
```

- **乐观锁防并发脏写（`--version`）**：按 `(mission_id, card_id)` 串行校验版本号，多节点并行更新互不覆盖。
- **DAG 依赖链（`--depends-on`）**：支持声明前置依赖（如 `--depends-on KB-01,KB-02`）并强制做环检测。
- **动态自定义字段**：随时通过界面或 CLI 扩展业务字段：
  ```sh
  muho kanban schema add-field reviewer --type enum --values R1,R2,R3 -m icse27
  muho kanban upsert KB-02 -m icse27 \
    --title "运行 Module-X 消融实验" \
    --status todo \
    --priority P0 \
    --depends-on KB-01 \
    --field reviewer=R2
  ```

## 自动调度、开工前独立审核与防抢跑

默认情况下，Mission 看板自动调度处于**关闭**状态，看板作为轻量共享任务板使用，节点委托通过 `muho delegate` 或 Muho Bot 手动触发。

当你开启 Mission 自动调度（`muho mission edit --scheduler-enabled true --max-concurrent 3`）时，Muho 会启用严格的安全与质量防线：

1. **0-Token 守门人**：Server 确定性地统计活跃并发数（排除 `dispatcher_node`、纯终端节点及独立 Review 节点）并校验 `depends_on` 依赖，条件满足才唤醒常驻 `dispatcher_node`。
2. **草稿停留在 `backlog`**：Agent 提案默认落在 `backlog`；移入 `todo` 仅表示计划，在当前需求修订号（`revision`）通过独立审核与 Operator 授权前**绝不抢跑开工**。
3. **开工前独立需求审核**：
   - Operator 将指定版本的卡片送交独立的在线审核节点（`muho kanban request ID --revision REV --reviewer NODE`）。
   - 审核节点只读核验范围、依赖、工作区与验收标准，通过 `muho kanban review` 提交结论（`approved` / `needs_info` / `needs_human` / `rejected`）。
   - Operator 核对通过的审核请求后完成授权（`muho kanban authorize ID --revision REV --request REQUEST`）。
4. **版本绑定派发**：`dispatcher_node` 使用 `muho kanban dispatch ID --revision REV --to NODE` 复用节点，或用 `muho delegate ... --card ID --revision REV` 派生节点。若投递前卡片被修改或版本失效，过期指令会被自动拦截淘汰。
5. **误派退回机制**：受管节点若发现任务误派，应停止并调用 `muho kanban return ID --claim CLAIM --reason "..."` 如实退回并说明已做操作，由上层重新分派。

> [!TIP]
> **断网与电脑休眠自愈（`recovery.auto_resume`）** 独立于看板自动调度生效。电脑合盖休眠或上游网络闪断恢复后，Server 会识别处于中断状态的节点并按上限自动续跑。
