import { describe, expect, test } from 'bun:test';
import { HcRpcError, MockHcClient } from '../src/index.ts';

describe('@muho/hc-client MockHcClient', () => {
  test('enforces hc 0.1.23 strict if=idle rejection when terminal is done', async () => {
    const hc = new MockHcClient({
      terminals: [
        {
          address: 't1',
          name: 'writer',
          cwd: '/tmp',
          state: 'live',
          status: { state: 'done' },
          turn: 3,
          parent: null,
          labels: {},
          keep: true,
          notify: false,
          exit_code: null,
          reason: null,
        },
      ],
    });

    try {
      await hc.terminalSend({ terminal: 't1', text: 'hello', if: 'idle' });
      expect.unreachable('should have thrown HcRpcError');
    } catch (err) {
      expect(err).toBeInstanceOf(HcRpcError);
      expect((err as HcRpcError).kind).toBe('status_mismatch');
    }

    const ok = await hc.terminalSend({ terminal: 't1', text: 'hello' });
    expect(ok.started).toBe(true);
    expect(ok.status).toBe('done');
    expect(ok.turn).toBe(4);
  });

  test('supports 1-based line offset incremental fileRead and utf8/base64 fileWrite', async () => {
    const hc = new MockHcClient();
    await hc.fileWrite({
      on: 'gpu1',
      path: '/tmp/rollout.jsonl',
      data: '{"a":1}\n{"a":2}\n{"a":3}',
    });
    const delta = await hc.fileRead({
      on: 'gpu1',
      path: '/tmp/rollout.jsonl',
      offset: 2,
      limit: 10,
    });
    expect(delta.first).toBe(2);
    expect(delta.last).toBe(3);
    expect(delta.lines).toBe(3);
    expect(delta.text).toBe('{"a":2}\n{"a":3}');

    const written = await hc.fileWrite({
      path: '/tmp/b64.txt',
      data: Buffer.from('hello-base64', 'utf8').toString('base64'),
      encoding: 'base64',
    });
    expect(written.bytes).toBe(12);
    const readBack = await hc.fileRead({ path: '/tmp/b64.txt' });
    expect(readBack.text).toBe('hello-base64');
  });

  test('supports eventsSubscribe and terminalAttach deterministically', async () => {
    const hc = new MockHcClient();
    const sub = await hc.eventsSubscribe({ labels: { 'muho.mission': 'm1' } });
    const received: string[] = [];
    sub.onEvent((ev) => {
      if (ev.kind) received.push(ev.kind);
    });

    const term = await hc.terminalRun({
      cwd: '/tmp',
      labels: { 'muho.mission': 'm1', 'muho.node': 'n1' },
    });
    const stream = await hc.terminalAttach({ terminal: term.address, cols: 120, rows: 40 });
    const chunks: string[] = [];
    stream.onData((chunk) => chunks.push(new TextDecoder().decode(chunk)));
    stream.write('ping');
    expect(chunks).toEqual(['ping']);

    await hc.terminalLabel(term.address, { 'muho.tag': 'updated' });
    await hc.terminalKill(term.address);
    await hc.terminalRm(term.address);
    stream.close();
    sub.close();

    expect(received).toEqual(['created', 'labels', 'finished', 'removed']);
  });
});
