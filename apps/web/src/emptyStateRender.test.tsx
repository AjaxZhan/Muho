import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from './App';
import { ConsoleHeader } from './components/ConsoleHeader';
import { KanbanTab } from './components/KanbanTab';
import { LeftRail } from './components/LeftRail';
import { MissionOverview } from './components/MissionOverview';
import { ReconcileStateBadge, StatusBadge, StatusDot } from './components/StatusBadge';
import { StatusBar } from './components/StatusBar';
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
        theme: 'porcelain',
        collapsed: false,
        onToggleCollapse: noop,
        onSelectOverview: noop,
        onSelectOperator: noop,
        onSelectMachines: noop,
        onSelectMission: noop,
        onSelectNode: noop,
        onOpenSettings: noop,
        onOpenWizard: noop,
        onOpenAgentGuide: noop,
        onOpenCommandPalette: noop,
        onChangeTheme: noop,
      }),
    );
    expect(html).toContain('node-a');
    expect(html).toContain('node-b');
    expect(html).toContain('node-self');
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
        onOpenAgentGuide: noop,
      }),
    );
    expect(barHtml).toContain('Demo');

    const overviewHtml = renderToStaticMarkup(
      React.createElement(MissionOverview, {
        missions: [],
        onSelectMission: noop,
        onOpenWizard: noop,
        onOpenAgentGuide: noop,
      }),
    );
    expect(overviewHtml).toContain('新建 Mission');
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
});
