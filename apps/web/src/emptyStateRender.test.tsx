import { DeviceDetailView } from './components/DeviceDetailView';
import { RequirementReview, requirementLabel } from './components/RequirementReview';
import { OpenVikingPanel } from './components/superagent/OpenVikingPanel';
import { MemoryMachinePanel } from './components/superagent/MemoryMachinePanel';
import { MissionNotes, studioLocation } from './components/superagent/MemoryLocations';
import { SettingsView, type SettingsSectionId } from './components/SettingsView';
import { LanguagePicker } from './components/LanguagePicker';
import { ModelEffortFields } from './components/ModelEffortPicker';
import { MultiSelectTagList, OptionCardGroup, SegmentedControl } from './components/SettingsControls';
import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HARNESS_CLIENTS, HARNESS_UI_META, resolveWebHarnessAlias } from './config/harnesses';
import { NodeAppIcon } from './components/NodeAppIcon';
import { App, mergePolledMissions } from './App';
import { parsePreference, resolveLocale, setLanguage, tr } from './i18n';
import { english, singular } from './i18n/en';
import { WorkbenchTips } from './components/WorkbenchTips';
import { matchesTip, workbenchTips } from './utils/workbenchTips';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { ConstellationView } from './components/topology/ConstellationView';
import { SwarmView } from './components/topology/SwarmView';
import { FlightDeckView } from './components/topology/FlightDeckView';
import { ConsoleHeader } from './components/ConsoleHeader';
import { CreateMissionWizard } from './components/CreateMissionWizard';
import { EditMissionModal } from './components/EditMissionModal';
import { SpawnNodeModal } from './components/SpawnNodeModal';
import { EditNodeModal } from './components/EditNodeModal';
import { RestoreArchiveModal } from './components/RestoreArchiveModal';
import { KanbanTab } from './components/KanbanTab';
import { LeftRail } from './components/LeftRail';
import { RemoteConnectionStats, trafficRates } from './components/RemoteConnectionStats';
import { RecentNodeSwitcher, resolveRecentNodes } from './components/RecentNodeSwitcher';
import {
  Activity24hWidget,
  formatActiveDuration,
  normalizeActivity24h,
} from './components/Activity24hWidget';
import { MissionOverview } from './components/MissionOverview';
import { MissionArchiveDialog } from './components/MissionArchiveDialog';
import {
  ONBOARDING_STEPS,
  OnboardingSpotlightOverlay,
  OnboardingWelcomeModal,
} from './components/OnboardingTour';
import { ReconcileStateBadge, StatusBadge, StatusDot, WorkingSpinner } from './components/StatusBadge';
import { formatCompactRelativeTime } from './utils/relativeTime';
import { StatusBar } from './components/StatusBar';
import { PortsPopover } from './components/PortsPopover';
import { NodeTerminalPanel } from './components/NodeTerminalPanel';
import { SystemSettingsPanel } from './components/SystemSettingsPanel';
import { resolveUpdateNotice, UpdateNoticeCard } from './components/UpdateNoticeCard';
import type { MuhoUpdateStatus } from './api/daemonClient';
import { isUnsupportedDesktopIpcError } from './utils/desktopBridge';
import { mergeSuperAgentEntries } from './api/daemonClient';
import { SuperAgentStream } from './components/superagent/SuperAgentStream';
import { MentionComposer } from './components/superagent/MentionComposer';
import { FilesTab } from './components/files/FilesTab';
import { TopologyConsoleTab } from './components/TopologyConsoleTab';
import { createInitialLayout, splitLeaf } from './utils/paneLayout';
import { GitDiffViewer } from './components/files/GitDiffViewer';
import { HtmlPreviewViewer, prepareSandboxedHtml } from './components/files/HtmlPreviewViewer';
import { MarkdownFileViewer } from './components/files/MarkdownFileViewer';
import { CodeTextViewer } from './components/files/CodeTextViewer';
import { CodeEditor } from './components/files/CodeEditor';
import { detectIndentUnit, resolveEditorLanguage } from './components/files/codeEditorLanguages';
import { SuperAgentPanel, TaskList } from './components/superagent/SuperAgentPanel';
import { ONBOARDING_MISSION } from './data/onboardingMission';

import {
  GlobalLiveAttentionItem,
  Mission,
  MuhoNode,
  NodeStatus,
  ReconcileState,
  SuperAgentEntry,
  SuperAgentRuntimeState,
} from './types/muho';

test('SSH machine controls distinguish a deliberate shutdown from ordinary offline status', () => {
  const noop = () => {};
  const render = (connection_control?: 'enabled' | 'disabled' | 'unconfirmed') =>
    renderToStaticMarkup(<DeviceDetailView
      machine={{
        name: 'gpu', target: 'lab.invalid', is_hub: false, state: 'unreachable', connection_control,
        active_node_count: 0, total_node_count: 0, skill_states: [], last_probed_at: null,
        installed_harnesses: [], skills_summary: { enabled: 0, synced: 0, pending: 0, conflict: 0, error: 0 },
      }}
      daemonConnected syncing={false} connecting={false} updatingHc={false} onBack={noop}
      onSyncSkills={noop} onConnect={noop} onConnectionChange={noop} onRename={noop}
      onUpdateHc={noop} onDelete={noop}
    />);
  expect(render('enabled')).toContain(tr('关闭连接'));
  expect(render('disabled')).toContain(tr('开启连接'));
  expect(render('disabled')).not.toContain(tr('重新连接'));
  expect(render('unconfirmed')).toContain(tr('重试关闭'));
  expect(render()).not.toContain(tr('关闭连接'));
});

test('OpenViking renders before settings arrive with an empty Mission list', () => {
  const html = renderToStaticMarkup(<OpenVikingPanel missions={[]} />);
  expect(html).toContain('OpenViking');
  expect(html).not.toContain('undefined');
  const noop = () => {};
  const settings = renderToStaticMarkup(<SettingsView missions={[]} initialSection="memory"
    onClose={noop} onChangeTheme={noop} theme="frost-light" daemonConnected />);
  expect(settings).toContain('个人记忆');
  expect(settings).toContain('Mission 笔记');
  expect(settings).not.toContain('插件作用域');
  expect(settings).not.toContain('启用 Mission 记忆');
  const panel = renderToStaticMarkup(<MemoryMachinePanel machine="local" machines={['local']}
    onChange={noop} onStatus={noop} state={{machine: 'local', version: null, hasNode: true, online: false,
      hasServer: false, hasUv: false, endpoint: null, hasCli: true, plugins: {codex: 'future' as never} }} />);
  expect(panel).toContain('未知');
  expect(panel).not.toContain('undefined');
  const uri = 'viking://~/memories/';
  const link = new URL(studioLocation('https://ov.example/proxy/', uri)!);
  expect(link.pathname).toBe('/proxy/studio/filesystem');
  expect(link.searchParams.get('uri')).toBe(uri);
  expect(studioLocation('https://user:pass@ov.example', uri)).toBeUndefined();
  expect(studioLocation('javascript:alert(1)', uri)).toBeUndefined();
});

test('OpenViking setup offers the missing components and a usable next step', () => {
  const noop = () => {};
  const render = (hasCli: boolean, online: boolean, codex: 'missing' | 'enabled') =>
    renderToStaticMarkup(<MemoryMachinePanel machine="local" machines={['local']} onChange={noop}
      onStatus={noop} state={{machine: 'local', version: null, hasNode: false, hasServer: false,
        hasUv: false, hasCli, online, endpoint: null, plugins: {codex, claude: 'missing'} }} />);
  const cleanMachine = render(false, false, 'missing');
  expect(cleanMachine).toContain('安装 ov 和 Codex 插件');
  expect(cleanMachine).toContain('官方安装器');
  expect(cleanMachine).not.toContain('type="password"');
  expect(render(false, false, 'enabled')).toContain('安装 OpenViking CLI');
  const needsPlugin = render(true, true, 'missing');
  expect(needsPlugin).toContain('安装 Codex 插件');
  expect(needsPlugin).not.toContain('安装 ov 和');
  expect(render(true, false, 'enabled')).toContain('获取 API Key');
  const ready = render(true, true, 'enabled');
  expect(ready).toContain('服务在线');
  expect(ready).not.toContain('type="password"');
  expect(ready).not.toContain('<select');
});

test('SettingsView uses direct selection controls across all sections in zh-CN and en while preserving external picker behavior', () => {
  const noop = () => {};
  const sections: SettingsSectionId[] = [
    'operator',
    'memory',
    'models',
    'scheduler',
    'glossary',
    'skills',
    'archives',
    'appearance',
    'notifications',
    'system',
  ];
  const manyMissions = Array.from({ length: 8 }, (_, idx) =>
    makeEmptyMission(`mission-${idx + 1}`),
  );

  try {
    for (const locale of ['zh-CN', 'en'] as const) {
      setLanguage(locale);
      for (const sec of sections) {
        const emptyHtml = renderToStaticMarkup(
          <SettingsView
            missions={[]}
            initialSection={sec}
            onClose={noop}
            onChangeTheme={noop}
            theme="frost-light"
            daemonConnected={false}
            glossaryDefaults={{
              enabled: true,
              client: 'codex',
              trigger_modifier: 'meta',
              context_lines: 8,
              default_scope: 'mission',
            }}
          />,
        );
        expect(emptyHtml).not.toContain('<select');
        expect(emptyHtml).not.toContain('undefined');
      }

      const appearanceHtml = renderToStaticMarkup(
        <SettingsView
          missions={manyMissions}
          initialSection="appearance"
          onClose={noop}
          onChangeTheme={noop}
          theme="frost"
          daemonConnected
        />,
      );
      expect(appearanceHtml).toContain('role="radiogroup"');
      expect(appearanceHtml).not.toContain('<select');
    }

    setLanguage('zh-CN');
    // Multi-machine MemoryMachinePanel & multi-mission MissionNotes render searchable chip pickers without <select>
    const multiMachineHtml = renderToStaticMarkup(
      <MemoryMachinePanel
        machine="local"
        machines={['local', 'gpu-1', 'gpu-2', 'gpu-3', 'gpu-4', 'gpu-5', 'gpu-6']}
        onChange={noop}
        onStatus={noop}
        state={{
          machine: 'local',
          version: '0.4.0',
          hasNode: true,
          online: false,
          hasServer: false,
          hasUv: false,
          endpoint: null,
          hasCli: true,
          plugins: { codex: 'enabled', claude: 'missing' },
        }}
      />,
    );
    expect(multiMachineHtml).not.toContain('<select');
    expect(multiMachineHtml).toContain('搜索执行机…');
    expect(multiMachineHtml).toContain('下一步');

    const locationsHtml = renderToStaticMarkup(
      <MissionNotes missions={manyMissions} initialMission="mission-1" />,
    );
    expect(locationsHtml).toContain('shared/MEMORY.md');
    expect(locationsHtml).not.toContain('<select');
    expect(locationsHtml).toContain('搜索 Mission…');

    // External callers: compact LanguagePicker keeps native <select>, inline Settings uses radiogroup
    const compactLang = renderToStaticMarkup(<LanguagePicker compact />);
    expect(compactLang).toContain('<select');
    expect(compactLang).toContain('aria-label="界面语言"');
    const inlineLang = renderToStaticMarkup(<LanguagePicker />);
    expect(inlineLang).not.toContain('<select');
    expect(inlineLang).toContain('role="radiogroup"');

    // ModelEffortFields inline vs default dropdown
    const inlineModel = renderToStaticMarkup(
      <ModelEffortFields
        client="codex"
        model=""
        effort="high"
        liveMode={false}
        layout="inline"
        onChangeModel={noop}
        onChangeEffort={noop}
      />,
    );
    expect(inlineModel).not.toContain('<select');
    expect(inlineModel).toContain('role="radiogroup"');

    // Direct selection primitives render cleanly with empty and populated inputs
    const emptyTags = renderToStaticMarkup(
      <MultiSelectTagList ariaLabel="Missions" values={[]} options={[]} onChange={noop} />,
    );
    expect(emptyTags).toContain('暂无选项');
    const cardsHtml = renderToStaticMarkup(
      <OptionCardGroup
        ariaLabel="Scope"
        value="mission"
        onChange={noop}
        options={[
          { value: 'mission', label: 'Mission' },
          { value: 'shared', label: 'Shared' },
        ]}
      />,
    );
    expect(cardsHtml).toContain('aria-checked="true"');
    const segHtml = renderToStaticMarkup(
      <SegmentedControl
        ariaLabel="Mode"
        value="a"
        onChange={noop}
        options={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ]}
      />,
    );
    expect(segHtml).toContain('role="radiogroup"');
  } finally {
    setLanguage('system');
  }
});

function makeEmptyMission(id = 'empty-mission', nodes: MuhoNode[] = []): Mission {
  return {
    id,
    name: 'Empty Mission',
    background: '',
    agentsMd: '',
    knowledge: [],
    nodes,
    kanbanFields: [],
    kanbanCards: [],
    auditEvents: [],
    inboxItems: [],
    createdAt: '2026-12-13',
  };
}

function makeMinimalNode(id: string, parent: string | null): MuhoNode {
  return {
    id,
    description: 'test node',
    parent,
    hc: {
      machine: 'local',
      space: 's',
      tag: 't',
      paneId: null,
    },
    workspace: {
      path: '/tmp/ws',
      effectivePath: '/tmp/ws',
      isolation: 'none',
      description: '',
    },
    agent: null,
    status: 'idle',
    reconcileState: 'synced',
    queuedMessages: [],
    terminalLines: [],
    sessionMirror: [],
  };
}

