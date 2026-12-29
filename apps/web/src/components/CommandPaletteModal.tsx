import { tr, getLocale } from '../i18n';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Lightbulb,
  Bot,
  Terminal,
  Layers,
  CornerDownLeft,
  FolderKanban,
  FileDiff,
  Columns2,
} from 'lucide-react';
import { getNodeDisplayStatus, Mission, nodeDisplayName } from '../types/muho';
import { matchesTip, type TipId, workbenchTips } from '../utils/workbenchTips';
import { StatusDot } from './StatusBadge';
import { formatCompactRelativeTime } from '../utils/relativeTime';

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  meta?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteModalProps {
  missions: Mission[];
  activeMissionId?: string | null;
  onClose: () => void;
  onSelectMission: (missionId: string) => void;
  onJumpToNode: (nodeId: string, missionId: string) => void;
  onOpenTips?: (id: TipId) => void;
  attachAction?: { title: string; run: () => void };
  onOpenShared?: () => void;
  onOpenGitChanges?: () => void;
  splitCommands?: Array<{
    id: string;
    title: string;
    subtitle?: string;
    shortcut?: string;
    keywords: string;
    run: () => void;
  }>;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  missions,
  activeMissionId = null,
  onClose,
  onSelectMission,
  onJumpToNode,
  onOpenTips,
  attachAction,
  onOpenShared,
  onOpenGitChanges,
  splitCommands,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const items = useMemo<PaletteItem[]>(() => {
    const nowMs = Date.now();
    const list: PaletteItem[] = [];

    const activeMission = activeMissionId
      ? missions.find((m) => m.id === activeMissionId) ?? null
      : null;

    if (activeMission && onOpenShared) {
      list.push({
        id: `action-shared-${activeMission.id}`,
        group: tr('快捷入口 · {0}', activeMission.name?.trim() || activeMission.id),
        title: tr('打开 shared/ 共享空间'),
        subtitle: `missions/${activeMission.id}/shared/`,
        keywords: tr('shared 共享 公共 文件 html 报告 {0} {1}', activeMission.id, activeMission.name),
        icon: <FolderKanban className="h-3.5 w-3.5 text-sky-500" />,
        run: () => onOpenShared(),
      });
    }

    if (activeMission && activeMission.nodes.length > 0 && onOpenGitChanges) {
      list.push({
        id: `action-git-${activeMission.id}`,
        group: tr('快捷入口 · {0}', activeMission.name?.trim() || activeMission.id),
        title: tr('查看 Git 变更与提交记录'),
        subtitle: tr('未提交 / Commits / 分支对比'),
        keywords: tr('git diff changes 改动 提交 commit branch {0} {1}', activeMission.id, activeMission.name),
        icon: <FileDiff className="h-3.5 w-3.5 text-amber-500" />,
        run: () => onOpenGitChanges(),
      });
    }

    if (activeMission && splitCommands && splitCommands.length > 0) {
      for (const cmd of splitCommands) {
        list.push({
          id: `split-${cmd.id}`,
          group: tr('分屏与布局'),
          title: cmd.title,
          subtitle: cmd.subtitle,
          meta: cmd.shortcut,
          keywords: `${cmd.keywords} split 分屏 pane 窗格 layout 布局`,
          icon: <Columns2 className="h-3.5 w-3.5 text-accent" />,
          run: cmd.run,
        });
      }
    }

    for (const m of missions) {
      const missionLabel = m.name?.trim() || m.id;
      list.push({
        id: `mission-${m.id}`,
        group: 'Mission',
        title: missionLabel,
        subtitle:
          missionLabel !== m.id
            ? tr('{0} · {1} 节点', m.id, m.nodes.length)
            : tr('{0} 节点', m.nodes.length),
        meta: formatCompactRelativeTime(m.lastActiveAt, nowMs) ?? undefined,
        keywords: `${m.id} ${m.name} ${m.background} mission`,
        icon: <Layers className="h-3.5 w-3.5 text-secondary" />,
        run: () => onSelectMission(m.id),
      });
    }

    const orderedMissions = [...missions].sort((a, b) => {
      if (a.id === activeMissionId) return -1;
      if (b.id === activeMissionId) return 1;
      return 0;
    });

    for (const m of orderedMissions) {
      for (const n of m.nodes) {
        const displayName = nodeDisplayName(n);
        const rolePart = n.agent?.role ? ` · ${n.agent.role}` : '';
        list.push({
          id: `node-${m.id}-${n.id}`,
          group: `Node · ${m.id}`,
          title: displayName,
          subtitle: `${n.hc.machine}${displayName !== n.id ? ` · ${n.id}` : ''}${rolePart}`,
          meta: formatCompactRelativeTime(n.lastActiveAt, nowMs) ?? undefined,
          keywords: `${n.id} ${displayName} ${n.hc.machine} ${n.hc.tag} ${n.description} ${n.agent?.role ?? ''} ${m.id} ${m.name}`,
          icon: (
            <span className="inline-flex items-center gap-1.5">
              <StatusDot status={getNodeDisplayStatus(n)} size="sm" />
              {n.agent ? (
                <Bot className="h-3.5 w-3.5 text-secondary" />
              ) : (
                <Terminal className="h-3.5 w-3.5 text-violet-500" />
              )}
            </span>
          ),
          run: () => onJumpToNode(n.id, m.id),
        });
      }
    }

    return list;
  }, [getLocale(), missions, activeMissionId, onJumpToNode, onSelectMission, onOpenShared, onOpenGitChanges, splitCommands]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const actions: PaletteItem[] = [];
    if (onOpenTips) {
      for (const tip of workbenchTips()) {
        const attach = tip.id === 'attach' ? attachAction : undefined;
        if (!q && !attach) continue;
        if (!matchesTip(tip, q) && !attach?.title.toLowerCase().includes(q)) continue;
        actions.push({
          id: `tip-${tip.id}`,
          group: tr('使用技巧'),
          title: attach ? attach.title : tip.title,
          keywords: tip.keywords,
          icon: <tip.icon className="size-4 text-accent" />,
          run: attach ? attach.run : () => onOpenTips(tip.id),
        });
      }
    }
    if (!q) return [...items, ...actions];
    const matches = items.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.keywords.toLowerCase().includes(q) ||
        (a.subtitle?.toLowerCase().includes(q) ?? false),
    );
    return [...matches, ...actions];
  }, [items, query, onOpenTips, attachAction]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.target instanceof HTMLButtonElement) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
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
      <div className="muho-popover w-full max-w-lg overflow-hidden rounded-2xl border border-strong bg-surface shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
          <Search className="h-4 w-4 text-muted shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={onOpenTips ? tr('搜索 Mission、节点或操作…') : tr('搜索 Mission 或 Node…')}
            className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-[54vh] overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-muted">
              {items.length === 0 ? tr('暂无 Mission 或 Node') : tr('无匹配项')}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const showGroupHeader =
                idx === 0 || filtered[idx - 1]?.group !== item.group;
              const active = idx === activeIndex;
              return (
                <React.Fragment key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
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
                    <span className="shrink-0 flex items-center gap-2">
                      {item.meta && (
                        <span className="font-mono-code text-[11px] text-muted tabular-nums">
                          {item.meta}
                        </span>
                      )}
                      {active && <CornerDownLeft className="h-3 w-3 text-muted" />}
                    </span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated/40 px-4 py-1.5 text-[10.5px] text-muted">
          <span>{tr('↑↓ 选择 · ↵ 跳转')}</span>
          {onOpenTips ? (
            <button
              type="button"
              onClick={() => { onClose(); onOpenTips('attach'); }}
              className="inline-flex items-center gap-1 rounded-md px-1 py-1 text-[11px] text-secondary hover:text-primary cursor-pointer"
            >
              <Lightbulb className="size-3.5" />{tr('查看全部技巧')}
            </button>
          ) : <span className="font-mono-code">{tr('ESC 关闭')}</span>}
        </div>
      </div>
    </div>
  );
};
