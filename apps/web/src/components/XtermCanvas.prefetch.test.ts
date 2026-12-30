import { describe, expect, test } from 'bun:test';
import {
  CodexLinkPrefetchCoordinator,
  makeCodexPrefetchKey,
  shouldTriggerCodexTurnPrefetch,
} from './XtermCanvas';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('OPT-2 frontend: Codex link prefetch coalescing & turn-boundary filtering', () => {
  test('shouldTriggerCodexTurnPrefetch fires only on working -> idle/done boundaries', () => {
    expect(shouldTriggerCodexTurnPrefetch(true, 'done')).toBe(true);
    expect(shouldTriggerCodexTurnPrefetch(true, 'idle')).toBe(true);
    expect(shouldTriggerCodexTurnPrefetch(true, 'working')).toBe(false);
    expect(shouldTriggerCodexTurnPrefetch(true, 'blocked')).toBe(false);
    expect(shouldTriggerCodexTurnPrefetch(true, 'need_human')).toBe(false);
    expect(shouldTriggerCodexTurnPrefetch(true, 'disconnected')).toBe(false);
    expect(shouldTriggerCodexTurnPrefetch(false, 'done')).toBe(false);
    expect(shouldTriggerCodexTurnPrefetch(false, 'idle')).toBe(false);
  });

  test('debounces rapid requests and coalesces concurrent subscribers for the same (missionId, nodeId, sessionId)', async () => {
    let calls = 0;
    const coordinator = new CodexLinkPrefetchCoordinator({
      debounceMs: 25,
      fetchLinks: async (missionId, nodeId, tail) => {
        calls += 1;
        expect(missionId).toBe('m1');
        expect(nodeId).toBe('codex-1');
        expect(tail).toBe(40);
        return new Map([['Spec', '/tmp/spec.md']]);
      },
    });

    const receivedA: Array<Map<string, string>> = [];
    const receivedB: Array<Map<string, string>> = [];
    const subA = (links: Map<string, string>) => receivedA.push(links);
    const subB = (links: Map<string, string>) => receivedB.push(links);

    const keyA = coordinator.request('m1', 'codex-1', 'sess-1', subA);
    const keyB = coordinator.request('m1', 'codex-1', 'sess-1', subB);
    expect(keyA).toBe(keyB);
    expect(keyA).toBe(makeCodexPrefetchKey('m1', 'codex-1', 'sess-1'));

    // Rapid duplicate trigger from subA before debounce fires
    coordinator.request('m1', 'codex-1', 'sess-1', subA);
    expect(calls).toBe(0);

    await sleep(50);
    expect(calls).toBe(1);
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect(receivedA[0]?.get('Spec')).toBe('/tmp/spec.md');
    expect(receivedB[0]?.get('Spec')).toBe('/tmp/spec.md');

    coordinator.unsubscribe(keyA, subA);
    coordinator.unsubscribe(keyB, subB);
  });

  test('coalesces in-flight turn triggers into a single trailing refresh and does not abort while another subscriber remains', async () => {
    let calls = 0;
    let aborted = 0;
    let resolveFirst!: (links: Map<string, string>) => void;

    const coordinator = new CodexLinkPrefetchCoordinator({
      debounceMs: 15,
      fetchLinks: (_missionId, _nodeId, _tail, signal) => {
        calls += 1;
        signal.addEventListener('abort', () => {
          aborted += 1;
        });
        if (calls === 1) {
          return new Promise<Map<string, string>>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(new Map([['Turn2', '/tmp/turn2.md']]));
      },
    });

    const gotA: Array<Map<string, string>> = [];
    const gotB: Array<Map<string, string>> = [];
    const subA = (m: Map<string, string>) => gotA.push(m);
    const subB = (m: Map<string, string>) => gotB.push(m);

    const key = coordinator.request('m1', 'codex-1', 'sess-1', subA);
    await sleep(30);
    expect(calls).toBe(1);

    // Second pane subscribes while first fetch is in-flight: joins without triggering extra trailing fetch
    coordinator.request('m1', 'codex-1', 'sess-1', subB);
    // Active subscriber sees two rapid turn completions while fetch #1 is still in-flight
    coordinator.request('m1', 'codex-1', 'sess-1', subA);
    coordinator.request('m1', 'codex-1', 'sess-1', subA);
    expect(calls).toBe(1);

    // Unsubscribing subB must NOT abort fetch #1 because subA is still active
    coordinator.unsubscribe(key, subB);
    expect(aborted).toBe(0);

    resolveFirst(new Map([['Turn1', '/tmp/turn1.md']]));
    await sleep(40);

    expect(calls).toBe(2);
    expect(aborted).toBe(0);
    expect(gotB).toHaveLength(0);
    expect(gotA.map((m) => Array.from(m.keys())[0])).toEqual(['Turn1', 'Turn2']);

    coordinator.unsubscribe(key, subA);
  });

  test('aborts in-flight prefetch and cancels pending debounce when the last subscriber unsubscribes', async () => {
    let calls = 0;
    let aborted = 0;
    const coordinator = new CodexLinkPrefetchCoordinator({
      debounceMs: 20,
      fetchLinks: (_m, _n, _t, signal) => {
        calls += 1;
        return new Promise<Map<string, string>>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted += 1;
            reject(new Error('aborted'));
          });
        });
      },
    });

    // Unsubscribe during debounce -> 0 fetches
    const sub1 = () => {};
    const key1 = coordinator.request('m1', 'codex-1', 'sess-a', sub1);
    coordinator.unsubscribe(key1, sub1);
    await sleep(40);
    expect(calls).toBe(0);

    // Unsubscribe while in-flight -> aborts controller
    const sub2 = () => {};
    const key2 = coordinator.request('m1', 'codex-1', 'sess-b', sub2);
    await sleep(35);
    expect(calls).toBe(1);
    coordinator.unsubscribe(key2, sub2);
    expect(aborted).toBe(1);
  });
});
