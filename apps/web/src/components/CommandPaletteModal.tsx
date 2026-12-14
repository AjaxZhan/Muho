import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Bot,
  Terminal,
  Layers,
  GitFork,
  Kanban,
  FileDiff,
  FolderTree,
  ScrollText,
  Inbox,
  FileCode2,
  Plus,
  RefreshCw,
  CornerDownLeft,
  Check,
  Compass,
} from 'lucide-react';
import { ConsoleTab, Mission, ThemeId } from '../types/muho';
import { THEMES } from './ThemePicker';

interface PaletteAction {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteModalProps {
  missions: Mission[];
  activeMission: Mission;
  theme: ThemeId;
  onClose: () => void;
  onSelectMission: (missionId: string) => void;
  onJumpToNode: (nodeId: string) => void;
  onChangeTab: (tab: ConsoleTab) => void;
  onOpenInbox: () => void;
  onOpenMissionTree: () => void;
  onOpenSpawn: () => void;
  onOpenReconcile: () => void;
  onOpenWizard: () => void;
  onOpenOnboarding?: () => void;
  onChangeTheme: (theme: ThemeId) => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  missions,
  activeMission,
  theme,
  onClose,
  onSelectMission,
  onJumpToNode,
  onChangeTab,
  onOpenInbox,
  onOpenMissionTree,
  onOpenSpawn,
  onOpenReconcile,
  onOpenWizard,
  onOpenOnboarding,
  onChangeTheme,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [];

    list.push(
      {
        id: 'tab-topology',
        group: '视图',
        title: '拓扑与窗口',
        subtitle: '1',
        keywords: 'topology tree 拓扑 节点树 窗口 1',
        icon: <GitFork className="h-3.5 w-3.5 text-accent" />,
        run: () => onChangeTab('topology'),
      },
      {
        id: 'tab-kanban',
        group: '视图',
        title: '内嵌看板',
        subtitle: '2',
        keywords: 'kanban board table 看板 多维表格 2',
        icon: <Kanban className="h-3.5 w-3.5 text-emerald-500" />,
        run: () => onChangeTab('kanban'),
      },
      {
        id: 'tab-diff',
        group: '视图',
        title: '改动审查 (Diff)',
        subtitle: '3',
        keywords: 'diff review 改动 审查 批注 3',
        icon: <FileDiff className="h-3.5 w-3.5 text-amber-500" />,
        run: () => onChangeTab('diff'),
      },
      {
        id: 'tab-files',
        group: '视图',
        title: '只读文件浏览 (Files)',
        subtitle: '4',
        keywords: 'files tree markdown preview 文件 目录 预览 4',
        icon: <FolderTree className="h-3.5 w-3.5 text-sky-500" />,
        run: () => onChangeTab('files'),
      },
      {
        id: 'tab-audit',
        group: '视图',
        title: '通信记录 (Audit)',
        subtitle: '5',
        keywords: 'audit ledger comm 通信 审计 5',
        icon: <ScrollText className="h-3.5 w-3.5 text-violet-500" />,
        run: () => onChangeTab('audit'),
      },
      {
        id: 'open-inbox',
        group: '操作',
        title: 'Priority Inbox',
        subtitle: 'I',
        keywords: 'inbox need_human 阻塞 确认 待处理 i',
        icon: <Inbox className="h-3.5 w-3.5 text-amber-500" />,
        run: onOpenInbox,
      },
      {
        id: 'open-muho-tree',
        group: '操作',
        title: '.muho/ 控制树与 AGENTS.md',
        subtitle: 'M',
        keywords: 'muho yaml agents skill 控制树 m',
        icon: <FileCode2 className="h-3.5 w-3.5 text-accent" />,
        run: onOpenMissionTree,
      },
      {
        id: 'spawn-node',
        group: '操作',
        title: '派生新节点',
        subtitle: activeMission.id,
        keywords: 'spawn delegate terminal 派生 新节点',
        icon: <Plus className="h-3.5 w-3.5 text-accent" />,
        run: onOpenSpawn,
      },
      {
        id: 'reconcile',
        group: '操作',
        title: 'Topology Reconcile (Dry-Run)',
        keywords: 'reconcile drift 漂移 对齐 hc-core',
        icon: <RefreshCw className="h-3.5 w-3.5 text-amber-500" />,
        run: onOpenReconcile,
      },
      {
        id: 'new-mission',
        group: '操作',
        title: '新建 Mission 向导',
        keywords: 'new mission create wizard 新建 向导',
        icon: <Plus className="h-3.5 w-3.5 text-emerald-500" />,
        run: onOpenWizard,
      },
      ...(onOpenOnboarding
        ? [
            {
              id: 'open-onboarding',
              group: '操作',
              title: '新手引导（交互导览）',
              keywords: 'onboarding tour guide 新手 引导 导览 教程',
              icon: <Compass className="h-3.5 w-3.5 text-accent" />,
              run: onOpenOnboarding,
            },
          ]
        : []),
    );