describe('Empty-state & malformed-data SSR render smoke tests', () => {
  test('Mission archives stay accessible from the empty overview and distinguish identical names', () => {
    const noop = () => {};
    const empty = renderToStaticMarkup(
      <MissionOverview missions={[]} onSelectMission={noop} onOpenWizard={noop} onArchiveMission={noop} />,
    );
    expect(empty).toContain('已归档的 Mission');
    const props = { onChange: async () => {}, onClose: noop };
    expect(renderToStaticMarkup(<MissionArchiveDialog {...props} target="list" />)).toContain('搜索 Mission 名称或 ID');
    const confirm = renderToStaticMarkup(
      <MissionArchiveDialog {...props} target={{ id: 'paper-2', name: 'Paper' }} />,
    );
    expect(confirm).toContain('Paper · paper-2');
    expect(confirm).toContain('已启动的终端会继续运行');
  });

  test('language selection preserves placeholders, user content and empty-state controls', () => {
    expect(resolveLocale(parsePreference('invalid'), 'zh-Hans')).toBe('zh-CN');
    expect(resolveLocale('system', 'fr-FR')).toBe('en');
    expect(resolveLocale('en', 'zh-TW')).toBe('en');
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN');
    const slots = (text: string) => text.match(/\{\d+\}/g)?.sort() ?? [];
    for (const catalog of [english, singular]) {
      for (const [source, translation] of Object.entries(catalog)) {
        expect(slots(translation)).toEqual(slots(source));
      }
    }
    try {
      setLanguage('en');
      expect(tr('ID「{0}」已存在', '测试 $& {0}')).toBe('ID "测试 $& {0}" already exists');
      expect(tr('{0} 次运行', 1)).toBe('1 run');
      expect(tr('{0} 次运行', 2)).toBe('2 runs');
      const html = renderToStaticMarkup(<App initialMissions={[]} />);
      expect(html).toContain('New Mission');
      expect(html).toContain('aria-label="Language"');
      expect(html).not.toContain('新建 Mission');
      expect(ONBOARDING_STEPS[0]?.title).not.toContain('协作空间');
      setLanguage('zh-CN');
      expect(ONBOARDING_STEPS[0]?.title).toContain('协作空间');
      expect(renderToStaticMarkup(<App initialMissions={[]} />)).toContain('新建 Mission');
    } finally {
      setLanguage('system');
    }
  });

  test('App renders cleanly with 0 Missions across all top-level views (v1.1.1 white-screen regression)', () => {
    for (const view of ['console', 'overview', 'settings', 'machines', 'operator'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(App, { initialMissions: [], initialView: view }),
      );
      expect(html.length).toBeGreaterThan(200);
    }
    const emptyConsoleHtml = renderToStaticMarkup(
      React.createElement(App, { initialMissions: [], initialView: 'console' }),
    );
    expect(emptyConsoleHtml).toContain('MUHO');
    expect(emptyConsoleHtml).toContain('Frost Light');
    expect(emptyConsoleHtml).toContain('新建 Mission');
  });

  test('App renders cleanly with a 0-node Mission in console view', () => {
    const html = renderToStaticMarkup(
      React.createElement(App, {
        initialMissions: [makeEmptyMission('zero-nodes', [])],
        initialView: 'console',
      }),
    );
    expect(html.length).toBeGreaterThan(200);
    expect(html).toContain('Empty Mission');
  });

  test.each(['frost', 'frost-light'] as const)('%s keeps global actions available without Missions and moves tabs with the sidebar', (theme) => {
    const noop = () => {};
    const renderRail = (missions: Mission[], collapsed = false) => renderToStaticMarkup(
      <LeftRail
        theme={theme}
        machineStats={{ online: 3, total: 3 }}
        missions={missions}
        activeMissionId={missions[0]?.id ?? ''}
        activeView="console"
        activePane="topology"
        activeTab="files"
        collapsed={collapsed}
        onToggleCollapse={noop}
        onChangeTheme={noop}
        onChangeTab={noop}
        onEditMission={noop}
        onOpenTips={noop}
        onOpenOnboarding={noop}
        onSelectOverview={noop}
        onSelectOperator={noop}
        onSelectMachines={noop}
        onSelectMission={noop}
        onSelectNode={noop}
        onOpenSettings={noop}
        onOpenWizard={noop}
        onOpenCommandPalette={noop}
      />,
    );
    const empty = renderRail([]);
    expect(empty).toContain('创建第一个 Mission');
    expect(empty).toContain('Frost');
    expect(empty).not.toContain('切换 Mission');
    const mission = makeEmptyMission('first');
    const expanded = renderRail([mission]);
    expect(expanded).toContain('切换 Mission');
    expect(expanded).toContain('class="switch-hint"');
    expect(expanded).toContain('编辑 Mission / 配置自动调度与恢复');
    expect(expanded).toContain('文件 (3)');
    expect(expanded).toContain('aria-current="page"');
    expect(expanded).not.toContain('muho-left-rail-collapsed');
    expect(expanded).toContain('mission-monogram');
    expect(expanded).toContain('3/3');
    const collapsed = renderRail([mission], true);
    expect(collapsed).toContain('muho-left-rail-collapsed');
    expect(collapsed).toContain('aria-label="展开侧边栏"');
    expect(collapsed).toContain('lucide-panel-left-open');
    expect(collapsed).toContain('3/3');
    expect(collapsed).not.toContain('muho-panel');
    expect(collapsed).not.toContain('文件 (3)');
    for (const rail of [expanded, collapsed]) {
      expect(rail).toContain('src="/muho-mark.svg"');
      expect(rail).toContain('aria-label="使用技巧"');
      expect(rail).toContain('aria-label="新手引导"');
      expect(rail).not.toContain('>使用技巧<');
      expect(rail).not.toContain('>新手引导<');
    }
  });

  test('remote connection stats tolerate missing samples, older Desktop and proxy resets', () => {
    const waiting = renderToStaticMarkup(<RemoteConnectionStats socket={null} showTraffic />);
    expect(waiting).toContain('正在等待 Server 连接');
    const socket = {} as WebSocket;
    const legacy = renderToStaticMarkup(<RemoteConnectionStats socket={socket} showTraffic={false} />);
    expect(legacy).toContain('更新 Muho Desktop');
    const initial = renderToStaticMarkup(<RemoteConnectionStats socket={socket} showTraffic />);
    expect(initial).toContain('往返延迟 — ms，Muho 上行 —，下行 —');
    const first = { time: 100, sent: 1000, received: 800 };
    expect(trafficRates(first, { time: 2600, sent: 1250, received: 5800 })).toEqual({
      up: 100, down: 2000,
    });
    expect(trafficRates(first, { ...first, time: 2500 })).toEqual({ up: 0, down: 0 });
    expect(trafficRates(first, { ...first, time: 2500, sent: 0 })).toBeNull();
    expect(trafficRates(first, first)).toBeNull();
  });

  test('LeftRail handles cyclic parent references without stack overflow', () => {
    const cyclicMission = makeEmptyMission('cyclic', [
      makeMinimalNode('node-a', 'node-b'),
      makeMinimalNode('node-b', 'node-a'),
      makeMinimalNode('node-self', 'node-self'),
    ]);
    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [cyclicMission],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'cyclic',
        activePane: 'topology',
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenOnboarding: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(html).toContain('node-a');
    expect(html).toContain('node-b');
    expect(html).toContain('node-self');
    expect(html).not.toContain('Agent 接入引导');
  });

  test('StatusBadge, StatusDot, ReconcileStateBadge, StatusBar, and MissionOverview tolerate unknown enums and empty state', () => {
    const unknownStatus = 'future_status_v9' as unknown as NodeStatus;
    const unknownReconcile = 'future_reconcile_v9' as unknown as ReconcileState;

    expect(renderToStaticMarkup(React.createElement(StatusDot, { status: unknownStatus }))).toContain('rounded-full');
    expect(renderToStaticMarkup(React.createElement(StatusBadge, { status: unknownStatus }))).toContain('future_status_v9');
    expect(renderToStaticMarkup(React.createElement(ReconcileStateBadge, { state: unknownReconcile }))).toContain('future_reconcile_v9');

    const noop = () => {};
    const barHtml = renderToStaticMarkup(
      React.createElement(StatusBar, {
        mission: undefined,
        liveMode: false,
        daemonHealth: null,
        onReconnectDaemon: noop,
        onOpenReconcileModal: noop,
        onOpenInbox: noop,
        onOpenMissionTree: noop,
      }),
    );
    expect(barHtml).toContain('Demo');
    expect(barHtml).not.toContain('Agent 引导');

    const reconnectingBarHtml = renderToStaticMarkup(
      React.createElement(StatusBar, {
        mission: undefined,
        liveMode: false,
        connectionState: 'reconnecting',
        daemonHealth: null,
        onReconnectDaemon: noop,
        onOpenReconcileModal: noop,
        onOpenInbox: noop,
        onOpenMissionTree: noop,
      }),
    );
    expect(reconnectingBarHtml).toContain('重连中…');
    expect(reconnectingBarHtml).not.toContain('Demo');

    const revokedBarHtml = renderToStaticMarkup(
      React.createElement(StatusBar, {
        mission: undefined,
        liveMode: false,
        connectionState: 'revoked',
        daemonHealth: null,
        onReconnectDaemon: noop,
        onOpenReconcileModal: noop,
        onOpenInbox: noop,
        onOpenMissionTree: noop,
      }),
    );
    expect(revokedBarHtml).toContain('认证失效');
    expect(revokedBarHtml).not.toContain('Demo');

    const overviewHtml = renderToStaticMarkup(
      React.createElement(MissionOverview, {
        missions: [],
        onSelectMission: noop,
        onOpenWizard: noop,
        onOpenOnboarding: noop,
      }),
    );
    expect(overviewHtml).toContain('新建 Mission');
    expect(overviewHtml).toContain('1 分钟新手引导');
    expect(overviewHtml).not.toContain('Agent 客户端引导');
  });

  test('ConsoleHeader keeps top-right actions minimal (Inbox only by default, opt-in Glossary)', () => {
    const noop = () => {};
    const mission = makeEmptyMission('m-header', []);

    const defaultHtml = renderToStaticMarkup(
      React.createElement(ConsoleHeader, {
        mission,
        activeTab: 'topology',
        liveMode: true,
        onOpenInbox: noop,
        onChangeTab: noop,
        onSimulateDrift: noop,
        onOpenReconcileModal: noop,
      }),
    );
    expect(defaultHtml).toContain('Inbox');
    expect(defaultHtml).not.toContain('归档');
    expect(defaultHtml).not.toContain('.muho');
    expect(defaultHtml).not.toContain('总控台');
    expect(defaultHtml).not.toContain('术语');

    const merged = renderToStaticMarkup(
      <ConsoleHeader
        mission={mission}
        activeTab="topology"
        tabsInSidebar
        paneTabs={<button>Open terminal</button>}
        onOpenInbox={noop}
        onEditMission={noop}
        onChangeTab={noop}
        onSimulateDrift={noop}
        onOpenReconcileModal={noop}
      />,
    );
    expect(merged).toContain('Open terminal');
    expect(merged).toContain('Inbox');
    expect(merged).not.toContain(mission.name);
    expect(merged).not.toContain('工作台');
    expect(merged).not.toContain('编辑 Mission');

    const withGlossaryHtml = renderToStaticMarkup(
      React.createElement(ConsoleHeader, {
        mission,
        activeTab: 'topology',
        liveMode: true,
        onOpenInbox: noop,
        onToggleGlossaryDrawer: noop,
        glossaryDrawerOpen: true,
        glossaryBasketCount: 12,
        onChangeTab: noop,
        onSimulateDrift: noop,
        onOpenReconcileModal: noop,
      }),
    );
    expect(withGlossaryHtml).toContain('Inbox');
    expect(withGlossaryHtml).toContain('术语');
    expect(withGlossaryHtml).toContain('aria-label="术语 · 12"');
    expect(withGlossaryHtml).toContain('aria-expanded="true"');
  });

  test('KanbanTab renders cleanly with 0 cards and 0 nodes', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(KanbanTab, {
        mission: makeEmptyMission('m-kanban', []),
        onUpdateCard: noop,
        onCreateCard: noop,
        onAddField: noop,
        onJumpToNode: noop,
      }),
    );
    expect(html).toContain('Backlog');
    expect(html).toContain('新建');
  });

  test('Tips expose the same actions in both languages with or without a connected Agent', () => {
    const noop = () => {};
    try {
      for (const locale of ['zh-CN', 'en'] as const) {
        setLanguage(locale);
        const tips = workbenchTips();
        for (const query of ['scp', '拖拽', 'upload', '附件']) {
          expect(tips.find(tip => matchesTip(tip, query))?.id).toBe('attach');
        }
        for (const tip of tips) {
          const html = renderToStaticMarkup(<WorkbenchTips initialTip={tip.id} onTour={noop} onClose={noop} />);
          expect(html).toContain(tip.title);
          expect(html).toContain(tip.description);
          expect(html).not.toContain('undefined');
        }
        const palette = renderToStaticMarkup(
          <CommandPaletteModal missions={[]} onClose={noop} onSelectMission={noop}
            onJumpToNode={noop} onOpenTips={noop} attachAction={{ title: 'Attach to gpu-01', run: noop }} />,
        );
        expect(palette).toContain('Attach to gpu-01');
        expect(palette).toContain(tr('查看全部技巧'));
      }
    } finally {
      setLanguage('zh-CN');
    }
  });

  test('Onboarding welcome animation, spotlight steps, sandbox Mission, and simplified CreateMissionWizard render cleanly in SSR', () => {
    const noop = () => {};
    const welcomeHtml = renderToStaticMarkup(
      React.createElement(OnboardingWelcomeModal, {
        onStartTour: noop,
        onSkip: noop,
      }),
    );
    expect(welcomeHtml).toContain('欢迎使用 Muho');
    expect(welcomeHtml).toContain('开始交互引导');
    expect(welcomeHtml).toContain('SSH');
    expect(ONBOARDING_STEPS[1]?.title).toContain('SSH');
    expect(ONBOARDING_STEPS.find(step => step.id === 'files')?.tip).toContain('拖到 Agent 终端');

    for (let i = 0; i < ONBOARDING_STEPS.length; i++) {
      const stepHtml = renderToStaticMarkup(
        React.createElement(OnboardingSpotlightOverlay, {
          stepIndex: i,
          onStepChange: noop,
          onFinish: noop,
        }),
      );
      expect(stepHtml).toContain(ONBOARDING_STEPS[i]!.title);
      expect(stepHtml).toContain('新手引导示例模式');
    }

    // Verify sandbox Mission covers full node tree, kanban, diff, and audit
    expect(ONBOARDING_MISSION.nodes.length).toBeGreaterThanOrEqual(3);
    expect(ONBOARDING_MISSION.nodes.some((n) => n.agent !== null)).toBe(true);
    expect(ONBOARDING_MISSION.nodes.some((n) => n.agent === null)).toBe(true);
    expect(ONBOARDING_MISSION.kanbanCards.length).toBeGreaterThanOrEqual(3);
    expect(ONBOARDING_MISSION.auditEvents.length).toBeGreaterThanOrEqual(3);

    // Verify CreateMissionWizard uses the illustrated template launch dialog without Overleaf binding toggle
    const wizardHtml = renderToStaticMarkup(
      React.createElement(CreateMissionWizard, {
        existingMissionIds: [],
        onClose: noop,
        onCreate: noop,
        onOpenOperator: noop,
      }),
    );
    expect(wizardHtml).toContain('muho-launch-dialog');
    expect(wizardHtml).toContain('mission-templates.webp');
    expect(wizardHtml).toContain('width="1774"');
    expect(wizardHtml).toContain('height="887"');
    expect(wizardHtml).toContain('通用');
    expect(wizardHtml).toContain('科研');
    expect(wizardHtml).toContain('Mission ID');
    expect(wizardHtml).toContain('Muho Bot');
    expect(wizardHtml).not.toContain('Overleaf');
    expect(wizardHtml).not.toContain('让 Agent 创建');
    expect(wizardHtml).not.toContain('客户端配置引导');

    // Verify EditMissionModal renders template selector (defaulting legacy missions to general) without Overleaf toggle
    const editLegacyHtml = renderToStaticMarkup(
      React.createElement(EditMissionModal, {
        mission: makeEmptyMission('legacy-edit'),
        onSave: noop,
        onClose: noop,
      }),
    );
    expect(editLegacyHtml).toContain('legacy-edit');
    expect(editLegacyHtml).toContain('Mission 模板');
    expect(editLegacyHtml).toContain('value="general"');
    expect(editLegacyHtml).toContain('value="research"');
    expect(editLegacyHtml).not.toContain('Overleaf');

    // Verify CreateMissionWizard and EditMissionModal render cleanly in English
    try {
      setLanguage('en');
      const enWizardHtml = renderToStaticMarkup(
        React.createElement(CreateMissionWizard, {
          existingMissionIds: [],
          onClose: noop,
          onCreate: noop,
          onOpenOperator: noop,
        }),
      );
      expect(enWizardHtml).toContain('New Mission');
      expect(enWizardHtml).toContain('General');
      expect(enWizardHtml).toContain('Research');
      expect(enWizardHtml).toContain('Mission ID &amp; More Options');
      expect(enWizardHtml).not.toContain('Overleaf');

      const enEditHtml = renderToStaticMarkup(
        React.createElement(EditMissionModal, {
          mission: { ...makeEmptyMission('research-edit'), template: 'research' },
          onSave: noop,
          onClose: noop,
        }),
      );
      expect(enEditHtml).toContain('Mission Template');
      expect(enEditHtml).toContain('Research');
      expect(enEditHtml).toContain('Link an Overleaf project');
      expect(enEditHtml).not.toContain('Project URL');
    } finally {
      setLanguage('system');
    }

    // Verify incremental polling merges template changes even on the active Mission
    const prevActive = makeEmptyMission('active-m');
    const freshActive: Mission = { ...prevActive, template: 'research', name: '科研项目',
      overleaf: {state:'ready',generation:'test',machine:'local',directory:'/paper',nodeId:'writer',
        projectUrl:'https://www.overleaf.com/project/1234567890abcdef12345678',intervalMinutes:15,autoSync:false} };
    const merged = mergePolledMissions([prevActive], [freshActive], {
      activeMissionId: 'active-m',
      savingOrder: new Set(),
      optimisticSeenIds: new Set(),
      serverId: null,
    });
    expect(merged[0]?.template).toBe('research');
    expect(merged[0]?.name).toBe('科研项目');
    expect(merged[0]?.overleaf).toEqual(freshActive.overleaf);
  });

  test('LeftRail prioritizes node titles by hiding local host label, keeping remote host tags, and supporting custom width', () => {
    const noop = () => {};
    const remoteNode: MuhoNode = {
      ...makeMinimalNode('gpu-trainer', 'lead'),
      hc: { machine: 'gpu-01', space: 's', tag: 't', paneId: null },
      workspace: { path: '/srv/app/deploy', isolation: 'none', description: '' },
    };
    const mission = makeEmptyMission('m-rail-width', [
      makeMinimalNode('developer-1', null),
      remoteNode,
    ]);
    const html = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [mission],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'm-rail-width',
        activePane: 'topology',
        gitSyncStatus: {
          byNode: {
            'm-rail-width:gpu-trainer': {
              isGit: true, branch: 'release', upstream: 'origin/main', ahead: 0, behind: 649,
              machine: 'gpu-01', workspacePath: '/srv/app/deploy', repoRoot: '/srv/app',
              fetchedAt: null, checkedAt: 1000, fetchFailed: true,
            },
          },
          byMission: {},
        },
        width: 340,
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenOnboarding: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(html).toContain('width:340px');
    expect(html).toContain('developer-1');
    expect(html).toContain('gpu-trainer');
    expect(html).toContain('gpu-01');
    expect(html).toContain('Git · gpu-01 · /srv/app');
    expect(html).toContain('release 相对 origin/main 落后 649 个提交');
    expect(html).toContain('上次获取上游失败');
    expect(html).not.toContain('>local<');
  });

  test('Bot tasks handle missing optional data, new status values and no Mission snapshots', () => {
    const html = renderToStaticMarkup(React.createElement(TaskList, {missions:[],tasks:[{
      missionId:'external',cardId:'KB-01',roundId:'r1',targetNode:'dev',goal:'验证拓扑',status:'future',
      pending:['c'], missing:['shared/results.md'], receipt:'receipt',
    }]}));
    for (const label of ['验证拓扑','待核实','已收到补充','shared/results.md','继续']) expect(html).toContain(label);
  });

  test('SuperAgentPanel renders cleanly in full & sidebar modes with 0 Missions, folded trunk entries, delivery cancel card, and LiveAttentionBar while LeftRail stays visible', () => {
    const noop = () => {};
    const baseState: SuperAgentRuntimeState = {
      client: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      cwd: '~/.muho/superagent',
      hc_space: '_muho-superagent',
      hc_tag: 'superagent',
      hc_address: null,
      hc_status: 'idle',
      session_id: null,
      epoch_turns: 3,
      auto_rotate_turns: 40,
      proactive_callbacks: true,
      active_tracks: 1,
      agent_lost: false,
      agent_lost_reason: null,
    };

    // 1. 0 Missions / 0 Entries in both modes
    for (const mode of ['full', 'sidebar'] as const) {
      const emptyHtml = renderToStaticMarkup(
        React.createElement(SuperAgentPanel, {
          mode,
          visible: true,
          liveMode: true,
          theme: 'porcelain',
          state: baseState,
          entries: [],
          attentionItems: [],
          missions: [],
          focusMission: null,
          focusNode: null,
          onSendMessage: noop,
          onUpdateConfig: noop,
          onRotateMemory: noop,
          onRestart: noop,
          onResolveAttentionItem: noop,
          onSwitchToSidebar: noop,
          onExpandToFull: noop,
          onCloseSidebar: noop,
        }),
      );
      expect(emptyHtml).toContain('Muho Bot');
      expect(emptyHtml).toContain('Muho Bot 全局总管');
    }

    // 2. Populated stream + LiveAttentionBar (open item shown, autoResolved ghost hidden)
    const sampleMission = makeEmptyMission('m-sa', [makeMinimalNode('worker-1', null)]);
    const sampleEntries: SuperAgentEntry[] = [
      {
        id: 'e-user',
        reply_to_id: null,
        epoch_session_id: 'ep-1',
        role: 'user',
        kind: 'chat',
        visibility: 'visible',
        content: '请让 @worker-1 跑一下集成测试',
        focus_mission_id: 'm-sa',
        focus_node_id: 'worker-1',
        linked_message_id: null,
        meta: {},
        created_at: 1700000000000,
      },
      {
        id: 'e-tool-1',
        reply_to_id: 'e-user',
        epoch_session_id: 'ep-1',
        role: 'action',
        kind: 'tool_loop',
        visibility: 'folded',
        content: '已静默读取 @m-sa/worker-1 最近会话输出',
        focus_mission_id: 'm-sa',
        focus_node_id: 'worker-1',
        linked_message_id: null,
        meta: {},
        created_at: 1700000001000,
      },
      {
        id: 'e-track',
        reply_to_id: 'e-user',
        epoch_session_id: 'ep-1',
        role: 'action',
        kind: 'delivery_track',
        visibility: 'visible',
        content: '已加入队列',
        focus_mission_id: 'm-sa',
        focus_node_id: 'worker-1',
        linked_message_id: 'msg-queued-1',
        meta: {
          mission_id: 'm-sa',
          to_node: 'worker-1',
          status: 'queued',
          preview: '请执行 bun run test 并汇报失败用例',
        },
        created_at: 1700000002000,
      },
      {
        id: 'e-assistant',
        reply_to_id: 'e-user',
        epoch_session_id: 'ep-1',
        role: 'assistant',
        kind: 'chat',
        visibility: 'visible',
        content: '已先确认 `@worker-1` 状态并下发测试指令。',
        focus_mission_id: 'm-sa',
        focus_node_id: 'worker-1',
        linked_message_id: null,
        meta: {},
        created_at: 1700000003000,
      },
    ];
    const sampleAttention: GlobalLiveAttentionItem[] = [
      {
        id: 'att-open',
        missionId: 'm-sa',
        missionName: 'Empty Mission',
        nodeId: 'worker-1',
        nodeName: null,
        kind: 'need_human',
        title: '需要确认数据库迁移方案',
        summary: '是否执行非破坏性索引重建？',
        question: '',
        options: ['同意执行', '暂缓'],
        status: 'open',
        autoResolved: false,
        resolutionText: null,
        createdAt: 1700000004000,
        resolvedAt: null,
      },
      {
        id: 'att-ghost',
        missionId: 'm-sa',
        missionName: 'Empty Mission',
        nodeId: 'worker-1',
        nodeName: null,
        kind: 'blocked_dialog',
        title: 'GHOST_AUTO_RESOLVED_SHOULD_NOT_RENDER',
        summary: '',
        question: '',
        options: [],
        status: 'open',
        autoResolved: true,
        resolutionText: null,
        createdAt: 1700000005000,
        resolvedAt: 1700000006000,
      },
    ];

    const populatedHtml = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'full',
        visible: true,
        liveMode: true,
        theme: 'porcelain',
        state: baseState,
        entries: sampleEntries,
        attentionItems: sampleAttention,
        missions: [sampleMission],
        focusMission: sampleMission,
        focusNode: sampleMission.nodes[0] ?? null,
        onSendMessage: noop,
        onCancelMessage: noop,
        onUpdateConfig: noop,
        onRotateMemory: noop,
        onRestart: noop,
        onResolveAttentionItem: noop,
        onJumpToNode: noop,
      }),
    );
    expect(populatedHtml).toContain('实时待关注');
    expect(populatedHtml).not.toContain('整理记忆');
    expect(populatedHtml).toContain('需要确认数据库迁移方案');
    expect(populatedHtml).not.toContain('GHOST_AUTO_RESOLVED_SHOULD_NOT_RENDER');
    expect(populatedHtml).toContain('1 步静默只读巡检');
    expect(populatedHtml).toContain('等待系统自动发送，无需重发');
    expect(populatedHtml).toContain('撤回');

    const renderBotControl = (pauseId: string | null | undefined, live: boolean) =>
      renderToStaticMarkup(<SuperAgentPanel
        mode="sidebar" visible liveMode theme="porcelain"
        state={{ ...baseState, pause_id: pauseId, queued_prompts: 2,
          hc_status: live ? 'working' : 'stopped', hc_address: live ? 't1' : null }}
        entries={sampleEntries} attentionItems={[]} missions={[]}
        focusMission={null} focusNode={null} onSendMessage={noop} onUpdateConfig={noop}
        onRotateMemory={noop} onRestart={noop} onResolveAttentionItem={noop}
        onControl={async () => {}}
      />);
    expect(renderBotControl(undefined, true)).not.toContain('aria-label="停止 Bot"');
    expect(renderBotControl(null, true)).toContain('aria-label="停止 Bot"');
    expect(renderBotControl('hold', true)).toContain('重试停止');
    const pausedBot = renderBotControl('hold', false);
    expect(pausedBot).toContain('aria-label="恢复 Bot"');
    expect(pausedBot).toContain('2 条排队消息和回调');
    expect(pausedBot).toMatch(/<textarea[^>]*disabled/);

    const mixedAttention = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'sidebar', visible: true, liveMode: true, theme: 'porcelain',
        state: baseState, entries: [], missions: [], focusMission: null, focusNode: null,
        attentionItems: [
          { ...sampleAttention[0]!, options: [] },
          { ...sampleAttention[1]!, autoResolved: false, title: '权限确认', options: ['ALLOW'] },
        ],
        onSendMessage: noop, onUpdateConfig: noop, onRotateMemory: noop,
        onRestart: noop, onResolveAttentionItem: noop, onJumpToNode: noop,
      }),
    );
    expect(mixedAttention).toContain('去终端处理');
    expect(mixedAttention).not.toContain('ALLOW');
    expect(mixedAttention).not.toContain('已确认，请继续执行');

    // 2b. Passive blocked (auth) items default collapsed to a 1-line summary bar with clear divider
    const authOnlyAttention: GlobalLiveAttentionItem[] = [
      {
        id: 'att-auth-1',
        missionId: 'm-tm',
        missionName: 'TraceMetis',
        nodeId: 'dev-1',
        nodeName: 'dev-1',
        kind: 'blocked_dialog',
        title: 'Node "dev-1" blocked (auth)',
        summary: 'Sign in required',
        question: 'Please inspect the terminal or provide guidance to unblock this node.',
        options: [],
        status: 'open',
        autoResolved: false,
        resolutionText: null,
        createdAt: Date.now() - 3600_000,
        resolvedAt: null,
      },
      {
        id: 'att-auth-2',
        missionId: 'm-aw',
        missionName: 'Ajaxwork',
        nodeId: 'dev-1',
        nodeName: 'dev-1',
        kind: 'blocked_dialog',
        title: 'Node "dev-1" blocked (auth)',
        summary: 'Sign in required',
        question: 'Please inspect the terminal or provide guidance to unblock this node.',
        options: [],
        status: 'open',
        autoResolved: false,
        resolutionText: null,
        createdAt: Date.now() - 7200_000,
        resolvedAt: null,
      },
    ];
    const collapsedAuthHtml = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'full',
        visible: true,
        liveMode: true,
        theme: 'porcelain',
        state: baseState,
        entries: sampleEntries,
        attentionItems: authOnlyAttention,
        missions: [sampleMission],
        focusMission: sampleMission,
        focusNode: sampleMission.nodes[0] ?? null,
        onSendMessage: noop,
        onUpdateConfig: noop,
        onRotateMemory: noop,
        onRestart: noop,
        onResolveAttentionItem: noop,
        onMarkAllAttentionRead: noop,
        onJumpToNode: noop,
      }),
    );
    expect(collapsedAuthHtml).toContain('实时待关注');
    expect(collapsedAuthHtml).toContain('2 需要登录');
    expect(collapsedAuthHtml).toContain('全部已读');
    expect(collapsedAuthHtml).toContain('border-b border-hairline bg-rail/60');
    expect(collapsedAuthHtml).not.toContain('Sign in required');

    // 3. LeftRail Mission & Node list MUST stay visible when App is in 'operator' view
    const appInOperatorHtml = renderToStaticMarkup(
      React.createElement(App, {
        initialMissions: [sampleMission],
        initialView: 'operator',
      }),
    );
    expect(appInOperatorHtml).toContain('Empty Mission');
    expect(appInOperatorHtml).toContain('worker-1');
    expect(appInOperatorHtml).toContain('Muho Bot');

    // 4. Un-restarted Server (HTTP 404) renders actionable one-click restart banner
    const missingBackendHtml = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'sidebar',
        visible: true,
        liveMode: true,
        theme: 'porcelain',
        state: baseState,
        entries: [],
        attentionItems: [],
        missions: [],
        focusMission: null,
        focusNode: null,
        backendMissing: true,
        onRestartServer: noop,
        onSendMessage: noop,
        onUpdateConfig: noop,
        onRotateMemory: noop,
        onRestart: noop,
        onResolveAttentionItem: noop,
      }),
    );
    expect(missingBackendHtml).toContain('一键重启 Server 启用');
  });

  test('NodeTerminalPanel omits unused 排队/Steer bottom bar on Agent nodes while keeping Demo Pure Terminal quick commands', () => {
    const noop = () => {};
    const agentNode: MuhoNode = {
      ...makeMinimalNode('agent-dev', null),
      agent: {
        client: 'codex',
        sessionId: 'sess-1',
        role: 'Developer',
      },
    };
    const agentHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-1',
        node: agentNode,
        theme: 'porcelain',
        liveMode: false,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(agentHtml).not.toContain('>排队<');
    expect(agentHtml).not.toContain('>Steer<');

    const pureTerminalNode = makeMinimalNode('pure-shell', null);
    const termHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-1',
        node: pureTerminalNode,
        theme: 'porcelain',
        liveMode: false,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(termHtml).toContain('nvidia-smi');
  });

  test('FilesTab, ConsoleHeader, MarkdownFileViewer, and CodeTextViewer render safely across 0-node Mission and XSS payloads (ADR-0012)', () => {
    const noop = () => {};

    // 1. ConsoleHeader exposes streamlined 4 tabs (工作台 / 看板 / 文件 / 通信) without legacy standalone 改动 tab
    const emptyMission = makeEmptyMission('m-empty', []);
    const headerHtml = renderToStaticMarkup(
      React.createElement(ConsoleHeader, {
        mission: emptyMission,
        activeTab: 'files',
        onChangeTab: noop,
        onSimulateDrift: noop,
        onOpenReconcileModal: noop,
      }),
    );
    expect(headerHtml).toContain('工作台');
    expect(headerHtml).toContain('看板');
    expect(headerHtml).toContain('文件');
    expect(headerHtml).toContain('通信');
    expect(headerHtml).not.toContain('>改动<');

    // 2. FilesTab with 0 nodes gracefully falls back to shared/ without throwing
    const zeroNodeFilesHtml = renderToStaticMarkup(
      React.createElement(FilesTab, {
        mission: emptyMission,
        selectedNodeId: '',
        liveMode: false,
        onJumpToNode: noop,
      }),
    );
    expect(zeroNodeFilesHtml).toContain('shared/');
    expect(zeroNodeFilesHtml).toContain('文件浏览与编辑');

    // 3. FilesTab with local + remote nodes renders top-level shared/ switch, Git 变更 toggle & sandbox lock hint
    const remoteNode: MuhoNode = {
      ...makeMinimalNode('gpu-trainer', null),
      hc: { machine: 'gpu-box.lab.internal', space: 's', tag: 't', paneId: null },
      workspace: { path: '/data/exp', effectivePath: '/data/exp', description: 'GPU workspace' },
    };
    const multiMission = makeEmptyMission('m-multi', [makeMinimalNode('dev', null), remoteNode]);
    const multiFilesHtml = renderToStaticMarkup(
      React.createElement(FilesTab, {
        mission: multiMission,
        selectedNodeId: 'gpu-trainer',
        liveMode: true,
        isRemoteServer: true,
        onJumpToNode: noop,
      }),
    );
    expect(multiFilesHtml).toContain('shared/');
    expect(multiFilesHtml).toContain('Git 变更');
    expect(multiFilesHtml).toContain('gpu-trainer');
    expect(multiFilesHtml).toContain('锁定在当前根目录');

    // 3a. CodeEditor SSR smoke test and language/indent detection
    const editorHtml = renderToStaticMarkup(
      React.createElement(CodeEditor, {
        docKey: 'm-multi::node:dev::src/App.tsx',
        value: 'export const x = 1;\n',
        filename: 'App.tsx',
        language: 'typescript',
        editable: true,
        softWrap: false,
      }),
    );
    expect(editorHtml).toContain('data-language="tsx"');
    expect(editorHtml).toContain('data-editable="true"');
    expect(resolveEditorLanguage('Cargo.toml').id).toBe('toml');
    expect(resolveEditorLanguage('Dockerfile.prod').id).toBe('dockerfile');
    expect(resolveEditorLanguage('train.py').id).toBe('python');
    expect(resolveEditorLanguage('main.rs').id).toBe('rust');
    expect(resolveEditorLanguage('README.md').id).toBe('markdown');
    expect(resolveEditorLanguage('unknown.xyz', 'yaml').id).toBe('yaml');
    expect(detectIndentUnit('def f():\n    return 1\n    pass\n')).toBe('    ');
    expect(detectIndentUnit('a:\n\tb\n\tc\n')).toBe('\t');
    expect(detectIndentUnit('const a = {\n  x: 1,\n  y: 2,\n};\n')).toBe('  ');

    // 3b. GitDiffViewer renders cleanly across empty, binary, and unified diff states
    const gitDiffEmptyHtml = renderToStaticMarkup(
      React.createElement(GitDiffViewer, {
        missionId: 'm-multi',
        diffData: null,
        loading: false,
        error: null,
        softWrap: false,
        targetNodes: multiMission.nodes,
        defaultTargetNodeId: 'dev',
        comments: [],
        onJumpToNode: noop,
      }),
    );
    expect(gitDiffEmptyHtml).toContain('在左侧选择变更文件或提交记录查看 Diff');

    const gitDiffPatchHtml = renderToStaticMarkup(
      React.createElement(GitDiffViewer, {
        missionId: 'm-multi',
        diffData: {
          mode: 'working',
          path: 'src/app.ts',
          status: 'modified',
          binary: false,
          truncated: false,
          diff: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,2 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;',
          additions: 2,
          deletions: 1,
        },
        loading: false,
        error: null,
        softWrap: false,
        targetNodes: multiMission.nodes,
        defaultTargetNodeId: 'dev',
        comments: [],
        onJumpToNode: noop,
      }),
    );
    expect(gitDiffPatchHtml).toContain('const a = 2;');
    expect(gitDiffPatchHtml).toContain('const b = 3;');

    // 4. MarkdownFileViewer renders GitHub-style HTML/alerts/details/picture/tables/code/mermaid and blocks XSS
    const mdHtml = renderToStaticMarkup(
      React.createElement(MarkdownFileViewer, {
        content: [
          '<div align="center">',
          '',
          '<img src="./apps/desktop/icon.svg" width="88" height="88" alt="Muho Logo" />',
          '',
          '# Heading',
          '',
          'Line one.<br />Line two.',
          '',
          '<picture>',
          '  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workbench-dark.png" />',
          '  <img src="./docs/assets/workbench-light.png" width="100%" alt="Workbench" />',
          '</picture>',
          '',
          '<em>Caption text</em>',
          '',
          '</div>',
          '',
          '> [!IMPORTANT]',
          '> Trust the workspace before enabling yolo flags.',
          '',
          '<details>',
          '<summary><strong>CLI Details</strong></summary>',
          '',
          '```sh',
          'muho serve',
          '```',
          '',
          '</details>',
          '',
          '| Col A | Col B |',
          '| --- | --- |',
          '| 1 | 2 |',
          '',
          '```mermaid',
          'graph TD',
          '  A[Client] --> B[Server]',
          '```',
          '',
          '```ts',
          'const ok = true;',
          '```',
          '',
          '<script>alert("xss")</script>',
          '<style>body { display: none; }</style>',
          '<iframe src="https://evil.example"></iframe>',
          '<img src="https://example.com/a.png" onerror="alert(1)" />',
          '<div onclick="alert(1)">Safe inner text</div>',
          '',
          '[evil](javascript:alert(1)) [local](./other.md)',
        ].join('\n'),
        missionId: 'm-multi',
        scope: 'node:dev',
        currentRelPath: 'README.zh-CN.md',
        liveMode: false,
        onNavigateRelativeFile: noop,
      }),
    );
    expect(mdHtml).toContain('<div align="center">');
    expect(mdHtml).toContain('<br/>');
    expect(mdHtml).toContain('<em>Caption text</em>');
    expect(mdHtml).toContain('<picture');
    expect(mdHtml).not.toContain('<source');
    expect(mdHtml).not.toContain('&lt;div align=');
    expect(mdHtml).not.toContain('&lt;picture&gt;');
    expect(mdHtml).toContain('data-gh-alert="important"');
    expect(mdHtml).toContain('Important');
    expect(mdHtml).not.toContain('[!IMPORTANT]');
    expect(mdHtml).toContain('<details>');
    expect(mdHtml).toContain('<summary><strong>CLI Details</strong></summary>');
    expect(mdHtml).toContain('<table');
    expect(mdHtml).toContain('data-mermaid-block="true"');
    expect(mdHtml).toContain('图表');
    expect(mdHtml).toContain('源码');
    expect(mdHtml).toContain('const');
    expect(mdHtml).not.toContain('<script>');
    expect(mdHtml).not.toContain('display: none');
    expect(mdHtml).not.toContain('<iframe');
    expect(mdHtml).not.toContain('onerror=');
    expect(mdHtml).not.toContain('onclick=');
    expect(mdHtml).not.toContain('javascript:alert');
    expect(mdHtml).toContain('Safe inner text');
    expect(mdHtml).toContain('other.md');

    // 5. CodeTextViewer renders line numbers, highlights target line, and escapes raw HTML
    const codeHtml = renderToStaticMarkup(
      React.createElement(CodeTextViewer, {
        content: 'const a = 1;\nconst html = "<img src=x onerror=alert(1)>";',
        language: 'typescript',
        softWrap: true,
        highlightLine: 2,
      }),
    );
    expect(codeHtml).toContain('data-line-number="2"');
    expect(codeHtml).not.toContain('<img src=x');
    expect(codeHtml).toContain('&lt;img');
  });

  test('PortsPopover obeys progressive disclosure and tolerates empty/background/unknown-status forwards (ADR-0014)', () => {
    // 1. Outside Desktop -> hidden
    expect(
      renderToStaticMarkup(
        React.createElement(PortsPopover, { liveMode: true, initialBridge: null }),
      ),
    ).toBe('');

    const localBridge = {
      apiVersion: 1,
      clientMachineId: 'm_air',
      clientDisplayName: 'MacBook Air',
      activeServerId: 'local',
      activeServerName: '本机 (Local)',
      activeServerMode: 'local',
      isRemoteServer: false,
      windowLabel: 'main',
      windowId: 'win-main',
      capabilities: ['multi_server', 'port_forwarding'],
    };

    // 2. Local Server with 0 background forwards -> hidden
    expect(
      renderToStaticMarkup(
        React.createElement(PortsPopover, {
          liveMode: true,
          initialBridge: localBridge,
          initialForwards: [],
        }),
      ),
    ).toBe('');

    const macMiniForward = {
      id: 'pf_1',
      serverId: 'mac-mini',
      serverName: '家里 Mac mini',
      targetMachine: 'local',
      targetPort: 5173,
      localPort: 15173,
      ipv6Bound: true,
      label: 'vite',
      status: 'unknown_future_status',
      lastError: null,
      reassignedFrom: 5173,
      conflictOwner: '本机进程',
      conflictReason: '5173 端口正被本机其他进程占用',
      activeConnections: 2,
      createdAt: 1700000000000,
    };

    // 3. Local Server with background forward from Mac mini -> visible with "+1 后台" badge
    const localWithBgHtml = renderToStaticMarkup(
      React.createElement(PortsPopover, {
        liveMode: true,
        initialBridge: localBridge,
        initialForwards: [macMiniForward],
        initialOpen: true,
      }),
    );
    expect(localWithBgHtml).toContain('+1 后台');
    expect(localWithBgHtml).toContain('家里 Mac mini');
    expect(localWithBgHtml).toContain('localhost:15173');

    // 4. Remote Server with 0 forwards and with active forwards
    const remoteBridge = {
      ...localBridge,
      activeServerId: 'mac-mini',
      activeServerName: '家里 Mac mini',
      activeServerMode: 'ssh-tunnel',
      isRemoteServer: true,
    };
    const remoteEmptyHtml = renderToStaticMarkup(
      React.createElement(PortsPopover, {
        liveMode: true,
        initialBridge: remoteBridge,
        initialForwards: [],
        initialOpen: true,
      }),
    );
    expect(remoteEmptyHtml).toContain('端口转发');
    expect(remoteEmptyHtml).toContain('备注（可选）');
    expect(remoteEmptyHtml).toContain('可转发');
    expect(remoteEmptyHtml).not.toContain('当前 Server 暂无活跃转发');

    const remoteActiveHtml = renderToStaticMarkup(
      React.createElement(PortsPopover, {
        liveMode: true,
        initialBridge: remoteBridge,
        initialForwards: [macMiniForward],
        initialOpen: true,
      }),
    );
    expect(remoteActiveHtml).toContain(':5173 → localhost:15173');
    expect(remoteActiveHtml).toContain('为端口 5173 添加备注');
    expect(remoteActiveHtml).toContain('vite');
    expect(remoteActiveHtml).toContain('2 个连接');
    expect(remoteActiveHtml).toContain('5173 端口正被本机其他进程占用');

    expect(remoteActiveHtml).not.toContain('启动时自动转发');

    const startupHtml = renderToStaticMarkup(
      React.createElement(PortsPopover, {
        liveMode: true,
        initialBridge: {
          ...remoteBridge,
          capabilities: [...remoteBridge.capabilities, 'port_forward_auto_start'],
        },
        initialForwards: [
          macMiniForward,
          { ...macMiniForward, id: 'pf_2', targetPort: 6006, localPort: 6006, autoStart: true },
        ],
        initialOpen: true,
      }),
    );
    expect(startupHtml).toContain('端口高级设置');
    expect(startupHtml).toContain('aria-label="启动时自动转发端口 5173" aria-pressed="false"');
    expect(startupHtml).toContain('aria-label="启动时自动转发端口 6006" aria-pressed="true"');

    // 5. Phase 2 Layer 3: Local Server with connected remote Execution Machine shows machine selector & forwards
    const layer3Html = renderToStaticMarkup(
      React.createElement(PortsPopover, {
        liveMode: true,
        machines: [{ name: 'gpu-box', state: 'connected', target: 'user@gpu-box', via: false }],
        initialBridge: localBridge,
        initialForwards: [
          {
            ...macMiniForward,
            id: 'pf_l3',
            serverId: 'local',
            serverName: '本机 (Local)',
            targetMachine: 'gpu-box',
            targetPort: 6006,
            localPort: 6006,
            status: 'active',
            reassignedFrom: null,
            conflictOwner: null,
            conflictReason: null,
          },
        ],
        initialOpen: true,
      }),
    );
    expect(layer3Html).toContain('gpu-box:6006 → localhost:6006');
    expect(layer3Html).toContain('可转发');
    expect(layer3Html).toContain('为端口 6006 添加备注');
  });

  test('SystemSettingsPanel, NodeTerminalPanel, SuperAgentPanel, and LeftRail render local Harness update & stale-node prompts cleanly', () => {
    const noop = () => {};

    // 1. SystemSettingsPanel renders cleanly in both offline and connected initial states
    const sysOfflineHtml = renderToStaticMarkup(
      React.createElement(SystemSettingsPanel, {
        daemonConnected: false,
        systemInfo: null,
        loadingSystemInfo: false,
        onRefreshSystemInfo: noop,
      }),
    );
    expect(sysOfflineHtml).toContain('系统与更新');

    const sysOnlineHtml = renderToStaticMarkup(
      React.createElement(SystemSettingsPanel, {
        daemonConnected: true,
        systemInfo: null,
        loadingSystemInfo: false,
        onRefreshSystemInfo: noop,
      }),
    );
    expect(sysOnlineHtml).toContain('本地 Agent Harness');

    // 2. NodeTerminalPanel renders stale Harness refresh banner when local binary is newer than running node
    const staleNode: MuhoNode = {
      ...makeMinimalNode('dev-codex', null),
      hc: { machine: 'local', space: 'm1', tag: 'dev-codex', paneId: 'local/1' },
      agent: { client: 'codex', sessionId: 'sess-123', role: 'developer' },
      harnessVersion: '0.177.3',
      installedHarnessVersion: '0.177.4',
      latestHarnessVersion: '0.177.4',
      harnessVersionStale: true,
      status: 'idle',
      reconcileState: 'synced',
    };
    const staleNodeHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm1',
        node: staleNode,
        theme: 'porcelain',
        liveMode: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
        onOpenSystemUpdates: noop,
      }),
    );
    expect(staleNodeHtml).toContain('当前终端运行的是旧版');
    expect(staleNodeHtml).toContain('v0.177.3');
    expect(staleNodeHtml).toContain('v0.177.4');
    expect(staleNodeHtml).toContain('刷新会话并重启终端');

    // 3. LeftRail highlights stale local node with compact 旧版 indicator
    const railHtml = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [makeEmptyMission('m1', [staleNode])],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'm1',
        activePane: 'dev-codex',
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onOpenSettings: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenWizard: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(railHtml).toContain('旧版');

    // 4. SuperAgentPanel renders stale Harness banner when SuperAgent runs an older local binary
    const staleSuperAgentState: SuperAgentRuntimeState = {
      client: 'claude',
      model: 'claude-sonnet-4',
      effort: 'medium',
      cwd: '/tmp/sa',
      hc_space: '_muho-superagent',
      hc_tag: 'superagent',
      hc_address: 'local/sa',
      hc_status: 'idle',
      session_id: 'sa-1',
      epoch_turns: 3,
      auto_rotate_turns: 40,
      proactive_callbacks: true,
      active_tracks: 0,
      agent_lost: false,
      agent_lost_reason: null,
      harness_version: '2.1.340',
      installed_harness_version: '2.1.347',
      latest_harness_version: '2.1.347',
      harness_version_stale: true,
    };
    const saHtml = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'full',
        visible: true,
        liveMode: true,
        theme: 'porcelain',
        state: staleSuperAgentState,
        entries: [],
        attentionItems: [],
        missions: [],
        focusMission: null,
        focusNode: null,
        onSendMessage: noop,
        onUpdateConfig: noop,
        onRotateMemory: noop,
        onRestart: noop,
        onResolveAttentionItem: noop,
      }),
    );
    expect(saHtml).toContain('v2.1.340');
    expect(saHtml).toContain('v2.1.347');
    expect(saHtml).toContain('刷新会话');

    // 5. Desktop IPC unsupported-command classifier distinguishes older Desktop clients from real errors
    expect(isUnsupportedDesktopIpcError('Command read_local_clipboard_image not found')).toBe(true);
    expect(isUnsupportedDesktopIpcError('Command read_local_clipboard_image not allowed by ACL')).toBe(true);
    expect(isUnsupportedDesktopIpcError('剪贴板图片超过 16 MiB 限制')).toBe(false);

    // 6. HtmlPreviewViewer renders strictly isolated sandbox iframe (NO allow-same-origin) with storage compat shim
    const prepared = prepareSandboxedHtml('<!doctype html><html><head><title>T</title></head><body>Hi</body></html>');
    expect(prepared).toContain('localStorage');
    expect(prepared).toContain('replaceState');
    const htmlIframe = renderToStaticMarkup(
      React.createElement(HtmlPreviewViewer, {
        html: '<!doctype html><html><head></head><body><h1>Hello</h1></body></html>',
        title: 'demo.html',
      }),
    );
    expect(htmlIframe).toContain('<iframe');
    expect(htmlIframe).toContain('allow-scripts');
    expect(htmlIframe).not.toContain('allow-same-origin');
  });

  test('LeftRail, WorkingSpinner, relative time formatting, and CommandPaletteModal reflect v1.1+ UX refinements', () => {
    const noop = () => {};

    // WorkingSpinner & StatusDot(working) render a yellow spinning arc SVG
    const workingDotHtml = renderToStaticMarkup(
      React.createElement(StatusDot, { status: 'working', size: 'sm' }),
    );
    expect(workingDotHtml).toContain('<svg');
    expect(workingDotHtml).toContain('animate-spin');
    expect(workingDotHtml).toContain('text-yellow-500');

    const spinnerHtml = renderToStaticMarkup(
      React.createElement(WorkingSpinner, { size: 'xs' }),
    );
    expect(spinnerHtml).toContain('animate-spin');
    expect(spinnerHtml).toContain('text-yellow-500');

    // Distinct status hues: working=yellow, blocked=orange, need_human=sky, done=emerald, disconnected=rose
    expect(renderToStaticMarkup(React.createElement(StatusDot, { status: 'blocked', size: 'sm' }))).toContain('bg-orange-500');
    expect(renderToStaticMarkup(React.createElement(StatusDot, { status: 'need_human', size: 'sm' }))).toContain('bg-sky-500');
    expect(renderToStaticMarkup(React.createElement(StatusDot, { status: 'done', size: 'sm' }))).toContain('bg-emerald-500');
    expect(renderToStaticMarkup(React.createElement(StatusDot, { status: 'disconnected', size: 'sm' }))).toContain('bg-rose-500');

    // Compact relative time helper
    const base = 1_800_000_000_000;
    expect(formatCompactRelativeTime(null, base)).toBeNull();
    expect(formatCompactRelativeTime(0, base)).toBeNull();
    expect(formatCompactRelativeTime(Number.NaN, base)).toBeNull();
    expect(formatCompactRelativeTime(base - 20_000, base)).toBe('now');
    expect(formatCompactRelativeTime(base - 6 * 60_000, base)).toBe('6m');
    expect(formatCompactRelativeTime(base - 2 * 3_600_000, base)).toBe('2h');
    expect(formatCompactRelativeTime(base - 3 * 86_400_000, base)).toBe('3d');
    expect(formatCompactRelativeTime(base - 65 * 86_400_000, base)).toBe('2mo');
    expect(formatCompactRelativeTime(base - 400 * 86_400_000, base)).toBe('1y');

    // LeftRail shows Muho Bot, Mission列表, yellow working spinner badge, and lastActiveAt
    const nowMs = Date.now();
    const workingNode: MuhoNode = {
      ...makeMinimalNode('active-worker', null),
      status: 'working',
      lastActiveAt: nowMs - 6 * 60_000,
    };
    const mission: Mission = {
      ...makeEmptyMission('m-active', [workingNode]),
      lastActiveAt: nowMs - 6 * 60_000,
    };
    const railHtml = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [mission],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'm-active',
        activePane: 'topology',
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(railHtml).toContain('Muho Bot');
    expect(railHtml).toContain('Mission列表');
    expect(railHtml).not.toContain('>总控台<');
    expect(railHtml).not.toContain('>总览<');
    expect(railHtml).toContain('animate-spin');
    expect(railHtml).toContain('6m');

    // MissionOverview header renamed to Mission列表
    const overviewHtml = renderToStaticMarkup(
      React.createElement(MissionOverview, {
        missions: [mission],
        onSelectMission: noop,
        onOpenWizard: noop,
        onOpenOperator: noop,
      }),
    );
    expect(overviewHtml).toContain('Mission列表');
    expect(overviewHtml).toContain('Muho Bot');

    // CommandPaletteModal only lists Missions and Nodes (no theme switching or extra actions)
    const paletteHtml = renderToStaticMarkup(
      React.createElement(CommandPaletteModal, {
        missions: [mission],
        activeMissionId: 'm-active',
        onClose: noop,
        onSelectMission: noop,
        onJumpToNode: noop,
      }),
    );
    expect(paletteHtml).toContain('m-active');
    expect(paletteHtml).toContain('active-worker');
    expect(paletteHtml).not.toContain('外观主题');
    expect(paletteHtml).not.toContain('主题：');
    expect(paletteHtml).not.toContain('Topology Reconcile');
    expect(paletteHtml).not.toContain('新手引导');

    // CommandPaletteModal empty state renders cleanly with 0 missions
    const emptyPaletteHtml = renderToStaticMarkup(
      React.createElement(CommandPaletteModal, {
        missions: [],
        onClose: noop,
        onSelectMission: noop,
        onJumpToNode: noop,
      }),
    );
    expect(emptyPaletteHtml).toContain('暂无 Mission 或 Node');

    // SuperAgentPanel folds 3+ consecutive assistant narration messages into a toggle, keeping the final bubble prominent
    const narrState: SuperAgentRuntimeState = {
      client: 'codex',
      model: 'gpt-5',
      effort: null,
      cwd: '/tmp',
      auto_rotate_turns: 20,
      proactive_callbacks: true,
      hc_space: '_superagent',
      hc_tag: 'router',
      hc_address: 'a1',
      hc_status: 'idle',
      session_id: 'ep-narr',
      epoch_turns: 3,
      active_tracks: 0,
      agent_lost: false,
      agent_lost_reason: null,
    };
    const narrEntries: SuperAgentEntry[] = [
      {
        id: 'u1',
        reply_to_id: null,
        epoch_session_id: 'ep-narr',
        role: 'user',
        kind: 'chat',
        visibility: 'visible',
        content: 'SpaceG',
        focus_mission_id: null,
        focus_node_id: null,
        linked_message_id: null,
        meta: {},
        created_at: 1000,
      },
      {
        id: 'a1',
        reply_to_id: 'u1',
        epoch_session_id: 'ep-narr',
        role: 'assistant',
        kind: 'chat',
        visibility: 'visible',
        content: '我先查阅文档。',
        focus_mission_id: null,
        focus_node_id: null,
        linked_message_id: null,
        meta: {},
        created_at: 2000,
      },
      {
        id: 'a2',
        reply_to_id: 'u1',
        epoch_session_id: 'ep-narr',
        role: 'assistant',
        kind: 'chat',
        visibility: 'visible',
        content: 'SSH 已连通。',
        focus_mission_id: null,
        focus_node_id: null,
        linked_message_id: null,
        meta: {},
        created_at: 3000,
      },
      {
        id: 'a3',
        reply_to_id: 'u1',
        epoch_session_id: 'ep-narr',
        role: 'assistant',
        kind: 'chat',
        visibility: 'visible',
        content: '已纳管设备并创建 deploy 节点。',
        focus_mission_id: null,
        focus_node_id: null,
        linked_message_id: null,
        meta: {},
        created_at: 4000,
      },
    ];
    const narrHtml = renderToStaticMarkup(
      React.createElement(SuperAgentPanel, {
        mode: 'full',
        visible: true,
        liveMode: true,
        theme: 'porcelain',
        state: narrState,
        entries: narrEntries,
        attentionItems: [],
        missions: [mission],
        focusMission: mission,
        focusNode: null,
        onSendMessage: noop,
        onUpdateConfig: noop,
        onRotateMemory: noop,
        onRestart: noop,
        onResolveAttentionItem: noop,
      }),
    );
    expect(narrHtml).toContain('查看 2 条执行过程');
    expect(narrHtml).toContain('已纳管设备并创建 deploy 节点。');
    expect(narrHtml).not.toContain('我先查阅文档。');
  });

  test('LeftRail, ConsoleHeader, and CommandPaletteModal render renamed mission.name instead of immutable mission.id', () => {
    const renamed: Mission = {
      ...makeEmptyMission('Ajaxwork', [makeMinimalNode('dev-1', null)]),
      name: 'Orbit',
    };
    const noop = () => {};

    const railHtml = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [renamed],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'Ajaxwork',
        activePane: 'topology',
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(railHtml).toContain('Orbit');
    expect(railHtml).toContain('title="Orbit (Ajaxwork)');

    const headerHtml = renderToStaticMarkup(
      React.createElement(ConsoleHeader, {
        mission: renamed,
        activeTab: 'topology',
        onChangeTab: noop,
        onSimulateDrift: noop,
        onOpenReconcileModal: noop,
      }),
    );
    expect(headerHtml).toContain('Orbit');
    expect(headerHtml).toContain('title="Orbit (Ajaxwork)"');

    const paletteHtml = renderToStaticMarkup(
      React.createElement(CommandPaletteModal, {
        missions: [renamed],
        activeMissionId: 'Ajaxwork',
        onClose: noop,
        onSelectMission: noop,
        onJumpToNode: noop,
      }),
    );
    expect(paletteHtml).toContain('Orbit');
    expect(paletteHtml).toContain('Ajaxwork · 1 节点');
  });

  test('LeftRail keeps normal-sized sibling groups expanded and smartly folds large swarms by priority & recency while ConstellationView & FlightDeckView handle 0-node, swarm, and cyclic missions safely', () => {
    const noop = () => {};

    // Normal 6-node mission should NOT collapse prematurely
    const normalNodes = Array.from({ length: 6 }, (_, i) => ({
      ...makeMinimalNode(`agent-${i + 1}`, null),
      status: (i === 4 ? 'working' : 'done') as Mission['nodes'][number]['status'],
    }));
    const normalMission = makeEmptyMission('m-normal', normalNodes);
    const normalRailHtml = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [normalMission],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'm-normal',
        activePane: 'topology',
        collapsed: false,
        forceExpandedMissionId: 'm-normal',
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onReorderNodes: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(normalRailHtml).not.toContain('展开其余');
    for (const n of normalNodes) {
      expect(normalRailHtml).toContain(n.id);
    }

    // Large 10-worker swarm folds low-priority older siblings while pinning blocked, working, and most-recent nodes
    const swarmNodes = [
      makeMinimalNode('commander', null),
      ...Array.from({ length: 10 }, (_, i) => ({
        ...makeMinimalNode(`worker-${i + 1}`, 'commander'),
        agent: { client: 'codex' as const, sessionId: `sess-${i + 1}`, role: 'worker' },
        status: (i === 5 ? 'blocked' : i === 6 ? 'working' : 'done') as Mission['nodes'][number]['status'],
        lastActiveAt: i === 9 ? 9_000_000 : (i + 1) * 1000,
      })),
    ];
    // A manually positioned terminal must stay between visible Agent siblings.
    swarmNodes.splice(7, 0, makeMinimalNode('mixed-terminal', 'commander'));
    const swarmMission = makeEmptyMission('m-swarm', swarmNodes);

    const railHtml = renderToStaticMarkup(
      React.createElement(LeftRail, {
        missions: [swarmMission],
        activeView: 'console',
        activeTab: 'topology',
        activeMissionId: 'm-swarm',
        activePane: 'topology',
        collapsed: false,
        forceExpandedMissionId: 'm-swarm',
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onReorderNodes: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenCommandPalette: noop,
      }),
    );
    expect(railHtml).toContain('展开其余 5 个节点');
    // Blocked worker-6, working worker-7, and most-recent worker-10 stay pinned visible even while collapsed
    expect(railHtml).toContain('worker-6');
    expect(railHtml).toContain('worker-7');
    expect(railHtml).toContain('worker-10');
    expect(railHtml).toContain('data-node-grip');
    expect(railHtml).toContain('data-node-id="mixed-terminal"');
    expect(railHtml.indexOf('data-node-id="worker-6"')).toBeLessThan(railHtml.indexOf('data-node-id="mixed-terminal"'));
    expect(railHtml.indexOf('data-node-id="mixed-terminal"')).toBeLessThan(railHtml.indexOf('data-node-id="worker-7"'));

    const emptyMission = makeEmptyMission('m-zero', []);
    const cyclicMission = makeEmptyMission('m-cyc', [
      makeMinimalNode('a', 'b'),
      makeMinimalNode('b', 'a'),
    ]);
    const flatSpecialIdMission = makeEmptyMission('mission with/spaces', [
      { ...makeMinimalNode('app', null), name: 'APP_DEV', status: 'done' },
      { ...makeMinimalNode('paper', null), name: 'PAPER', status: 'disconnected' },
    ]);

    const viewProps = {
      selectedNodeId: '',
      onOpenNodeTab: noop,
      onOpenSpawnModal: noop,
      onChangeView: noop,
    };
    for (const mission of [emptyMission, swarmMission, cyclicMission, flatSpecialIdMission]) {
      const star = renderToStaticMarkup(<ConstellationView {...viewProps} mission={mission} />);
      const deck = renderToStaticMarkup(<FlightDeckView {...viewProps} mission={mission} />);
      expect(star).toContain(`${mission.nodes.length} 个节点`);
      expect(deck).toContain('按机器');
      for (const node of mission.nodes) {
        const name = node.name || node.id;
        expect(star).toContain(`aria-label="${name}`);
        expect(deck).toContain(`aria-label="${name}`);
      }
    }

    const flatHtml = renderToStaticMarkup(<ConstellationView {...viewProps} mission={flatSpecialIdMission} />);
    expect(flatHtml).toContain('>APP_DEV</span>');
    expect(flatHtml).toContain('已完成 50%');
    expect(flatHtml).toContain('已完成');
    expect(flatHtml).toContain('离线');
  });

  test('large topology overviews keep every node reachable exactly once across grouping strategies', () => {
    const noop = () => {};
    const peers = Array.from({ length: 120 }, (_, index) => ({
      ...makeMinimalNode(`agent-${index}`, null),
      status: index === 119 ? 'disconnected' as const : 'idle' as const,
    }));
    const root = makeMinimalNode('root', null);
    const branches = peers.map((node, index) => ({
      ...node,
      parent: index < 8 ? root.id : `agent-${index % 8}`,
    }));
    for (const nodes of [
      peers,
      [root, ...peers.map(node => ({ ...node, parent: root.id }))],
      [root, ...branches],
      [...branches, makeMinimalNode('cycle-a', 'cycle-b'), makeMinimalNode('cycle-b', 'cycle-a')],
    ]) {
      for (const view of ['constellation', 'deck'] as const) {
        const html = renderToStaticMarkup(
          <SwarmView
            view={view}
            width={840}
            mission={makeEmptyMission('large', nodes)}
            selectedNodeId="agent-119"
            onChangeView={noop}
            onOpenNodeTab={noop}
            onOpenSpawnModal={noop}
            onFullView={noop}
          />,
        );
        const labels = Array.from(html.matchAll(/aria-label="([^"\n]+)\n/g), match => match[1]);
        expect(labels.sort()).toEqual(nodes.map(node => node.id).sort());
        expect(html.match(/aria-current="true"/g)).toHaveLength(1);
        expect(html).toContain('异常聚焦');
      }
    }
  });

  test('NodeTerminalPanel localizes session warnings and gates explicit restart by Server support', () => {
    const noop = () => {};
    const render = (overrides: Partial<MuhoNode>, liveMode = true) => renderToStaticMarkup(
      <NodeTerminalPanel
        missionId="m" theme="porcelain" liveMode={liveMode}
        node={{
          ...makeMinimalNode('dev', null),
          agent: { client: 'codex', role: 'dev', sessionId: 'existing-pin' },
          ...overrides,
        }}
        onSendMessage={noop} onCompleteTurnFlush={noop} onFlushQueuedSteer={noop}
        onTerminalQuickCommand={noop} onAppendTerminalLine={noop} onOpenSpawnModal={noop}
        onToggleWindowClose={noop} onRestartNode={noop} onOpenSessionMirror={noop} onJumpToDiff={noop}
      />,
    );
    expect(render({ sessionBindingState: 'conflict' })).toContain('主会话目标不明确');
    expect(render({ sessionBindingState: 'child_view' })).toContain('返回主会话');
    expect(render({ sessionBindingState: 'invalid_child' })).toContain('绑定的是子会话');
    const restart = '按主会话 ID 重启';
    for (const sessionBindingState of [null, 'confirmed', 'pending_new', 'conflict', 'child_view', 'invalid_child'] as const) {
      expect(render({ sessionBindingState, bindingVersion: 0 })).toContain(restart);
    }
    for (const bindingVersion of [undefined, -1, 0.5, NaN]) {
      expect(render({ bindingVersion })).not.toContain(restart);
    }
    expect(render({ sessionBindingState: 'future' as MuhoNode['sessionBindingState'] })).not.toContain('主会话');
    expect(render({ bindingVersion: 2, agent: null, sessionBindingState: 'conflict' })).not.toContain('主会话');
    expect(render({ bindingVersion: 2, reconcileState: 'machine_offline' })).not.toContain(restart);
    expect(render({ bindingVersion: 2 }, false)).not.toContain(restart);
    try {
      setLanguage('en');
      const html = render({ bindingVersion: 2, sessionBindingState: 'child_view' });
      expect(html).toContain('Viewing a child session');
      expect(html).toContain('Restart with main session ID');
    } finally {
      setLanguage('system');
    }
  });

  test('NodeTerminalPanel shows direct 新开会话 button for live Agent nodes and hides it for Pure Terminals', () => {
    const noop = () => {};
    const agentNode: Mission['nodes'][number] = {
      ...makeMinimalNode('dev-agent', null),
      agent: {
        client: 'codex',
        sessionId: 'sess-123',
        role: 'dev',
        config: {},
      },
    };
    const termNode: Mission['nodes'][number] = {
      ...makeMinimalNode('dev-pty', null),
      agent: null,
    };

    const agentHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-new-sess',
        node: agentNode,
        theme: 'porcelain',
        visible: true,
        liveMode: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onDeleteNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(agentHtml).toContain('新开会话');
    expect(agentHtml).toContain('添加文件');

    const frostHtml = renderToStaticMarkup(
      <NodeTerminalPanel
        missionId="m-new-sess" node={agentNode} theme="frost-light" liveMode
        onSendMessage={noop} onCompleteTurnFlush={noop} onFlushQueuedSteer={noop}
        onTerminalQuickCommand={noop} onAppendTerminalLine={noop} onOpenSpawnModal={noop}
        onToggleWindowClose={noop} onRestartNode={noop} onSwitchHarness={noop}
        onEditNode={noop} onOpenSessionMirror={noop} onJumpToDiff={noop}
      />,
    );
    expect(frostHtml.match(/>Codex</g)).toHaveLength(1);
    expect(frostHtml).toContain('切换 Harness（当前：Codex）');
    expect(frostHtml).toContain('节点元数据与工作区信息');
    expect(frostHtml).toContain('更多节点操作');
    expect(frostHtml).toContain('新开会话');
    expect(frostHtml).toContain('添加文件');

    const termHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-new-sess',
        node: termNode,
        theme: 'porcelain',
        visible: true,
        liveMode: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onDeleteNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(termHtml).not.toContain('新开会话');
    expect(termHtml).not.toContain('添加文件');
  });

  test('NodeTerminalPanel explains when to wait, handle a prompt, or open the inbox', () => {
    const noop = () => {};
    const renderQueue = (status: MuhoNode['status'], sending = false, deliveryHold?: string) =>
      renderToStaticMarkup(React.createElement(NodeTerminalPanel, {
        missionId: 'queue',
        node: {
          ...makeMinimalNode('writer', null),
          agent: { client: 'agy', sessionId: 's1', role: 'writer' },
          deliveryHold,
          status,
          queuedMessages: [{
            id: 'msg', from: 'operator:superagent', text: '排队任务', timestamp: '11:45:00',
            source: 'agent', expectsReply: false, status: sending ? 'delivering' : 'queued',
          }],
        },
        theme: 'porcelain', liveMode: true, onOpenInbox: noop, onSendMessage: noop,
        onCompleteTurnFlush: noop, onFlushQueuedSteer: noop, onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop, onOpenSpawnModal: noop, onToggleWindowClose: noop,
        onOpenSessionMirror: noop, onJumpToDiff: noop,
      }));
    expect(renderQueue('idle')).toContain('等待系统自动发送，无需重发');
    const held = renderQueue('idle', false, 'hold-1');
    expect(held).toContain('已核对，交回 Bot');
    expect(held).not.toContain('等待系统自动发送');
    expect(renderQueue('working', false, 'hold-2')).toContain('发送 Ctrl+C');
    expect(renderQueue('working')).not.toContain('发送 Ctrl+C');
    expect(renderQueue('working')).toContain('本轮结束后自动发送，无需操作');
    expect(renderQueue('blocked')).toContain('请先处理终端提示');
    expect(renderQueue('need_human')).toContain('查看收件箱');
    expect(renderQueue('disconnected')).toContain('恢复会话后自动发送');
    expect(renderQueue('idle', true)).toContain('发送中');
    expect(renderQueue('idle', true)).not.toContain('待发</span>');
  });

  test('NodeTerminalPanel renders top-right Harness switcher for Agent nodes, hides it for Pure Terminals, and tolerates unknown Harness clients', () => {
    const noop = () => {};
    const agyNode: Mission['nodes'][number] = {
      ...makeMinimalNode('dev-agy', null),
      agent: {
        client: 'agy',
        sessionId: 'sess-agy-1',
        role: 'dev',
        config: {},
      },
    };
    const termNode: Mission['nodes'][number] = {
      ...makeMinimalNode('dev-pty', null),
      agent: null,
    };
    const unknownClientNode: Mission['nodes'][number] = {
      ...makeMinimalNode('dev-future', null),
      agent: {
        client: 'future_harness_v9' as unknown as 'codex',
        sessionId: 'sess-future',
        role: 'dev',
        config: {},
      },
    };

    const agyHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-switch',
        node: agyNode,
        theme: 'porcelain',
        visible: true,
        liveMode: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onSwitchHarness: noop,
        onDeleteNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(agyHtml).toContain('切换 Harness（当前：Antigravity）');

    const termHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-switch',
        node: termNode,
        theme: 'porcelain',
        visible: true,
        liveMode: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onSwitchHarness: noop,
        onDeleteNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(termHtml).not.toContain('切换 Harness');

    const unknownHtml = renderToStaticMarkup(
      React.createElement(NodeTerminalPanel, {
        missionId: 'm-switch',
        node: unknownClientNode,
        theme: 'porcelain',
        visible: true,
        liveMode: true,
        restarting: true,
        onSendMessage: noop,
        onCompleteTurnFlush: noop,
        onFlushQueuedSteer: noop,
        onTerminalQuickCommand: noop,
        onAppendTerminalLine: noop,
        onOpenSpawnModal: noop,
        onToggleWindowClose: noop,
        onRestartNode: noop,
        onSwitchHarness: noop,
        onDeleteNode: noop,
        onOpenSessionMirror: noop,
        onJumpToDiff: noop,
      }),
    );
    expect(unknownHtml).toContain('正在重启终端…');
  });

  test('mergeSuperAgentEntries & SuperAgentStream keep strict chronological order and never hide user messages', () => {
    const u1: SuperAgentEntry = {
      id: 'e-u1',
      reply_to_id: null,
      epoch_session_id: 'ep-ord',
      role: 'user',
      kind: 'chat',
      visibility: 'folded', // Even if malformed as folded, user messages MUST stay visible
      content: 'USER_PROMPT_FIRST',
      focus_mission_id: null,
      focus_node_id: null,
      linked_message_id: null,
      meta: { source: 'feishu:opaque' },
      created_at: 1000,
    };
    const a1: SuperAgentEntry = {
      id: 'e-a1',
      reply_to_id: 'e-u1',
      epoch_session_id: 'ep-ord',
      role: 'assistant',
      kind: 'chat',
      visibility: 'visible',
      content: 'BOT_REPLY_SECOND',
      focus_mission_id: null,
      focus_node_id: null,
      linked_message_id: null,
      meta: {},
      created_at: 2000,
    };
    const merged = mergeSuperAgentEntries([a1], [u1, { ...a1, content: 'BOT_REPLY_SECOND_UPDATED' }]);
    expect(merged.map((e) => e.id)).toEqual(['e-u1', 'e-a1']);
    expect(merged[1]?.content).toBe('BOT_REPLY_SECOND_UPDATED');

    const streamHtml = renderToStaticMarkup(
      React.createElement(SuperAgentStream, {
        entries: [a1, u1],
        hcStatus: 'idle',
        missions: [],
        focusMission: null,
        focusNode: null,
      }),
    );
    const userPos = streamHtml.indexOf('USER_PROMPT_FIRST');
    expect(streamHtml).toContain('飞书私聊');
    expect(streamHtml).not.toContain('feishu:opaque');
    const botPos = streamHtml.indexOf('BOT_REPLY_SECOND');
    expect(userPos).toBeGreaterThan(-1);
    expect(botPos).toBeGreaterThan(userPos);
  });

  test('Bot keeps unrelated task replies visible and quotes the selected instruction', () => {
    const receipt: SuperAgentEntry = {
      id: 'receipt', role: 'action', kind: 'delivery_track', visibility: 'visible',
      reply_to_id: 'first', epoch_session_id: null, content: '已投递',
      focus_mission_id: 'A', focus_node_id: 'developer', linked_message_id: 'm1',
      meta: { preview: '检查拓扑图', status: 'completed' }, created_at: 0,
    };
    const replies = ['first', 'second', 'third'].map((id, i): SuperAgentEntry => ({
      ...receipt, id: 'reply-' + id, role: 'assistant', kind: 'chat',
      reply_to_id: id, content: 'result-' + id, created_at: i + 1,
    }));
    const context = { missions: [], focusMission: null, focusNode: null };
    const stream = renderToStaticMarkup(React.createElement(SuperAgentStream, {
      ...context, hcStatus: 'idle', onReply: () => {},
      entries: [receipt, ...replies, {
        ...receipt, role: 'user', id: 'follow-up', kind: 'chat',
        reply_to_id: receipt.id, content: '也测窄窗口', created_at: 4,
      }],
    }));
    expect(stream.match(/aria-label="引用回复"/g)).toHaveLength(5);
    expect(stream.match(/检查拓扑图/g)).toHaveLength(2);
    expect(stream).toContain('result-first');
    expect(stream).toContain('result-second');
    const composer = renderToStaticMarkup(React.createElement(MentionComposer, {
      ...context, replyTo: receipt, onClearReply: () => {}, onSend: () => {},
    }));
    expect(composer).toContain('检查拓扑图');
    expect(composer).toContain('取消引用');
  });

  test('Bot delivery cards only offer withdrawal before dispatch and expose the instruction', () => {
    const entries = ['completed', 'unconfirmed', 'failed', 'delivering', 'queued'].map(
      (status, i): SuperAgentEntry => ({
        id: String(i), reply_to_id: null, epoch_session_id: null,
        role: 'action', kind: 'delivery_track', visibility: 'visible',
        content: '派发指令', focus_mission_id: 'dev', focus_node_id: 'writer',
        linked_message_id: 'msg-' + i, meta: { status, preview: '保留 adr002-revision-response.md' },
        created_at: i,
      }),
    );
    const html = renderToStaticMarkup(
      React.createElement(SuperAgentStream, {
        entries, hcStatus: 'idle', missions: [], focusMission: null, focusNode: null,
        onCancelMessage: async () => {},
      }),
    );
    expect(html).toContain('节点回合已结束');
    expect(html).toContain('启动未确认');
    expect(html).toContain('投递失败');
    expect(html).toContain('adr002-revision-response.md');
    expect(html.match(/点击撤回/g)).toHaveLength(1);
    expect(html).not.toContain('待投递');
  });

  test('Activity24hWidget handles empty, malformed, and blocked states cleanly', () => {
    const empty = normalizeActivity24h(null, 1_700_000_000_000);
    expect(empty.buckets).toHaveLength(24);
    expect(empty.totals.busyMs).toBe(0);
    expect(empty.totals.retries).toBe(0);

    const malformed = normalizeActivity24h(
      { buckets: [{ bucketTs: 'bad', busyMs: -5, runs: Number.NaN }] },
      1_700_000_000_000,
    );
    expect(malformed.buckets).toHaveLength(24);
    expect(malformed.totals.busyMs).toBe(0);

    expect(formatActiveDuration(0)).toBe('0m');
    expect(formatActiveDuration(30_000)).toBe('<1m');
    expect(formatActiveDuration(42 * 60_000)).toBe('42m');
    expect(formatActiveDuration(2 * 3_600_000 + 15 * 60_000)).toBe('2h 15m');
    expect(formatActiveDuration(2 * 3_600_000)).toBe('2h');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(Activity24hWidget, { missions: [], liveMode: false }),
    );
    expect(emptyHtml).toContain('过去 24 小时');
    expect(emptyHtml).toContain('运行正常');
    expect(emptyHtml).toContain('0 次运行');
    expect(emptyHtml).toContain('0 次重试');

    const blockedMission = makeEmptyMission('m-blk', [
      { ...makeMinimalNode('n-1', null), status: 'blocked' },
    ]);
    const blockedHtml = renderToStaticMarkup(
      React.createElement(Activity24hWidget, {
        missions: [blockedMission],
        activeMissionId: 'm-blk',
        liveMode: false,
      }),
    );
    expect(blockedHtml).toContain('1 个受阻');

    const emptyLiveCompactHtml = renderToStaticMarkup(
      React.createElement(Activity24hWidget, {
        missions: [],
        liveMode: true,
        compact: true,
      }),
    );
    expect(emptyLiveCompactHtml).toContain('24H');
    expect(emptyLiveCompactHtml).toContain('运行正常');
  });
});

