# 节点通信与看板

跨机协作就两件事：临时传话走 **`muho send`**，持久任务拆解走 **`shared/kanban/`** 看板。发消息绝不打断正在跑工具的终端，看板拆成单卡单文件避免多 Agent 互相覆盖。

## 状态感知投递：绝不打断干活

Muho 直接复用 `hc-core` 的 5 种终端状态：`idle`（空闲）、`done`（刚结束一轮）、`working`（正在思考或调工具）、`blocked`（卡在弹窗）、`error`（出错）。

调用 `muho send` 后会发生四件事：
1. **立刻返回**：消息落库后马上返回 `message_id`，调用方不用干等。
2. **忙时排队、休眠自醒**：对方是 `idle` / `done` 就马上送；处于 `working` / `blocked` 则进该节点的 FIFO 队列；如果对方处于两小时空闲释放后的**已休眠**状态，Server 会先按原会话自动 `--resume` 唤醒再投递。
3. **合并成一条 `<muho_inbox>`**：对方忙完当前回合时，积压的多条消息打包成一次投递，省得反复唤醒空转。
4. **超长正文自动落盘**：超过 `2 KB` 的内容写进 `shared/.messages/<id>.md`，信封里只放摘要和路径（或提示接收节点用 `muho context --delivery <message_id>` 读取全文），避免往 PTY 狂粘大段文本卡死。

每条消息包在结构化信封里，附带来源关系与回复约定：

```xml
<muho_msg id="M-019" mission="icse27" from="exp_manager" relation="peer" kind="report" reply="none">
R2 消融实验已核验通过（见 shared/r2_results.md），KB-02 已标为 done，可以开始起草 Section 4.3。
</muho_msg>
```

- **`relation`** 标明发送方身份（`user` / `operator` / `parent` / `child` / `peer` / `system`），让 Agent 分清指令和汇报——子节点发来的报告要先核对产出，不能盲信。
- **默认静默防乒乓**：没传 `--expects-reply` 时默认 `reply="none"`，禁止客套回复“收到/谢谢”，再配上频控熔断，杜绝两个 Agent 互相礼貌死循环。

几个救场开关：
- **送前撤回**：还在排队的消息随时 `muho message cancel M-019 -m icse27`。
- **紧急纠偏**：加 `--urgent` 插队直注终端，只在必须立刻叫停或纠偏时用。
- **结构化请示**：遇到需要人类拍板的口径或方案分歧，用 `muho ask-human` 往顶部 **Live Attention** 推一张带快捷选项的卡片：
  ```sh
  muho ask-human --title "R3 评测 batch=64 OOM" \
    --question "是否降为 batch=32 重跑并写入项目 AGENTS.md？" \
    --option "降为 batch=32 并更新规范" --option "保持 batch=64 改用梯度累积"
  ```
- **人工接管暂停投递（Delivery Hold）**：在界面节点菜单点“接管任务”，排查期间所有自动消息继续排队，回交后再放行。

## 单卡单文件 DAG 看板（`shared/kanban/`）

为了避免多个 Agent 同时改一个 `tasks.yaml` 互相覆盖，看板拆成 `shared/kanban/_schema.yaml`（列与自定义字段）加 `cards/KB-01.yaml` 单卡单文件，配合 `--version` 乐观锁与 `--depends-on` 依赖环检测：

```sh
muho kanban schema add-field reviewer --type enum --values R1,R2,R3 -m icse27
muho kanban upsert KB-02 -m icse27 \
  --title "运行 Module-X 消融实验" --status todo --priority P0 \
  --depends-on KB-01 --field reviewer=R2
```

## 自动调度、开工前审核与断网自愈

看板自动调度**默认关闭**，平时当共享任务板手动派活就行。开启后（`muho mission edit --scheduler-enabled true --max-concurrent 3`），Server 会用 0-Token 确定性逻辑统计并发与依赖，只在满足条件时唤醒 `dispatcher_node`，并加了一道防抢跑闸门：

1. **计划不等于开工**：Agent 提案落在 `backlog`，移进 `todo` 也只是计划，当前修订号（`revision`）未经审核和授权绝不开跑。
2. **独立审核 → 授权 → 派发**：Operator 先指派独立在线节点只读审需求（`muho kanban request` → 审核节点提交 `muho kanban review`），核对通过后 `muho kanban authorize` 放行，再由调度节点按版本号 `dispatch` 或 `delegate`。卡片一旦改动，旧版本派发自动失效。
3. **误派退回**：受管节点发现任务派错了，直接停手执行 `muho kanban return ID --claim CLAIM --reason "..."` 如实退回。

> [!TIP]
> **断网与电脑休眠自愈（`recovery.auto_resume`）** 独立于看板自动调度生效：合盖休眠或网络闪断恢复后，Server 会把中断的节点按上限自动拉回续跑。

协议与状态机细节见 [通信与隧道设计](../../architecture/03-comm-mcp-and-tunnel.md) 和 [共享区与看板设计](../../architecture/05-shared-and-kanban.md)。
