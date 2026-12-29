import React, { useEffect, useMemo } from 'react';
import { CornerDownLeft, History } from 'lucide-react';
import { tr } from '../i18n';
import { getNodeDisplayStatus, Mission, MuhoNode, nodeDisplayName } from '../types/muho';
import { MissionMonogram } from './MissionMonogram';
import { NodeAppIcon } from './NodeAppIcon';
import { shortHost, StatusDot, WorkingSpinner } from './StatusBadge';
import { formatCompactRelativeTime } from '../utils/relativeTime';

export interface RecentNodeRef {
  missionId: string;
  nodeId: string;
}

export interface ResolvedRecentNode {
  mission: Mission;
  node: MuhoNode;
  isCurrent: boolean;
}

export function resolveRecentNodes(
  missions: Mission[],
  recentNodes: RecentNodeRef[],
  activeMissionId: string,
  activeNodeId: string | null,
  limit = 10,
): ResolvedRecentNode[] {
  const missionMap = new Map<string, Mission>();
  const nodeLookup = new Map<string, { mission: Mission; node: MuhoNode }>();
  for (const m of missions) {
    missionMap.set(m.id, m);
    for (const n of m.nodes) {
      nodeLookup.set(`${m.id}:${n.id}`, { mission: m, node: n });
    }
  }

  const seen = new Set<string>();
  const resolved: ResolvedRecentNode[] = [];

  const pushEntry = (mission: Mission, node: MuhoNode) => {
    const key = `${mission.id}:${node.id}`;
    if (seen.has(key) || resolved.length >= limit) return;
    seen.add(key);
    resolved.push({
      mission,
      node,
      isCurrent: mission.id === activeMissionId && node.id === activeNodeId,
    });
  };

  for (const ref of recentNodes) {
    const hit = nodeLookup.get(`${ref.missionId}:${ref.nodeId}`);
    if (hit) pushEntry(hit.mission, hit.node);
  }

  // Fill remaining slots with active/attention and most recently active nodes so the HUD is always useful
  if (resolved.length < limit) {
    const candidates: Array<{ mission: Mission; node: MuhoNode; rank: number }> = [];
    for (const m of missions) {
      for (const n of m.nodes) {
        const key = `${m.id}:${n.id}`;
        if (seen.has(key)) continue;
        const attentionScore =
          n.status === 'blocked' || n.status === 'need_human' || n.hasPendingRequest
            ? 3
            : n.status === 'working'
              ? 2
              : m.id === activeMissionId
                ? 1
                : 0;
        candidates.push({ mission: m, node: n, rank: attentionScore });
      }
    }
    candidates.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return (b.node.lastActiveAt ?? 0) - (a.node.lastActiveAt ?? 0);
    });
    for (const c of candidates) {
      if (resolved.length >= limit) break;
      pushEntry(c.mission, c.node);
    }
  }

  return resolved;
}

interface RecentNodeSwitcherProps {
  missions: Mission[];
  recentNodes: RecentNodeRef[];
  activeMissionId: string;
  activeNodeId: string | null;
  holdModifier: 'ctrl' | 'alt' | null;
  selectedIndex: number;
  onChangeSelectedIndex: (index: number) => void;
  onSelect: (nodeId: string, missionId: string) => void;
  onClose: () => void;
}

