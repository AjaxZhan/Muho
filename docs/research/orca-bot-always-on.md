# Orca Bot 为什么能换了会话，还记得该做什么？

假设你给 Orca 里的一个 Bot 留了这样一句话。

> 帮我盯住 PR #42。CI 再失败就查原因，如果下午五点还没结果，也告诉我一声。

然后你新开了一个聊天，开始讨论另一件事。下午四点，GitHub 发来失败事件。此时有三个问题值得分开看。**谁接手这件事？在哪段对话里查？查完该告诉谁？**

Orca 用一个长期存在的 **Bot** 承担职责，用不同的 **Session** 保存各自的对话，再由自动化规则选择何时执行、把结果送到哪里。Anthropic 的 William Hu 在 2026 年 11 月 13 日发表的《Building always-on agents》解释了这套体验背后的时间关系。模型可以工作一小段时间，停下来，等下一个事件到达后再继续。两次运行之间，系统要保存承诺、上下文和交付去向。[Anthropic 原文][article] · [Orca Bot 入门][intro]

## 先看运行架构

![GitHub 报告 CI 失败或定时器到期，Orca 选定 Bot 和会话，加载记忆，按权限执行诊断，再把结果送到主聊或外部线程。](./orca-bot-architecture.png)

从上往下读。GitHub 事件和 17:00 的期限竞争同一次唤醒机会，先到的触发任务。右侧的 **Bot Home** 提供角色和长期记忆，**Worker** 只在需要委派时参与。底部的两个出口按配置选择，静默结束时两边都不发。[触发规则][once] · [结果路由][results] · [放大架构图](./orca-bot-architecture.png) · [用 draw.io 编辑](./orca-bot-architecture.drawio)

## 一、一个 Bot 可以有多少个 Session？

**刚创建时可以是零个。** Orca 把 Bot 的工作目录、默认 Agent、权限模式和当前主聊分别保存。主聊的 `chatSessionId` 允许为空。有人第一次打开主聊时，系统才需要找到或创建对应的 Session。共享给团队后，所有者和受邀成员可以各有自己的主聊。[Bot 数据结构][schema] · [主聊归属][home] · [首次打开][ensure]

![同一 Bot 的主会话和后台会话各自保存历史。后台诊断完成后，主会话只收到结论笔记。](./orca-bot-sessions.png)

图中选择了“另开会话查 CI，结果作为笔记送回主聊”。沿绿色箭头从右向左读，只有诊断结论进入主聊，完整的日志和工具输出保留在后台会话。自动化也可以沿用已有会话。[会话与通知配置][target] · [放大会话图](./orca-bot-sessions.png) · [用 draw.io 编辑](./orca-bot-sessions.drawio)

| 对象 | 在 PR #42 这个例子里，它回答什么？ | 生命周期 |
| --- | --- | --- |
| Bot | 哪个助手负责跟进？ | 身份、配置和目录可以跨越多次会话更换 |
| Session | 这次要接着哪段对话？ | 保存该段对话的消息、工具调用与上下文 |
| Run | 现在因为什么醒来，做了什么？ | 本文沿用 Anthropic 的含义，指一次事件引起的工作。同一 Session 可以承载多次运行 |
| Worker | 谁去检出分支、跑测试？ | 需要委派时才创建或调用，Orca 可记录任务、派发编号、执行主机与请求来源 |

这里有个同名概念容易误读。Anthropic 在收件箱章节说的 *worker* 负责领取事件、启动运行和确认处理结果。图中的 Orca Worker 是接受委派的执行者。即使 Bot 亲自看完 CI 日志，完全没有派生其他 Agent，仍然可以实现持续跟进。[事件处理模型][article] · [Orca 委派记录][work]

### 普通聊天怎样成为 Bot 的会话

沿着 `startBotSession()` 往下读，前台主聊和后台任务最终都调用原生结构化聊天的创建逻辑。后台路径会隐藏标签页，仍保留接收编排消息的能力。Orca 根据会话的工作区 ID 找到对应的 Bot Home，再把 Bot 名称、规则、角色文件和记忆放进启动上下文。[会话创建][create] · [后台会话][background] · [工作区匹配][membership] · [上下文组装][preamble]

