import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  ChevronDown,
  Check,
  Terminal,
  AlertCircle,
  Sparkles,
  Copy,
  RefreshCw,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import { KnowledgeLink, Mission } from '../types/muho';
import { daemonApi, DaemonMachineInfo } from '../api/daemonClient';
import { nowTimeStr } from '../utils/missionYaml';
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
  const [showKnowledge, setShowKnowledge] = useState(false);

  // Agent-assisted creation state
  const [agentClient, setAgentClient] = useState<GuideClientId>('codex');
  const [agentGoal, setAgentGoal] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [checkingLive, setCheckingLive] = useState(false);
  const [detectedMissionId, setDetectedMissionId] = useState<string | null>(null);

  // Lightweight 1-step Mission form (nodes are created visually on the Topology canvas afterwards)
  const [missionId, setMissionId] = useState('');
  const [missionName, setMissionName] = useState('');
  const [background, setBackground] = useState('');
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>([]);
  const [newKnowName, setNewKnowName] = useState('');
  const [newKnowLoc, setNewKnowLoc] = useState('');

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

  const sanitizedId = missionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const missionIdDuplicate = Boolean(sanitizedId) && existingMissionIds.includes(sanitizedId);
  const missionIdInvalid = !sanitizedId || missionIdDuplicate;

  const addKnowledge = () => {
    if (!newKnowName.trim() || !newKnowLoc.trim()) return;
    setKnowledge((prev) => [...prev, { name: newKnowName.trim(), location: newKnowLoc.trim() }]);
    setNewKnowName('');
    setNewKnowLoc('');
  };

  const handleSubmitManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (missionIdInvalid) return;
    const t = nowTimeStr();
    const newMission: Mission = {
      id: sanitizedId,
      name: missionName.trim() || sanitizedId,
      background: background.trim() || `${missionName.trim() || sanitizedId} 协同任务`,
      agentsMd: `## Mission 专属规则\n1. 所有公共状态与任务进展及时回填至 \`shared/kanban/\`。\n2. 遇阻超出权限时向父节点汇报，或执行 \`muho ask-human\` 推送至 Priority Inbox。`,
      knowledge,
      nodes: [],
      kanbanFields: [],
      kanbanCards: [],
      auditEvents: [],
      inboxItems: [],
      createdAt: `2026-12-08 ${t.slice(0, 5)}`,
    };
    onCreate(newMission);
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        {/* Clean Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h2 className="text-[15px] font-semibold text-primary">新建 Mission</h2>
            <div className="inline-flex items-center rounded-lg border border-hairline bg-elevated/60 p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setCreateMode('agent')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  createMode === 'agent'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                让 Agent 创建
              </button>
              <button
                type="button"
                onClick={() => setCreateMode('manual')}
                className={`rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  createMode === 'manual'
                    ? 'bg-surface text-primary shadow-2xs'
                    : 'text-secondary hover:text-primary'
                }`}
              >
                手动创建
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {createMode === 'agent' && onOpenAgentGuide && (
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
            )}
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {createMode === 'agent' ? (
          <>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {detectedMissionId && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-[12.5px]">
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-medium">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      已检测到新 Mission：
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
                  复制下方指令发给你的 Agent
                </span>
              </div>

              <input
                autoFocus
                value={agentGoal}
                onChange={(e) => setAgentGoal(e.target.value)}
                placeholder="一句话描述目标（可选），如：本机写论文，devcloud 跑消融实验"
                className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
              />

              <div className="rounded-xl border border-hairline bg-terminal overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11px] text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-mono-code">
                    <Terminal className="h-3 w-3 text-zinc-400" />
                    发给 {AGENT_CLIENT_GUIDES.find((c) => c.id === agentClient)?.label} 的指令
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(agentPrompt);
                      setCopiedPrompt(true);
                      window.setTimeout(() => setCopiedPrompt(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-900 hover:bg-white cursor-pointer"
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

            <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
              <div className="flex items-center gap-2 text-[11.5px] text-muted">
                {liveMode ? (
                  <>
                    <RefreshCw className={`h-3 w-3 ${checkingLive ? 'animate-spin' : ''}`} />
                    <span>正在自动监听新 Mission…</span>
                  </>
                ) : (
                  <span>离线模式可切到「手动创建」体验</span>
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
          </>
        ) : (
          <form onSubmit={handleSubmitManual} className="flex flex-1 flex-col min-h-0">
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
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
                          <span className="truncate font-mono-code text-[11.5px] text-secondary">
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

            <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-5 py-3">
              <span className="text-[11.5px] text-muted">创建后在拓扑画布中可视化添加节点</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={missionIdInvalid}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  创建并进入画布
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