    for (const n of activeMission.nodes) {
      list.push({
        id: `node-${n.id}`,
        group: `节点 · ${activeMission.id}`,
        title: n.id,
        subtitle: `${n.hc.machine} · ${n.hc.paneId ?? 'none'}`,
        keywords: `${n.id} ${n.hc.machine} ${n.hc.tag} ${n.description}`,
        icon: n.agent ? (
          <Bot className="h-3.5 w-3.5 text-secondary" />
        ) : (
          <Terminal className="h-3.5 w-3.5 text-violet-500" />
        ),
        run: () => onJumpToNode(n.id),
      });
    }

    for (const m of missions) {
      list.push({
        id: `mission-${m.id}`,
        group: 'Mission',
        title: m.id,
        subtitle: `${m.nodes.length} 节点`,
        keywords: `${m.id} ${m.name} mission`,
        icon: <Layers className="h-3.5 w-3.5 text-secondary" />,
        run: () => onSelectMission(m.id),
      });
    }

    for (const t of THEMES) {
      list.push({
        id: `theme-${t.id}`,
        group: '外观主题',
        title: `主题：${t.name}`,
        subtitle: t.tag,
        keywords: `theme 主题 ${t.id} ${t.name} ${t.tag} dark light`,
        icon: (
          <span className="flex items-center -space-x-1">
            {t.swatches.map((hex, i) => (
              <span
                key={i}
                style={{ backgroundColor: hex }}
                className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20 dark:ring-white/15"
              />
            ))}
          </span>
        ),
        run: () => onChangeTheme(t.id),
      });
    }

    return list;
  }, [
    missions,
    activeMission,
    onChangeTab,
    onOpenInbox,
    onOpenMissionTree,
    onOpenSpawn,
    onOpenReconcile,
    onOpenWizard,
    onChangeTheme,
    onJumpToNode,
    onSelectMission,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.keywords.toLowerCase().includes(q) ||
        (a.subtitle?.toLowerCase().includes(q) ?? false)
    );
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = filtered[activeIndex];
        if (picked) {
          onClose();
          picked.run();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtered, activeIndex, onClose]);

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/55 backdrop-blur-xs pt-[12vh] px-4"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
          <Search className="h-4 w-4 text-muted shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="跳转节点、Mission、主题或操作…"
            className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-[54vh] overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-muted">无匹配项</div>
          ) : (
            filtered.map((item, idx) => {
              const showGroupHeader =
                idx === 0 || filtered[idx - 1]?.group !== item.group;
              const active = idx === activeIndex;
              const isCurrentTheme = item.id === `theme-${theme}`;
              return (
                <React.Fragment key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                      {item.group}
                    </div>
                  )}
                  <button
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      onClose();
                      item.run();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                      active ? 'bg-elevated text-primary' : 'text-secondary hover:bg-elevated/60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0">{item.icon}</span>
                      <span className="truncate text-[12.5px] font-medium text-primary">
                        {item.title}
                      </span>
                      {item.subtitle && (
                        <span className="truncate font-mono-code text-[11px] text-muted">
                          {item.subtitle}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 flex items-center gap-1.5">
                      {isCurrentTheme && <Check className="h-3.5 w-3.5 text-accent" />}
                      {active && <CornerDownLeft className="h-3 w-3 text-muted" />}
                    </span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-4 py-1.5 text-[10.5px] text-muted">
          <span>↑↓ 选择 · ↵ 执行</span>
          <span className="font-mono-code">1-4 视图 · I Inbox · M .muho</span>
        </div>
      </div>
    </div>
  );
};
