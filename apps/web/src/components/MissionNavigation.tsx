import { useId } from 'react';
import { ArrowRight, Check, ChevronRight, ChevronsUpDown, Plus } from 'lucide-react';
import { tr } from '../i18n';
import type { Mission, ConsoleTab } from '../types/muho';
import { missionStyleIndex } from '../utils/missionStyle';
import { useRailPopover } from './useRailPopover';
import { getConsoleTabs } from './ConsoleHeader';

interface MissionNavigationProps {
  missions: Mission[];
  mission: Mission;
  activeTab?: ConsoleTab;
  onChangeTab: (tab: ConsoleTab) => void;
  onSelectMission: (missionId: string) => void;
  onSelectOverview: () => void;
  onOpenWizard: () => void;
}

export function MissionNavigation({
  missions,
  mission,
  activeTab,
  onChangeTab,
  onSelectMission,
  onSelectOverview,
  onOpenWizard,
}: MissionNavigationProps) {
  const { open, setOpen, container, trigger } = useRailPopover();
  const listId = useId();

  const selectMission = (id: string) => {
    setOpen(false);
    trigger.current?.focus();
    onSelectMission(id);
  };

  return (
    <div className="mission-navigation">
      <div ref={container}>
        <button
          type="button"
          ref={trigger}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          title={tr('切换 Mission')}
          onClick={() => setOpen(!open)}
          className="mission-switch flex w-full items-center justify-between gap-2"
        >
          <span className="truncate">{mission.name?.trim() || mission.id}</span>
          <ChevronsUpDown size={16} className="shrink-0 opacity-70" />
        </button>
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
            <div className="min-h-0 overflow-y-auto py-1">
              {missions.map(item => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={item.id === mission.id ? 'true' : undefined}
                  onClick={() => selectMission(item.id)}
                  className="flex w-full items-center gap-3 p-2 text-left"
                >
                  <span className="mission-photo" data-scene={missionStyleIndex(item.id)} aria-hidden="true" />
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
      <nav aria-label={mission.name?.trim() || mission.id}>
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
