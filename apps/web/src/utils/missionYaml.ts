import { tr } from '../i18n';
import {
  KanbanCard,
  Mission,
  MuhoNode,
  normalizeMissionTemplate,
  ReconcileState,
} from '../types/muho';

export const GLOBAL_AGENTS_MD = `# Muho 工作环境
你正运行在 **Muho** 跨机多智能体控制面中（Mission: \`$MUHO_MISSION\`，节点: \`$MUHO_NODE\`）。
- 首次开始或需核对全局背景/节点树/参考位置时，执行 \`muho context\`。
- 跨节点通信、派发子节点、读写共享区/看板、请求人类决策，**必须使用统一 \`muho\` CLI**（禁止直接执行 \`hc send\` / \`hc run\` 绕过审计；只读探测如 \`hc exec\` / \`hc read\` 允许使用）。
- 协作细则见全局 Skill：\`muho\`。`;

export const GLOBAL_MUHO_SKILL_MD = `---
name: muho
description: Muho 跨机多智能体控制面协作协议。当你在 Muho 管理的 Mission 中工作、需要跨节点沟通、派发子任务、更新共享看板、读写共享区或请求人类拍板时使用。
---

# Muho 多智能体协作协议

## 1. 上下文与共享区
- 执行 \`muho context\` 获取项目背景、\`knowledge\` 参考位置、完整节点树（含各节点 \`effective_workspace_path\`）与自身定位。
- 业务规则与避坑经验见当前 Mission 的 \`AGENTS.md\`；远端节点通过 \`muho shared ls/read/write/stage\` 读写 \`shared/\`。
- 需要确认机器真实硬件/Conda 环境时，直接探测（本机命令或 \`hc exec\`），不要猜测。

## 2. 通信与汇报铁律
1. **纵向汇报为主（发给 \`parent\`）**：
   - 子任务完成、到达关键里程碑、或遇阻超出职责权限时，执行 \`muho send <parent> "<content>"\`。
   - 单向进度汇报或收到通知后，**遵守 \`expects_reply=false\` 约定，禁止回复无意义的“收到/谢谢”**。
2. **需要人类决策或验收时，显式触发 \`need_human\`**：
   - 当你是根节点（或需用户拍板实验口径/确认写作方案/验收产出）时，**必须执行 \`muho ask-human --title ... --question ...\`**，将决策卡片推送到用户 Web 工作台 Priority Inbox 并等待回复。
3. **横向协作按需**：
   - 仅存在明确横向依赖时（如 \`exp_manager\` 通知 \`writer\` 经验证的实验结论）才直连平级节点，禁止群聊广播。
4. **公共状态进 \`shared/kanban/\`**：
   - 认领任务、状态推进、绑定产出必须执行 \`muho kanban upsert\`；共享结论与数据写入 \`shared/\`。

## 3. 派生节点与独立验证
- 需要并行或上下文隔离的子任务，执行 \`muho delegate\` 创建受管子节点（按需 \`--worktree\`）。
- 需要后台常驻跑训练或看日志的纯终端，执行 \`muho spawn-terminal\`（默认继承你的 \`effective_workspace_path\`）。
- 关键实验完成后，管理者可派发独立验证节点核查代码改动、日志与指标（结合 \`muho session read <node>\` 按 \`session_id\` 查证）。

## 4. 任务卡片编写规范（Kanban Card Authoring Spec）
- 草稿卡片先写入 \`backlog\`（不触发自动调度），确认可执行后移入 \`todo\`。
- 评估 \`complexity\`（\`low | medium | high\`）：依据改动规模与是否涉及大型新功能增加，并对照 \`muho models ls\` 匹配模型档位。
- 明确 \`t_machine\` / \`t_workspace\`、串联上下文前置 \`depends_on\`（同节点复用）、设定 \`acceptance_type\`（\`dispatcher_quick | review_agent | ask_human\`）、\`acceptance_criteria\` 与 \`lifecycle\`（\`ephemeral | normal\`）。`;

