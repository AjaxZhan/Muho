import React, { useMemo, useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  ChevronRight,
  ChevronLeft,
  Check,
  Terminal,
  Bot,
  FileCode2,
  FolderTree,
  AlertCircle,
} from 'lucide-react';
import { HarnessClient, KnowledgeLink, Mission, MuhoNode } from '../types/muho';
import { generateControlTree, generateMissionYaml, nowTimeStr } from '../utils/missionYaml';

interface CreateMissionWizardProps {
  existingMissionIds: string[];
  liveMode?: boolean;
  onClose: () => void;
  onCreate: (mission: Mission) => void;
}

interface DraftNode {
  key: string;
  id: string;
  description: string;
  parent: string | null;
  machine: string;
  space: string;
  tag: string;
  workspacePath: string;
  isolation: 'none' | 'git-worktree';
  isTerminal: boolean;
  client: HarnessClient;
  role: string;
}

function buildLocalPreset(): {
  id: string;
  name: string;
  background: string;
  knowledge: KnowledgeLink[];
  nodes: DraftNode[];
} {
  return {
    id: 'local-collab',
    name: '本机多智能体快速协同',
    background: '本机快速启动的受管节点拓扑：一个主终端与一个受管协作子节点，立即可体验实时 PTY、看板与状态感知投递。',
    knowledge: [{ name: '共享协作目录', location: 'shared/' }],
    nodes: [
      {
        key: 'loc-1',
        id: 'lead',
        description: '本机主控 Shell / 协作者节点',
        parent: null,
        machine: 'local',
        space: 'local-collab',
        tag: 'lead',
        workspacePath: '.',
        isolation: 'none',
        isTerminal: true,
        client: 'codex',
        role: '',
      },
      {
        key: 'loc-2',
        id: 'worker_1',
        description: '本机受管执行终端子节点',
        parent: 'lead',
        machine: 'local',
        space: 'local-collab',
        tag: 'worker',
        workspacePath: '.',
        isolation: 'none',
        isTerminal: true,
        client: 'codex',
        role: '',
      },
    ],
  };
}

function buildUc01Preset(): {
  id: string;
  name: string;
  background: string;
  knowledge: KnowledgeLink[];
  nodes: DraftNode[];
} {
  return {
    id: 'neurips27-ablation',
    name: 'NeurIPS 2027 论文补充实验与修稿',
    background:
      '本地 Mac 负责论文修订与回复信编写，远端 gpu1.tailnet 负责并行消融实验与推理延迟压测，所有结果通过 shared/kanban/ 闭环。',
    knowledge: [
      { name: '审稿意见汇总', location: 'shared/reviews/' },
      { name: '实验代码主仓库', location: 'https://github.com/org/neurips27-code' },
    ],
    nodes: [
      {
        key: 'dn-1',
        id: 'writer',
        description: '本机论文写作与回复信节点',
        parent: null,
        machine: 'local',
        space: 'neurips27-ablation',
        tag: 'writing',
        workspacePath: '~/papers/neurips27',
        isolation: 'none',
        isTerminal: false,
        client: 'codex',
        role: '负责论文修订与回复信撰写，等待用户确认后落稿',
      },
      {
        key: 'dn-2',
        id: 'exp_manager',
        description: '实验总管节点（分派与核验）',
        parent: null,
        machine: 'local',
        space: 'neurips27-ablation',
        tag: 'exp-mgmt',
        workspacePath: '~/papers/neurips27',
        isolation: 'none',
        isTerminal: false,
        client: 'codex',
        role: '统筹实验计划、派发远端执行节点并回填看板',
      },
      {
        key: 'dn-3',
        id: 'exp_worker_1',
        description: '远端 GPU 实验执行节点',
        parent: 'exp_manager',
        machine: 'gpu1.tailnet',
        space: 'neurips27-ablation',
        tag: 'exp-1',
        workspacePath: '/data/work/neurips27-code',
        isolation: 'git-worktree',
        isTerminal: false,
        client: 'codex',
        role: '执行消融实验并向 exp_manager 汇报结果',
      },
      {
        key: 'dn-4',
        id: 'gpu_runner',
        description: '纯 Terminal 节点（自动继承父节点 Worktree）',
        parent: 'exp_worker_1',
        machine: 'gpu1.tailnet',
        space: 'neurips27-ablation',
        tag: 'exp-1',
        workspacePath: '/data/work/neurips27-code',
        isolation: 'none',
        isTerminal: true,
        client: 'codex',
        role: '',
      },
    ],
  };
}

