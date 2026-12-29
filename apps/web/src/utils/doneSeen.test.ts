import { describe, expect, test } from 'bun:test';
import { getNodeDisplayStatus, isNodeDoneUnread, type MuhoNode } from '../types/muho';
import {
  applyPartialNodeSeen,
  applyWsNodeStatus,
  AUTO_ACK_ENTER_DELAY_MS,
  AUTO_ACK_LIVE_FINISH_DELAY_MS,
  evaluateAutoAckEligibility,
  mergeSnapshotNodeRuntime,
  optimisticSeenKey,
} from './doneSeen';

function makeNode(overrides: Partial<MuhoNode> = {}): MuhoNode {
  return {
    id: 'agy-1',
    description: 'test node',
    parent: null,
    hc: {
      machine: 'local',
      space: 'M1',
      tag: 'agy-1',
      paneId: 't100',
    },
    workspace: {
      path: '/tmp/ws',
      effectivePath: '/tmp/ws',
      isolation: 'none',
      description: '',
    },
    agent: {
      client: 'agy',
      sessionId: 'sess-1',
      role: 'dev',
    },
    status: 'done',
    reconcileState: 'synced',
    completionId: 'cmp_1',
    seenCompletionId: null,
    completionPending: false,
    statusVersion: 10,
    daemonInstanceId: 'di_1',
    legacyCompletionMode: false,
    queuedMessages: [],
    terminalLines: [],
    sessionMirror: [],
    ...overrides,
  };
}

