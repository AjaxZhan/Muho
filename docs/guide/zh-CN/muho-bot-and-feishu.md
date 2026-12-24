# Muho Bot 与飞书私聊

**Muho Bot**（全局常驻 **SuperAgent Router**）让你用自然语言横跨所有 Mission 与执行机统筹派活，同时完整保留随时直控任意终端的能力。

## 双轨并存：中心统筹 + 节点直控

Muho 从不强迫你在“对话总控”和“原生终端”之间二选一：

- **全屏总控台 + 右侧伴随侧栏**：既可以在主视图全屏与 Muho Bot 沟通，也可以在查看文件、看板或实时终端时把它常驻停靠在右侧栏。
- **任意节点 PTY 一键直达**：左侧 `LeftRail` 永远完整展示所有 Mission 与节点树，点击任意节点即开原生终端；点击 Muho Bot 右上角 `>_` 逃生舱，也能随时掀开引擎盖直看 Router 自身的底层 `hc-core` PTY。
- **主干提纯，噪音折叠**：冗长的中间工具调用与静默核验自动折叠为单行轨迹胶囊，对话流里只留清晰结论、投递追踪卡与待拍板选项。

## 与 Muho Bot 协作

Muho Bot 运行在独立控制空间 `$MUHO_HOME/superagent/` 中，底层驱动自选于 **设置 → SuperAgent 路由** 中的任意已安装编程 CLI。

- **用 `@` 点名或自动选人**：输入 `@bench` 或 `@first-run/bench` 精准指向节点，也可以直接描述目标让 Muho Bot 自动选择或复用高相关的空闲节点。
- **轻活秒回，重活异步委派**：1–2 步只读状态查询（`muho status`、`muho session read`、`muho kanban ls`）直接秒回；凡涉及改仓库代码、构建测试或长耗时实验，一律异步派发给目标 Mission 的 Agent 节点执行。
- **引用续办**：点击引用任意历史消息、派发回执卡或阶段结果，即可精准补充要求、追问进度或在同一交付物上续办。
- **随时撤回或安全暂停**：尚未送达目标终端的委派可直接在投递卡一键撤回；需要人工接管时也可显式停止 Muho Bot，已开工的 Agent 节点会不受影响地继续执行。

Operator 也可以在命令行中直接调用 Muho Bot：

```sh
muho superagent status
muho superagent send "看看 gpu1 上的 bench 跑完了没有，把核心结果整理给我。" --focus-mission first-run
muho superagent history --search "消融"
```

## 保 Prefix Cache 无感轮转与上下文续接

长周期总控对话很容易越滚越大、破坏大模型 Prompt Cache。Muho Bot 通过单周期只追加设计来兼顾成本与连续性：

- **空闲自动轮转**：默认每完成 `40` 个前台对话批次（可在 `auto_rotate_turns` 调整），在终端空闲且队列排空时自动切换至干净的新原生会话，确保单周期内前缀永不被篡改、最大化命中 Prefix Cache。
- **按来源与 Mission 自动接续**：投递新输入前，Server 会从 SQLite 自动召回同来源、同 Mission 的近期交流与关键词相关记录（`<muho_history>`）；需要更多细节时，Router 可按 ID 调用 `muho superagent history` 与 `muho session read` 精准追溯。
- **长期笔记 `MEMORY.md`**：`$MUHO_HOME/superagent/MEMORY.md` 用于沉淀人工维护的跨 Mission 长期笔记，自动轮转期间不会被截断或塞入流水账（仅当你显式执行 `muho superagent rotate --summary "..."` 时才会追加）。
- **可选 OpenViking 长期记忆**：可在 **设置 → SuperAgent 路由** 中按需接入已有的 OpenViking HTTP 服务，按渠道与项目隔离检索长期事件与偏好记忆（默认关闭）。

## 两档事件门禁与零幽灵 Live Attention

Muho 在事件到达你或消耗 Router Token 之前先做确定性过滤：

1. **档位 1（0-Token 过滤过程噪声）**：瞬态状态抖动与常规过程事件由 Muho Server 直接消化，不唤醒 Router。
2. **档位 2（受托终态 `<muho_event>` 回调）**：当 Muho Bot 派发的任务到达完工或持续异常终态时，Server 批量回调 Router 静默核验。无需打扰你时，Router 回复 `[SILENT_ACK]` 自动静默折叠；需要交付结论或请示时才呈现清晰摘要。
3. **零幽灵 Live Attention（活体待办）**：
   - 运行态 `blocked` 弹窗或瞬态 `error` 会先经过 **`2.5s`（`2500ms`）防抖确认**，过滤 TUI 闪烁。
   - 一旦目标节点恢复为 `working` / `idle` / `done` 或远端执行机重连，Server 立即将名下状态绑定型待办**自动消解**（`auto_resolved = 1`），并同步撤回队列中过时的看门狗通知，彻底终结“幽灵红点”。
   - 只有显式 `muho ask-human` 请示会保持开启，直至你完成拍板。

## 飞书私聊（P2P 机器人）接入

把 Muho Bot 接到飞书私聊后，即使离开电脑也能随时派活、接收经核验的任务结论，并直接引用回复 `muho ask-human` 请示。

### 1. 配置飞书自建应用
1. 在飞书开放平台创建企业自建应用并开启**机器人**能力。
2. 申请以下两项权限：
   - `im:message.p2p_msg:readonly`（接收单聊消息）
   - `im:message:send_as_bot`（以应用身份发消息）
3. 在**事件订阅**中选择**使用长连接接收事件**，连接建立后保存 `im.message.receive_v1` 订阅，并发布给指定操作者账号。

> [!NOTE]
> 一个飞书应用由一台 Muho Server 接收。群聊消息、其他机器人及越界发送者会被自动忽略。

### 2. 在 Server 主机配置 `$MUHO_HOME/feishu.json`

在运行 Muho Server 的主机上创建 `$MUHO_HOME/feishu.json`，属主必须为运行 Server 的用户且权限强制 **`0600`**：

```json
{
  "enabled": true,
  "app_id": "cli_REPLACE",
  "tenant_key": "REPLACE",
  "open_id": "ou_REPLACE",
  "app_secret": "<App Secret>"
}
```

```sh
chmod 600 ~/.muho/feishu.json
muho daemon restart
```

> [!IMPORTANT]
> 该文件仅由 Muho Server 私有读取。`PreToolUse` Hook 会拦截受管节点读取 `feishu.json`，也请不要把飞书密钥写入 Mission 文件、命令参数或 `ask-human` 内容中。

### 3. 查看连接状态

在 **设置 → SuperAgent 路由 → 飞书私聊** 中查看连接状态，或执行：

```sh
muho superagent status --json
```

`feishu.state` 会实时反馈 `disabled | invalid_config | idle | connecting | connected | reconnecting | failed`。请确保开启「委派收敛主动汇报」（`proactive_callbacks`），以便异步任务验收结论能够自动回传到原飞书私聊。