export function generateMissionYaml(mission: Mission): string {
  const lines: string[] = [];
  lines.push('version: 1');
  lines.push('mission:');
  lines.push(`  id: ${mission.id}`);
  lines.push(`  name: "${mission.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  lines.push(`  template: ${normalizeMissionTemplate(mission.template)}`);
  lines.push('  background: |');
  for (const bgLine of mission.background.split('\n')) {
    lines.push(`    ${bgLine}`);
  }

  if (mission.knowledge.length > 0) {
    lines.push('  knowledge:');
    for (const item of mission.knowledge) {
      lines.push(`    - name: "${item.name}"`);
      lines.push(`      location: "${item.location}"`);
    }
  }

  if (mission.scheduler) {
    lines.push('');
    lines.push('scheduler:');
    lines.push(`  enabled: ${mission.scheduler.enabled}`);
    lines.push(`  dispatcher_node: ${mission.scheduler.dispatcher_node}`);
    lines.push(`  max_concurrent_nodes: ${mission.scheduler.max_concurrent_nodes}`);
    lines.push(`  max_rework_rounds: ${mission.scheduler.max_rework_rounds}`);
  }
  if (mission.recovery) {
    lines.push('');
    lines.push('recovery:');
    lines.push(`  auto_resume: ${mission.recovery.auto_resume}`);
    lines.push(`  max_attempts: ${mission.recovery.max_attempts}`);
  }

  lines.push('');
  lines.push('# 扁平化跨机拓扑节点列表（通过 parent 构成森林，由 Muho Reconcile 与 hc-core 保持一致）');
  lines.push('nodes:');
  for (const node of mission.nodes) {
    lines.push(...formatNodeYaml(node));
    lines.push('');
  }

  lines.push('shared:');
  lines.push('  dir: shared # 内置 kanban/ (1-Card-1-File + _schema.yaml)，其余子目录按业务自由组织');

  return lines.join('\n');
}

function formatNodeYaml(node: MuhoNode): string[] {
  const out: string[] = [];
  out.push(`  - id: ${node.id}`);
  if (node.name?.trim()) {
    out.push(`    name: "${node.name.trim().replace(/"/g, '\\"')}"`);
  }
  out.push(`    description: "${node.description}"`);
  out.push(`    parent: ${node.parent ?? 'null'}`);
  out.push('    hc:');
  out.push(`      machine: ${node.hc.machine}`);
  out.push(`      space: ${node.hc.space}`);
  out.push(`      tag: ${node.hc.tag}`);
  out.push(`      address: ${node.hc.paneId ?? 'null'}`);
  out.push('    workspace:');
  out.push(`      path: ${node.workspace.path}`);
  if (node.workspace.isolation && node.workspace.isolation !== 'none') {
    out.push(`      isolation: ${node.workspace.isolation}`);
  }
  if (node.workspace.inheritFrom) {
    out.push(`      inherit_from: ${node.workspace.inheritFrom}`);
  }
  if (node.workspace.effectivePath) {
    out.push(`      effective_workspace_path: ${node.workspace.effectivePath}`);
  }
  out.push(`      description: "${node.workspace.description}"`);
  if (node.agent) {
    out.push('    agent:');
    out.push(`      client: ${node.agent.client}`);
    out.push(`      session_id: ${node.agent.sessionId}`);
    out.push(`      role: "${node.agent.role}"`);
    if (node.agent.config && (node.agent.config.model || node.agent.config.effort)) {
      out.push('      config:');
      if (node.agent.config.model) out.push(`        model: ${node.agent.config.model}`);
      if (node.agent.config.effort) out.push(`        effort: ${node.agent.config.effort}`);
    }
  } else {
    out.push('    agent: null # 纯 Terminal 节点，不运行 Agent');
  }
  return out;
}

