import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { renderOmpMuhoHookScript } from '../src/harnesses/harness-assets';

function session(id: string, file?: string, parentSession?: string, dir?: string) {
  return {
    sessionManager: {
      getSessionId: () => id,
      getSessionFile: () => file,
      getSessionDir: () => dir,
      getHeader: () => ({ parentSession }),
    },
  };
}

type Handler = (event: Record<string, unknown>, ctx: ReturnType<typeof session>) => unknown;
type Register = (api: { on: (name: string, handler: Handler) => void }) => void;

async function capture(
  run: (launch: () => Record<string, Handler>, log: string) => void | Promise<void>,
  failure: 'once' | 'always' | 'stall' | null = null,
) {
  const dir = mkdtempSync(join(tmpdir(), 'omp-foreground-'));
  const hook = join(dir, 'hook.mjs');
  const log = join(dir, 'calls.jsonl');
  const token = process.env.MUHO_NODE_TOKEN;
  const bin = process.env.MUHO_BIN_DIR;
  const launchId = process.env.MUHO_LAUNCH_ID;
  try {
    writeFileSync(hook, renderOmpMuhoHookScript());
    writeFileSync(log, '');
    writeFileSync(
      join(dir, 'receiver.js'),
      `
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [command, kind] = process.argv.slice(2);
if (command !== '_hook') process.exit(1);
const call = [kind, JSON.parse(await Bun.stdin.text())];
const log = join(process.env.MUHO_BIN_DIR, 'calls.jsonl');
const first = !readFileSync(log, 'utf8');
appendFileSync(log, JSON.stringify(call) + '\\n');
if (kind === 'pre-tool-use') process.exit(4);
const failure = ${JSON.stringify(failure)};
if (failure === 'always' || (first && failure)) process.exit(7);
if (failure === 'stall' && call[1].session_id === 'A') await Bun.sleep(3000);
`,
    );
    if (process.platform === 'win32') {
      writeFileSync(join(dir, 'muho.cmd'), '@"bun" "%~dp0receiver.js" %*\r\n');
    } else {
      writeFileSync(join(dir, 'muho'), '#!/bin/sh\nexec bun "$MUHO_BIN_DIR/receiver.js" "$@"\n', {
        mode: 0o700,
      });
    }
    const register: Register = (await import(hook)).default;
    process.env.MUHO_NODE_TOKEN = 'offline-test';
    process.env.MUHO_BIN_DIR = dir;
    process.env.MUHO_LAUNCH_ID = crypto.randomUUID();
    await run(() => {
      const handlers: Record<string, Handler> = {};
      register({
        on: (name, handler) => {
          handlers[name] = handler;
        },
      });
      return handlers;
    }, log);
    return readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } finally {
    if (token === undefined) delete process.env.MUHO_NODE_TOKEN;
    else process.env.MUHO_NODE_TOKEN = token;
    if (bin === undefined) delete process.env.MUHO_BIN_DIR;
    else process.env.MUHO_BIN_DIR = bin;
    if (launchId === undefined) delete process.env.MUHO_LAUNCH_ID;
    else process.env.MUHO_LAUNCH_ID = launchId;
    rmSync(dir, { recursive: true, force: true });
  }
}

const a = '/sessions/A.jsonl';
const b = '/sessions/B.jsonl';

test('OMP filters independent scout hooks, nested and late children while retaining child tool guards', async () => {
  const calls = await capture((launch) => {
    const root = launch();
    const scout = launch();
    const child = session('scout', '/sessions/A/scout.jsonl', a);
    root.session_start({}, session('A', a));
    scout.session_start({}, child);
    launch().session_start({}, session('deep', '/sessions/A/tasks/deep.jsonl', a));
    launch().session_start({}, session('relative', '/sessions/A/child.jsonl', 'A.jsonl'));
    launch().session_start({}, session('pending', undefined, a, '/sessions/A'));
    const flagged = session('memory');
    flagged.sessionManager.getHeader = () => ({ parentSession: undefined, isSubagent: true });
    launch().session_start({}, flagged);
    expect(
      scout.tool_call({ toolName: 'bash', input: { command: 'hc send t1 msg' } }, child),
    ).toMatchObject({ block: true });
    expect(
      scout.tool_call({ toolName: 'read', input: { path: '/test/.muho/auth.json' } }, child),
    ).toMatchObject({ block: true });
    root.session_switch({ reason: 'new' }, session('B', b));
    root.session_start({}, session('unrelated', '/sessions/C.jsonl'));
    root.session_switch({ reason: 'resume' }, child);
    root.session_switch({ reason: 'resume', previousSessionFile: b }, session('A', a));
  });
  expect(calls).toEqual([
    [
      'session-start',
      {
        session_id: 'A',
        transcript_path: a,
        source: 'startup',
        muho_client: 'omp',
        muho_foreground: true,
        muho_sequence: 1,
      },
    ],
    ['pre-tool-use', { tool_input: { command: 'hc send t1 msg' } }],
    [
      'session-start',
      {
        session_id: 'B',
        transcript_path: b,
        source: 'new',
        previous_session_id: 'A',
        previous_session_file: a,
        muho_client: 'omp',
        muho_foreground: true,
        muho_sequence: 2,
      },
    ],
    [
      'session-start',
      {
        session_id: 'A',
        transcript_path: a,
        source: 'resume',
        previous_session_id: 'B',
        previous_session_file: b,
        muho_client: 'omp',
        muho_foreground: true,
        muho_sequence: 3,
      },
    ],
  ]);
});