test('requirement review renders old and unknown review states without an available reviewer', () => {
  const mission = makeEmptyMission();
  const card = { id: 'KB-01', title: 'Draft', priority: 'P0' as const, status: 'todo' as const,
    assigneeNodeId: null, version: 1, updatedAt: '', summary: '', customValues: {} };
  expect(requirementLabel(card)).toBe('待审核');
  const requirement = { revision: 'rev1', review: { verdict: 'unknown', evidence: 'feedback' } };
  const html = renderToStaticMarkup(<RequirementReview mission={mission}
    card={{ ...card, requirement }} onUpdate={async () => {}} />);
  expect(html).toContain('独立的受管 Agent');
  expect(html).not.toContain('授权自动派发');
  const reviewer = makeMinimalNode('reviewer', null);
  reviewer.agent = { client: 'codex', sessionId: 'a', role: 'review' };
  const options = renderToStaticMarkup(<RequirementReview
    mission={makeEmptyMission('m', [
      { ...reviewer, id: 'author' },
      { ...reviewer, id: 'busy', status: 'working' },
      { ...reviewer, id: 'held', deliveryHold: 'hold-1' },
      reviewer,
    ])}
    card={{ ...card, requirement: { revision: 'r', proposers: ['author'] } }}
    onUpdate={async () => {}}
  />);
  expect(options.match(/<option /g)).toHaveLength(1);
  expect(options).toContain('value="reviewer"');
});

