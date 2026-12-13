import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from './App';
import { ConsoleHeader } from './components/ConsoleHeader';
import { CreateMissionWizard } from './components/CreateMissionWizard';
import { KanbanTab } from './components/KanbanTab';
import { LeftRail } from './components/LeftRail';
import { MissionOverview } from './components/MissionOverview';
import {
  ONBOARDING_STEPS,
  OnboardingSpotlightOverlay,
  OnboardingWelcomeModal,
} from './components/OnboardingTour';
import { ReconcileStateBadge, StatusBadge, StatusDot } from './components/StatusBadge';
import { StatusBar } from './components/StatusBar';
import { ONBOARDING_MISSION } from './data/onboardingMission';
import { Mission, MuhoNode, NodeStatus, ReconcileState } from './types/muho';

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

    const withGlossaryHtml = renderToStaticMarkup(
      React.createElement(ConsoleHeader, {
        mission,
        activeTab: 'topology',
        liveMode: true,
        onOpenInbox: noop,
        onToggleGlossaryDrawer: noop,
        onChangeTab: noop,
        onSimulateDrift: noop,
        onOpenReconcileModal: noop,
      }),
    );
    expect(withGlossaryHtml).toContain('Inbox');
    expect(withGlossaryHtml).toContain('术语');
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

    // Verify CreateMissionWizard no longer contains the legacy "让 Agent 创建" mode
    const wizardHtml = renderToStaticMarkup(
      React.createElement(CreateMissionWizard, {
        existingMissionIds: [],
        onClose: noop,
        onCreate: noop,
        onOpenOperator: noop,
      }),
    );
    expect(wizardHtml).toContain('Mission ID');
    expect(wizardHtml).toContain('总控台');
    expect(wizardHtml).not.toContain('让 Agent 创建');
    expect(wizardHtml).not.toContain('客户端配置引导');
  });

  test('LeftRail prioritizes node titles by hiding local host label, keeping remote host tags, and supporting custom width', () => {
    const noop = () => {};
    const remoteNode: MuhoNode = {
      ...makeMinimalNode('gpu-trainer', 'lead'),
      hc: { machine: 'gpu-01', space: 's', tag: 't', paneId: null },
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
    expect(html).not.toContain('>local<');
  });
});
