import { describe, expect, test } from 'bun:test';
import { MockHcClient } from '../src/index.ts';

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

    await expect(hc.terminalSend({ terminal: 't1', text: 'hello', if: 'idle' })).rejects.toThrow(
      /status_mismatch/,
    );

    const ok = await hc.terminalSend({ terminal: 't1', text: 'hello' });
    expect(ok.started).toBe(true);
    expect(ok.turn).toBe(4);
  });

  test('supports 1-based line offset incremental fileRead', async () => {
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
  });
});
