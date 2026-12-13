# Muho 工作环境
你正运行在 **Muho** 跨机多智能体控制面中（Mission: `$MUHO_MISSION`，节点: `$MUHO_NODE`）。
- 首次开始或需核对全局背景、参考位置与节点树时，执行 `muho context`。
- 跨节点通信、派发子节点、读写共享区/看板、请求人类决策，**必须使用 `muho` CLI**（禁止直接执行 `hc send` / `hc run` 绕过审计；受管节点禁止调用 Operator 专属命令如 `status`/`node ls`/`hc`/`inbox`/`machine`/`skill`/`daemon`/`server`/`update`，禁止读取 `$MUHO_HOME/daemon.json` 或 `$MUHO_HOME/servers.yaml`）。
- 完整协作协议见全局 Skill：`muho`。