test('OMP accepts top-level forks, including RPC session_branch and restarting a fork', async () => {
  const fork = session('fork', '/sessions/A-copy/fork.jsonl', a);
  const calls = await capture((launch) => {
    const main = launch();
    main.session_start({}, session('A', a));
    main.session_before_switch?.({ reason: 'resume' }, session('B', b));
    main.session_branch({ reason: 'btw' }, session('aside', b, a));
    main.session_branch({ reason: 'fork', previousSessionFile: a }, fork);
    main.session_switch({ reason: 'fork' }, session('B', b, '/sessions/A-copy/fork.jsonl'));
    process.env.MUHO_LAUNCH_ID = crypto.randomUUID();
    launch().session_start({}, fork);
  });
  expect(
    calls.map(([, event]) => [
      event.source,
      event.session_id,
      event.previous_session_id,
      event.muho_sequence,
    ]),
  ).toEqual([
    ['startup', 'A', undefined, 1],
    ['fork', 'fork', 'A', 2],
    ['fork', 'B', 'fork', 3],
    ['startup', 'fork', undefined, 1],
  ]);
});

test('OMP skips unmanaged or missing IDs and keeps optional fields consistent', async () => {
  const calls = await capture((launch) => {
    const main = launch();
    delete process.env.MUHO_NODE_TOKEN;
    main.session_start({}, session('unmanaged', a));
    process.env.MUHO_NODE_TOKEN = 'offline-test';
    main.session_start({}, session('  ', a));
    main.session_start({}, session('A', a));
    main.session_switch({}, session('nested', '/sessions/A/child.jsonl'));
    main.session_switch({ previousSessionFile: b }, session('C'));
  });
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual([
    'session-start',
    {
      session_id: 'C',
      source: 'switch',
      previous_session_file: b,
      muho_client: 'omp',
      muho_foreground: true,
      muho_sequence: 2,
    },
  ]);
});

async function waitForCalls(log: string, count: number) {
  const deadline = Date.now() + 8000;
  while (readFileSync(log, 'utf8').split('\n').length <= count) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for OMP reports');
    await Bun.sleep(20);
  }
}

test('OMP retries the same payload after a transient failure across a reload', async () => {
  const calls = await capture(async (launch, log) => {
    launch().session_start({}, session('A', a));
    const reloaded = launch();
    reloaded.session_start({}, session('A', a));
    await waitForCalls(log, 2);
    await Bun.sleep(1200);
    reloaded.session_switch({ reason: 'new' }, session('B', b));
  }, 'once');
  expect(calls).toHaveLength(3);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2][1]).toMatchObject({
    session_id: 'B',
    previous_session_id: 'A',
    muho_client: 'omp',
    muho_sequence: 2,
  });
});

test('OMP replaces pending retries when a newer session is selected', async () => {
  const calls = await capture(async (launch) => {
    const main = launch();
    main.session_start({}, session('A', a));
    main.session_switch({ reason: 'resume' }, session('B', b));
    await Bun.sleep(500);
  }, 'once');
  expect(calls.map(([, event]) => event.session_id)).toEqual(['A', 'B']);
});

test('OMP can switch sessions during a stalled asynchronous retry', async () => {
  const calls = await capture(async (launch, log) => {
    const main = launch();
    main.session_start({}, session('A', a));
    const start = Date.now();
    await waitForCalls(log, 2);
    expect(Date.now() - start).toBeLessThan(2500);
    main.session_switch({ reason: 'new' }, session('B', b));
    await Bun.sleep(1200);
  }, 'stall');
  expect(calls.map(([, event]) => event.muho_sequence)).toEqual([1, 1, 2]);
});

test('OMP bounds retry attempts for an unavailable receiver', async () => {
  const calls = await capture(async (launch, log) => {
    launch().session_start({}, session('A', a));
    await waitForCalls(log, 4);
    await Bun.sleep(400);
  }, 'always');
  expect(calls).toHaveLength(4);
  for (const call of calls) expect(call).toEqual(calls[0]);
}, 10000);

test.skipIf(process.platform === 'win32')('OMP exits with a pending or stalled retry', async () => {
  for (const waitForRetry of [false, true]) {
    const calls = await capture((_, log) => {
      const script = `
        import register from './hook.mjs';
        import { readFileSync } from 'node:fs';
        const handlers = {};
        register({ on(name, handler) { handlers[name] = handler; } });
        handlers.session_start({}, { sessionManager: { getSessionId: () => 'A' } });
        if (${waitForRetry}) {
          while (readFileSync('calls.jsonl', 'utf8').split('\\n').length < 3) await Bun.sleep(20);
        }
      `;
      const result = Bun.spawnSync([process.execPath, '-e', script], {
        cwd: dirname(log),
        env: {
          PATH: process.env.PATH,
          HOME: dirname(log),
          MUHO_NODE_TOKEN: 'offline-test',
          MUHO_BIN_DIR: dirname(log),
        },
        timeout: 2000,
      });
      expect(result.exitCode).toBe(0);
    }, 'stall');
    expect(calls).toHaveLength(waitForRetry ? 2 : 1);
  }
});
