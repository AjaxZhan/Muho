import { describe, expect, spyOn, test } from 'bun:test';
import {
  daemonApi,
  DaemonTurnDiffResponse,
  mapDaemonSnapshotToMission,
  normalizeGitCommitDetail,
  normalizeGitFileDiff,
  normalizeGitWorkspaceOverview,
  normalizeGlobalAttentionItem,
  normalizeFeishuStatus,
  normalizeListeningPortsResponse,
  normalizeMissionFileList,
  normalizeMissionFileRead,
  normalizeSuperAgentConfig,
  normalizeSuperAgentEntry,
  normalizeSuperAgentState,
  parseUnifiedDiffPatchLines,
  parseUnifiedDiffToFiles,
  RawDaemonSnapshot,
} from './daemonClient';
import { extractMentionsFromText } from '../components/superagent/MentionComposer';
import { buildLocalhostForwardUrl, parseLoopbackHttpUrl } from '../utils/desktopBridge';
import { Mission } from '../types/muho';
import { generateMissionYaml } from '../utils/missionYaml';

test('Mission sync keeps omitted sections, removes archived positions and accepts legacy lists', async () => {
  const request = spyOn(globalThis, 'fetch');
  try {
    const first = { mission: { id: 'm' }, nodes: [], messages: [{ id: 'message' }] };
    const second = { mission: { id: 'n' }, nodes: [] };
    request
      .mockResolvedValueOnce(Response.json({ changes: [{ cursor: 'a', patch: first }, { cursor: 'b', patch: second }] }))
      .mockResolvedValueOnce(Response.json({ changes: [null, { cursor: 'c', patch: { nodes: [{ id: 'new' }] } }] }))
      .mockResolvedValueOnce(Response.json({ changes: [{ cursor: 'd', patch: { nodes: [{ id: 'worker' }] } }] }))
      .mockResolvedValueOnce(Response.json({ missions: [] }));
    const base = await daemonApi.syncMissions();
    const changed = await daemonApi.syncMissions(base);
    expect(changed.snapshots[0]).toBe(base.snapshots[0]);
    expect(changed.snapshots[1]?.nodes[0]?.id).toBe('new');
    const remaining = await daemonApi.syncMissions(changed);
    expect(request.mock.calls[2]?.[0]).toBe('/api/ui/missions?sync=a,c');
    expect(remaining.snapshots).toHaveLength(1);
    expect(remaining.snapshots[0]?.nodes[0]?.id).toBe('worker');
    expect(remaining.snapshots[0]?.messages).toBe(base.snapshots[0]?.messages);
    expect((await daemonApi.syncMissions(remaining)).snapshots).toEqual([]);
  } finally {
    request.mockRestore();
  }
});

test('reopening memory waits for a pending save and reads fresh server state', async () => {
  const request = spyOn(globalThis, 'fetch');
  try {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const saved = { configured: true, enabled: true, revision: 'new' };
    request.mockReturnValueOnce(pending).mockResolvedValueOnce(Response.json(saved));
    const save = daemonApi.saveOpenViking({
      mode: 'personal', revision: 'old', endpoint: 'http://127.0.0.1:1933',
      enabled: true, capture: true, recall: true, filter: true,
    });
    const reopened = daemonApi.getOpenViking();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.method).toBe('PUT');
    finish(Response.json(saved));
    await save;
    expect(await reopened).toMatchObject(saved);
    expect(request.mock.calls[1]?.[1]?.cache).toBe('no-store');
  } finally {
    request.mockRestore();
  }
});

test('file previews bypass the browser cache and revalidate only with the supplied ETag', async () => {
  const request = spyOn(globalThis, 'fetch');
  try {
    request
      .mockResolvedValueOnce(Response.json({ entries: [] }))
      .mockResolvedValueOnce(Response.json({ status: 'ok', content: 'new' }))
      .mockResolvedValueOnce(new Response('new image'))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));

    await daemonApi.listMissionFiles('demo', 'shared');
    await daemonApi.readMissionFile('demo', 'shared', 'README.md');
    await daemonApi.fetchMissionFileImageBlob('demo', 'shared', 'demo.png');
    const result = await daemonApi.readMissionFileWithEtag('demo', 'shared', 'README.md', {
      ifNoneMatch: '"revision"',
    });

    expect(request.mock.calls.map(([, init]) => init?.cache)).toEqual([
      'no-store', 'no-store', 'no-store', 'no-store',
    ]);
    expect(new Headers(request.mock.calls[1]?.[1]?.headers).has('If-None-Match')).toBe(false);
    expect(new Headers(request.mock.calls[3]?.[1]?.headers).get('If-None-Match')).toBe('"revision"');
    expect(result.notModified).toBe(true);
  } finally {
    request.mockRestore();
  }
});

