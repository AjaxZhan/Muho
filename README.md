# Muho — Cross-Machine Multi-Agent Mission Control

面向跨机异构工作流（如本地写作/规划 + 远端 GPU 编码/实验）的多智能体任务控制面，原生构建于 **Herdr (`hc-core`)** 与 CLI Coding Harness（**Codex / Claude Code / AGY / Pi**）之上。

## 核心文档
- 产品需求文档：[PRD.md](./PRD.md)（v1.0 定稿）
- 系统架构与详细设计：[docs/README.md](./docs/README.md)（v1.0 模块化设计文档体系、ADR 与架构图）

## 交互式 Web 工作台 Demo（v1.0）
位置：[apps/web](./apps/web)（React 19 + TypeScript + Vite + Tailwind CSS v4 + React Flow）

```bash
cd apps/web
bun install
bun run dev
```

### Demo 内置核心交互体验（默认场景：`icse27-rebuttal`）
- **Mission 管理视图 & 3 步初始化向导**：支持新建 Mission、配置智能体/纯终端节点并实时预览 `mission.yaml`。
- **双根节点拓扑树（React Flow）+ 可拖拽分栏 `hc` 窗口控制台**：支持派生子节点、横向通信流连线开关、状态感知排队→模拟回合完成自动 `<muho_inbox>` 投递、纯 Terminal 节点只读观察/接管与 Worktree 继承、`--resume` 会话复活。
- **内嵌 `shared/kanban/` 看板 + 多维表双视图**：支持拖拽流转状态、动态新增自定义字段、单卡编辑与 `cards/<ID>.yaml` / `_schema.yaml` 审阅。
- **单窗口改动审查（Diff）**：支持 `Last Turn` / `Task 全量`、`NEW · untracked` 新建文件徽章、行级批注回注对应 `hc` 窗口。
- **通信审计与 Priority Inbox (`need_human`)**：支持一键处理 OOM / 写作确认卡片并实时联动节点状态、终端输出与项目 `AGENTS.md`。
- **多状态 Reconcile 干跑预览**：支持模拟 `stopped` / `drifted` / `machine_offline` 三类漂移并预览对齐动作。
- **交互式 `.muho/` 控制树与 `Cmd+K` 命令面板**：支持直接查看全局 `.muho/AGENTS.md`、`.muho/skills/muho/SKILL.md`，以及在线编辑并推送项目 `AGENTS.md`。
