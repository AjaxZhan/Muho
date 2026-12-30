# Muho Bot 与飞书私聊

**Muho Bot** 是常驻在所有 Mission 之上的总控助手，用自然语言跨机器查进度、派重活；想亲手接管时，左侧任意节点的原生终端永远一键直达。接上飞书私聊后，人不在电脑前也能同样指挥。

## 总控与直控并存

Muho 不逼你在“聊天机器人”和“终端”里二选一：
- Muho Bot 既能全屏当总控台，也能停靠在右侧陪着你看文件、看板或终端；点右上角 `>_` 逃生舱还能直接掀开引擎盖看它自己的底层 PTY。
- 冗长的中间查询自动折叠成单行胶囊，主对话流只留结论、派发追踪卡和待拍板选项。

## 怎么和 Muho Bot 配合

Muho Bot 跑在独立的 `$MUHO_HOME/superagent/` 空间里，底层驱动可在 **设置 → SuperAgent 路由** 任选一个已安装的编程 CLI。

- **点名或自动选人**：用 `@bench`、`@first-run/bench` 精准点名，或者只说目标让它自己挑最相关的空闲节点。
- **轻活秒回，重活异步派**：查状态、翻日志这类 1–2 步只读操作直接回你；改代码、跑测试、跑训练一律异步派给目标 Mission 的节点。
- **引用续办 & 随时撤回**：引用任意历史消息或派发回执就能顺着补充要求；还没送进目标终端的委派可以直接撤回。点停止 Muho Bot 时，已经开工的 Agent 节点不受影响。

命令行也能直接找它：

```sh
muho superagent status
muho superagent send "看看 gpu1 上的 bench 跑完没，把核心结果整理给我。" --focus-mission first-run
muho superagent history --search "消融"
```

## 长对话不爆缓存，上下文照样接得上

总控对话一聊就是几天，上下文越滚越大既烧钱又丢 Prompt Cache。Muho Bot 的解法很克制：
- **空闲自动轮转**：每累计 `40` 轮对话（可调），在空闲时切一个干净新会话，保证单周期内前缀只追加不篡改，吃满 Prefix Cache。
- **自动召回 + 长期笔记**：每次发新消息前，Server 会从 SQLite 自动带出同来源、同 Mission 的近期记录和关键词片段；跨 Mission 的长期人工笔记放在 `$MUHO_HOME/superagent/MEMORY.md`（也可在「设置 → 记忆 → 更多设置 → Muho Bot 记忆」按需接入 OpenViking）。

进入「设置 → 记忆」，选择运行 Agent 的机器和 Agent。以 Codex 为例，点击「安装 ov 和 Codex 插件」，官方安装器会补齐缺少的组件。已有在线连接时可直接试用。首次连接可选择火山引擎云服务并填写用户密钥、填写已有服务地址，或在执行机部署服务端并按界面提示初始化模型。

点击「启用 Mission 记忆」按项目共享偏好并过滤内部通信。重启 Codex，在终端告诉它“以后调研时只发两条结论”。退出并等待同步后，在同一 Mission 的新会话中问“我希望怎么收到调研结果？”点击 Mission 旁的记忆图标，再选「打开 Studio」即可查看对应目录。

## 安静通知与零幽灵 Live Attention

过程噪音不该频繁弹窗打扰你，也不该白烧 Router 的 Token：
- 瞬态状态抖动由 Server 直接消化，不唤醒 Muho Bot；只有受托任务到达完工或持续异常终态时，才回调它核验，没必要打扰时它会静默回复 `[SILENT_ACK]`。
- 运行态 `blocked` 或瞬态 `error` 会先过 **`2.5s` 防抖**；只要节点恢复干活或远端重连，顶部 **Live Attention** 里的状态告警就立刻自动消掉，绝不留“幽灵红点”。只有 `muho ask-human` 请示会一直挂到你拍板为止。

## 接入飞书私聊

把 Muho Bot 接到飞书单聊后，手机上就能直接派活、收验收结论，还能引用回复 `ask-human` 请示。

1. 在飞书开放平台建企业自建应用、开启**机器人**，申请 `im:message.p2p_msg:readonly` 与 `im:message:send_as_bot`，**事件订阅**选**长连接**并订阅 `im.message.receive_v1`（群聊和越界发送者自动忽略）。
2. 在运行 Muho Server 的主机写入 `$MUHO_HOME/feishu.json`（仅 Server 私有读取，受管节点禁止访问；请勿把密钥写进 Mission 文件或 `ask-human`），设权限 `0600` 后重启 Daemon：

```json
{ "enabled": true, "app_id": "cli_REPLACE", "tenant_key": "REPLACE", "open_id": "ou_REPLACE", "app_secret": "<App Secret>" }
```

```sh
chmod 600 ~/.muho/feishu.json && muho daemon restart
```

3. 在 **设置 → SuperAgent 路由 → 飞书私聊** 或跑 `muho superagent status --json` 确认 `feishu.state` 为 `connected`（打开「委派收敛主动汇报」，任务结论会自动回传私聊）。

完整事件门禁与路由机制见 [通信与隧道设计](../../architecture/03-comm-mcp-and-tunnel.md)。