这解释了为什么你可以用主聊安排工作，另开一段对话专查 PR。两段对话各自保存工具输出和讨论过程，同时读到同一个 Bot 的长期偏好。**另开聊天**会保留原来的主聊，**重置主聊**则会让 Bot 改指一个新的 Session。两者对未完成工作的影响不同，后面会具体说明。[会话使用说明][chats] · [主聊替换][replace]

## 二、Anthropic 的五个组成部分，在 Orca 里分别在哪里？

Anthropic 描述的是一套通用设计。下表按职责对照 Orca v1.4.326 的实现。两者在功能上有明确对应，所查资料无法证明 Orca 直接采用了这篇文章的设计，或依赖 Claude Managed Agents。[五项原语原文][primitives] · [Orca 运行环境][security]

| Anthropic 的原语 | 解决的问题 | Orca 中可以核实的实现 |
| --- | --- | --- |
| Event inbox · 事件收件箱 | 事件到了，谁接手？重复送达怎么办？ | 云连接器用 `deliveryId` 识别投递，区分接收与完成确认。主聊和指定会话各有串行处理的范围。[投递确认][acks] · [会话锁][ensure] |
| Timers · 定时器 | 谁负责记住未来要做的事？ | 周期计划支持 cron 和部分 RRULE。一次性等待可以在首个匹配事件或指定期限到达时触发。调度器另行检查到期项。[周期计划][schedule] · [一次性等待][once] · [到期处理][due] |
| Memory · 记忆 | 换一段聊天，哪些信息还能用？ | `SOUL.md` 保存角色，`MEMORY.md` 保存长期事实，`memory/` 存主题笔记。运行中的会话还能收到其他会话带来的记忆变化。[启动内容][preamble] · [增量更新][updates] |
| Permissions · 权限 | 谁能发起请求？哪些动作需要人批准？ | 云连接器检查部分来源的请求者资格。Bot 可指定会话权限模式，具体工具审批取决于底层 Agent。需要人处理的请求进入 **Needs you**。[权限边界][permissions] · [待处理请求][chats] |
| Outbox · 发件箱 | 结果发给谁？发送失败怎么办？ | 自动化可选择静默、主聊、原线程等去向。云连接器的回复发件箱会读取未发记录，在云端接受后标记已发送，并处理重试。[结果分发][results] · [回复发件箱][outbox] |

### 收件箱和发件箱并不对称

对**输入**，Anthropic 的参考方案让多个来源把已就绪的事件写入持久队列，再由同一收件箱的一名活跃消费者领取。Orca 能看到多条路径。云端请求有投递确认，定时任务有自己的到期扫描，应用内追问默认可以加入当前轮次，也能改为排队。源码中的锁保护的是选择主聊、替换主聊和接纳消息等操作。现有证据不足以推断每个 Bot 都有一张统一事件表，或者一个 Bot 的全部会话都必须串行执行。[连接器确认][acks] · [应用内追问][chats] · [接纳消息时的锁][locks]

对**输出**，可以明确找到 `ConnectorReplyOutbox`。它处理的是连接器回复，确认边界在 Orca Cloud 接受消息。主聊里的内部笔记走另一条路径。于是“模型已经生成答案”“云端已接收回复”“用户看到了回复”是三个不同的状态。排查丢消息时，需要先确定停在哪一步。[发件箱实现][outbox] · [内部笔记][note]

### 长期记忆和任务进度有不同的保存方式

Anthropic 把任务进度也归入跨运行要保留的信息。Orca 给 Bot 的规则则明确要求，`MEMORY.md` 只写长期事实，工作状态另存。比如“这个团队希望先看失败用例”适合记成偏好，“PR #42 还在等检查”交给等待记录跟踪，“哪个执行者在跑测试”则查派发记录。这样 PR 合并后，旧的等待状态不会因为写入长期偏好而在下一次聊天里反复出现。[Bot 记忆规则][memoryrules] · [等待记录][once] · [任务归属][work]

### 没人发消息时，Bot 会主动做什么？