export function generateKanbanSchemaYaml(mission: Mission): string {
  const lines: string[] = [
    'version: 1',
    `mission_id: ${mission.id}`,
    'storage: 1-card-1-file  # cards/<CARD_ID>.yaml + SQLite 索引 + version 乐观锁',
    'columns:',
    '  - { id: backlog, label: Backlog }',
    '  - { id: todo, label: Todo }',
    '  - { id: running, label: Running }',
    '  - { id: review, label: Review }',
    '  - { id: done, label: Done }',
    'fields:',
    '  - { key: priority, label: 紧急程度, type: enum, options: [P0, P1, P2], built_in: true }',
    '  - { key: assignee_node, label: 认领节点, type: node_ref, built_in: true }',
  ];

  for (const f of mission.kanbanFields) {
    if (f.options && f.options.length > 0) {
      lines.push(
        `  - { key: ${f.key}, label: "${f.label}", type: enum, options: [${f.options.join(', ')}] }`
      );
    } else {
      lines.push(`  - { key: ${f.key}, label: "${f.label}", type: text }`);
    }
  }
  return lines.join('\n');
}

export function generateKanbanCardYaml(card: KanbanCard): string {
  const lines: string[] = [
    `id: ${card.id}`,
    `version: ${card.version}`,
    `title: "${card.title}"`,
    `status: ${card.status}`,
    `priority: ${card.priority}`,
    `assignee_node: ${card.assigneeNodeId ?? 'null'}`,
    `complexity: ${card.complexity ?? 'null'}`,
    `t_machine: ${card.tMachine ?? 'null'}`,
    `t_workspace: ${card.tWorkspace ?? 'null'}`,
    `depends_on: [${(card.dependsOn ?? []).join(', ')}]`,
    `acceptance_type: ${card.acceptanceType ?? 'dispatcher_quick'}`,
    ...(card.acceptanceCriteria ? [`acceptance_criteria: "${card.acceptanceCriteria}"`] : []),
    `lifecycle: ${card.lifecycle ?? 'ephemeral'}`,
    `updated_at: "${card.updatedAt}"`,
    'summary: |',
    `  ${card.summary}`,
    'fields:',
  ];
  const entries = Object.entries(card.customValues);
  if (entries.length === 0) {
    lines.push('  {}');
  } else {
    for (const [k, v] of entries) {
      lines.push(`  ${k}: "${v}"`);
    }
  }
  return lines.join('\n');
}

export function generateControlTree(mission: Mission): string {
  const sessions = mission.nodes
    .filter((n) => n.agent !== null)
    .map((n) => n.agent!.sessionId);

  const lines: string[] = [
    '.muho/',
    '├── AGENTS.md                       # 全局 Muho 行为规范（<18 行常驻核心）',
    '├── skills/',
    '│   └── muho/',
    '│       └── SKILL.md                # 内置全局 Muho Skill（统一 muho CLI + 协作原则）',
    '└── missions/',
    `    └── ${mission.id}/`,
    '        ├── mission.yaml            # 跨机节点拓扑与共享知识声明（与 hc-core 对齐）',
    '        ├── AGENTS.md               # 本 Mission 专属规则与沉淀经验（可实时编辑推送）',
    '        ├── events.jsonl            # Append-Only 审计账本双写镜像',
    '        ├── skills/                 # 本 Mission 专属 Skill',
    '        ├── sessions/               # 跨机 Harness 原生会话 JSONL 行级增量镜像 (line_offset)',
  ];

  sessions.forEach((sid, idx) => {
    const branch = idx === sessions.length - 1 ? '└──' : '├──';
    lines.push(`        │   ${branch} ${sid}.jsonl`);
  });

  lines.push('        └── shared/                 # 共享数据区（人机共用，经 muho shared 沙箱读写）');
  lines.push('            ├── kanban/             # 1-Card-1-File 看板 + _schema.yaml');
  lines.push('            │   ├── _schema.yaml');
  lines.push(`            │   └── cards/ (${mission.kanbanCards.length} files)`);
  if (mission.id === 'acl-rebuttal') {
    lines.push('            ├── reviews/            # 审稿意见全文 & R2 核验报告');
    lines.push('            └── artifacts/          # 消融汇总表与实验图表');
  } else {
    lines.push('            └── reports/            # 压测基准指标与对比报告');
  }

  return lines.join('\n');
}