test('OMP harness metadata, alias resolution, NodeAppIcon, and console view render cleanly', () => {
  expect(HARNESS_CLIENTS).toContain('omp');
  expect(HARNESS_UI_META.omp.shortLabel).toBe('OMP');
  expect(HARNESS_UI_META.omp.fallbackEfforts).toContain('persistent');
  expect(HARNESS_UI_META.omp.resumeHint).toContain('omp --session');
  expect(resolveWebHarnessAlias('/opt/homebrew/bin/omp')).toBe('omp');
  expect(resolveWebHarnessAlias('oh-my-pi')).toBe('omp');

  const ompNode = makeMinimalNode('omp-dev', null);
  ompNode.agent = { client: 'omp', sessionId: 'omp-s1', role: 'OMP worker' };
  const iconHtml = renderToStaticMarkup(<NodeAppIcon node={ompNode} />);
  expect(iconHtml).toContain('omp');
  expect(iconHtml).toContain('<svg');

  const consoleHtml = renderToStaticMarkup(
    React.createElement(App, {
      initialMissions: [makeEmptyMission('omp-mission', [ompNode])],
      initialView: 'console',
    }),
  );
  expect(consoleHtml).toContain('omp-dev');
});

test('MiniMax Code (mcode) harness metadata, alias resolution, NodeAppIcon, and console view render cleanly', () => {
  expect(HARNESS_CLIENTS).toContain('mcode');
  expect(HARNESS_UI_META.mcode.shortLabel).toBe('MiniMax');
  expect(HARNESS_UI_META.mcode.displayName).toBe('MiniMax Code');
  expect(HARNESS_UI_META.mcode.resumeHint).toContain('mcode --session');
  expect(resolveWebHarnessAlias('/Users/u/.minimax-code/bin/mcode')).toBe('mcode');
  expect(resolveWebHarnessAlias('minimax')).toBe('mcode');
  expect(resolveWebHarnessAlias('minimax-code')).toBe('mcode');

  const mcodeNode = makeMinimalNode('mcode-dev', null);
  mcodeNode.agent = { client: 'mcode', sessionId: 'mvs_s1', role: 'MiniMax worker' };
  const iconHtml = renderToStaticMarkup(<NodeAppIcon node={mcodeNode} />);
  expect(iconHtml).toContain('mcode');
  expect(iconHtml).toContain('<svg');

  const consoleHtml = renderToStaticMarkup(
    React.createElement(App, {
      initialMissions: [makeEmptyMission('mcode-mission', [mcodeNode])],
      initialView: 'console',
    }),
  );
  expect(consoleHtml).toContain('mcode-dev');
});

