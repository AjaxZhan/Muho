import { describe, expect, test } from 'bun:test';
import {
  applyPartialNodeSeenToMissions,
  applyWsNodeStatusToMissions,
  mergePolledMissions,
} from './App';
import type { Mission, MuhoNode } from './types/muho';

function makeNode(id: string, overrides: Partial<MuhoNode> = {}): MuhoNode {
  return {
    id,
    description: `node ${id}`,
    parent: null,
    hc: {
      machine: 'local',
      space: 'M1',
      tag: id,
      paneId: `t-${id}`,
    },
    workspace: {
      path: '/tmp/ws',
      effectivePath: '/tmp/ws',
      isolation: 'none',
      description: '',
    },
    agent: {
      client: 'codex',
      sessionId: 'sess-1',
      role: 'dev',
    },
    runningApp: 'codex',
    agentLost: false,
    agentLostReason: null,
    status: 'idle',
    statusReason: undefined,
    lastTurn: 3,
    completionId: null,
    seenCompletionId: null,
    completionPending: false,
    statusVersion: 10,
    daemonInstanceId: 'di_1',
    legacyCompletionMode: false,
    reconcileState: 'synced',
    queuedMessages: [],
    terminalLines: [],
    sessionMirror: [],
    ...overrides,
  };
}

function makeMission(id: string, nodes: MuhoNode[], overrides: Partial<Mission> = {}): Mission {
  return {
    daemonInstanceId: 'di_1',
    id,
    name: `Mission ${id}`,
    background: 'bg',
    agentsMd: '',
    knowledge: [],
    nodes,
    kanbanFields: [],
    kanbanCards: [],
    auditEvents: [],
    inboxItems: [],
    createdAt: '2026-12-30',
    ...overrides,
  };
}