export const RecentNodeSwitcher: React.FC<RecentNodeSwitcherProps> = ({
  missions,
  recentNodes,
  activeMissionId,
  activeNodeId,
  holdModifier,
  selectedIndex,
  onChangeSelectedIndex,
  onSelect,
  onClose,
}) => {
  const nowMs = Date.now();
  const items = useMemo(
    () => resolveRecentNodes(missions, recentNodes, activeMissionId, activeNodeId, 10),
    [missions, recentNodes, activeMissionId, activeNodeId],
  );

  const clampedIndex = items.length > 0 ? ((selectedIndex % items.length) + items.length) % items.length : 0;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (items.length === 0) return;

      if (
        e.key === 'ArrowDown' ||
        (holdModifier === 'ctrl' && e.ctrlKey && e.key === 'Tab' && !e.shiftKey) ||
        (holdModifier === 'alt' && e.altKey && (e.code === 'Backquote' || e.key === '`') && !e.shiftKey)
      ) {
        e.preventDefault();
        e.stopPropagation();
        onChangeSelectedIndex((clampedIndex + 1) % items.length);
        return;
      }
      if (
        e.key === 'ArrowUp' ||
        (holdModifier === 'ctrl' && e.ctrlKey && e.key === 'Tab' && e.shiftKey) ||
        (holdModifier === 'alt' && e.altKey && (e.code === 'Backquote' || e.key === '`') && e.shiftKey)
      ) {
        e.preventDefault();
        e.stopPropagation();
        onChangeSelectedIndex((clampedIndex - 1 + items.length) % items.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const picked = items[clampedIndex];
        onClose();
        if (picked) onSelect(picked.node.id, picked.mission.id);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!holdModifier) return;
      const released =
        (holdModifier === 'ctrl' && (e.key === 'Control' || !e.ctrlKey)) ||
        (holdModifier === 'alt' && (e.key === 'Alt' || !e.altKey));
      if (!released) return;
      const picked = items[clampedIndex];
      onClose();
      if (picked) onSelect(picked.node.id, picked.mission.id);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [holdModifier, items, clampedIndex, onChangeSelectedIndex, onSelect, onClose]);

  return (
    <div
      data-recent-node-switcher
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[72] flex items-start justify-center bg-black/35 backdrop-blur-[2px] pt-[15vh] px-4"
    >
      <div className="muho-popover w-full max-w-md overflow-hidden rounded-2xl border border-strong bg-surface/96 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-2.5">
          <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-primary">
            <History className="h-4 w-4 text-accent" />
            <span>{tr('最近访问的节点')}</span>
          </span>
          <kbd className="rounded border border-hairline bg-elevated px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-[48vh] overflow-y-auto p-1.5 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-muted">
              {tr('暂无最近访问记录')}
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === clampedIndex;
              const displayName = nodeDisplayName(item.node);
              const missionName = item.mission.name?.trim() || item.mission.id;
              const lastActive = formatCompactRelativeTime(item.node.lastActiveAt, nowMs);
              return (
                <button
                  key={`${item.mission.id}:${item.node.id}`}
                  type="button"
                  onMouseEnter={() => onChangeSelectedIndex(idx)}
                  onClick={() => {
                    onClose();
                    onSelect(item.node.id, item.mission.id);
                  }}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-elevated text-primary font-medium'
                      : 'text-secondary hover:bg-elevated/60 hover:text-primary'
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5">
                    {item.node.status === 'working' ? (
                      <WorkingSpinner size="xs" />
                    ) : (
                      <StatusDot status={getNodeDisplayStatus(item.node)} size="sm" />
                    )}
                    <NodeAppIcon node={item.node} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] text-primary">{displayName}</span>
                        {item.isCurrent && (
                          <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.2 text-[10px] font-medium text-accent">
                            {tr('当前')}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] text-muted">
                        <span className="truncate">{missionName}</span>
                        {item.node.hc.machine !== 'local' && (
                          <span className="shrink-0 font-mono-code">· {shortHost(item.node.hc.machine)}</span>
                        )}
                      </span>
                    </span>
                  </span>

                  <span className="flex shrink-0 items-center gap-2">
                    <MissionMonogram id={item.mission.id} compact />
                    {lastActive && (
                      <span className="w-7 text-right font-mono-code text-[10.5px] text-muted tabular-nums">
                        {lastActive}
                      </span>
                    )}
                    {active && <CornerDownLeft className="h-3.5 w-3.5 text-muted" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-hairline bg-elevated/35 px-4 py-1.5 text-[10.5px] text-muted">
          <span>
            {holdModifier
              ? tr('释放按键切换 · ↑↓ 选择 · ESC 取消')
              : tr('↑↓ 选择 · ↵ 切换 · ESC 关闭')}
          </span>
        </div>
      </div>
    </div>
  );
};