describe('daemonClient defensive mapping & malformed payload resilience', () => {
  test('versioned session snapshots supersede old pins and invalidate stale mirrors', () => {
    const snapshot = (fields: Record<string, unknown>) => ({
      mission: { id: 'm', name: 'm', createdAt: 1 },
      nodes: [{
        id: 'n', hc: { machine: 'local' }, workspace: { path: '.' },
        agent: { client: 'codex', session_id: 'old-pin', role: 'test' },
        session_id: null, ...fields,
      }],
    } as RawDaemonSnapshot);
    const map = (fields: Record<string, unknown>, previous?: Mission) =>
      mapDaemonSnapshotToMission(snapshot(fields), previous).nodes[0]!;
    expect(map({}).agent?.sessionId).toBe('old-pin');
    expect(map({ binding_version: 0 }).agent?.sessionId).toBe('pending');
    const confirmed = { binding_version: 0, session_binding_state: 'confirmed', session_id: 'main' };
    const previous = mapDaemonSnapshotToMission(snapshot(confirmed));
    const node = previous.nodes[0]!;
    node.sessionMirror.push({ lineOffset: 0, type: 'user', timestamp: '', summary: 'old', rawJson: '' });
    expect(node.bindingVersion).toBe(0);
    expect(node.agent?.sessionId).toBe('main');
    expect(map(confirmed, previous).sessionMirror).toHaveLength(1);
    expect(map({ ...confirmed, binding_version: 1 }, previous).sessionMirror).toEqual([]);
    expect(map({ ...confirmed, session_id: 'other' }, previous).sessionMirror).toEqual([]);
    expect(map({ ...confirmed, session_binding_state: 'pending_new' }, previous).agent?.sessionId).toBe('pending');
    for (const state of ['conflict', 'child_view', 'invalid_child'] as const) {
      const next = map({ session_binding_state: state, binding_version: 1 }, previous);
      expect(next.sessionBindingState).toBe(state);
      expect(next.agent?.sessionId).toBe('pending');
      expect(next.sessionMirror).toEqual([]);
    }
    for (const version of [null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      const malformed = map({ binding_version: version, session_binding_state: 'future' }, previous);
      expect(malformed.bindingVersion).toBeUndefined();
      expect(malformed.sessionBindingState).toBeNull();
    }
  });

  test('resume sends the explicit main ID and observed version together and preserves legacy bodies', async () => {
    const request = spyOn(globalThis, 'fetch');
    try {
      for (let i = 0; i < 3; i++) {
        request.mockResolvedValueOnce(Response.json({ ok: true, address: 't1' }));
      }
      await daemonApi.resumeNode('m', 'n', { sessionId: 'main', bindingVersion: 0 });
      await daemonApi.resumeNode('m', 'n');
      await daemonApi.resumeNode('m', 'n', { fresh: true });
      expect(request.mock.calls[0]?.[0]).toBe('/api/ui/missions/m/nodes/n/resume');
      expect(request.mock.calls[0]?.[1]?.method).toBe('POST');
      expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
        { sessionId: 'main', bindingVersion: 0 }, { fresh: false }, { fresh: true },
      ]);
      request.mockResolvedValueOnce(Response.json({ error: { message: 'stale' } }, { status: 409 }));
      await expect(daemonApi.resumeNode('m', 'n', { sessionId: 'main', bindingVersion: 1 })).rejects.toThrow('stale');
      expect(request).toHaveBeenCalledTimes(4);
    } finally {
      request.mockRestore();
    }
  });

  test('Feishu status tolerates older Servers and exposes only known states and counts', () => {
    expect(normalizeFeishuStatus(null)).toBeNull();
    expect(normalizeFeishuStatus({ state: 'other' })).toBeNull();
    expect(normalizeFeishuStatus({ state: 'connected', pending: -2, unconfirmed: 1, extra: 'private' }))
      .toEqual({ label: '已连接', pending: 0, unconfirmed: 1 });
  });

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
    expect(mapped.template).toBe('general');
    expect(mapped.nodes).toEqual([]);
    expect(mapped.kanbanFields).toEqual([]);
    expect(mapped.kanbanCards).toEqual([]);
    const withReviews = mapDaemonSnapshotToMission({
      ...partialSnap,
      kanban: { cards: [
        { id: 'A', requirement: { revision: 7, approved: true } },
        { id: 'B', requirement: { revision: 'v1', proposers: {} } },
        { id: 'C', requirement: { revision: 'v2', review: { evidence: {} } } },
        { id: 'D', requirement: { revision: 'v3', approved: 'false' } },
      ] },
    } as unknown as RawDaemonSnapshot);
    expect(withReviews.kanbanCards.map((card) => card.requirement?.approved))
      .toEqual([undefined, undefined, undefined, false]);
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

    expect(normalizeSuperAgentConfig({ client: 'omp', model: 'anthropic/claude-sonnet-4-5' })).toEqual({
      client: 'omp',
      model: 'anthropic/claude-sonnet-4-5',
      auto_rotate_turns: 40,
      proactive_callbacks: true,
    });

    expect(normalizeSuperAgentConfig({ client: 'mcode', model: 'minimax/MiniMax-M2.5' })).toEqual({
      client: 'mcode',
      model: 'minimax/MiniMax-M2.5',
      auto_rotate_turns: 40,
      proactive_callbacks: true,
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
      '请先看看 @worker 和 @alpha 的进展，再通知 @alpha/worker、@beta 与 @reviewer，谢谢！',
      missions,
      'beta',
    );
    expect(parsed).toEqual([
      { raw: '@worker', kind: 'node', mission_id: 'beta', node_id: 'worker' },
      { raw: '@alpha', kind: 'mission', mission_id: 'alpha', node_id: null },
      { raw: '@alpha/worker', kind: 'node', mission_id: 'alpha', node_id: 'worker' },
      { raw: '@beta', kind: 'mission', mission_id: 'beta', node_id: null },
      { raw: '@reviewer', kind: 'node', mission_id: 'beta', node_id: 'reviewer' },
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

  test('normalizeGitWorkspaceOverview, normalizeGitCommitDetail, normalizeGitFileDiff, and parseUnifiedDiffPatchLines tolerate malformed payloads', () => {
    const emptyOverview = normalizeGitWorkspaceOverview(null);
    expect(emptyOverview.isGit).toBe(false);
    expect(emptyOverview.workingFiles).toEqual([]);
    expect(emptyOverview.commits).toEqual([]);
    expect(emptyOverview.branchComparison).toBeNull();

    const partialOverview = normalizeGitWorkspaceOverview({
      isGit: true,
      branch: 'feat/x',
      workingFiles: [null, { path: '' }, { path: 'a.ts', status: 'future_status', additions: 'bad' }],
      commits: [null, { sha: 'abc12345', subject: 'fix: test' }],
      branchComparison: { baseBranch: 'main', commitCount: 2, files: [{ path: 'b.ts', status: 'added', additions: 5 }] },
    });
    expect(partialOverview.isGit).toBe(true);
    expect(partialOverview.workingFiles).toHaveLength(1);
    expect(partialOverview.workingFiles[0]?.status).toBe('modified');
    expect(partialOverview.workingFiles[0]?.additions).toBe(0);
    expect(partialOverview.commits[0]?.shortSha).toBe('abc1234');
    expect(partialOverview.branchComparison?.files[0]?.status).toBe('added');

    const malformedCommit = normalizeGitCommitDetail(null, 'deadbeef');
    expect(malformedCommit.sha).toBe('deadbeef');
    expect(malformedCommit.files).toEqual([]);

    const malformedDiff = normalizeGitFileDiff({ status: 'unknown', mode: 'weird' }, 'commit', 'src/x.ts');
    expect(malformedDiff.mode).toBe('commit');
    expect(malformedDiff.status).toBe('modified');
    expect(malformedDiff.path).toBe('src/x.ts');

    const lines = parseUnifiedDiffPatchLines(
      'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -10,2 +10,2 @@\n ctx\n-old\n+new\n',
    );
    expect(lines.map((l) => [l.type, l.lineNumOld, l.lineNumNew, l.content])).toEqual([
      ['hunk', null, null, '@@ -10,2 +10,2 @@'],
      ['context', 10, 10, 'ctx'],
      ['del', 11, null, 'old'],
      ['add', null, 11, 'new'],
    ]);
  });

  test('normalizeListeningPortsResponse and loopback URL rewrite helpers handle malformed input and isolate cookies via localhost (ADR-0014)', () => {
    expect(normalizeListeningPortsResponse(null)).toEqual({
      ok: true,
      machine: 'local',
      supported: false,
      ports: [],
    });

    const parsed = normalizeListeningPortsResponse({
      ok: true,
      machine: 'local',
      supported: true,
      ports: [
        null,
        { port: 0, processName: 'bad' },
        { port: 70000, processName: 'bad' },
        { port: 'not-a-port' },
        { port: 5173, processName: 'node', pid: 42, addresses: ['127.0.0.1', '::1', ''] },
      ],
    });
    expect(parsed.supported).toBe(true);
    expect(parsed.ports).toEqual([
      { port: 5173, processName: 'node', pid: 42, addresses: ['127.0.0.1', '::1'], machine: 'local' },
    ]);

    expect(parseLoopbackHttpUrl('http://localhost:5173/app?tab=1#top')).toEqual({
      protocol: 'http:',
      port: 5173,
      pathSuffix: '/app?tab=1#top',
    });
    expect(parseLoopbackHttpUrl('http://127.0.0.1:8000')).toEqual({
      protocol: 'http:',
      port: 8000,
      pathSuffix: '/',
    });
    expect(parseLoopbackHttpUrl('https://[::1]:8443/docs')).toEqual({
      protocol: 'https:',
      port: 8443,
      pathSuffix: '/docs',
    });
    expect(parseLoopbackHttpUrl('https://example.com:5173/')).toBeNull();
    expect(parseLoopbackHttpUrl('javascript:alert(1)')).toBeNull();

    // Always formats using localhost (never 127.0.0.1) to keep 127.0.0.1 cookies isolated
    expect(buildLocalhostForwardUrl(15173, 'http:', '/app?tab=1#top')).toBe(
      'http://localhost:15173/app?tab=1#top',
    );
    expect(buildLocalhostForwardUrl(5173)).toBe('http://localhost:5173');
  });

  test('mapDaemonSnapshotToMission derives lastActiveAt for mission and nodes from events, messages, inbox, and kanban', () => {
    const snap: RawDaemonSnapshot = {
      mission: {
        id: 'm-ts',
        name: 'Timestamp Test',
        rootPath: '/tmp/m-ts',
        status: 'active',
        background: '',
        knowledge: [],
        createdAt: 1000,
        updatedAt: 2000,
      },
      nodes: [
        {
          id: 'n-ev',
          parent: null,
          description: '',
          hc: { machine: 'local', space: 's', tag: 't1', address: 'a1' },
          workspace: { path: '.', effective_path: '.', isolation: 'none', inherit_from: null },
          agent: null,
          session_id: null,
          reconcile_state: 'synced',
          hc_status: 'working',
          last_turn: 1,
          queued_messages: 0,
        },
        {
          id: 'n-msg',
          parent: 'n-ev',
          description: '',
          hc: { machine: 'local', space: 's', tag: 't2', address: 'a2' },
          workspace: { path: '.', effective_path: '.', isolation: 'none', inherit_from: null },
          agent: null,
          session_id: null,
          reconcile_state: 'synced',
          hc_status: 'idle',
          last_turn: 0,
          queued_messages: 0,
        },
      ],
      kanban: {
        schema: { columns: ['todo', 'done'], fields: [] },
        cards: [
          {
            id: 'c1',
            title: 'Card 1',
            status: 'done',
            priority: 'P1',
            assignee_node: 'n-ev',
            fields: {},
            artifacts: [],
            version: 1,
            updated_at: new Date(9000).toISOString(),
          },
        ],
      },
      inbox: [
        {
          id: 'i1',
          nodeId: 'n-msg',
          kind: 'need_human',
          title: '',
          summary: '',
          question: '?',
          options: [],
          status: 'resolved',
          resolutionText: null,
          createdAt: 5000,
        },
      ],
      messages: [
        {
          id: 'msg1',
          fromNode: 'n-ev',
          toNode: 'n-msg',
          body: 'hello',
          kind: 'delegate',
          relation: 'child',
          deliveryMode: 'queued',
          expectsReply: false,
          status: 'delivered',
          createdAt: 7000,
        },
      ],
      events: [
        {
          id: 'e1',
          ts: 8000,
          actorNode: 'n-ev',
          targetNode: null,
          kind: 'turn',
          payloadJson: '{}',
        },
      ],
      agentsMd: '',
    };

    const mapped = mapDaemonSnapshotToMission(snap);
    expect(mapped.lastActiveAt).toBe(9000);
    expect(mapped.nodes.find((n) => n.id === 'n-ev')?.lastActiveAt).toBe(9000);
    expect(mapped.nodes.find((n) => n.id === 'n-msg')?.lastActiveAt).toBe(7000);

    // Status transition bumps node lastActiveAt forward
    const nextSnap: RawDaemonSnapshot = {
      ...snap,
      inbox: snap.inbox.map((item) => ({ ...item, status: 'open' })),
      nodes: snap.nodes.map((n) =>
        n.id === 'n-msg' ? { ...n, hc_status: 'working' } : n,
      ),
    };
    const updated = mapDaemonSnapshotToMission(nextSnap, mapped);
    const worker = updated.nodes.find((n) => n.id === 'n-msg');
    expect(worker?.status).toBe('working');
    expect(worker?.hasPendingRequest).toBe(true);
    expect(mapped.nodes.find((n) => n.id === 'n-msg')?.hasPendingRequest).toBe(false);
    const cleared = mapDaemonSnapshotToMission({ ...nextSnap, inbox: [] }, updated);
    expect(cleared.nodes.find((n) => n.id === 'n-msg')).toMatchObject({
      status: 'working',
      hasPendingRequest: false,
    });
    expect((updated.nodes.find((n) => n.id === 'n-msg')?.lastActiveAt ?? 0)).toBeGreaterThan(7000);
    expect(updated.lastActiveAt).toBe(
      updated.nodes.find((n) => n.id === 'n-msg')?.lastActiveAt,
    );
  });

  test('mission template defaults to general, persists through create/update/sync, and exports to YAML', async () => {
    const request = spyOn(globalThis, 'fetch');
    try {
      const researchMission: Mission = {
        id: 'icse-2027',
        name: 'ICSE 2027 "论文"修订',
        template: 'research',
        background: '实验与写作',
        agentsMd: '',
        knowledge: [{ name: '审稿意见', location: 'shared/reviews.md' }],
        nodes: [],
        kanbanFields: [],
        kanbanCards: [],
        auditEvents: [],
        inboxItems: [],
        createdAt: '2026-12-30',
      };

      const exportedYaml = generateMissionYaml(researchMission);
      expect(exportedYaml).toContain('  template: research');
      expect(exportedYaml).toContain('  name: "ICSE 2027 \\"论文\\"修订"');

      request
        .mockResolvedValueOnce(
          Response.json({
            mission: {
              id: 'icse-2027',
              name: researchMission.name,
              template: 'research',
              rootPath: '/tmp/icse-2027',
              status: 'active',
              background: researchMission.background,
              knowledge: researchMission.knowledge,
              createdAt: 1000,
              updatedAt: 1000,
            },
            nodes: [],
            kanban: { schema: { columns: [], fields: [] }, cards: [] },
            inbox: [],
            messages: [],
            events: [],
            agentsMd: '',
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            mission: {
              id: 'icse-2027',
              name: researchMission.name,
              template: 'general',
              rootPath: '/tmp/icse-2027',
              status: 'active',
              background: researchMission.background,
              knowledge: researchMission.knowledge,
              createdAt: 1000,
              updatedAt: 2000,
            },
            nodes: [],
            kanban: { schema: { columns: [], fields: [] }, cards: [] },
            inbox: [],
            messages: [],
            events: [],
            agentsMd: '',
          }),
        );

      const created = await daemonApi.createMission(researchMission);
      expect(created.template).toBe('research');
      const createBody = JSON.parse(String(request.mock.calls[0]?.[1]?.body)) as {
        mission: { mission: { template: string } };
      };
      expect(createBody.mission.mission.template).toBe('research');

      const updated = await daemonApi.updateMission('icse-2027', { template: 'general' }, created);
      expect(updated.template).toBe('general');
      const patchBody = JSON.parse(String(request.mock.calls[1]?.[1]?.body)) as { template: string };
      expect(patchBody.template).toBe('general');

      // Unknown / missing template values from legacy or future servers fall back to 'general'
      const unknownSnap = {
        mission: { id: 'future', name: 'Future', template: 'unknown-v9', createdAt: 1 },
        nodes: [],
      } as unknown as RawDaemonSnapshot;
      expect(mapDaemonSnapshotToMission(unknownSnap).template).toBe('general');
    } finally {
      request.mockRestore();
    }
  });
});
