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
- **自动召回 + 长期笔记**：每次发新消息前，Server 会从 SQLite 自动带出同来源、同 Mission 的近期记录和关键词片段；跨 Mission 的长期人工笔记放在 `$MUHO_HOME/superagent/MEMORY.md`。

### 个人记忆与 Mission 笔记

Muho 将**跨 Mission 的个人偏好**（可选的 OpenViking 单一个人库，由同一 Server 上的 Muho Bot 和所有受管节点共用）与**单个 Mission 的项目笔记**（留在本地 `shared/MEMORY.md`）分开管理：

1. **连接记忆服务**：打开 **设置 → 记忆 → 个人记忆**，三选一接入：
   - **火山引擎云服务**：直接粘贴 OpenViking User API Key（Muho Server 直接使用该用户密钥）。
   - **已有服务地址**：填写从 Muho Server 可访问的 HTTPS 地址（或 Server 本机回环 HTTP）与可选密钥。
   - **在本机部署（`http://127.0.0.1:1933`）**：展开安装说明，点击 **安装 OpenViking 服务端** 一键在 Muho Server 主机安装服务端、`uv` 和 Python，再在该机终端依次运行 `openviking-server init`、`openviking-server doctor`、`openviking-server` 完成模型配置并启动。
2. **测试并启用**：点击 **测试连接**，按需勾选三个独立开关（**自动记忆用户偏好**、**自动召回个人记忆**、**过滤 Muho 内部通信**），再点 **保存并启用**。启用后，切换总开关或上述三个开关都会**立即保存**；只有修改服务地址或密钥时才需要点 **更换连接**。
3. **跨 Mission 实测**：重启已有的受管 Agent 节点。试着对某个 Agent 说“以后调研先给结论”；等面板显示同步完成后，在另一个 Mission 的新会话里问“我喜欢怎样的调研报告？”。
4. **管理已存记忆**：点击 **管理我的记忆** 直接打开 OpenViking Studio（`viking://~/memories/`）。如果你当前连接的是**远端 Muho Server** 且 OpenViking 跑在其回环地址（`127.0.0.1:1933`），请先在 **端口** 面板转发 `local` 的 `1933` 端口，桌面端会自动经本地转发地址打开 Studio。
5. **独立 CLI 与插件（可选）**：展开 **安装工具与独立插件**，可按执行机检测并一键同时安装 `ov` CLI 与各编程 CLI 的原生记忆插件（`codex`、`claude`、`agy`、`opencode`、`kimi`、`pi`、`mcode`），并配置该机独立运行（非 Muho 受管）时的 `ov` 连接。
6. **Mission 项目笔记留在本地文件**：让节点把项目决定写入 `shared/MEMORY.md`。在该 Mission 的 **文件 → `shared/` → `MEMORY.md`** 查看。受管节点运行 `muho context` 时会自动获得摘要（`mission_notes`），需要完整内容时运行 `muho shared read MEMORY.md`。

同一 Server 下的 Muho Bot 与受管节点共用一个 OpenViking 用户。自动采集会从用户新输入中筛选中英文偏好表达，脱敏后交给 OpenViking 提取；旧项目记忆保持原位不受影响。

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
