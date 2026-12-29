# Muho 与 Orca 的差距，按实际任务看

2026-12-29 · Muho 本地源码 `22fc96e`（包版本 `1.1.16`）· Stably Orca [v1.4.326](https://github.com/stablyai/orca/releases/tag/v1.4.326)

**如果用户每天要把 Issue 做成可合并的 PR，Orca 目前更完整。** 两边都能并行改代码、查看差异、把意见交还给 Agent。拉开差距的是后半程。Orca 把批注、提交、PR、检查失败和再次修复都连到同一个工作区。Muho 用户还要借助终端、Agent 或代码托管网站关联这些记录。[Muho Git 接口](../../apps/web/src/api/daemonClient.ts#L2111) · [Orca 代码评审](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/review/github.mdx)

**如果任务横跨开发机、GPU 机器和验收人员，Muho 有一个更具体的优势。** 人能在同一 Mission 里看谁在做、哪台机器卡住、产物在哪、哪一版需求获准派发。尤其是排队期间变更验收条件时，Server 会拦下旧版自动派单。这套流程也要付出成本，启用后需要独立审核节点和人工授权。[Muho 调度规则](../architecture/05-shared-and-kanban.md#L39) · [派发测试](../../packages/core/test/adr0015-requirements.test.ts#L185)

**跨机委派和飞书问答已是双方共有能力。** Orca 也支持嵌套执行、任务依赖和阻塞任务等待决策。仅凭“多 Agent + SSH + Bot”很难让用户选择 Muho。更有区分度的问题是，任务改了、机器掉线了、结果交回来后，人怎样判断能否继续。[Orca 编排](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/orchestration.mdx) · [Orca 发布说明](https://github.com/stablyai/orca/releases/tag/v1.4.326)

## 一、同一个 GitHub Issue，两个 Agent 各做一版

假设一个登录页在窄屏上遮住了提交按钮。用户想比较两个方案，给出三条意见，选一个开 PR，并处理一次失败的 CI。

| 用户要完成的事 | Muho | Orca | 对用户的影响 |
| --- | --- | --- | --- |
| 从 Issue 开始 | 在 Mission 里建卡或直接委托 Bot，附上 Issue 信息 | 从 Issue 打开工作区创建页，预填任务名并关联来源 | Orca 保留了从外部需求到分支的关系。[快速开始](../guide/zh-CN/quickstart.md) · [Issue、PR 与 Actions](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/review/github.mdx) |
| 让两版互不干扰 | 手动添加节点时，连接实际 Server 默认选 `none`，可选 worktree。Bot 写入前检测目录占用，有冲突时新建节点可自动隔离，复用冲突节点会被拦截 | 入门流程从同一基线建多个 worktree，Bot 委派代码工作也用独立 worktree。编排 CLI 仍可指定当前目录 | 两边都能隔离。手动并行改同一仓库时，Muho 更依赖用户选对选项。[手动默认值](../../apps/web/src/components/SpawnNodeModal.tsx#L147) · [Bot 冲突处理](../../packages/core/src/superagent/task-routing.ts#L638) · [工作区](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/model/worktrees.mdx) · [Bot 隔离](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/security.mdx) |
| 验证窄屏布局 | 能预览 HTML，能转发远端开发端口并打开浏览器，开发者再描述或截图反馈 | 内置浏览器点选元素，发送选择器、截图和可选样式信息，有 source map 时可带源码位置 | Orca 少了一次把画面翻译成代码位置的工作。[文件查看器](../../apps/web/src/components/files/FilesTab.tsx#L3089) · [端口转发](../guide/zh-CN/remote-machines-and-servers.md#L62) · [元素批注](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/browser/design-mode.mdx) |
| 一次给完三条意见 | 工作区、提交、分支均可看 Diff。逐行指定接收节点，忙时可排队 | 可框选多行，先积累意见，再一次发送给选中的 Agent | Muho 的队列由节点状态决定，Orca 允许审阅人决定何时交齐整轮意见。[行批注](../../apps/web/src/components/files/GitDiffViewer.tsx#L137) · [批量评审](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/review/annotate-ai-diff.mdx) · [选择接收者](https://github.com/stablyai/orca/blob/v1.4.326/src/renderer/src/components/editor/review-note-delivery/use-notes-send-targets.ts) |
| 自己改一行，再开 PR | 文件页以只读预览为主。可在终端改动、提交和推送，或交给 Agent 执行 | 内置 Monaco 编辑器，可暂存、提交、推送和创建 PR | 经常亲手收尾的开发者在 Orca 内能做完更多步骤。[文件查看器](../../apps/web/src/components/files/FilesTab.tsx#L3089) · [Issue、PR 与 Actions](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/review/github.mdx) · [编辑器](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/editing/monaco.mdx) |
| CI 红了，交回原任务 | 能看 Git 同步状态、发送消息。所查工作台接口中未见 PR 检查列表及失败任务回派入口 | 从 PR 进入失败检查，可将检查名、链接和可用日志片段交给 Agent，并要求区分分支引入的问题和既有失败 | Muho 用户需要手动或让 Agent 找回检查日志和对应提交。[Git 状态](../../apps/web/src/api/daemonClient.ts#L3293) · [失败检查交接代码](https://github.com/stablyai/orca/blob/v1.4.326/src/shared/source-control/checks/pr-checks-fix-prompt.ts) |

### 同一路径的批注会跟到另一个节点

在 Muho 的 `GitDiffViewer` 中，给节点 A 的 `src/ui.ts` 新侧第 1 行放一条批注。使用同一份批注列表分别渲染以下视图，两个节点的代码内容不同。

| 当前 Diff | 是否显示 A 的批注 |
| --- | --- |
| 同一 Mission，A，原文件第 1 行 | 显示 |
| 同一 Mission，仅以 B 为目标，同路径第 1 行 | **仍显示** |
| 把 B 的变更行改成第 2 行，或换文件路径，或换 Mission，分别测试 | 三次均消失 |

组件按 Mission、路径、新旧侧和行号匹配。切换独立 worktree 后，相同位置可能出现另一版方案的意见。发送接口仍按节点寻址，这次复现只证明显示范围有问题。另一个细节是界面区分新增行和删除行，当前发送请求仅带文件、行号、内容和紧急标记，接收者可能需要重新确认批注指向哪一侧。[渲染条件](../../apps/web/src/components/files/GitDiffViewer.tsx#L244) · [发送请求](../../apps/web/src/App.tsx#L3166) · [服务端投递](../../packages/core/src/daemon/server.ts#L9171)

Orca 的批注包含 worktree ID、可选行范围和差异标识，并按工作区排队持久化。这个结构更适合并行评审。它也有限制，该版类型只允许修改后的一侧。多个节点若共用同一份检出目录，按工作区共享批注有合理性，验证时应把这个场景和两个独立 worktree 分开。[Orca 批注结构](https://github.com/stablyai/orca/blob/v1.4.326/src/shared/file-review/diff-comment-types.ts) · [持久化实现](https://github.com/stablyai/orca/blob/v1.4.326/src/renderer/src/store/slices/diff-comments/diff-comment-persistence.ts)

## 二、一次跨机实验，中途改需求、掉线、再验收

假设本机 Agent 写评测代码，远端 GPU 执行，另一节点审核结果。评测排队期间，人把验收条件从单次跑分改成三次取中位数。

| 要回答的问题 | Muho | Orca | 判断 |
| --- | --- | --- | --- |
| 谁在什么机器上做什么？ | Mission 节点树同时显示 Agent 和纯终端。长命令、日志和负责它的节点能挂在一起，Reconcile 对照配置与实际终端 | 支持 SSH、配对 Server 和跨机 worker。编排命令可按 Dispatch ID 定位到执行者 | 都能跨机。长期管理固定设备和常驻进程时，Muho 有明确的节点视图。[节点与终端](../guide/zh-CN/node-tree-and-reconcile.md) · [编排](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/orchestration.mdx) · [远程运行](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/ways-to-run.mdx) |
| 旧需求还会开跑吗？ | 启用看板自动调度后，依赖、验收条件等变更会使原授权失效，排队投递前再检查。仅更新优先级或附件可以保留资格 | 支持任务依赖、阻塞决策和按派发 ID 确认完成。所查资料未确认同等的“需求改版后自动撤销旧授权”机制 | 需要按版追责时，Muho 的规则更明确。这个结论限定在自动派单路径。[授权和直接委托](../architecture/05-shared-and-kanban.md#L39) · [投递前复核](../../packages/core/src/scheduler/dispatch.ts#L69) · [编排](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/orchestration.mdx) |
| 人离开后出故障怎么办？ | 忙时排队，持续阻塞进入 Live Attention，恢复后撤掉状态告警，人工请示保留。可单独开启断网或休眠后续跑 | 可查 worker 输出和结束原因，按原派发重试。失联时区分进程退出与状态未知 | Muho 强调减少过期提醒，Orca 明确区分执行结果与进程是否仍在。恢复成功率需要实测。[消息投递与恢复](../guide/zh-CN/messaging-and-kanban.md) · [告警回归测试](../../packages/core/test/live-attention-quiet-comm.test.ts) · [编排](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/orchestration.mdx) |
| 验收人从哪里拿结果？ | 各机可向同一 `shared/` 写入摘要与数据，卡片关联产物。直接委托中约定的文件可核对路径和类型 | 可通过任务结果、修改文件清单、消息和共享的 HTML／Markdown 产物交接 | 非代码交付时，Muho 的看板、共享目录和验收条件可一起使用。文件存在仍需另查内容是否达标。[共享上下文](../guide/zh-CN/missions-and-context.md) · [授权和直接委托](../architecture/05-shared-and-kanban.md#L39) · [产物](https://orca.dev/docs/cli/overview) |

**两个前提会改变判断。** Muho 的看板自动调度默认关闭，用户直接委托另有路径。开工审核约束的是哪项需求能自动派发，执行命令时的权限另由 CLI 配置决定。两边都存在默认宽权限执行的场景。[Muho CLI 设置](../guide/zh-CN/supported-clis.md) · [Orca 权限](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/security.mdx)

Orca 的编排文档同时写着需开启实验选项、面板和开关暂不可用。该版源码能核对到决策命令和默认关闭的面板配置。这里按 CLI 有实现记录，图形入口可用性待实机确认。普通 Bot 委派有独立发布说明。[编排文档](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/orchestration.mdx) · [命令实现](https://github.com/stablyai/orca/blob/v1.4.326/src/cli/orchestration/gates/gate-handlers.ts) · [默认设置](https://github.com/stablyai/orca/blob/v1.4.326/src/shared/settings/default-experimental-settings.ts)

## 三、日常使用还有哪些差距

| 维度 | Muho | Orca | 结论 |
| --- | --- | --- | --- |
| 第一次上手 | 桌面版内置本机 Server，需准备 `hc` 和已登录的 CLI。教程从建 Mission、加节点展开 | 典型教程从已有 Git 仓库开始，建三份 worktree，比较完成后开 PR | Orca 的首个示例直接交付 PR。Muho 更早引入机器和角色概念，上手用时尚未计量。[安装](../guide/zh-CN/installation.md) · [Muho 教程](../guide/zh-CN/quickstart.md) · [Orca 教程](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/first-session.mdx) |
| Agent 与会话 | 指南列出 7 种受管 CLI，含 OMP。支持原生恢复，换机器或 CLI 时可以用摘要接续 | 支持表有 43 个条目，包含 Agent Teams、仅自动配置的工具和深度集成。部分支持独立聊天视图 | Orca 选择更广。43 与 7 的统计口径不同，无法据此计算适配深度的倍数。[Muho 清单](../guide/zh-CN/supported-clis.md) · [Orca 清单](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/agents/supported.mdx) · [聊天](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/agents/native-chat.mdx) |
| 配额和费用 | 统一模型目录、CLI 版本和并发数管理，所查界面未见集中展示供应商剩余额度和重置时间 | 部分供应商可看额度、重置时间、费用估计，数据取决于账号和读取权限 | 并行任务启动前，Orca 更容易判断账号还能否支撑本轮工作。[Muho 设置](../../apps/web/src/components/SystemSettingsPanel.tsx) · [Orca 用量](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/agents/usage-tracking.mdx) |
| 外部触发 | Bot 可跨 Mission 委派，支持飞书私聊。看板按依赖和授权调度 | Bot 可接 Slack、GitHub、Linear 等来源，也能在飞书回复待答问题。定时任务支持 cron、部分 RRULE 和启动前检查 | 飞书问答有重叠。按日历周期或外部工单触发工作时，Orca 内置入口更多，部分连接依赖 Orca 账号。[Muho Bot](../guide/zh-CN/muho-bot-and-feishu.md) · [Orca Bot](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/bots/index.mdx) · [定时任务](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/cli/automations.mdx) |
| 手机接手 | 早期 Beta，覆盖 Server、设备状态、Mission、终端和派活 | 同为 Beta，提供 iOS 和 Android 商店渠道，可看文件、审查差异、暂存与提交 | Orca 的手机代码评审流程覆盖更广。两端输入延迟和掉线率待测。[Muho Mobile](../../apps/mobile/README.md) · [Orca Mobile](https://github.com/stablyai/orca/blob/v1.4.326/docs/site/content/docs/mobile.mdx) |

## 四、如果优先服务日常开发者

下面按能否减少一次真实任务中的人工交接排序。优先级基于上述场景，尚无用户频次和工期数据。

1. **先让批注跟对代码。** 用执行机、工作区、版本和新旧侧定位，支持整轮发送与逐条复核。验收时同时打开两个独立 worktree，对同名文件同一行写不同意见，切换、刷新、插入新行后核对归属。无法定位的旧批注提示重新确认。
2. **把 PR 检查带回原卡片。** 先关联仓库、分支、提交和 PR，显示失败检查，允许将对应日志交回负责节点。验收时换一次提交，确认旧失败不会被算到新版，重试也不会重复派单。
3. **让跨机验收过程可见。** 从一张卡能查到获批版本、执行机器、实际提交、产物、验证结果和待决定事项。演示时在排队期间修改验收条件，再模拟执行机断线，检查旧授权是否被拦截、恢复后是否只有一次有效执行。

若首要用户是跨机实验团队，第 3 项应提前。

复测时固定仓库、起始提交、模型、账号权限和机器，分别跑上面两个场景，记录**首次可审阅结果耗时、手动搬运上下文次数、过期或重复执行次数、验收时可追溯到提交与产物的任务比例**。保留失败样本，并单列环境准备耗时。

## 核查范围与依据

Muho 采用本地源码快照，可能包含尚未发布的改动。Orca 采用发布标签内的文档及关键实现。表中“未见”限于查过的界面、接口与文档。两款桌面应用尚未在相同环境下并排操作，因此耗时、稳定性和模型输出质量均未评分。

Muho 专项验证共 **31 项通过、0 项失败**。Git 测试使用真实临时仓库，跨机用例使用模拟的 `hc` 客户端。上文批注验证另用 React 静态渲染完成，覆盖 5 组输入。

```sh
bun test packages/core/test/adr0015-requirements.test.ts packages/core/test/git-changes.test.ts packages/core/test/live-attention-quiet-comm.test.ts packages/core/test/uc01-e2e.test.ts
```