Orca 自带的两个例子把几项机制放在了一起。按该版本文档，使用 Claude Code 或 Codex 的 Bot 可以定期执行 **Look around**，只读检查项目与已连接服务，把后续建议放进 Suggestions。**Memory upkeep** 默认在有新聊天的当天过后，等到凌晨三点以后且 Bot 空闲、未暂停时整理记忆。前者把定时器、只读权限和低打扰的结果展示组合起来，后者与 Anthropic 所说的 *dreaming* 目的相近，都是在对话之外整理跨会话知识。两项工作都会消耗所用 Agent 的额度。[Orca 主动任务][upkeep] · [权限限制][permissions] · [Anthropic 的记忆设计][primitives]

### 能叫醒 Bot 和能批准操作是两层权限

Orca 的 **Who can ask** 对 Slack、GitHub、Linear 的直接请求生效。事件自动化与 webhook 另有触发条件。进入会话后，工具权限由所用 Agent 及其模式决定。该版本的默认聊天权限为 Full access，Bot 可覆盖默认值。官方文档还明确区分程序强制执行的限制与写进提示的行为要求，例如“得到指示才合并 PR”属于后者。[安全说明][permissions] · [事件与直接请求的区别][access]

Anthropic 描述了一种更具体的等待方式，工具调用暂停，当前运行结束，等人答复后由新事件恢复。Orca 的 **Needs you** 给出了可见的问答入口。仅凭这个界面，无法确认所有底层 Agent 都会在同一工具调用位置保存并恢复执行。[延迟审批原文][article] · [Orca 等待答复][chats]

## 三、把 PR #42 跟到下午五点

下面用一个配置示例串起这些机制。假设 GitHub 已连接，Bot 能读取目标仓库，主机在线。这里按代码推演两条可选路径，时间和 PR 编号均为示例。

| 时间 | 发生的事 | 系统需要记住什么 |
| --- | --- | --- |
| 09:00 | 你在主聊里要求关注下一次 CI 失败，最晚 17:00 汇报 | Bot、目标 PR、匹配事件、截止时间和答复去向 |
| 11:00 | 你另开聊天讨论新功能 | 新会话有自己的历史，原来的等待仍归原任务 |
| 16:00 | GitHub 报告 `ci_failed`，一次性等待被触发 | 系统按配置选择执行会话，读取当前提交与失败日志，必要时委派 Worker |
| 16:05 | Bot 生成诊断 | 依据配置回复原线程、送到主聊或静默结束。已完成的一次性等待随之清理 |
| 17:00 | 如果此前一直没有匹配事件，才轮到期限触发 | 这时应重新查实际状态，区分“仍在运行”和“没有收到事件” |

这个例子里，“失败时或最晚五点”是一项一次性等待。若要求“每次失败都分析，并且五点再做一次汇总”，就需要持续监听和额外的定时安排。两句话会产生不同的执行次数。[CI 事件类型][ci] · [等待的触发条件][once] · [完成后清理][cleanup]

### 最容易忽略的设计是把执行位置和通知位置分开

Orca 的 `AutomationBotTarget` 分开保存三个决定。下面是从类型定义中摘出的配置示意，省略了触发规则和 Bot ID。[自动化目标定义][target] · [启动路径][launch]

```json
{
  "runsIn": "new",
  "resultsTo": "chat",
  "letBotReact": false
}
```

- `runsIn: "new"` 让诊断在新会话里进行，长日志留在这段会话中。
- `resultsTo: "chat"` 把诊断结果带回主聊，用户可以在那里找到结论。
- `letBotReact: false` 让结果以笔记形式留下，下一次用户发言时 Bot 再读它。改成 `true`，结果本身就会触发主聊再工作一轮。[笔记条件][note] · [主聊投递][results]

这也是两套架构联系最紧密的地方。**一次运行的输出，既可以只供人阅读，也可以成为下一次运行的输入。** Orca 把这个选择交给具体的自动化配置。每次后台任务结束都让主聊再总结一遍，会多出一轮模型调用，也可能重复通知用户。

## 四、换主聊、重启、断网，分别会怎样？

