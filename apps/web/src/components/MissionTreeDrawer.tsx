import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Copy,
  Check,
  FileCode2,
  FolderTree,
  BookOpen,
  Sparkles,
  FileText,
  Kanban,
  Send,
} from 'lucide-react';
import { Mission } from '../types/muho';
import {
  generateControlTree,
  generateKanbanSchemaYaml,
  generateMissionYaml,
  GLOBAL_AGENTS_MD,
  GLOBAL_MUHO_SKILL_MD,
} from '../utils/missionYaml';

interface MissionTreeDrawerProps {
  mission: Mission;
  onClose: () => void;
  onSaveAgentsMd: (newAgentsMd: string) => void;
}

type FileKey =
  | 'mission_yaml'
  | 'mission_agents'
  | 'global_agents'
  | 'global_skill'
  | 'kanban_schema'
  | 'tree';

export const MissionTreeDrawer: React.FC<MissionTreeDrawerProps> = ({
  mission,
  onClose,
  onSaveAgentsMd,
}) => {
  const [activeFile, setActiveFile] = useState<FileKey>('mission_yaml');
  const [copied, setCopied] = useState(false);
  const [agentsDraft, setAgentsDraft] = useState(mission.agentsMd);

  useEffect(() => {
    setAgentsDraft(mission.agentsMd);
  }, [mission.id, mission.agentsMd]);

  const yamlText = useMemo(() => generateMissionYaml(mission), [mission]);
  const treeText = useMemo(() => generateControlTree(mission), [mission]);
  const schemaText = useMemo(() => generateKanbanSchemaYaml(mission), [mission]);

  const files: {
    key: FileKey;
    group: '全局 .muho/' | `missions/${string}/`;
    label: string;
    path: string;
    editable?: boolean;
    icon: React.ReactNode;
  }[] = [
    {
      key: 'global_agents',
      group: '全局 .muho/',
      label: 'AGENTS.md',
      path: '.muho/AGENTS.md',
      icon: <FileText className="h-3.5 w-3.5 text-zinc-400" />,
    },
    {
      key: 'global_skill',
      group: '全局 .muho/',
      label: 'skills/muho/SKILL.md',
      path: '.muho/skills/muho/SKILL.md',
      icon: <Sparkles className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />,
    },
    {
      key: 'mission_yaml',
      group: `missions/${mission.id}/`,
      label: 'mission.yaml',
      path: `.muho/missions/${mission.id}/mission.yaml`,
      icon: <FileCode2 className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />,
    },
    {
      key: 'mission_agents',
      group: `missions/${mission.id}/`,
      label: 'AGENTS.md',
      path: `.muho/missions/${mission.id}/AGENTS.md`,
      editable: true,
      icon: <BookOpen className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />,
    },
    {
      key: 'kanban_schema',
      group: `missions/${mission.id}/`,
      label: 'shared/kanban/_schema.yaml',
      path: `.muho/missions/${mission.id}/shared/kanban/_schema.yaml`,
      icon: <Kanban className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />,
    },
    {
      key: 'tree',
      group: `missions/${mission.id}/`,
      label: '目录树总览 (.muho/)',
      path: `.muho/missions/${mission.id}/`,
      icon: <FolderTree className="h-3.5 w-3.5 text-secondary" />,
    },
  ];

  const currentMeta = files.find((f) => f.key === activeFile)!;
  const currentContent =
    activeFile === 'mission_yaml'
      ? yamlText
      : activeFile === 'mission_agents'
      ? agentsDraft
      : activeFile === 'global_agents'
      ? GLOBAL_AGENTS_MD
      : activeFile === 'global_skill'
      ? GLOBAL_MUHO_SKILL_MD
      : activeFile === 'kanban_schema'
      ? schemaText
      : treeText;

  const isDirty = activeFile === 'mission_agents' && agentsDraft !== mission.agentsMd;

  const handleCopy = () => {
    navigator.clipboard?.writeText(currentContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
    >
      <div className="flex h-full w-full max-w-4xl flex-col border-l border-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono-code text-[13.5px] font-semibold text-primary">
                .muho/ 控制树浏览器
              </span>
              <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono-code text-[10px] text-emerald-700 dark:text-emerald-400">
                v1.0 无损注入 · AST 保留注释
              </span>
            </div>
            <p className="text-[11.5px] text-secondary mt-0.5">
              本地控制树仅存共享元信息、全局 Skill 与账本；修改 Mission AGENTS.md 可实时推送至活跃受管节点
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-secondary hover:bg-elevated hover:text-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Split Explorer */}
        <div className="flex flex-1 min-h-0">
          {/* Left file list */}
          <aside className="w-60 shrink-0 border-r border-hairline bg-rail p-3 space-y-4 overflow-y-auto">
            {(['全局 .muho/', `missions/${mission.id}/`] as const).map((groupName) => (
              <div key={groupName} className="space-y-1">
                <div className="px-2 py-1 font-mono-code text-[10px] font-semibold uppercase tracking-wider text-muted">
                  {groupName}
                </div>
                {files
                  .filter((f) => f.group === groupName)
                  .map((f) => {
                    const active = activeFile === f.key;
                    return (
                      <button
                        key={f.key}
                        onClick={() => setActiveFile(f.key)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                          active
                            ? 'bg-surface text-primary border border-hairline shadow-2xs font-medium'
                            : 'text-secondary hover:bg-elevated hover:text-primary border border-transparent'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="shrink-0">{f.icon}</span>
                          <span className="truncate font-mono-code text-[11.5px]">{f.label}</span>
                        </span>
                        {f.editable && (
                          <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9.5px] font-medium text-amber-700 dark:text-amber-300 shrink-0">
                            可编辑
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            ))}
          </aside>

          {/* Right editor / preview */}
          <div className="flex flex-1 min-w-0 flex-col">
            <div className="flex items-center justify-between border-b border-hairline bg-elevated/40 px-4 py-2 text-[11.5px]">
              <span className="font-mono-code text-secondary truncate">{currentMeta.path}</span>
              <div className="flex items-center gap-2 shrink-0">
                {activeFile === 'mission_agents' && (
                  <button
                    disabled={!isDirty}
                    onClick={() => onSaveAgentsMd(agentsDraft)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <Send className="h-3 w-3" />
                    保存并推送至活跃节点
                  </button>
                )}
                <button
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 py-1 text-[11.5px] text-secondary hover:text-primary cursor-pointer"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
            </div>

            {activeFile === 'mission_agents' ? (
              <div className="flex flex-1 min-h-0 flex-col bg-terminal p-4 space-y-3">
                <div className="rounded-lg border border-sky-500/25 bg-sky-500/10 p-3 text-[11.5px] text-sky-200 leading-relaxed">
                  本文件仅存 <strong>本 Mission 专属业务规则与沉淀经验</strong>（经{' '}
                  <code className="font-mono-code">-c developer_instructions</code> 无损注入，不污染业务仓库）。保存后将自动向当前活跃节点推送{' '}
                  <code className="font-mono-code">[muho-sync]</code> 规则更新通知。
                </div>
                <textarea
                  value={agentsDraft}
                  onChange={(e) => setAgentsDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && isDirty) {
                      e.preventDefault();
                      onSaveAgentsMd(agentsDraft);
                    }
                  }}
                  className="flex-1 w-full resize-none rounded-lg border border-white/10 bg-black/40 p-4 font-mono-code text-[12.5px] leading-relaxed text-zinc-100 focus:border-sky-400 focus:outline-none"
                />
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>{isDirty ? '● 有未保存的规则改动（Cmd+Enter 快速保存并推送）' : '已与运行态同步'}</span>
                  <span className="font-mono-code">{agentsDraft.split('\n').length} lines</span>
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-auto bg-terminal p-5">
                <pre className="font-mono-code text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
                  {currentContent}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
