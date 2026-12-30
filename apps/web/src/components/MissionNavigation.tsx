import { useId } from 'react';
import { ArrowRight, Brain, Check, ChevronDown, ChevronRight, Plus, SlidersHorizontal } from 'lucide-react';
import { tr } from '../i18n';
import type { Mission, ConsoleTab } from '../types/muho';
import { MissionMonogram } from './MissionMonogram';
import { useRailPopover } from './useRailPopover';
import { getConsoleTabs } from './ConsoleHeader';

interface MissionNavigationProps {
  missions: Mission[];
  mission: Mission;
  activeTab?: ConsoleTab;
  compact?: boolean;
  onChangeTab: (tab: ConsoleTab) => void;
  onSelectMission: (missionId: string) => void;
  onSelectOverview: () => void;
  onOpenMemory?: (missionId: string) => void;
  onEditMission?: (missionId: string) => void;
  onOpenWizard: () => void;
}

export function MissionNavigation({
  missions,
  mission,
  activeTab,
  compact = false,
  onChangeTab,
  onSelectMission,
  onSelectOverview,
  onOpenMemory,
  onEditMission,
  onOpenWizard,
}: MissionNavigationProps) {
  const { open, setOpen, container, trigger } = useRailPopover();
  const listId = useId();
  const missionName = mission.name?.trim() || mission.id;

  const selectMission = (id: string) => {
    setOpen(false);
    trigger.current?.focus();
    onSelectMission(id);
  };

  return (
    <div className={`mission-navigation ${compact ? 'mission-navigation-compact' : ''}`}>
      <div className="mission-picker" ref={container}>
        <button
          type="button"
          ref={trigger}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          title={tr('切换 Mission')}
          aria-label={`${tr('切换 Mission')} · ${missionName}`}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
            }
          }}
          onClick={() => setOpen(!open)}
          className="mission-switch flex min-w-0 flex-1 items-center gap-2"
        >
          <MissionMonogram id={mission.id} compact />
          <span className="min-w-0 flex-1 truncate text-left">{missionName}</span>
          <span className="switch-hint">
            {tr('切换')}
            <ChevronDown size={14} />
          </span>
        </button>
        {onOpenMemory && (
          <button type="button" className="mission-settings"
            title={tr('查看 {0} 的记忆', missionName)}
            onClick={() => { setOpen(false); onOpenMemory(mission.id); }}>
            <Brain size={15} />
          </button>
        )}
        {onEditMission && (
          <button
            type="button"
            className="mission-settings"
            title={tr('编辑 Mission / 配置自动调度与恢复')}
            aria-label={tr('编辑 Mission {0}', missionName)}
            onClick={() => {
              setOpen(false);
              onEditMission(mission.id);
            }}
          >
            <SlidersHorizontal size={15} />
          </button>
        )}
        {open && (
          <div id={listId} className="mission-switch-list muho-popover">
            <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
              <span className="text-[15px] font-semibold">
                Missions <span className="text-[13px] font-normal text-muted">{missions.length}</span>
              </span>
              <button type="button" onClick={() => { setOpen(false); onOpenWizard(); }} title={tr('新建 Mission (⌘N)')}>
                <Plus size={16} />
              </button>
            </div>
            <div
              className="min-h-0 overflow-y-auto py-1"
              onKeyDown={event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const current = event.target as HTMLElement;
                const next = event.key === 'ArrowDown' ? current.nextElementSibling : current.previousElementSibling;
                if (next instanceof HTMLButtonElement) next.focus();
              }}
            >
              {missions.map(item => (
                <button
                  key={item.id}
                  type="button"
                  autoFocus={item.id === mission.id}
                  aria-current={item.id === mission.id ? 'true' : undefined}
                  onClick={() => selectMission(item.id)}
                  className="flex w-full items-center gap-3 p-2 text-left"
                >
                  <MissionMonogram id={item.id} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px] font-medium">{item.name?.trim() || item.id}</span>
                    <span className="text-[12px] text-muted">{tr('共 {0} 个节点', item.nodes.length)}</span>
                  </span>
                  {item.id === mission.id ? <Check size={15} /> : <ChevronRight size={15} className="opacity-50" />}
                </button>
              ))}
            </div>
            <div className="border-t border-hairline pt-1">
              <button
                type="button"
                className="flex w-full items-center justify-between p-3 text-[13px] text-secondary"
                onClick={() => { setOpen(false); onSelectOverview(); }}
              >
                {tr('查看全部 Mission')}
                <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}
      </div>
      <nav aria-label={missionName}>
        {getConsoleTabs(mission).map(tab => (
          <button
            key={tab.id}
            type="button"
            title={`${tab.label} (${tab.shortcut})`}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            onClick={() => onChangeTab(tab.id)}
          >
            {tab.icon}
            {tab.label}
            {tab.count > 0 && <span>{tab.count}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
