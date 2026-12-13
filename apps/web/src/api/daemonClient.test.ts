import { describe, expect, test } from 'bun:test';
import {
  DaemonTurnDiffResponse,
  mapDaemonSnapshotToMission,
  parseUnifiedDiffToFiles,
  RawDaemonSnapshot,
} from './daemonClient';

describe('daemonClient defensive mapping & malformed payload resilience', () => {
  test('mapDaemonSnapshotToMission tolerates JSON "null" event payloads, non-object payloads, and missing legacy fields', () => {
    const partialSnap = {
      mission: {
        id: 'legacy-m1',
        name: 'Legacy Mission',
        background: '',
        rootPath: '/tmp/legacy-m1',
        createdAt: Date.now(),
      },
      // Simulate older/degraded server omitting optional arrays and passing `"null"` event payload
      nodes: undefined,
      inbox: [
        {
          id: 'inb-1',
          nodeId: null,
          kind: 'need_human',
          title: 'Need decision',
          summary: '',
          question: '',
          options: undefined,
          status: 'open',
          createdAt: Date.now(),
        },
      ],
      messages: undefined,
      events: [
        {
          id: 'ev-null',
          ts: Date.now(),
          kind: 'message.sent',
          actorNode: 'system:delivery',
          targetNode: 'worker',
          payloadJson: 'null',
        },
        {
          id: 'ev-arr',
          ts: Date.now(),
          kind: 'message.sent',
          actorNode: 'worker',
          targetNode: null,
          payloadJson: '[1,2,3]',
        },
        {
          id: 'ev-bad',
          ts: Date.now(),
          kind: 'message.sent',
          actorNode: 'worker',
          targetNode: null,
          payloadJson: '{broken',
        },
      ],
      kanban: undefined,
      schedulerStatus: {
        dispatcherExists: false,
        dispatcherStatus: null,
        activeExecutionNodes: [],
        activeCount: 0,
        availableSlots: 3,
        readyTodoCards: undefined,
        blockedByDepsCards: undefined,
      },
    } as unknown as RawDaemonSnapshot;

    const mapped = mapDaemonSnapshotToMission(partialSnap);
    expect(mapped.id).toBe('legacy-m1');
    expect(mapped.nodes).toEqual([]);
    expect(mapped.kanbanFields).toEqual([]);
    expect(mapped.kanbanCards).toEqual([]);
    expect(mapped.inboxItems).toHaveLength(1);
    expect(mapped.inboxItems[0]?.summary).toBe('');
    expect(mapped.auditEvents).toHaveLength(3);
    expect(mapped.schedulerStatus?.readyTodoCount).toBe(0);
    expect(mapped.schedulerStatus?.blockedByDepsCount).toBe(0);
  });

  test('parseUnifiedDiffToFiles tolerates omitted files array and empty diff', () => {
    const resp = {
      diff: '',
      files: undefined,
    } as unknown as DaemonTurnDiffResponse;
    expect(parseUnifiedDiffToFiles(resp)).toEqual([]);
  });
});
