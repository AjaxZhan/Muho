import { tr } from '../i18n';
import React, { useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  ChevronDown,
  AlertCircle,
  Sparkles,
  ArrowRight,
} from 'lucide-react';
import { KnowledgeLink, Mission } from '../types/muho';
import { nowTimeStr } from '../utils/missionYaml';

interface CreateMissionWizardProps {
  existingMissionIds: string[];
  onClose: () => void;
  onCreate: (mission: Mission) => void;
  onOpenOperator?: () => void;
}

export const CreateMissionWizard: React.FC<CreateMissionWizardProps> = ({
  existingMissionIds,
  onClose,
  onCreate,
  onOpenOperator,
}) => {
  const [showKnowledge, setShowKnowledge] = useState(false);

  // Lightweight 1-step Mission form (nodes are created visually on the Topology canvas afterwards)
  const [missionId, setMissionId] = useState('');
  const [missionName, setMissionName] = useState('');
  const [background, setBackground] = useState('');
  const [knowledge, setKnowledge] = useState<KnowledgeLink[]>([]);
  const [newKnowName, setNewKnowName] = useState('');
  const [newKnowLoc, setNewKnowLoc] = useState('');

  const sanitizedId = missionId.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const missionIdDuplicate = Boolean(sanitizedId) && existingMissionIds.includes(sanitizedId);
  const missionIdInvalid = !sanitizedId || missionIdDuplicate;

  const addKnowledge = () => {
    if (!newKnowName.trim() || !newKnowLoc.trim()) return;
    setKnowledge((prev) => [...prev, { name: newKnowName.trim(), location: newKnowLoc.trim() }]);
    setNewKnowName('');
    setNewKnowLoc('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (missionIdInvalid) return;
    const t = nowTimeStr();
    const today = new Date().toISOString().slice(0, 10);
    const newMission: Mission = {
      id: sanitizedId,
      name: missionName.trim() || sanitizedId,
      background: background.trim() || tr('{0} 协同任务', missionName.trim() || sanitizedId),
      agentsMd: `## Mission 专属规则\n1. 所有公共状态与任务进展及时回填至 \`shared/kanban/\`。\n2. 遇阻超出权限时向父节点汇报，或执行 \`muho ask-human\` 推送至 Priority Inbox。`,
      knowledge,
      nodes: [],
      kanbanFields: [],
      kanbanCards: [],
      auditEvents: [],
      inboxItems: [],
      createdAt: `${today} ${t.slice(0, 5)}`,
    };
    onCreate(newMission);
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
    >
      <div className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        {/* Clean Header */}
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[16px] font-semibold text-primary">{tr('新建 Mission')}</h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col min-h-0">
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
                  placeholder={tr('例如：acl-rebuttal')}
                  className={`w-full rounded-lg border bg-canvas px-3 py-2 font-mono-code text-[12.5px] text-primary placeholder:text-muted focus:outline-none ${
                    missionIdDuplicate
                      ? 'border-rose-500 focus:border-rose-500'
                      : 'border-hairline focus:border-accent'
                  }`}
                />
                {missionIdDuplicate && (
                  <div className="mt-1 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-3 w-3" />
                    {tr('ID「{0}」已存在', sanitizedId)}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1.5">
                  {tr('显示名称')}
                </label>
                <input
                  value={missionName}
                  onChange={(e) => setMissionName(e.target.value)}
                  placeholder={tr('可选，默认同 ID')}
                  className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-[12.5px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1.5">
                {tr('任务背景')}
              </label>
              <textarea
                rows={2}
                value={background}
                onChange={(e) => setBackground(e.target.value)}
                placeholder={tr('可选，简述目标与分工，将共享给所有节点')}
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
                  {tr('参考资料')}{knowledge.length > 0 ? ` (${knowledge.length})` : tr('（可选）')}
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
                      placeholder={tr('名称')}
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
                      placeholder={tr('路径或 URL')}
                      className="flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono-code text-[12px] text-primary placeholder:text-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={addKnowledge}
                      disabled={!newKnowName.trim() || !newKnowLoc.trim()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] font-medium text-primary hover:bg-elevated disabled:opacity-40 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {tr('添加')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-hairline bg-elevated/40 px-5 py-3">
            {onOpenOperator ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenOperator();
                }}
                className="inline-flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary transition-colors cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <span>{tr('或直接去 Muho Bot 让 Agent 帮你创建')}</span>
              </button>
            ) : (
              <span className="text-[11.5px] text-muted">{tr('创建后在拓扑画布中可视化添加节点')}</span>
            )}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                {tr('取消')}
              </button>
              <button
                type="submit"
                disabled={missionIdInvalid}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13.5px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {tr('创建并进入画布')}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