export const CreateMissionWizard: React.FC<CreateMissionWizardProps> = ({
  existingMissionIds,
  liveMode = false,
  onClose,
  onCreate,
}) => {
  const initialPreset = liveMode ? buildLocalPreset() : buildUc01Preset();
  const [preset, setPreset] = useState<'local' | 'uc01'>(liveMode ? 'local' : 'uc01');
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1 state
  const [missionId, setMissionId] = useState(initialPreset.id);
  const [missionName, setMissionName] = useState(initialPreset.name);
  const [background, setBackground] = useState(initialPreset.background);
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>(initialPreset.knowledge);
  const [newKnowName, setNewKnowName] = useState('');
  const [newKnowLoc, setNewKnowLoc] = useState('');

  // Step 2 state
  const [draftNodes, setDraftNodes] = useState<DraftNode[]>(initialPreset.nodes);

  const applyPreset = (next: 'local' | 'uc01') => {
    const data = next === 'local' ? buildLocalPreset() : buildUc01Preset();
    setPreset(next);
    setMissionId(data.id);
    setMissionName(data.name);
    setBackground(data.background);
    setKnowledge(data.knowledge);
    setDraftNodes(data.nodes);
  };

  const sanitizedId = missionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const missionIdDuplicate = existingMissionIds.includes(sanitizedId);
  const missionIdInvalid = !sanitizedId || missionIdDuplicate;

  const duplicateNodeIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of draftNodes) {
      const k = n.id.trim();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return new Set(
      Array.from(counts.entries())
        .filter(([k, c]) => !k || c > 1)
        .map(([k]) => k)
    );
  }, [draftNodes]);

  const nodesInvalid =
    draftNodes.length === 0 ||
    draftNodes.some(
      (n) =>
        !n.id.trim() ||
        !/^[a-zA-Z0-9_-]+$/.test(n.id.trim()) ||
        duplicateNodeIds.has(n.id.trim())
    );

  const previewMission: Mission = useMemo(() => {
    const t = nowTimeStr();
    const idForBuild = sanitizedId || 'new-mission';
    const effectiveMap = new Map<string, string>();

    const nodes: MuhoNode[] = draftNodes.map((dn, idx) => {
      const paneId = `p${idx + 1}`;
      const sessionId = `${dn.client.slice(0, 3)}_${idForBuild.slice(0, 3)}${idx + 1}a9`;
      const basePath = dn.workspacePath || '~/workspace';
      let effectivePath = basePath;
      let inheritFrom: string | undefined;

      if (!dn.isTerminal && dn.isolation === 'git-worktree') {
        effectivePath = `${basePath}/.muho-worktrees/${idForBuild}/${dn.id}`;
      } else if (dn.isTerminal && dn.parent && effectiveMap.has(dn.parent)) {
        effectivePath = effectiveMap.get(dn.parent)!;
        inheritFrom = dn.parent;
      }
      effectiveMap.set(dn.id, effectivePath);

      return {
        id: dn.id.trim() || `node_${idx + 1}`,
        description: dn.description || '受管拓扑节点',
        parent: dn.parent,
        hc: {
          machine: dn.machine || 'local',
          space: dn.space || idForBuild,
          tag: dn.tag || 'default',
          paneId,
        },
        workspace: {
          path: basePath,
          effectivePath,
          inheritFrom,
          isolation: dn.isTerminal ? 'none' : dn.isolation,
          description: dn.description || '节点工作区',
        },
        agent: dn.isTerminal
          ? null
          : {
              client: dn.client,
              sessionId,
              role: dn.role || '协同执行当前 Mission 分配的任务',
              config: {
                model: dn.client === 'claude' ? 'claude-4.5-sonnet' : 'gpt-5-codex',
                effort: 'high',
              },
            },
        status: dn.isTerminal ? 'idle' : idx === 0 ? 'idle' : 'working',
        statusReason: dn.isTerminal ? '纯 Terminal 就绪' : '已由 Muho 控制面初始化并同步 Skill',
        reconcileState: 'synced',
        queuedMessages: [],
        terminalLines: [
          {
            id: `init-${idx}-1`,
            time: t,
            kind: 'muho',
            text: `[hc-core] 已在 ${dn.machine} 创建窗口 ${dn.space}/${dn.tag}/${paneId} (cwd=${effectivePath})`,
          },
          {
            id: `init-${idx}-2`,
            time: t,
            kind: dn.isTerminal ? 'prompt' : 'success',
            text: dn.isTerminal
              ? `user@${dn.machine}:${effectivePath}$ # 纯 Terminal 节点已就绪`
              : `[muho-sync] 已无损注入全局 Muho Skill 与 .muho/missions/${idForBuild}/AGENTS.md (${dn.client} session ${sessionId})`,
          },
        ],
        sessionMirror: dn.isTerminal
          ? []
          : [
              {
                lineOffset: 1,
                timestamp: t,
                type: 'session_meta',
                summary: `SessionStart Hook bound ${dn.client} session ${sessionId} on ${dn.machine}`,
                rawJson: JSON.stringify({
                  event: 'session_init',
                  session_id: sessionId,
                  machine: dn.machine,
                  mission: idForBuild,
                }),
              },
            ],
      };
    });

    return {
      id: idForBuild,
      name: missionName.trim() || idForBuild,
      background: background.trim() || '新建跨机多智能体协同任务。',
      agentsMd: `## Mission 专属规则\n1. 所有公共状态与任务进展必须及时回填至 \`shared/kanban/\`。\n2. 子节点遇阻超出权限时默认向父节点汇报，或执行 \`muho ask-human\` 冒泡至 Priority Inbox。`,
      knowledge,
      nodes,
      kanbanFields: [
        { key: 'category', label: '任务维度', options: ['实验', '写作', '验证'] },
        { key: 'artifact', label: '关联产出' },
      ],
      kanbanCards: [
        {
          id: 'KB-01',
          title: `初始化 ${idForBuild} 实验基线与共享资料`,
          status: 'todo',
          priority: 'P0',
          assigneeNodeId: nodes[1]?.id ?? nodes[0]?.id ?? null,
          summary: '由新建向导自动生成的初始看板任务卡片',
          updatedAt: t.slice(0, 5),
          version: 1,
          customValues: { category: '实验', artifact: 'shared/' },
        },
      ],
      auditEvents: [
        {
          id: `init-ev-${Date.now()}`,
          timestamp: t,
          from: 'muho-control',
          to: nodes.map((n) => n.id).join(', '),
          deliveryType: 'reconcile',
          summary: `初始化 Mission ${idForBuild}，完成 ${nodes.length} 个跨机节点与 hc-core 首次拓扑对齐`,
          payload: {
            mission_id: idForBuild,
            nodes_created: nodes.length,
            control_tree: `.muho/missions/${idForBuild}/`,
          },
          hcTrace: {
            machine: 'multi-host',
            pane: nodes.map((n) => `${n.hc.machine}:${n.hc.paneId}`).join(', '),
            statusAtSend: 'bootstrapped',
            action: 'muho mission create + hc-core reconcile',
          },
          relatedNodeId: nodes[0]?.id,
        },
      ],
      inboxItems: [],
      createdAt: `2026-12-08 ${t.slice(0, 5)}`,
    };
  }, [sanitizedId, missionName, background, knowledge, draftNodes]);

  const yamlPreview = useMemo(() => generateMissionYaml(previewMission), [previewMission]);
  const treePreview = useMemo(() => generateControlTree(previewMission), [previewMission]);

  const addKnowledge = () => {
    if (!newKnowName.trim() || !newKnowLoc.trim()) return;
    setKnowledge((prev) => [...prev, { name: newKnowName.trim(), location: newKnowLoc.trim() }]);
    setNewKnowName('');
    setNewKnowLoc('');
  };

  const addDraftNode = (isTerminal: boolean) => {
    const idx = draftNodes.length + 1;
    const candidateBase = isTerminal ? `term_runner_${idx}` : `agent_node_${idx}`;
    const useLocal = liveMode || preset === 'local';
    setDraftNodes((prev) => [
      ...prev,
      {
        key: `dn-${Date.now()}-${idx}`,
        id: candidateBase,
        description: isTerminal ? '受管纯 Terminal 日志与执行窗口' : '新增协同智能体节点',
        parent: prev[prev.length - 1]?.id ?? null,
        machine: useLocal ? 'local' : 'gpu1.tailnet',
        space: sanitizedId || 'new-mission',
        tag: isTerminal ? 'runner' : `worker-${idx}`,
        workspacePath: useLocal ? '.' : '/data/work/project',
        isolation: isTerminal || useLocal ? 'none' : 'git-worktree',
        isTerminal,
        client: 'codex',
        role: isTerminal ? '' : '执行分配的子任务并向父节点汇报',
      },
    ]);
  };

  const updateDraftNode = (index: number, patch: Partial<DraftNode>) => {
    setDraftNodes((prev) => {
      const oldId = prev[index].id;
      const newId = patch.id !== undefined ? patch.id : oldId;
      return prev.map((n, i) => {
        if (i === index) return { ...n, ...patch };
        // Keep children's parent reference synced when a node is renamed!
        if (patch.id !== undefined && oldId && n.parent === oldId) {
          return { ...n, parent: newId };
        }
        return n;
      });
    });
  };

  const removeDraftNode = (index: number) => {
    const targetId = draftNodes[index].id;
    setDraftNodes((prev) =>
      prev
        .filter((_, i) => i !== index)
        .map((n) => (n.parent === targetId ? { ...n, parent: null } : n))
    );
  };

  const canAdvanceFromStep1 = !missionIdInvalid;
  const canAdvanceFromStep2 = !nodesInvalid;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-primary">
              新建 Mission 交互式向导
            </h2>
            <p className="text-[12px] text-secondary mt-0.5">
              声明项目背景、共用知识与跨机节点树，一键生成 <code className="font-mono-code">.muho/</code> 控制树并与 <code className="font-mono-code">hc-core</code> 对齐
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="flex items-center gap-2 border-b border-hairline bg-elevated/40 px-6 py-3 text-[12px]">
          {[
            { num: 1, title: '1. 基本信息与共享知识' },
            { num: 2, title: '2. 初始跨机节点拓扑 (nodes)' },
            { num: 3, title: '3. 预览 mission.yaml 与 .muho/' },
          ].map((s, idx) => (
            <React.Fragment key={s.num}>
              <button
                onClick={() => {
                  if (s.num === 2 && !canAdvanceFromStep1) return;
                  if (s.num === 3 && (!canAdvanceFromStep1 || !canAdvanceFromStep2)) return;
                  setStep(s.num as 1 | 2 | 3);
                }}
                className={`flex items-center gap-2 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                  step === s.num
                    ? 'bg-surface text-primary border border-hairline shadow-2xs'
                    : step > s.num
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-muted hover:text-secondary'
                }`}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-mono-code ${
                    step === s.num
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : step > s.num
                      ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                      : 'bg-zinc-500/15 text-muted'
                  }`}
                >
                  {step > s.num ? <Check className="h-2.5 w-2.5" /> : s.num}
                </span>
                {s.title}
              </button>
              {idx < 2 && <ChevronRight className="h-3.5 w-3.5 text-muted" />}
            </React.Fragment>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {step === 1 && (
            <div className="space-y-4">
              {/* Starter preset selector for zero-friction setup */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => applyPreset('local')}
                  className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                    preset === 'local'
                      ? 'border-accent bg-accent-soft'
                      : 'border-hairline bg-elevated/35 hover:bg-elevated/70'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold text-primary">
                    本机双节点快速起步 (Local)
                  </div>
                  <div className="text-[11px] text-secondary mt-0.5">
                    开箱即用，无需远端 GPU，立即在 local 启动受管窗口
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset('uc01')}
                  className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                    preset === 'uc01'
                      ? 'border-accent bg-accent-soft'
                      : 'border-hairline bg-elevated/35 hover:bg-elevated/70'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold text-primary">
                    跨机论文 / 实验协同 (UC-01)
                  </div>
                  <div className="text-[11px] text-secondary mt-0.5">
                    本机写作 + 远端 gpu1 worktree 实验 + 继承日志终端
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1.5">
                    Mission ID <span className="text-muted font-mono-code">(.muho/missions/&lt;id&gt;)</span>
                  </label>
                  <input
                    value={missionId}
                    onChange={(e) => setMissionId(e.target.value)}
                    placeholder="e.g. neurips27-ablation"
                    className={`w-full rounded-lg border bg-canvas px-3 py-2 font-mono-code text-[12.5px] text-primary focus:outline-none ${
                      missionIdInvalid
                        ? 'border-rose-500 focus:border-rose-500'
                        : 'border-hairline focus:border-sky-500'
                    }`}
                  />
                  {missionIdDuplicate && (
                    <div className="mt-1 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                      <AlertCircle className="h-3 w-3" />
                      Mission ID「{sanitizedId}」已存在，请更换唯一标识
                    </div>
                  )}
                  {!sanitizedId && (
                    <div className="mt-1 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                      <AlertCircle className="h-3 w-3" />
                      请输入有效的 Mission ID（字母/数字/连字符）
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1.5">
                    显示名称
                  </label>
                  <input
                    value={missionName}
                    onChange={(e) => setMissionName(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1.5">
                  任务背景（自动同步至各受管节点，无需每次复述）
                </label>
                <textarea
                  rows={3}
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary focus:border-sky-500 focus:outline-none"
                />
              </div>

              {/* Knowledge list */}
              <div className="rounded-xl border border-hairline bg-elevated/35 p-4 space-y-3">
                <div>
                  <div className="text-[12.5px] font-medium text-primary">
                    共用知识位置 (<code className="font-mono-code text-[11.5px]">knowledge</code>)
                  </div>
                  <div className="text-[11px] text-muted">
                    声明审稿意见、Overleaf 链接、远端仓库或参考目录，避免 Agent 四处盲查
                  </div>
                </div>

                <div className="space-y-1.5">
                  {knowledge.map((k, idx) => (
                    <div
                      key={`${k.name}-${idx}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface px-3 py-2 text-[12px]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-medium text-primary shrink-0">{k.name}</span>
                        <span className="truncate font-mono-code text-[11.5px] text-sky-700 dark:text-sky-400">
                          {k.location}
                        </span>
                      </div>
                      <button
                        onClick={() => setKnowledge((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-muted hover:text-rose-500 transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <input
                    value={newKnowName}
                    onChange={(e) => setNewKnowName(e.target.value)}
                    placeholder="资料名称（如：Overleaf 论文链接）"
                    className="flex-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-primary focus:border-sky-500 focus:outline-none"
                  />
                  <input
                    value={newKnowLoc}
                    onChange={(e) => setNewKnowLoc(e.target.value)}
                    placeholder="路径或 URL（如：shared/reviews/）"
                    className="flex-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 font-mono-code text-[12px] text-primary focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    onClick={addKnowledge}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12px] text-secondary">
                  配置初始跨机拓扑节点：支持多个 <code className="font-mono-code">parent: null</code> 根节点（森林）及 <code className="font-mono-code">git-worktree</code> 隔离与子节点路径继承。
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => addDraftNode(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] font-medium text-primary hover:bg-elevated transition-colors cursor-pointer"
                  >
                    <Bot className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    + 智能体节点
                  </button>
                  <button
                    onClick={() => addDraftNode(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-1.5 text-[12px] font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-500/15 transition-colors cursor-pointer"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    + 纯 Terminal 节点
                  </button>
                </div>
              </div>

              {nodesInvalid && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-700 dark:text-rose-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  存在空节点 ID 或重复的节点 ID，请确保每个节点的 ID 唯一。
                </div>
              )}

              <div className="space-y-2.5">
                {draftNodes.map((node, idx) => {
                  const isDupId = !node.id.trim() || duplicateNodeIds.has(node.id.trim());
                  return (
                    <div
                      key={node.key}
                      className={`rounded-xl border p-3.5 space-y-2.5 ${
                        isDupId
                          ? 'border-rose-500/50 bg-rose-500/5'
                          : 'border-hairline bg-elevated/35'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-medium ${
                              node.isTerminal
                                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300'
                                : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            }`}
                          >
                            {node.isTerminal ? (
                              <>
                                <Terminal className="h-3 w-3" /> 纯 Terminal (agent: null)
                              </>
                            ) : (
                              <>
                                <Bot className="h-3 w-3" /> 智能体节点
                              </>
                            )}
                          </span>
                          <input
                            value={node.id}
                            onChange={(e) => updateDraftNode(idx, { id: e.target.value })}
                            placeholder="节点 ID"
                            className={`w-36 rounded border bg-surface px-2 py-0.5 font-mono-code text-[12px] font-medium text-primary focus:outline-none ${
                              isDupId
                                ? 'border-rose-500'
                                : 'border-hairline focus:border-sky-500'
                            }`}
                          />
                          <input
                            value={node.description}
                            onChange={(e) => updateDraftNode(idx, { description: e.target.value })}
                            placeholder="节点职责简述"
                            className="w-56 sm:w-64 rounded border border-hairline bg-surface px-2 py-0.5 text-[12px] text-secondary focus:border-sky-500 focus:outline-none"
                          />
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => updateDraftNode(idx, { isTerminal: !node.isTerminal })}
                            className="rounded border border-hairline bg-surface px-2 py-0.5 text-[11px] text-secondary hover:text-primary cursor-pointer"
                          >
                            切换为{node.isTerminal ? '智能体' : '纯终端'}
                          </button>
                          {draftNodes.length > 1 && (
                            <button
                              onClick={() => removeDraftNode(idx)}
                              className="text-muted hover:text-rose-500 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                        <div>
                          <span className="text-[10.5px] text-muted">hc.machine</span>
                          <input
                            value={node.machine}
                            onChange={(e) => updateDraftNode(idx, { machine: e.target.value })}
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <span className="text-[10.5px] text-muted">hc.space</span>
                          <input
                            value={node.space}
                            onChange={(e) => updateDraftNode(idx, { space: e.target.value })}
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <span className="text-[10.5px] text-muted">hc.tag</span>
                          <input
                            value={node.tag}
                            onChange={(e) => updateDraftNode(idx, { tag: e.target.value })}
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <div>
                          <span className="text-[10.5px] text-muted">parent 父节点</span>
                          <select
                            value={node.parent ?? ''}
                            onChange={(e) =>
                              updateDraftNode(idx, { parent: e.target.value || null })
                            }
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                          >
                            <option value="">null (根节点)</option>
                            {draftNodes
                              .filter((other) => other.key !== node.key && other.id.trim())
                              .map((other) => (
                                <option key={other.key} value={other.id}>
                                  {other.id}
                                </option>
                              ))}
                          </select>
                        </div>
                      </div>

                      {/* Always show workspacePath + isolation + Harness client */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11.5px]">
                        <div>
                          <span className="text-[10.5px] text-muted">
                            workspace.path
                            {node.isTerminal && node.parent ? ' (默认继承父节点 effective_path)' : ''}
                          </span>
                          <input
                            value={node.workspacePath}
                            onChange={(e) =>
                              updateDraftNode(idx, { workspacePath: e.target.value })
                            }
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        {!node.isTerminal && (
                          <>
                            <div>
                              <span className="text-[10.5px] text-muted">workspace.isolation</span>
                              <select
                                value={node.isolation}
                                onChange={(e) =>
                                  updateDraftNode(idx, {
                                    isolation: e.target.value as 'none' | 'git-worktree',
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                              >
                                <option value="none">none（直接使用主目录）</option>
                                <option value="git-worktree">git-worktree（自动隔离）</option>
                              </select>
                            </div>
                            <div>
                              <span className="text-[10.5px] text-muted">Harness client</span>
                              <select
                                value={node.client}
                                onChange={(e) =>
                                  updateDraftNode(idx, {
                                    client: e.target.value as HarnessClient,
                                  })
                                }
                                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 font-mono-code text-primary focus:border-sky-500 focus:outline-none"
                              >
                                <option value="codex">codex</option>
                                <option value="claude">claude</option>
                                <option value="agy">agy</option>
                                <option value="pi">pi</option>
                              </select>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="flex flex-col rounded-xl border border-hairline bg-terminal overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11.5px] text-zinc-300">
                  <span className="flex items-center gap-1.5 font-mono-code">
                    <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                    .muho/missions/{sanitizedId || 'new-mission'}/mission.yaml
                  </span>
                  <span className="text-[10px] text-emerald-400 font-mono-code">实时生成</span>
                </div>
                <pre className="flex-1 overflow-auto p-3.5 font-mono-code text-[11px] leading-relaxed text-zinc-200 max-h-[380px]">
                  {yamlPreview}
                </pre>
              </div>

              <div className="flex flex-col rounded-xl border border-hairline bg-terminal overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11.5px] text-zinc-300">
                  <span className="flex items-center gap-1.5 font-mono-code">
                    <FolderTree className="h-3.5 w-3.5 text-violet-400" />
                    本地 .muho/ 控制树预览
                  </span>
                  <span className="text-[10px] text-zinc-400 font-mono-code">无 FUSE · 仅控制面</span>
                </div>
                <pre className="flex-1 overflow-auto p-3.5 font-mono-code text-[11px] leading-relaxed text-zinc-300 max-h-[380px]">
                  {treePreview}
                </pre>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-6 py-3.5">
          <button
            onClick={() => (step > 1 ? setStep((step - 1) as 1 | 2) : onClose())}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
          >
            {step > 1 ? (
              <>
                <ChevronLeft className="h-3.5 w-3.5" />
                上一步
              </>
            ) : (
              '取消'
            )}
          </button>

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                disabled={(step === 1 && !canAdvanceFromStep1) || (step === 2 && !canAdvanceFromStep2)}
                onClick={() => setStep((step + 1) as 2 | 3)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                下一步
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                disabled={!canAdvanceFromStep1 || !canAdvanceFromStep2}
                onClick={() => onCreate(previewMission)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-sky-500 shadow-xs disabled:opacity-40 cursor-pointer"
              >
                <Check className="h-4 w-4" />
                创建并进入控制台
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