describe('Workspace split view & companion Files pane SSR smoke tests', () => {
  const noop = () => {};

  function baseTopologyProps(mission: Mission) {
    return {
      mission,
      theme: 'frost-light' as const,
      activePane: mission.nodes[0]?.id ?? 'topology',
      openNodeTabs: mission.nodes.map((n) => n.id),
      selectedNodeId: mission.nodes[0]?.id ?? '',
      onActivateTopology: noop,
      onOpenNodeTab: noop,
      onCloseNodeTab: noop,
      onSendMessage: noop,
      onCompleteTurnFlush: noop,
      onFlushQueuedSteer: noop,
      onTerminalQuickCommand: noop,
      onAppendTerminalLine: noop,
      onOpenSpawnModal: noop,
      onEditNode: noop,
      onDeleteNode: noop,
      onToggleWindowClose: noop,
      onOpenSessionMirror: noop,
      onJumpToDiff: noop,
      onJumpToFiles: noop,
      onOpenShared: noop,
    };
  }

  test('Activity panel is closed by default and opens only when requested or forced by tour', () => {
    const lead = makeMinimalNode('lead', null);
    const worker = makeMinimalNode('worker', 'lead');
    const mission = makeEmptyMission('split-default', [lead, worker]);

    const closedHtml = renderToStaticMarkup(
      <TopologyConsoleTab {...baseTopologyProps(mission)} splitPane={null} />,
    );
    expect(closedHtml).not.toContain('data-tour="activity-feed"');
    expect(closedHtml).toContain('aria-label="分屏会话"');
    expect(closedHtml).toContain('aria-label="文件视图"');
    expect(closedHtml).toContain('aria-label="动态"');

    const activityHtml = renderToStaticMarkup(
      <TopologyConsoleTab {...baseTopologyProps(mission)} splitPane={{ kind: 'activity' }} />,
    );
    expect(activityHtml).toContain('data-tour="activity-feed"');

    const tourForcedHtml = renderToStaticMarkup(
      <TopologyConsoleTab {...baseTopologyProps(mission)} splitPane={null} forceLogPanelOpen />,
    );
    expect(tourForcedHtml).toContain('data-tour="activity-feed"');
  });

  test('Session split renders dual nodes cleanly and handles duplicate, missing, and 0-node fallbacks', () => {
    const lead = makeMinimalNode('lead', null);
    const worker = makeMinimalNode('worker', 'lead');
    const mission = makeEmptyMission('split-dual', [lead, worker]);

    const dualHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        activePane="lead"
        splitPane={{ kind: 'node', nodeId: 'worker' }}
        onSwapSplitPanes={noop}
      />,
    );
    expect(dualHtml).toContain('data-split-tab="true"');
    expect(dualHtml).toContain('aria-label="交换左右分屏会话"');
    expect(dualHtml).toContain('worker');
    expect(dualHtml).toContain('lead');

    // Guard against duplicating the same node in both panes
    const duplicateHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        activePane="lead"
        splitPane={{ kind: 'node', nodeId: 'lead' }}
      />,
    );
    expect(duplicateHtml).toContain('选择要在右侧分屏打开的会话');

    // Guard against deleted / nonexistent split nodeId
    const missingHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        activePane="lead"
        splitPane={{ kind: 'node', nodeId: 'deleted-node' }}
      />,
    );
    expect(missingHtml).toContain('选择要在右侧分屏打开的会话');

    // Guard against 0-node Mission in session split
    const zeroMission = makeEmptyMission('split-zero', []);
    const zeroHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(zeroMission)}
        activePane="topology"
        openNodeTabs={[]}
        splitPane={{ kind: 'node', nodeId: '' }}
      />,
    );
    expect(zeroHtml).toContain('当前没有可分屏的其他会话');
  });

  test('Companion Files split renders compact FilesTab alongside active session', () => {
    const lead = makeMinimalNode('lead', null);
    const worker = makeMinimalNode('worker', 'lead');
    worker.workspace = {
      path: '/tmp/ws-worker',
      effectivePath: '/tmp/ws-worker',
      isolation: 'git-worktree',
      description: '',
    };
    const mission = makeEmptyMission('split-files', [lead, worker]);

    const filesSplitHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        activePane="lead"
        splitPane={{ kind: 'files' }}
        renderCompanionFiles={() => (
          <FilesTab
            mission={mission}
            active
            compact
            selectedNodeId="lead"
            followNode={worker}
            liveMode={false}
            onPromoteToFullTab={noop}
            onCloseSplit={noop}
            onJumpToNode={noop}
          />
        )}
      />,
    );
    expect(filesSplitHtml).toContain('data-split-pane="files"');
    expect(filesSplitHtml).toContain('aria-label="全屏打开文件"');
    expect(filesSplitHtml).toContain('aria-label="关闭右侧分屏"');
    expect(filesSplitHtml).toContain('跟随 worker');
    expect(filesSplitHtml).toContain('@container/files');
    expect(filesSplitHtml).toContain('shared/');

    // Also verify compact FilesTab with 0 nodes
    const zeroFilesHtml = renderToStaticMarkup(
      <FilesTab
        mission={makeEmptyMission('zero-files', [])}
        active
        compact
        selectedNodeId=""
        liveMode={false}
        onJumpToNode={noop}
      />,
    );
    expect(zeroFilesHtml).toContain('@container/files');
    expect(zeroFilesHtml).toContain('shared/');
  });

  test('Arbitrary nested horizontal + vertical split tree and zoom mode render cleanly', () => {
    const lead = makeMinimalNode('lead', null);
    const worker = makeMinimalNode('worker', 'lead');
    const runner = makeMinimalNode('runner', 'lead');
    const mission = makeEmptyMission('split-nested', [lead, worker, runner]);

    const root = createInitialLayout({ kind: 'node', nodeId: 'lead' });
    const s1 = splitLeaf(root, root.id, 'right', { kind: 'node', nodeId: 'worker' })!;
    const s2 = splitLeaf(s1.root, s1.newLeafId, 'down', { kind: 'node', nodeId: 'runner' })!;

    const nestedHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        paneTree={s2.root}
        focusedLeafId={s2.newLeafId}
        onToggleZoomLeaf={noop}
        onEqualizeSplits={noop}
      />,
    );
    expect(nestedHtml).toContain('data-split-divider="horizontal"');
    expect(nestedHtml).toContain('data-split-divider="vertical"');
    expect(nestedHtml).toContain('lead');
    expect(nestedHtml).toContain('worker');
    expect(nestedHtml).toContain('runner');

    const zoomedHtml = renderToStaticMarkup(
      <TopologyConsoleTab
        {...baseTopologyProps(mission)}
        paneTree={s2.root}
        focusedLeafId={s2.newLeafId}
        zoomedLeafId={s2.newLeafId}
        onToggleZoomLeaf={noop}
      />,
    );
    expect(zoomedHtml).not.toContain('data-split-divider=');
    expect(zoomedHtml).toContain('还原');
  });

  test('Smart LeftRail defaults to focused accordion, compact Frost tabs, clean hover actions, cold-node folding, and split guidance across empty and multi-mission states', () => {
    const noop = () => {};
    const now = Date.now();
    const oldTs = now - 3 * 24 * 60 * 60 * 1000;

    // 0-Mission rail renders cleanly without crashing and without Classic/Smart switcher
    const emptySmartHtml = renderToStaticMarkup(
      <LeftRail
        theme="frost-light"
        missions={[]}
        activeMissionId=""
        activeView="console"
        activeTab="topology"
        activePane="topology"
        collapsed={false}
        onToggleCollapse={noop}
        onChangeTab={noop}
        onSelectOverview={noop}
        onSelectOperator={noop}
        onSelectMachines={noop}
        onSelectMission={noop}
        onSelectNode={noop}
        onOpenSettings={noop}
        onOpenWizard={noop}
        onOpenCommandPalette={noop}
        onOpenRecentSwitcher={noop}
      />,
    );
    expect(emptySmartHtml).toContain('smart-rail');
    expect(emptySmartHtml).not.toContain('rail-mode-switch');
    expect(emptySmartHtml).not.toContain('data-compact-activity');
    expect(emptySmartHtml).toContain('过去 24 小时');
    expect(emptySmartHtml).toContain('data-rail-recent');
    expect(emptySmartHtml).not.toContain('data-smart-focus-dock');

    // Multi-mission rail: focuses active mission, keeps node row hover clean (Pin + More, no inline split icon), folds >24h cold idle nodes
    const primaryNodes: MuhoNode[] = [
      { ...makeMinimalNode('active-worker', null), status: 'working', lastActiveAt: now - 60_000 },
      { ...makeMinimalNode('fresh-idle', null), status: 'disconnected', idleReleasedAt: now, lastActiveAt: now - 30 * 60_000 },
      { ...makeMinimalNode('fresh-done', null), status: 'done', lastActiveAt: now - 2 * 60 * 60_000 },
      { ...makeMinimalNode('cold-1', null), status: 'idle', lastActiveAt: oldTs },
      {
        ...makeMinimalNode('cold-2', null),
        status: 'done',
        completionId: 'cmp_cold_2',
        seenCompletionId: 'cmp_cold_2',
        lastActiveAt: oldTs,
      },
      { ...makeMinimalNode('cold-3', null), status: 'idle', lastActiveAt: oldTs },
      { ...makeMinimalNode('cold-4', null), status: 'idle', lastActiveAt: oldTs },
    ];
    const otherNodes: MuhoNode[] = [
      { ...makeMinimalNode('remote-blocked', null), status: 'blocked', lastActiveAt: now - 120_000 },
      { ...makeMinimalNode('remote-idle', null), status: 'idle', lastActiveAt: oldTs },
    ];
    const m1: Mission = {
      ...makeEmptyMission('m-primary', primaryNodes),
      kanbanCards: Array.from({ length: 95 }, (_, idx) => ({
        id: `KB-${idx + 1}`,
        title: `Card ${idx + 1}`,
        priority: 'P1' as const,
        status: 'todo' as const,
        assigneeNodeId: null,
        version: 1,
        updatedAt: '2026-12-29',
        summary: '',
        customValues: {},
      })),
      auditEvents: Array.from({ length: 100 }, (_, idx) => ({
        id: `ev-${idx + 1}`,
        timestamp: '10:00',
        from: 'system',
        to: 'm-primary',
        deliveryType: 'system' as const,
        summary: `Event ${idx + 1}`,
        payload: {},
        hcTrace: {
          machine: 'local',
          pane: 'p1',
          statusAtSend: 'idle',
          action: 'send',
        },
      })),
    };
    const m2 = makeEmptyMission('m-secondary', otherNodes);

    const smartHtml = renderToStaticMarkup(
      <LeftRail
        theme="frost-light"
        missions={[m1, m2]}
        activeMissionId="m-primary"
        activeView="console"
        activeTab="topology"
        activePane="active-worker"
        collapsed={false}
        onToggleCollapse={noop}
        onChangeTab={noop}
        onSelectOverview={noop}
        onSelectOperator={noop}
        onSelectMachines={noop}
        onSelectMission={noop}
        onSelectNode={noop}
        onOpenNodeInSplit={noop}
        onEditNode={noop}
        onDeleteNode={noop}
        onOpenSettings={noop}
        onOpenWizard={noop}
        onOpenCommandPalette={noop}
        onOpenRecentSwitcher={noop}
        recentNodeCount={3}
      />,
    );
    expect(smartHtml).toContain('mission-navigation-compact');
    expect(smartHtml).toContain('空闲两小时后已释放进程，点击恢复原会话');
    // Kanban and Audit tabs hide noisy numeric counts while Workbench keeps node count
    expect(smartHtml).not.toContain('>95<');
    expect(smartHtml).not.toContain('>100<');
    expect(smartHtml).toContain('>7<');
    // Node rows omit cluttered inline Split/Edit/Delete buttons in favor of Pin + ⋯ context menu
    expect(smartHtml).toContain('data-node-more');
    expect(smartHtml).not.toContain('在右侧分屏打开 active-worker');
    // No auto-floating "活跃与受阻" pill block; full 24h widget stays intact
    expect(smartHtml).not.toContain('>活跃与受阻<');
    expect(smartHtml).not.toContain('data-smart-focus-dock');
    expect(smartHtml).not.toContain('data-compact-activity');
    expect(smartHtml).toContain('过去 24 小时');
    // Cold nodes (>24h idle in 7+ node mission) fold into a compact toggle row
    expect(smartHtml).toContain('data-cold-fold-toggle');
    expect(smartHtml).toContain('休眠 · 4 个');
    expect(smartHtml).not.toContain('data-node-id="cold-1"');
    // Secondary mission is collapsed in accordion mode (its idle node isn't expanded inline)
    expect(smartHtml).not.toContain('data-node-id="remote-idle"');

    // Onboarding & Tips include split-screen discoverability
    expect(ONBOARDING_STEPS.find((s) => s.id === 'nodes')?.tip).toContain('分屏');
    expect(workbenchTips().some((t) => t.id === 'split')).toBe(true);

    // Seen `done` node renders grey dot & "本轮结束 · 已查看" while unread `done` stays green and is never cold-folded
    const seenDoneNode: MuhoNode = {
      ...makeMinimalNode('seen-done', null),
      agent: { client: 'agy', sessionId: 'sess-seen', role: 'dev' },
      status: 'done',
      completionId: 'cmp_seen_1',
      seenCompletionId: 'cmp_seen_1',
      lastActiveAt: oldTs,
    };
    const unreadDoneNode: MuhoNode = {
      ...makeMinimalNode('unread-done', null),
      status: 'done',
      completionId: 'cmp_unread_2',
      seenCompletionId: null,
      lastActiveAt: oldTs,
    };
    const doneMixMission = makeEmptyMission('m-done-mix', [
      { ...makeMinimalNode('live-1', null), status: 'working', lastActiveAt: now - 30_000 },
      { ...makeMinimalNode('fresh-1', null), status: 'idle', lastActiveAt: now - 60_000 },
      { ...makeMinimalNode('cold-a', null), status: 'idle', lastActiveAt: oldTs },
      { ...makeMinimalNode('cold-b', null), status: 'idle', lastActiveAt: oldTs },
      { ...makeMinimalNode('cold-c', null), status: 'idle', lastActiveAt: oldTs },
      seenDoneNode,
      unreadDoneNode,
    ]);
    const doneMixRailHtml = renderToStaticMarkup(
      <LeftRail
        theme="frost-light"
        missions={[doneMixMission]}
        activeMissionId="m-done-mix"
        activeView="console"
        activeTab="topology"
        activePane="live-1"
        collapsed={false}
        onToggleCollapse={noop}
        onChangeTab={noop}
        onSelectOverview={noop}
        onSelectOperator={noop}
        onSelectMachines={noop}
        onSelectMission={noop}
        onSelectNode={noop}
        onOpenSettings={noop}
        onOpenWizard={noop}
        onOpenCommandPalette={noop}
      />,
    );
    // Unread done stays visible (never cold-folded), while old seen-done folds with idle cold nodes
    expect(doneMixRailHtml).toContain('data-node-id="unread-done"');
    expect(doneMixRailHtml).not.toContain('data-node-id="seen-done"');
    expect(doneMixRailHtml).toContain('休眠 · 4 个');

    const seenTermHtml = renderToStaticMarkup(
      <NodeTerminalPanel
        missionId="m-done-mix"
        node={seenDoneNode}
        theme="frost-light"
        onSendMessage={noop}
        onCompleteTurnFlush={noop}
        onFlushQueuedSteer={noop}
        onTerminalQuickCommand={noop}
        onAppendTerminalLine={noop}
        onOpenSpawnModal={noop}
        onToggleWindowClose={noop}
        onOpenSessionMirror={noop}
        onJumpToDiff={noop}
      />,
    );
    expect(seenTermHtml).toContain('bg-zinc-400');
    expect(seenTermHtml).toContain('>idle<');
    expect(seenTermHtml).not.toContain('bg-emerald-500');

    // Compact Activity24hWidget renders cleanly
    const compactActivityHtml = renderToStaticMarkup(
      <Activity24hWidget missions={[m1, m2]} activeMissionId="m-primary" compact liveMode={false} />,
    );
    expect(compactActivityHtml).toContain('data-compact-activity');
    expect(compactActivityHtml).toContain('1 个受阻');

    // RecentNodeSwitcher resolves MRU order, drops missing refs, fills with attention/active nodes, and renders cleanly
    const resolved = resolveRecentNodes(
      [m1, m2],
      [
        { missionId: 'deleted-mission', nodeId: 'ghost' },
        { missionId: 'm-primary', nodeId: 'fresh-done' },
        { missionId: 'm-primary', nodeId: 'active-worker' },
      ],
      'm-primary',
      'active-worker',
      5,
    );
    expect(resolved.map((r) => r.node.id).slice(0, 3)).toEqual([
      'fresh-done',
      'active-worker',
      'remote-blocked',
    ]);
    const switcherHtml = renderToStaticMarkup(
      <RecentNodeSwitcher
        missions={[m1, m2]}
        recentNodes={[{ missionId: 'm-primary', nodeId: 'active-worker' }]}
        activeMissionId="m-primary"
        activeNodeId="active-worker"
        holdModifier="alt"
        selectedIndex={1}
        onChangeSelectedIndex={noop}
        onSelect={noop}
        onClose={noop}
      />,
    );
    expect(switcherHtml).toContain('data-recent-node-switcher');
    expect(switcherHtml).toContain('active-worker');
    expect(switcherHtml).toContain('remote-blocked');

    const emptySwitcherHtml = renderToStaticMarkup(
      <RecentNodeSwitcher
        missions={[]}
        recentNodes={[]}
        activeMissionId=""
        activeNodeId={null}
        holdModifier={null}
        selectedIndex={0}
        onChangeSelectedIndex={noop}
        onSelect={noop}
        onClose={noop}
      />,
    );
    expect(emptySwitcherHtml).toContain('暂无最近访问记录');
  });

  test('corner notices show only Muho updates and respect dismissals in both locales', () => {
    const noop = () => {};
    const makeMuhoStatus = (patch: Partial<MuhoUpdateStatus> = {}): MuhoUpdateStatus => ({
      phase: 'up_to_date',
      progressPercent: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      currentVersion: '1.1.18',
      latestVersion: '1.1.18',
      installedVersion: null,
      updateAvailable: false,
      canSelfUpdate: true,
      runtimeMode: 'desktop_sidecar',
      repo: 'AjaxZhan/muho',
      target: 'darwin-arm64',
      checkedAt: Date.now(),
      release: null,
      config: { autoCheck: true, channel: 'stable', skippedVersion: null },
      message: null,
      error: null,
      ...patch,
    });

    // Component checks can finish before Muho's status arrives or alongside it.
    const componentUpdates = {
      hcUpdate: { updateAvailable: true, latestVersion: '0.9.5' },
      harnessUpdate: {
        updateAvailableCount: 1,
        harnesses: [
          { client: 'codex', installed: true, updateAvailable: true, latestVersion: '0.41.0' },
        ],
      },
    };
    expect(resolveUpdateNotice({ muhoUpdate: null, ...componentUpdates })).toBeNull();
    const harnessOnly = { muhoUpdate: makeMuhoStatus(), harnessUpdate: componentUpdates.harnessUpdate };
    expect(resolveUpdateNotice(harnessOnly)).toBeNull();
    expect(resolveUpdateNotice({ muhoUpdate: makeMuhoStatus(), ...componentUpdates })).toBeNull();
    expect(
      resolveUpdateNotice({
        muhoUpdate: makeMuhoStatus({ phase: 'error', error: 'network timeout' }),
        ...componentUpdates,
      }),
    ).toBeNull();

    const muhoAvail = makeMuhoStatus({
      phase: 'available',
      latestVersion: '1.2.0',
      updateAvailable: true,
      release: {
        version: '1.2.0',
        tagName: 'v1.2.0',
        name: 'v1.2.0',
        body: 'Release notes',
        publishedAt: null,
        htmlUrl: 'https://github.com/AjaxZhan/muho/releases/tag/v1.2.0',
        prerelease: false,
        asset: { name: 'muho-desktop-1.2.0-darwin-arm64.app.tar.gz', url: 'https://example.com/a', size: 100 },
        checksumAsset: null,
      },
    });
    const noticeMuho = resolveUpdateNotice({ muhoUpdate: muhoAvail, ...componentUpdates });
    expect(noticeMuho).toEqual({
      kind: 'muho_available',
      key: 'muho:1.2.0',
      currentVersion: '1.1.18',
      latestVersion: '1.2.0',
      canSelfUpdateNow: true,
    });

    expect(
      resolveUpdateNotice({
        muhoUpdate: {
          ...muhoAvail,
          config: { ...muhoAvail.config, skippedVersion: '1.2.0' },
        },
        ...componentUpdates,
      }),
    ).toBeNull();

    // Session dismissal hides current key, but transition to ready_to_restart shows again
    expect(
      resolveUpdateNotice({
        muhoUpdate: muhoAvail,
        ...componentUpdates,
        dismissedKeys: new Set(['muho:1.2.0']),
      }),
    ).toBeNull();
    const readyNotice = resolveUpdateNotice({
      muhoUpdate: makeMuhoStatus({
        phase: 'ready_to_restart',
        progressPercent: 100,
        latestVersion: '1.2.0',
        installedVersion: '1.2.0',
        updateAvailable: true,
      }),
      dismissedKeys: new Set(['muho:1.2.0']),
    });
    expect(readyNotice?.kind).toBe('ready_to_restart');

    // Downloading progress notice
    const progressNotice = resolveUpdateNotice({
      muhoUpdate: makeMuhoStatus({
        phase: 'downloading',
        progressPercent: 42,
        latestVersion: '1.2.0',
        updateAvailable: true,
        message: '正在下载更新包 (42%)…',
      }),
    });
    expect(progressNotice?.kind).toBe('in_progress');

    const notices = [noticeMuho, progressNotice, readyNotice].filter(
      (n): n is NonNullable<typeof n> => n !== null,
    );
    expect(notices.length).toBe(3);
    try {
      for (const locale of ['zh-CN', 'en'] as const) {
        setLanguage(locale);
        for (const notice of notices) {
          const html = renderToStaticMarkup(
            <UpdateNoticeCard
              notice={notice}
              onStartMuhoUpdate={noop}
              onRestartToApply={noop}
              onOpenUpdates={noop}
              onSkipMuhoVersion={noop}
              onDismiss={noop}
            />,
          );
          expect(html).toContain(`data-update-notice="${notice.kind}"`);
          expect(html).not.toContain('undefined');
          if (notice.kind === 'muho_available') {
            expect(html).toContain(locale === 'zh-CN' ? '帮我更新' : 'Update for me');
            expect(html).toContain('v1.1.18 → v1.2.0');
            expect(html).not.toMatch(/组件|component updates|Codex|hc-core/i);
          }
        }
      }
    } finally {
      setLanguage('system');
    }
  });

  test('Unified machine Select and DirectoryPicker render cleanly across SpawnNodeModal, EditNodeModal, RestoreArchiveModal, and multi-machine PortsPopover', () => {
    const noop = () => {};
    const node = makeMinimalNode('worker-1', null);
    const mission = makeEmptyMission('m-pickers', [node]);

    const spawnHtml = renderToStaticMarkup(
      <SpawnNodeModal
        missionId={mission.id}
        existingNodes={mission.nodes}
        defaultParentId={null}
        liveMode
        availableMachines={[]}
        onClose={noop}
        onSpawn={noop}
      />,
    );
    expect(spawnHtml).toContain('aria-label="运行机器"');
    expect(spawnHtml).toContain('aria-label="工作目录"');
    expect(spawnHtml).toContain('aria-haspopup="dialog"');

    const editHtml = renderToStaticMarkup(
      <EditNodeModal
        missionId={mission.id}
        node={node}
        existingNodes={mission.nodes}
        liveMode
        availableMachines={[{ name: 'gpu-01', state: 'connected' }]}
        onClose={noop}
        onSave={noop}
      />,
    );
    expect(editHtml).toContain('aria-label="运行机器"');
    expect(editHtml).toContain('aria-label="工作目录"');

    const restoreHtml = renderToStaticMarkup(
      <RestoreArchiveModal
        archive={{
          archive_id: 'arc-1',
          mission_id: mission.id,
          origin_mission_deleted: false,
          origin_node_id: 'worker-1',
          title: 'Archived worker',
          summary: 'Summary',
          tags: [],
          kanban_card_id: null,
          client: 'codex',
          session_id: 'sid-1',
          rollout_path: null,
          mirror_path: null,
          machine: 'legacy-gpu',
          workspace_path: '/srv/work/project',
          effective_workspace_path: '/srv/work/project',
          isolation: 'none',
          worktree_preserved: false,
          model: null,
          effort: null,
          resume_mode: 'native',
          archived_at: '2026-12-30T10:00:00Z',
        }}
        missions={[mission]}
        liveMode
        availableMachines={[{ name: 'gpu-01', state: 'connected' }]}
        onConfirm={noop}
        onClose={noop}
      />,
    );
    expect(restoreHtml).toContain('aria-label="运行机器"');
    expect(restoreHtml).toContain('aria-haspopup="listbox"');
    expect(restoreHtml).toContain('legacy-gpu');
    expect(restoreHtml).toContain('aria-label="工作区路径"');
    expect(restoreHtml).toContain('aria-haspopup="dialog"');

    const multiMachinePortsHtml = renderToStaticMarkup(
      <PortsPopover
        liveMode
        machines={[
          { name: 'gpu-01', state: 'connected', target: 'user@gpu-01', via: false },
          { name: 'gpu-02', state: 'connected', target: 'user@gpu-02', via: false },
        ]}
        initialBridge={{
          apiVersion: 1,
          clientMachineId: 'm_air',
          clientDisplayName: 'MacBook Air',
          activeServerId: 'local',
          activeServerName: '本机 (Local)',
          activeServerMode: 'local',
          isRemoteServer: false,
          windowLabel: 'main',
          windowId: 'win-main',
          capabilities: ['multi_server', 'port_forwarding'],
        }}
        initialForwards={[]}
        initialOpen
      />,
    );
    expect(multiMachinePortsHtml).toContain('aria-label="目标机"');
    expect(multiMachinePortsHtml).toContain('aria-haspopup="listbox"');
    expect(multiMachinePortsHtml).not.toContain('<select');
  });
});