| 发生了什么 | Orca 的处理 | 对前面例子的影响 |
| --- | --- | --- |
| 主人重置 Home Chat | 创建新 Session，更新主聊指针，交接活动运行与等待项。符合条件的排队消息可以迁移。已绑定连接器投递的队列项会从旧会话撤回 | Bot 身份与长期记忆保留。对原线程负有回复责任的消息需要按来源处理，不能假设所有消息都会被复制。[主聊交接][replace] · [排队消息迁移][carry] |
| Orca 在计划任务启动期间重启 | 恢复逻辑区分尚未认领的 `pending` 和可能已发给 Agent 的 `dispatching`，还会检查补跑宽限期 | 重启后不会简单地把所有未完成记录重新执行一遍。[计划任务恢复][restart] |
| 笔记本合盖离线 | 执行依赖 Bot 所在主机。官方说明 Slack、GitHub 和 Linear 的请求最多能等待主机恢复一天，可由常开的配对服务器承载 Bot | 云端能代收部分请求。若到五点主机仍在休眠，准时得出诊断就没有保障。[运行条件][runtime] |

回到开头，**Session 保存这次讨论，Bot 保存长期身份，等待记录保存未来的承诺，结果路由保存要答复的对象。** 只保留完整聊天记录，仍然回答不了“谁在五点唤醒它”和“失败后把结果送到哪”。这正是 Anthropic 的五项原语能帮助我们读懂 Orca 的地方。

---

**核查范围**　2026-12-29，基于 Anthropic 原文、Orca 官方文档和 `stablyai/orca` 的 `v1.4.326` 标签静态核查。文中的 Run 用作分析单位，Orca 对自动化运行、聊天轮次、编排任务各有自己的记录。文中未对云端投递、断电恢复或并发行为做实机压力测试。

延伸阅读 · [Muho 与 Orca 的工作流程对比](./muho-vs-orca.md)

[article]: https://claude.com/resources/articles/building-always-on-agents
[upkeep]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx#L147-L152
[primitives]: https://claude.com/resources/articles/building-always-on-agents#the-core-primitives
[intro]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx#L9-L25
[schema]: https://github.com/stablyai/orca/blob/v1.4.326/src/shared/bots/core/bot-record-schemas.ts#L170-L266
[home]: https://github.com/stablyai/orca/blob/v1.4.326/src/shared/bots/chats/bot-home-of.ts#L1-L46
[ensure]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/chats/bot-chat-session.ts#L88-L148
[work]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/work/bot-work-start.ts#L1-L46
[create]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/chats/bot-chat-session.ts#L251-L321
[background]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/runtime/rpc/methods/structured-agent-session-create-background.ts#L4-L19
[membership]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/workspaces/bot-home-membership.ts#L5-L19
[preamble]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/turns/bot-preamble.ts#L191-L209
[chats]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx#L60-L82
[replace]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/workspaces/bot-home-lifecycle.ts#L74-L149
[security]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/security.mdx#L13-L20
[acks]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/connector-cloud/connector-delivery-acks.ts#L123-L176
[schedule]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx#L94-L98
[once]: https://github.com/stablyai/orca/blob/v1.4.326/src/shared/automation-once.ts#L1-L39
[due]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/automations/automation-due-runs.ts#L30-L65
[updates]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/soul-memory/bot-turn-memory-update.ts#L106-L206
[permissions]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/security.mdx#L34-L67
[results]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/runs/bot-run-results.ts#L180-L233
[outbox]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/connector-cloud/connector-reply-outbox.ts#L1-L269
[locks]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/chats/bot-chat-session.ts#L166-L218
[note]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/runs/bot-run-result-note.ts#L73-L81
[memoryrules]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/turns/bot-preamble.ts#L110-L116
[access]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/security.mdx#L69-L80
[ci]: https://github.com/stablyai/orca/blob/v1.4.326/src/shared/automation-event-triggers.ts#L21-L40
[cleanup]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/automations/automation-due-runs.ts#L100-L121
[target]: https://github.com/stablyai/orca/blob/v1.4.326/src/shared/automation-bot-target.ts#L3-L50
[launch]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/automations/bot-automation-launch.ts#L267-L303
[carry]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/bots/chats/bot-chat-queued-carry.ts#L81-L107
[restart]: https://github.com/stablyai/orca/blob/v1.4.326/src/main/automations/dispatch/automation-restart-catch-up.ts#L22-L80
[runtime]: https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx#L109-L115
