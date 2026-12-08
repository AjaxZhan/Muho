import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Check,
  Terminal,
  Bot,
  FileCode2,
  AlertCircle,
  Sparkles,
  GitBranch,
  SlidersHorizontal,
  Copy,
  RefreshCw,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import { HarnessClient, KnowledgeLink, Mission, MuhoNode } from '../types/muho';
import { daemonApi, DaemonMachineInfo } from '../api/daemonClient';
import { generateMissionYaml, nowTimeStr } from '../utils/missionYaml';
import { Select, SelectOption } from './Select';
import {
  AGENT_CLIENT_GUIDES,
  buildAgentCreateMissionPrompt,
  GuideClientId,
} from './AgentGuideModal';

interface CreateMissionWizardProps {
  existingMissionIds: string[];
  liveMode?: boolean;
  defaultMode?: 'agent' | 'manual';
  availableMachines?: DaemonMachineInfo[];
  onClose: () => void;
  onCreate: (mission: Mission) => void;
  onOpenDetectedMission?: (missionId: string) => void;
  onOpenAgentGuide?: () => void;
}

interface DraftNode {
  key: string;
  id: string;
  description: string;
  parent: string | null;
  machine: string;
  tag: string;
  workspacePath: string;
  isolation: 'none' | 'git-worktree';
  isTerminal: boolean;
  client: HarnessClient;
  role: string;
}

const HARNESS_OPTIONS: SelectOption[] = [
  { value: 'codex', label: 'Codex', dotClass: 'bg-blue-500' },
  { value: 'claude', label: 'Claude', dotClass: 'bg-amber-500' },
  { value: 'agy', label: 'Antigravity', dotClass: 'bg-violet-500' },
  { value: 'pi', label: 'Pi', dotClass: 'bg-cyan-500' },
];