describe('done/seen visual selectors, merge reducer, and auto-ack gate', () => {
  test('isNodeDoneUnread and getNodeDisplayStatus separate business status from grey visual display', () => {
    const unread = makeNode({ status: 'done', completionId: 'cmp_1', seenCompletionId: null });
    expect(isNodeDoneUnread(unread)).toBe(true);
    expect(getNodeDisplayStatus(unread)).toBe('done');

    const seen = makeNode({ status: 'done', completionId: 'cmp_1', seenCompletionId: 'cmp_1' });
    expect(isNodeDoneUnread(seen)).toBe(false);
    expect(getNodeDisplayStatus(seen)).toBe('idle');
    // Business status stays untouched
    expect(seen.status).toBe('done');

    // Pending or null completionId stays visibly unread green until confirmed
    const pending = makeNode({ status: 'done', completionId: null, completionPending: true });
    expect(isNodeDoneUnread(pending)).toBe(true);
    expect(getNodeDisplayStatus(pending)).toBe('done');

    const working = makeNode({ status: 'working', completionId: null, seenCompletionId: null });
    expect(isNodeDoneUnread(working)).toBe(false);
    expect(getNodeDisplayStatus(working)).toBe('working');
  });

  test('mergeSnapshotNodeRuntime rejects stale statusVersion, resets across daemonInstanceId, and preserves seen', () => {
    const prev = makeNode({
      status: 'working',
      completionId: null,
      seenCompletionId: null,
      statusVersion: 20,
      daemonInstanceId: 'di_1',
      hc: { machine: 'local', space: 'M1', tag: 'agy-1', paneId: 't200' },
    });
    const staleSnap = makeNode({
      status: 'done',
      completionId: 'cmp_old',
      seenCompletionId: null,
      statusVersion: 15,
      daemonInstanceId: 'di_1',
      hc: { machine: 'local', space: 'M1', tag: 'agy-1', paneId: 't100' },
    });
    const mergedStale = mergeSnapshotNodeRuntime(prev, staleSnap, new Set(), 'srv1', 'M1');
    expect(mergedStale.status).toBe('working');
    expect(mergedStale.statusVersion).toBe(20);
    expect(mergedStale.hc.paneId).toBe('t200');

    // New daemonInstanceId resets monotonic version comparison cleanly
    const restartedSnap = makeNode({
      status: 'done',
      completionId: 'cmp_new',
      seenCompletionId: null,
      statusVersion: 1,
      daemonInstanceId: 'di_2',
    });
    const mergedRestart = mergeSnapshotNodeRuntime(prev, restartedSnap, new Set(), 'srv1', 'M1');
    expect(mergedRestart.status).toBe('done');
    expect(mergedRestart.completionId).toBe('cmp_new');
    expect(mergedRestart.daemonInstanceId).toBe('di_2');

    // Optimistic seen is preserved across an older snapshot for the exact same completionId
    const opt = new Set([optimisticSeenKey('srv1', 'M1', 'agy-1', 'cmp_new')]);
    const mergedOpt = mergeSnapshotNodeRuntime(undefined, restartedSnap, opt, 'srv1', 'M1');
    expect(mergedOpt.seenCompletionId).toBe('cmp_new');
    expect(getNodeDisplayStatus(mergedOpt)).toBe('idle');
  });

  test('applyPartialNodeSeen never advances full statusVersion and ignores mismatched completionId (P1-2)', () => {
    const workingNode = makeNode({
      status: 'working',
      completionId: null,
      seenCompletionId: null,
      statusVersion: 10,
      daemonInstanceId: 'di_1',
    });
    // System `mission.node_seen` for completion B arrives before Mission `node.status` done B
    const earlySeen = applyPartialNodeSeen(workingNode, {
      completionId: 'cmp_B',
      seenCompletionId: 'cmp_B',
      daemonInstanceId: 'di_1',
    });
    expect(earlySeen.matched).toBe(false);
    expect(earlySeen.node.status).toBe('working');
    expect(earlySeen.node.statusVersion).toBe(10);

    // Matching completionId merges seen without bumping statusVersion
    const doneNode = makeNode({
      status: 'done',
      completionId: 'cmp_B',
      seenCompletionId: null,
      statusVersion: 11,
      daemonInstanceId: 'di_1',
    });
    const matchedSeen = applyPartialNodeSeen(doneNode, {
      completionId: 'cmp_B',
      seenCompletionId: 'cmp_B',
      daemonInstanceId: 'di_1',
    });
    expect(matchedSeen.matched).toBe(true);
    expect(matchedSeen.node.seenCompletionId).toBe('cmp_B');
    expect(matchedSeen.node.statusVersion).toBe(11);
  });

  test('applyWsNodeStatus updates bound hcAddress (P0-A) and rejects stale frames', () => {
    const node = makeNode({
      status: 'done',
      completionId: 'cmp_1',
      seenCompletionId: 'cmp_1',
      statusVersion: 12,
      daemonInstanceId: 'di_1',
    });
    const updated = applyWsNodeStatus(
      node,
      {
        hcAddress: 't222',
        status: 'done',
        reconcileState: 'synced',
        completionId: 'cmp_2',
        seenCompletionId: null,
        statusVersion: 13,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv1',
      'M1',
    );
    expect(updated.hc.paneId).toBe('t222');
    expect(updated.completionId).toBe('cmp_2');
    expect(updated.seenCompletionId).toBeNull();
    expect(isNodeDoneUnread(updated)).toBe(true);

    const staleWs = applyWsNodeStatus(
      updated,
      {
        hcAddress: 't100',
        status: 'working',
        reconcileState: 'synced',
        completionId: null,
        seenCompletionId: null,
        statusVersion: 11,
        daemonInstanceId: 'di_1',
      },
      new Set(),
      'srv1',
      'M1',
    );
    expect(staleWs.statusVersion).toBe(13);
    expect(staleWs.hc.paneId).toBe('t222');
  });

  test('evaluateAutoAckEligibility enforces P0-A address match, PTY readiness, scroll bottom, focus, and delays', () => {
    const base = {
      daemonConnected: true,
      isTourActive: false,
      onboardingIdle: true,
      inTopologyConsole: true,
      hasBlockingOverlay: false,
      windowVisible: true,
      documentFocused: true,
      nativeFocused: null as boolean | null,
      node: makeNode(),
      paneVisible: true,
      paneFocused: true,
      ptyReady: true,
      ptyAtBottom: true,
      ptyAttachedTerminal: 't100',
      observedLiveTransitionToDone: false,
    };

    expect(evaluateAutoAckEligibility(base)).toEqual({
      eligible: true,
      delayMs: AUTO_ACK_ENTER_DELAY_MS,
      completionId: 'cmp_1',
    });
    expect(
      evaluateAutoAckEligibility({ ...base, observedLiveTransitionToDone: true }).delayMs,
    ).toBe(AUTO_ACK_LIVE_FINISH_DELAY_MS);

    // P0-A: old PTY terminal address must NEVER ack new terminal binding
    expect(evaluateAutoAckEligibility({ ...base, ptyAttachedTerminal: 't099' }).eligible).toBe(false);
    // PTY not yet rendered or scrolled up into history
    expect(evaluateAutoAckEligibility({ ...base, ptyReady: false }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, ptyAtBottom: false }).eligible).toBe(false);
    // Background / blurred / native Desktop unfocused / modal / tour / non-focused split pane
    expect(evaluateAutoAckEligibility({ ...base, windowVisible: false }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, documentFocused: false }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, nativeFocused: false }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, hasBlockingOverlay: true }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, isTourActive: true }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, paneFocused: false }).eligible).toBe(false);
    expect(evaluateAutoAckEligibility({ ...base, daemonConnected: false }).eligible).toBe(false);
    // Pending snapshot sync or already-seen completion
    expect(
      evaluateAutoAckEligibility({ ...base, node: makeNode({ completionPending: true }) }).eligible,
    ).toBe(false);
    expect(
      evaluateAutoAckEligibility({ ...base, node: makeNode({ seenCompletionId: 'cmp_1' }) }).eligible,
    ).toBe(false);
  });
});