export interface ReconcileIssue {
  nodeId: string;
  machine: string;
  state: Exclude<ReconcileState, 'synced'>;
  desired: string;
  live: string;
  plannedAction: string;
}

export function computeMissionReconcileIssues(nodes: MuhoNode[]): ReconcileIssue[] {
  const issues: ReconcileIssue[] = [];
  for (const n of nodes) {
    if (n.reconcileState === 'synced') continue;
    const coord = `${n.hc.machine}:${n.hc.space}/${n.hc.tag}/${n.hc.paneId ?? 'none'}`;
    if (n.reconcileState === 'stopped') {
      issues.push({
        nodeId: n.id,
        machine: n.hc.machine,
        state: 'stopped',
        desired: `${coord} (${n.agent ? `${n.agent.client} ${n.agent.sessionId}` : 'pure terminal'})`,
        live: tr('Pane 已退出 (SIGTERM / PTY drop)'),
        plannedAction: n.agent
          ? tr('原坐标重建 Pane 并执行 {0} --resume {1}', n.agent.client, n.agent.sessionId)
          : tr('原坐标重建纯 Terminal Pane (keep=true)'),
      });
    } else if (n.reconcileState === 'drifted') {
      issues.push({
        nodeId: n.id,
        machine: n.hc.machine,
        state: 'drifted',
        desired: `muho.tag=${n.hc.tag}, muho.parent=${n.parent ?? 'null'}`,
        live: n.reconcileNote ?? tr('hc terminal labels 与 mission.yaml 不一致（热漂移）'),
        plannedAction: tr('热更新 hc terminal.label({0}) 对齐标签与逻辑父子关系（零重启）', n.hc.paneId),
      });
    } else if (n.reconcileState === 'machine_offline') {
      issues.push({
        nodeId: n.id,
        machine: n.hc.machine,
        state: 'machine_offline',
        desired: `machine=${n.hc.machine} connected`,
        live: tr('needs_login（SSH/2FA 凭据过期，节点保留不误标 stopped）'),
        plannedAction: tr('执行 hc machine login {0} 后自动重建 SSH -R 反向隧道并恢复队列', n.hc.machine),
      });
    } else if (n.reconcileState === 'missing') {
      issues.push({
        nodeId: n.id,
        machine: n.hc.machine,
        state: 'missing',
        desired: coord,
        live: tr('hc-core 中尚未创建对应 Pane'),
        plannedAction: tr('调用 hc terminal.run 创建受管窗口并回填 hc.address'),
      });
    } else if (n.reconcileState === 'orphaned') {
      issues.push({
        nodeId: n.id,
        machine: n.hc.machine,
        state: 'orphaned',
        desired: tr('未在 mission.yaml 中声明'),
        live: tr('{0} 仍在运行', coord),
        plannedAction: tr('保留运行态并收编入 mission.yaml（绝不静默误杀）'),
      });
    }
  }
  return issues;
}

export function nextKanbanCardId(mission: Mission): string {
  const prefix =
    mission.kanbanCards[0]?.id.match(/^([A-Z]+)-/)?.[1] ??
    (mission.id === 'llm-serving-bench' ? 'BK' : 'KB');
  let maxNum = 0;
  for (const card of mission.kanbanCards) {
    const m = card.id.match(/-(\d+)$/);
    if (m?.[1]) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(2, '0')}`;
}

export function nowTimeStr(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