export const CreateMissionWizard: React.FC<CreateMissionWizardProps> = ({
  existingMissionIds,
  liveMode = false,
  defaultMode = 'agent',
  availableMachines = [],
  onClose,
  onCreate,
  onOpenDetectedMission,
  onOpenAgentGuide,
}) => {
  const [createMode, setCreateMode] = useState<'agent' | 'manual'>(defaultMode);
  const [step, setStep] = useState<1 | 2>(1);
  const [showYamlPreview, setShowYamlPreview] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [showKnowledge, setShowKnowledge] = useState(false);

  // Agent-assisted creation state
  const [agentClient, setAgentClient] = useState<GuideClientId>('codex');
  const [agentGoal, setAgentGoal] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [checkingLive, setCheckingLive] = useState(false);
  const [detectedMissionId, setDetectedMissionId] = useState<string | null>(null);

  const initialIdsRef = React.useRef<Set<string>>(new Set(existingMissionIds));
  const agentPrompt = useMemo(
    () => buildAgentCreateMissionPrompt(agentGoal, availableMachines, agentClient),
    [agentGoal, availableMachines, agentClient]
  );

  // Auto-detect new missions created externally by the user's Agent via `muho mission create`
  const checkForNewMission = React.useCallback(async () => {
    if (!liveMode) return;
    setCheckingLive(true);
    try {
      const latest = await daemonApi.listMissions();
      const newlyCreated = latest.find((m) => !initialIdsRef.current.has(m.id));
      if (newlyCreated) {
        setDetectedMissionId(newlyCreated.id);
      }
    } catch {
      // Ignore transient poll failure
    } finally {
      setCheckingLive(false);
    }
  }, [liveMode]);

  useEffect(() => {
    if (!liveMode || createMode !== 'agent' || detectedMissionId) return;
    const timer = window.setInterval(() => {
      void checkForNewMission();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [liveMode, createMode, detectedMissionId, checkForNewMission]);

  // Step 1 — clean blank defaults (no fake text to manually clear)
  const [missionId, setMissionId] = useState('');
  const [missionName, setMissionName] = useState('');
  const [background, setBackground] = useState('');
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>([]);
  const [newKnowName, setNewKnowName] = useState('');
  const [newKnowLoc, setNewKnowLoc] = useState('');

  // Step 2 — starts with 1 clean local node so creating a mission takes seconds
  const [draftNodes, setDraftNodes] = useState<DraftNode[]>([
    {
      key: 'dn-1',
      id: 'lead',
      description: '',
      parent: null,
      machine: 'local',
      tag: 'lead',
      workspacePath: liveMode ? '.' : '~/workspace',
      isolation: 'none',
      isTerminal: false,
      client: 'codex',
      role: '负责当前 Mission 的主控推进与结果汇总',
    },
  ]);

  const machineOptions = useMemo<SelectOption[]>(() => {
    const map = new Map<string, SelectOption>();
    map.set('local', {
      value: 'local',
      label: 'local',
      dotClass: 'bg-emerald-500',
      meta: '本机',
    });
    for (const m of availableMachines) {
      map.set(m.name, {
        value: m.name,
        label: m.name,
        dotClass: m.state === 'connected' ? 'bg-emerald-500' : 'bg-rose-500',
        meta: m.state === 'connected' ? '在线' : m.state,
      });
    }
    for (const n of draftNodes) {
      if (n.machine && !map.has(n.machine)) {
        map.set(n.machine, {
          value: n.machine,
          label: n.machine,
          dotClass: 'bg-zinc-400',
          meta: '自定义',
        });
      }
    }
    return Array.from(map.values());
  }, [availableMachines, draftNodes]);

  const fillExample = () => {
    const baseId = existingMissionIds.includes('icse27-rebuttal')
      ? `rebuttal-${Date.now().toString().slice(-3)}`
      : 'icse27-rebuttal';
    const remoteHost = availableMachines[0]?.name ?? 'gpu1.tailnet';
    setMissionId(baseId);
    setMissionName('ICSE 2027 论文补充实验与修稿');
    setBackground('本机负责论文修订与回复信，远端负责消融实验，结果汇总到 shared/kanban/。');
    setKnowledge([
      { name: '审稿意见', location: 'shared/reviews/' },
      { name: '代码仓库', location: '~/projects/icse27-code' },
    ]);
    setShowKnowledge(true);
    setDraftNodes([
      {
        key: 'ex-1',
        id: 'writer',
        description: '论文与回复信主控',
        parent: null,
        machine: 'local',
        tag: 'writing',
        workspacePath: '~/papers/icse27',
        isolation: 'none',
        isTerminal: false,
        client: 'codex',
        role: '负责论文修订与回复信撰写',
      },
      {
        key: 'ex-2',
        id: 'exp_worker',
        description: '消融实验节点',
        parent: 'writer',
        machine: remoteHost,
        tag: 'exp',
        workspacePath: '/data/work/icse27-code',
        isolation: 'git-worktree',
        isTerminal: false,
        client: 'codex',
        role: '执行消融实验并汇报结果',
      },
    ]);
  };

  const sanitizedId = missionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const missionIdDuplicate = Boolean(sanitizedId) && existingMissionIds.includes(sanitizedId);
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
      const cleanNodeId = dn.id.trim() || `node_${idx + 1}`;
      const sessionId = `${dn.client.slice(0, 3)}_${idForBuild.slice(0, 3)}${idx + 1}a9`;
      const basePath = dn.workspacePath.trim() || '.';
      let effectivePath = basePath;
      let inheritFrom: string | undefined;

      if (!dn.isTerminal && dn.isolation === 'git-worktree') {
        effectivePath = `${basePath}/.muho-worktrees/${idForBuild}/${cleanNodeId}`;
      } else if (dn.isTerminal && dn.parent && effectiveMap.has(dn.parent)) {
        effectivePath = effectiveMap.get(dn.parent)!;
        inheritFrom = dn.parent;
      }
      effectiveMap.set(cleanNodeId, effectivePath);

      return {
        id: cleanNodeId,
        description: dn.description.trim() || (dn.isTerminal ? '受管终端' : '受管智能体'),
        parent: dn.parent,
        hc: {
          machine: dn.machine.trim() || 'local',
          space: idForBuild,
          tag: dn.tag.trim() || cleanNodeId,
          paneId,
        },
        workspace: {
          path: basePath,
          effectivePath,
          inheritFrom,
          isolation: dn.isTerminal ? 'none' : dn.isolation,
          description: dn.description.trim() || '节点工作区',
        },
        agent: dn.isTerminal
          ? null
          : {
              client: dn.client,
              sessionId,
              role: dn.role.trim() || '协同推进当前 Mission 任务',
              config: {
                model: dn.client === 'claude' ? 'claude-4.5-sonnet' : 'gpt-5-codex',
                effort: 'high',
              },
            },
        status: dn.isTerminal ? 'idle' : idx === 0 ? 'idle' : 'working',
        statusReason: dn.isTerminal ? '纯终端就绪' : '已初始化',
        reconcileState: 'synced',
        queuedMessages: [],
        terminalLines: [
          {
            id: `init-${idx}-1`,
            time: t,
            kind: 'muho',
            text: `[hc-core] ${dn.machine || 'local'}:${idForBuild}/${dn.tag || cleanNodeId} (cwd=${effectivePath})`,
          },
        ],
        sessionMirror: [],
      };
    });

    return {
      id: idForBuild,
      name: missionName.trim() || idForBuild,
      background: background.trim() || `${missionName.trim() || idForBuild} 协同任务`,
      agentsMd: `## Mission 专属规则\n1. 所有公共状态与任务进展及时回填至 \`shared/kanban/\`。\n2. 遇阻超出权限时向父节点汇报，或执行 \`muho ask-human\` 推送至 Priority Inbox。`,
      knowledge,
      nodes,
      kanbanFields: [],
      kanbanCards: [],
      auditEvents: [],
      inboxItems: [],
      createdAt: `2026-12-08 ${t.slice(0, 5)}`,
    };
  }, [sanitizedId, missionName, background, knowledge, draftNodes]);

  const yamlPreview = useMemo(() => generateMissionYaml(previewMission), [previewMission]);

  const addKnowledge = () => {
    if (!newKnowName.trim() || !newKnowLoc.trim()) return;
    setKnowledge((prev) => [...prev, { name: newKnowName.trim(), location: newKnowLoc.trim() }]);
    setNewKnowName('');
    setNewKnowLoc('');
  };

  const addDraftNode = (isTerminal: boolean, parentOverride?: string | null) => {
    const idx = draftNodes.length + 1;
    const base = isTerminal ? `shell_${idx}` : `worker_${idx}`;
    const parentNode = parentOverride
      ? draftNodes.find((n) => n.id === parentOverride)
      : null;
    setDraftNodes((prev) => [
      ...prev,
      {
        key: `dn-${Date.now()}-${idx}`,
        id: base,
        description: '',
        parent: parentOverride !== undefined ? parentOverride : null,
        machine: parentNode?.machine ?? 'local',
        tag: base,
        workspacePath: parentNode?.workspacePath ?? (liveMode ? '.' : '~/workspace'),
        isolation: 'none',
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
        if (i === index) {
          const nextTag =
            patch.id !== undefined && (n.tag === oldId || !n.tag) ? newId : (patch.tag ?? n.tag);
          return { ...n, ...patch, tag: nextTag };
        }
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

  const canCreate = !missionIdInvalid && !nodesInvalid;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        {/* Clean Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h2 className="text-[15px] font-semibold text-primary">新建 Mission</h2>
            <div className="inline-flex items-center rounded-lg border border-hairline bg-elevated/60 p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => {
                  setShowYamlPreview(false);
                  setCreateMode('agent');
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  createMode === 'agent'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                <Sparkles className="h-3 w-3 text-accent" />
                让 Agent 创建
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowYamlPreview(false);
                  setCreateMode('manual');
                }}
                className={`rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  createMode === 'manual'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                手动表单
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {createMode === 'manual' ? (
              <button
                type="button"
                onClick={fillExample}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
              >
                <Sparkles className="h-3 w-3 text-accent" />
                填入示例
              </button>
            ) : (
              onOpenAgentGuide && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAgentGuide();
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
                >
                  客户端配置引导
                </button>
              )
            )}
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Manual Sub-step strip (only shown in manual mode) */}
        {createMode === 'manual' && !showYamlPreview && (
          <div className="flex items-center gap-2 border-b border-hairline bg-elevated/30 px-5 py-2 text-[11.5px]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                step === 1 ? 'bg-surface text-primary border border-hairline' : 'text-secondary hover:text-primary'
              }`}
            >
              1. 基本信息
            </button>
            <ChevronRight className="h-3 w-3 text-muted" />
            <button
              type="button"
              disabled={missionIdInvalid}
              onClick={() => setStep(2)}
              className={`rounded-md px-2 py-0.5 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                step === 2 ? 'bg-surface text-primary border border-hairline' : 'text-secondary hover:text-primary'
              }`}
            >
              2. 节点 ({draftNodes.length})
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {createMode === 'agent' ? (
            <div className="space-y-4">
              {detectedMissionId && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-[12.5px]">
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-medium">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      已检测到 Agent 新建的 Mission：
                      <code className="ml-1 font-mono-code font-semibold">{detectedMissionId}</code>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenDetectedMission?.(detectedMissionId);
                      onClose();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-emerald-500 cursor-pointer"
                  >
                    立即进入
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-hairline bg-elevated/60 p-0.5 text-[11.5px]">
                  {AGENT_CLIENT_GUIDES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setAgentClient(c.id)}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                        agentClient === c.id
                          ? 'bg-surface text-primary shadow-2xs'
                          : 'text-secondary hover:text-primary'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11.5px] text-secondary">
                  复制下方指令发给你的 Agent，自动创建并拉起节点
                </span>
              </div>

              <input
                autoFocus
                value={agentGoal}
                onChange={(e) => setAgentGoal(e.target.value)}
                placeholder="一句话描述想做的事（可选），如：本机写论文，devcloud 跑消融实验"
                className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />

              <div className="rounded-xl border border-hairline bg-terminal overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11px] text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-mono-code">
                    <Terminal className="h-3 w-3 text-sky-400" />
                    Prompt · 可直接粘贴至{' '}
                    {AGENT_CLIENT_GUIDES.find((c) => c.id === agentClient)?.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(agentPrompt);
                      setCopiedPrompt(true);
                      window.setTimeout(() => setCopiedPrompt(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-sky-400 cursor-pointer"
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="h-3 w-3" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        复制 Prompt
                      </>
                    )}
                  </button>
                </div>
                <pre className="whitespace-pre-wrap break-words p-3.5 font-mono-code text-[11.5px] leading-relaxed text-zinc-200 max-h-72 overflow-y-auto">
                  {agentPrompt}
                </pre>
              </div>
            </div>
          ) : showYamlPreview ? (
            <div className="flex flex-col rounded-xl border border-hairline bg-terminal overflow-hidden">
              <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11.5px] text-zinc-300">
                <span className="flex items-center gap-1.5 font-mono-code">
                  <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                  .muho/missions/{sanitizedId || 'new-mission'}/mission.yaml
                </span>
                <button
                  type="button"
                  onClick={() => setShowYamlPreview(false)}
                  className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  返回编辑
                </button>
              </div>
              <pre className="overflow-auto p-3.5 font-mono-code text-[11.5px] leading-relaxed text-zinc-200 max-h-[420px]">
                {yamlPreview}
              </pre>
            </div>
          ) : step === 1 ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[12px] font-medium text-secondary mb-1.5">
                    Mission ID <span className="text-rose-500">*</span>
                  </label>
                  <input
                    autoFocus
                    value={missionId}
                    onChange={(e) => setMissionId(e.target.value)}
                    placeholder="例如：icse27-rebuttal"
                    className={`w-full rounded-lg border bg-canvas px-3 py-2 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:outline-none ${
                      missionIdDuplicate
                        ? 'border-rose-500 focus:border-rose-500'
                        : 'border-hairline focus:border-accent'
                    }`}
                  />
                  {missionIdDuplicate && (
                    <div className="mt-1 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                      <AlertCircle className="h-3 w-3" />
                      ID「{sanitizedId}」已存在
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
                    placeholder="可选，默认同 ID"
                    className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1.5">
                  任务背景
                </label>
                <textarea
                  rows={2}
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                  placeholder="可选，简述目标与分工，将共享给所有节点"
                  className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </div>

              {/* Collapsible optional Knowledge links */}
              <div className="rounded-xl border border-hairline bg-elevated/30 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowKnowledge((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-[12px] font-medium text-secondary hover:text-primary cursor-pointer"
                >
                  <span>
                    参考资料{knowledge.length > 0 ? ` (${knowledge.length})` : '（可选）'}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${
                      showKnowledge ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showKnowledge && (
                  <div className="border-t border-hairline px-3.5 py-3 space-y-2">
                    {knowledge.map((k, idx) => (
                      <div
                        key={`${k.name}-${idx}`}
                        className="flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-medium text-primary shrink-0">{k.name}</span>
                          <span className="truncate font-mono-code text-[11.5px] text-accent">
                            {k.location}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setKnowledge((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-muted hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        value={newKnowName}
                        onChange={(e) => setNewKnowName(e.target.value)}
                        placeholder="名称"
                        className="flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                      />
                      <input
                        value={newKnowLoc}
                        onChange={(e) => setNewKnowLoc(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addKnowledge();
                          }
                        }}
                        placeholder="路径或 URL"
                        className="flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={addKnowledge}
                        disabled={!newKnowName.trim() || !newKnowLoc.trim()}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-elevated disabled:opacity-40 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        添加
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Step 2: Streamlined Node List (essentials visible, advanced tucked away) */
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-secondary">
                  受管节点（创建后随时可在工作台继续增删）
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => addDraftNode(false)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated cursor-pointer"
                  >
                    <Bot className="h-3.5 w-3.5 text-accent" />
                    + 智能体
                  </button>
                  <button
                    type="button"
                    onClick={() => addDraftNode(true)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 text-[11.5px] font-medium text-primary hover:bg-elevated cursor-pointer"
                  >
                    <Terminal className="h-3.5 w-3.5 text-violet-500" />
                    + 纯终端
                  </button>
                </div>
              </div>

              {nodesInvalid && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-700 dark:text-rose-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  节点 ID 仅支持字母、数字、下划线或连字符，且不能重复。
                </div>
              )}

              <div className="space-y-2.5">
                {draftNodes.map((node, idx) => {
                  const isDupOrBadId =
                    !node.id.trim() ||
                    !/^[a-zA-Z0-9_-]+$/.test(node.id.trim()) ||
                    duplicateNodeIds.has(node.id.trim());
                  const isExpanded = Boolean(expandedKeys[node.key]);
                  const parentOptions: SelectOption[] = [
                    { value: '', label: '无（根节点）' },
                    ...draftNodes
                      .filter((other) => other.key !== node.key && other.id.trim())
                      .map((other) => ({
                        value: other.id,
                        label: other.id,
                        meta: other.machine,
                      })),
                  ];

                  return (
                    <div
                      key={node.key}
                      className={`rounded-xl border p-3 space-y-2.5 ${
                        isDupOrBadId
                          ? 'border-rose-500/50 bg-rose-500/5'
                          : 'border-hairline bg-elevated/30'
                      }`}
                    >
                      {/* Row 1: Type segmented pill + Node ID + Harness picker + quick actions */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <div className="inline-flex rounded-lg border border-hairline bg-surface p-0.5 text-[11px] shrink-0">
                            <button
                              type="button"
                              onClick={() => updateDraftNode(idx, { isTerminal: false })}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                                !node.isTerminal
                                  ? 'bg-accent-soft text-accent'
                                  : 'text-secondary hover:text-primary'
                              }`}
                            >
                              <Bot className="h-3 w-3" />
                              智能体
                            </button>
                            <button
                              type="button"
                              onClick={() => updateDraftNode(idx, { isTerminal: true })}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                                node.isTerminal
                                  ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
                                  : 'text-secondary hover:text-primary'
                              }`}
                            >
                              <Terminal className="h-3 w-3" />
                              纯终端
                            </button>
                          </div>

                          <input
                            value={node.id}
                            onChange={(e) => updateDraftNode(idx, { id: e.target.value })}
                            placeholder="节点 ID"
                            className={`h-7 w-32 rounded-lg border bg-surface px-2 font-mono-code text-[12px] font-medium text-primary focus:outline-none ${
                              isDupOrBadId
                                ? 'border-rose-500'
                                : 'border-hairline focus:border-accent'
                            }`}
                          />

                          {!node.isTerminal && (
                            <Select
                              size="sm"
                              value={node.client}
                              options={HARNESS_OPTIONS}
                              onChange={(v) =>
                                updateDraftNode(idx, { client: v as HarnessClient })
                              }
                              className="w-28"
                            />
                          )}

                          {/* Quiet chips for non-default advanced settings */}
                          {node.parent && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-surface border border-hairline px-1.5 py-0.5 font-mono-code text-[10.5px] text-secondary">
                              <GitBranch className="h-2.5 w-2.5 text-muted" />
                              {node.parent}
                            </span>
                          )}
                          {!node.isTerminal && node.isolation === 'git-worktree' && (
                            <span className="rounded-md bg-sky-500/10 border border-sky-500/25 px-1.5 py-0.5 font-mono-code text-[10.5px] text-sky-700 dark:text-sky-300">
                              worktree
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => addDraftNode(false, node.id)}
                            title={`在 ${node.id} 下添加子节点`}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-secondary hover:bg-surface hover:text-primary cursor-pointer"
                          >
                            <GitBranch className="h-3 w-3" />
                            <span>+ 子节点</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedKeys((prev) => ({
                                ...prev,
                                [node.key]: !prev[node.key],
                              }))
                            }
                            title="更多选项（父节点、Worktree 隔离、角色）"
                            className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                              isExpanded
                                ? 'bg-accent-soft text-accent'
                                : 'text-secondary hover:bg-surface hover:text-primary'
                            }`}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                          </button>
                          {draftNodes.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeDraftNode(idx)}
                              title="移除节点"
                              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-rose-500 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Row 2: Machine Picker + Workspace Path */}
                      <div className="grid grid-cols-1 sm:grid-cols-[190px_1fr] gap-2">
                        <Select
                          size="md"
                          mono
                          value={node.machine}
                          options={machineOptions}
                          allowCustom
                          customPlaceholder="输入机器名，如 gpu1…"
                          onChange={(v) => updateDraftNode(idx, { machine: v })}
                          className="w-full"
                        />
                        <input
                          value={node.workspacePath}
                          onChange={(e) => updateDraftNode(idx, { workspacePath: e.target.value })}
                          placeholder="工作目录，如 ~/projects/demo"
                          className="h-8 w-full rounded-lg border border-hairline bg-surface px-2.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                        />
                      </div>

                      {/* Collapsible Advanced Drawer */}
                      {isExpanded && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-t border-hairline pt-2.5 text-[11.5px]">
                          <div>
                            <label className="block text-[10.5px] text-muted mb-1">父节点</label>
                            <Select
                              size="sm"
                              mono
                              value={node.parent ?? ''}
                              options={parentOptions}
                              onChange={(v) => updateDraftNode(idx, { parent: v || null })}
                              className="w-full"
                            />
                          </div>

                          {!node.isTerminal ? (
                            <div>
                              <label className="block text-[10.5px] text-muted mb-1">工作区隔离</label>
                              <div className="inline-flex h-7 w-full rounded-lg border border-hairline bg-surface p-0.5 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => updateDraftNode(idx, { isolation: 'none' })}
                                  className={`flex-1 rounded-md font-medium cursor-pointer ${
                                    node.isolation === 'none'
                                      ? 'bg-elevated text-primary'
                                      : 'text-secondary'
                                  }`}
                                >
                                  共享目录
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateDraftNode(idx, { isolation: 'git-worktree' })
                                  }
                                  className={`flex-1 rounded-md font-medium cursor-pointer ${
                                    node.isolation === 'git-worktree'
                                      ? 'bg-accent-soft text-accent'
                                      : 'text-secondary'
                                  }`}
                                >
                                  git-worktree
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div>
                              <label className="block text-[10.5px] text-muted mb-1">hc.tag</label>
                              <input
                                value={node.tag}
                                onChange={(e) => updateDraftNode(idx, { tag: e.target.value })}
                                className="h-7 w-full rounded-lg border border-hairline bg-surface px-2 font-mono-code text-primary focus:border-accent focus:outline-none"
                              />
                            </div>
                          )}

                          {!node.isTerminal && (
                            <div className="sm:col-span-2">
                              <label className="block text-[10.5px] text-muted mb-1">
                                节点角色说明（可选）
                              </label>
                              <input
                                value={node.role}
                                onChange={(e) => updateDraftNode(idx, { role: e.target.value })}
                                placeholder="例如：负责论文修订与回复信撰写"
                                className="h-7 w-full rounded-lg border border-hairline bg-surface px-2.5 text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {createMode === 'agent' ? (
          <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
            <div className="flex items-center gap-2 text-[11.5px] text-muted">
              {liveMode ? (
                <>
                  <RefreshCw className={`h-3 w-3 ${checkingLive ? 'animate-spin text-accent' : ''}`} />
                  <span>正在自动监听新 Mission…</span>
                </>
              ) : (
                <span>未连接 Daemon 时可先切到「手动表单」体验</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {liveMode && (
                <button
                  type="button"
                  onClick={() => void checkForNewMission()}
                  className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-primary hover:bg-elevated cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingLive ? 'animate-spin' : ''}`} />
                  立即检测
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => (step === 2 ? setStep(1) : onClose())}
                className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
              >
                {step === 2 ? (
                  <>
                    <ChevronLeft className="h-3.5 w-3.5" />
                    上一步
                  </>
                ) : (
                  '取消'
                )}
              </button>

              {step === 2 && !missionIdInvalid && (
                <button
                  type="button"
                  onClick={() => setShowYamlPreview((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  {showYamlPreview ? '返回编辑' : '预览 YAML'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {step === 1 ? (
                <>
                  <button
                    type="button"
                    disabled={!canCreate}
                    onClick={() => onCreate(previewMission)}
                    className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-elevated disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    直接创建
                  </button>
                  <button
                    type="button"
                    disabled={missionIdInvalid}
                    onClick={() => setStep(2)}
                    className="inline-flex items-center gap-1 rounded-lg bg-accent px-4 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    配置节点
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!canCreate}
                  onClick={() => onCreate(previewMission)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  创建并启动 ({draftNodes.length})
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