describe('OPT-1 frontend: App.tsx stable references for 5s polling and WS node.status', () => {
  test('mergePolledMissions returns exact previous references when nothing changed', () => {
    const prev = [
      makeMission('m-active', [makeNode('n1'), makeNode('n2')]),
      makeMission('m-bg', [makeNode('bg1', { status: 'done', completionId: 'c1', seenCompletionId: null })]),
    ];
    const freshClone = [
      makeMission('m-active', [makeNode('n1'), makeNode('n2')]),
      makeMission('m-bg', [makeNode('bg1', { status: 'done', completionId: 'c1', seenCompletionId: null })]),
    ];

    const next = mergePolledMissions(prev, freshClone, {
      activeMissionId: 'm-active',
      savingOrder: new Set(),
      optimisticSeenIds: new Set(),
      serverId: 'srv-1',
    });

    expect(next).toBe(prev);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).toBe(prev[1]);
    expect(next[0]?.nodes).toBe(prev[0]?.nodes);
    expect(next[1]?.nodes).toBe(prev[1]?.nodes);
  });

  test('mergePolledMissions detects every critical field & node order change without dropping updates', () => {
    const baseOpts = {
      activeMissionId: 'm-active',
      savingOrder: new Set<string>(),
      optimisticSeenIds: new Set<string>(),
      serverId: 'srv-1',
    };

    const prev = [
      makeMission('m-active', [makeNode('a1'), makeNode('a2')]),
      makeMission('m-bg', [makeNode('b1'), makeNode('b2')]),
    ];

    // 1. Non-active mission node order changes ([b1, b2] -> [b2, b1])
    const reordered = mergePolledMissions(
      prev,
      [
        makeMission('m-active', [makeNode('a1'), makeNode('a2')]),
        makeMission('m-bg', [makeNode('b2'), makeNode('b1')]),
      ],
      baseOpts,
    );
    expect(reordered).not.toBe(prev);
    expect(reordered[0]).toBe(prev[0]);
    expect(reordered[1]).not.toBe(prev[1]);
    expect(reordered[1]?.nodes.map((n) => n.id)).toEqual(['b2', 'b1']);
    // Unchanged individual node objects keep their own refs even when reordered
    expect(reordered[1]?.nodes[0]).toBe(prev[1]?.nodes[1]);
    expect(reordered[1]?.nodes[1]).toBe(prev[1]?.nodes[0]);

    // 2. Active mission completion / version / runningApp changes
    const activeUpdated = mergePolledMissions(
      prev,
      [
        makeMission('m-active', [
          makeNode('a1', {
            completionId: 'cmp_9',
            seenCompletionId: 'cmp_9',
            statusVersion: 11,
          }),
          makeNode('a2'),
        ]),
        makeMission('m-bg', [makeNode('b1'), makeNode('b2')]),
      ],
      baseOpts,
    );
    expect(activeUpdated).not.toBe(prev);
    expect(activeUpdated[0]).not.toBe(prev[0]);
    expect(activeUpdated[1]).toBe(prev[1]);
    expect(activeUpdated[0]?.nodes[0]?.completionId).toBe('cmp_9');
    expect(activeUpdated[0]?.nodes[0]?.seenCompletionId).toBe('cmp_9');
    expect(activeUpdated[0]?.nodes[0]?.statusVersion).toBe(11);
    expect(activeUpdated[0]?.nodes[1]).toBe(prev[0]?.nodes[1]);

    // 3. Non-active mission subtle field changes (statusReason, agentLost, agentLostReason, reconcileState)
    const subtleChanges: Array<Partial<MuhoNode>> = [
      { reconcileState: 'stopped' },
      { agentLost: true, agentLostReason: 'shell_fallback' },
      { statusReason: 'waiting for approval' },
      { completionId: 'cmp_2', completionPending: true },
      { seenCompletionId: 'cmp_2' },
      { statusVersion: 12 },
    ];
    for (const patch of subtleChanges) {
      const changed = mergePolledMissions(
        prev,
        [
          makeMission('m-active', [makeNode('a1'), makeNode('a2')]),
          makeMission('m-bg', [makeNode('b1', patch), makeNode('b2')]),
        ],
        baseOpts,
      );
      expect(changed).not.toBe(prev);
      expect(changed[0]).toBe(prev[0]);
      expect(changed[1]).not.toBe(prev[1]);
      expect(changed[1]?.nodes[0]).not.toBe(prev[1]?.nodes[0]);
      expect(changed[1]?.nodes[1]).toBe(prev[1]?.nodes[1]);
    }
  });

  test('applyWsNodeStatusToMissions preserves references on duplicate/stale events and updates on any metadata change', () => {
    const prev = [
      makeMission('m1', [
        makeNode('n1', {
          status: 'done',
          reconcileState: 'synced',
          completionId: 'cmp_1',
          seenCompletionId: null,
          statusVersion: 10,
          daemonInstanceId: 'di_1',
          lastTurn: 5,
        }),
        makeNode('n2'),
      ]),
      makeMission('m2', [makeNode('other')]),
    ];

    // Identical WS frame -> exact same array & mission & node references
    const dup = applyWsNodeStatusToMissions(
      prev,
      'm1',
      'n1',
      {
        hcAddress: 't-n1',
        status: 'done',
        reconcileState: 'synced',
        agentLost: false,
        agentLostReason: null,
        turn: 5,
        completionId: 'cmp_1',
        seenCompletionId: null,
        statusVersion: 10,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv-1',
    );
    expect(dup).toBe(prev);

    // Stale statusVersion -> exact same reference
    const stale = applyWsNodeStatusToMissions(
      prev,
      'm1',
      'n1',
      {
        hcAddress: 't-old',
        status: 'working',
        reconcileState: 'synced',
        completionId: null,
        seenCompletionId: null,
        statusVersion: 9,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv-1',
    );
    expect(stale).toBe(prev);

    // Same status='done', ONLY seenCompletionId / statusVersion / statusReason / agentLost changes -> MUST update!
    const seenChange = applyWsNodeStatusToMissions(
      prev,
      'm1',
      'n1',
      {
        hcAddress: 't-n1',
        status: 'done',
        reconcileState: 'synced',
        turn: 5,
        completionId: 'cmp_1',
        seenCompletionId: 'cmp_1',
        statusVersion: 11,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv-1',
    );
    expect(seenChange).not.toBe(prev);
    expect(seenChange[1]).toBe(prev[1]);
    expect(seenChange[0]?.nodes[1]).toBe(prev[0]?.nodes[1]);
    expect(seenChange[0]?.nodes[0]?.seenCompletionId).toBe('cmp_1');
    expect(seenChange[0]?.nodes[0]?.statusVersion).toBe(11);

    const agentLostChange = applyWsNodeStatusToMissions(
      prev,
      'm1',
      'n1',
      {
        hcAddress: 't-n1',
        status: 'done',
        reconcileState: 'synced',
        agentLost: true,
        agentLostReason: 'terminal_finished',
        statusReason: 'exited',
        turn: 5,
        completionId: 'cmp_1',
        seenCompletionId: null,
        statusVersion: 12,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv-1',
    );
    expect(agentLostChange).not.toBe(prev);
    expect(agentLostChange[0]?.nodes[0]?.agentLost).toBe(true);
    expect(agentLostChange[0]?.nodes[0]?.agentLostReason).toBe('terminal_finished');
    expect(agentLostChange[0]?.nodes[0]?.statusReason).toBe('exited');
  });

  test('applyPartialNodeSeenToMissions preserves references on already-seen or mismatched completions', () => {
    const prev = [
      makeMission('m1', [
        makeNode('n1', {
          status: 'done',
          completionId: 'cmp_1',
          seenCompletionId: 'cmp_1',
          daemonInstanceId: 'di_1',
        }),
      ]),
    ];

    const alreadySeen = applyPartialNodeSeenToMissions(prev, 'm1', 'n1', {
      completionId: 'cmp_1',
      seenCompletionId: 'cmp_1',
      daemonInstanceId: 'di_1',
    });
    expect(alreadySeen.matched).toBe(true);
    expect(alreadySeen.missions).toBe(prev);

    const mismatched = applyPartialNodeSeenToMissions(prev, 'm1', 'n1', {
      completionId: 'cmp_other',
      seenCompletionId: 'cmp_other',
      daemonInstanceId: 'di_1',
    });
    expect(mismatched.matched).toBe(false);
    expect(mismatched.missions).toBe(prev);
  });
});
