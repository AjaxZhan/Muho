import { describe, expect, test } from 'bun:test';
import {
  DaemonTurnDiffResponse,
  mapDaemonSnapshotToMission,
  normalizeGlobalAttentionItem,
  normalizeMissionFileList,
  normalizeMissionFileRead,
  normalizeSuperAgentConfig,
  normalizeSuperAgentEntry,
  normalizeSuperAgentState,
  parseUnifiedDiffToFiles,
  RawDaemonSnapshot,
} from './daemonClient';
import { extractMentionsFromText } from '../components/superagent/MentionComposer';
import { Mission } from '../types/muho';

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

  test('SuperAgent and GlobalLiveAttention normalizers tolerate null, unknown enums, and partial objects', () => {
    expect(normalizeSuperAgentConfig(null)).toEqual({
      client: 'codex',
      auto_rotate_turns: 40,
      proactive_callbacks: true,
    });
    expect(
      normalizeSuperAgentConfig({
        client: 'future-cli',
        model: '  gpt-5.4  ',
        auto_rotate_turns: 5,
        proactive_callbacks: false,
      }),
    ).toEqual({
      client: 'codex',
      model: 'gpt-5.4',
      auto_rotate_turns: 40,
      proactive_callbacks: false,
    });

    const state = normalizeSuperAgentState({
      client: 'claude',
      hc_status: 'unknown-status',
      epoch_turns: 7,
      active_tracks: 2,
    });
    expect(state.client).toBe('claude');
    expect(state.hc_status).toBe('stopped');
    expect(state.epoch_turns).toBe(7);
    expect(state.active_tracks).toBe(2);

    expect(normalizeSuperAgentEntry(null)).toBeNull();
    expect(normalizeSuperAgentEntry({})).toBeNull();
    const entry = normalizeSuperAgentEntry({
      id: 'sae-1',
      role: 'unknown-role',
      kind: 'delivery_track',
      visibility: 'folded',
      content: 'sent',
      meta: [1, 2, 3],
    });
    expect(entry?.id).toBe('sae-1');
    expect(entry?.role).toBe('assistant');
    expect(entry?.kind).toBe('delivery_track');
    expect(entry?.visibility).toBe('folded');
    expect(entry?.meta).toEqual({});

    expect(normalizeGlobalAttentionItem(null)).toBeNull();
    const att = normalizeGlobalAttentionItem({
      id: 'inb-9',
      missionId: 'm-1',
      kind: 'future-kind',
      options: ['yes', 42, 'no'],
      autoResolved: true,
    });
    expect(att?.kind).toBe('need_human');
    expect(att?.missionName).toBe('m-1');
    expect(att?.options).toEqual(['yes', 'no']);
    expect(att?.autoResolved).toBe(true);
  });

  test('extractMentionsFromText resolves focused @node and cross-mission @mission/node tokens', () => {
    const missions: Mission[] = [
      {
        id: 'alpha',
        name: 'Alpha',
        background: '',
        agentsMd: '',
        knowledge: [],
        nodes: [
          {
            id: 'worker',
            description: '',
            parent: null,
            hc: { machine: 'local', space: 's', tag: 't', paneId: null },
            workspace: { path: '/', effectivePath: '/', isolation: 'none', description: '' },
            agent: null,
            status: 'idle',
            reconcileState: 'synced',
            queuedMessages: [],
            terminalLines: [],
            sessionMirror: [],
          },
        ],
        kanbanFields: [],
        kanbanCards: [],
        auditEvents: [],
        inboxItems: [],
        createdAt: '2026-12-14',
      },
      {
        id: 'beta',
        name: 'Beta',
        background: '',
        agentsMd: '',
        knowledge: [],
        nodes: [
          {
            id: 'worker',
            description: '',
            parent: null,
            hc: { machine: 'local', space: 's', tag: 't', paneId: null },
            workspace: { path: '/', effectivePath: '/', isolation: 'none', description: '' },
            agent: null,
            status: 'working',
            reconcileState: 'synced',
            queuedMessages: [],
            terminalLines: [],
            sessionMirror: [],
          },
          {
            id: 'reviewer',
            description: '',
            parent: null,
            hc: { machine: 'local', space: 's', tag: 't', paneId: null },
            workspace: { path: '/', effectivePath: '/', isolation: 'none', description: '' },
            agent: null,
            status: 'idle',
            reconcileState: 'synced',
            queuedMessages: [],
            terminalLines: [],
            sessionMirror: [],
          },
        ],
        kanbanFields: [],
        kanbanCards: [],
        auditEvents: [],
        inboxItems: [],
        createdAt: '2026-12-14',
      },
    ];

    const parsed = extractMentionsFromText(
      '请先看看 @worker 的进展，再通知 @alpha/worker 与 @reviewer，谢谢！',
      missions,
      'beta',
    );
    expect(parsed).toEqual([
      { raw: '@worker', mission_id: 'beta', node_id: 'worker' },
      { raw: '@alpha/worker', mission_id: 'alpha', node_id: 'worker' },
      { raw: '@reviewer', mission_id: 'beta', node_id: 'reviewer' },
    ]);
  });

  test('normalizeMissionFileList and normalizeMissionFileRead tolerate null, malformed entries, and unknown statuses (ADR-0012)', () => {
    const emptyList = normalizeMissionFileList(null, 'shared', 'docs');
    expect(emptyList.scope).toBe('shared');
    expect(emptyList.path).toBe('docs');
    expect(emptyList.entries).toEqual([]);
    expect(emptyList.truncated).toBe(false);

    const partialList = normalizeMissionFileList(
      {
        scope: 'node:dev',
        machine: 'gpu-box',
        entries: [
          null,
          { name: '' },
          { name: 'notes.md', path: 'notes.md', type: 'unknown-type', size: 'bad' },
          { name: 'escape', path: 'escape', type: 'symlink', symlinkTargetKind: 'outside_root', readable: false },
        ],
        truncated: true,
        totalCount: 1500,
      },
      'shared',
      '',
    );
    expect(partialList.scope).toBe('node:dev');
    expect(partialList.machine).toBe('gpu-box');
    expect(partialList.entries.length).toBe(2);
    expect(partialList.entries[0]?.type).toBe('file');
    expect(partialList.entries[0]?.size).toBe(0);
    expect(partialList.entries[1]?.symlinkTargetKind).toBe('outside_root');
    expect(partialList.truncated).toBe(true);
    expect(partialList.totalCount).toBe(1500);

    const malformedRead = normalizeMissionFileRead(null, 'node:dev', 'a/b.txt');
    expect(malformedRead.status).toBe('binary');
    expect(malformedRead.name).toBe('b.txt');
    expect(malformedRead.maxPreviewBytes).toBe(512 * 1024);

    const unknownStatusRead = normalizeMissionFileRead(
      { status: 'unexpected_future_enum', path: 'huge.bin', size: 9999999 },
      'node:dev',
      'huge.bin',
    );
    expect(unknownStatusRead.status).toBe('binary');
    expect(unknownStatusRead.size).toBe(9999999);
  });
});
