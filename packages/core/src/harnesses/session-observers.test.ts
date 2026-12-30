import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { getHarnessAdapter, type NodeLaunchContext, prepareLocalSessionObserver } from './index.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'muho observer '));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function context(client: 'pi' | 'opencode', machine: string): NodeLaunchContext {
  return {
    missionId: 'm',
    effectiveWorkspacePath: home,
    nodeToken: 'fake-token',
    developerInstructions: 'test instructions',
    node: {
      id: 'observer',
      description: '',
      parent: null,
      hc: { machine, space: 'm', tag: 'observer', address: null },
      workspace: { path: home, isolation: 'none' },
      agent: { client, session_id: null, role: 'worker' },
    },
  };
}

for (const client of ['pi', 'opencode'] as const) {
  test.skipIf(process.platform === 'win32')(
    client + ' prepares equivalent local and remote launch assets',
    async () => {
      const adapter = getHarnessAdapter(client);
      const localPath = prepareLocalSessionObserver(client, home);
      const userFile = join(home, 'user-config');
      writeFileSync(userFile, 'preserve');
      rmSync(localPath);
      symlinkSync(userFile, localPath);
      prepareLocalSessionObserver(client, home);
      expect(readFileSync(userFile, 'utf8')).toBe('preserve');

      const hc = new MockHcClient();
      hc.execHandler = ({ argv, on, input }) => {
        expect(on).toBe('remote');
        let output = '';
        if (input && argv) {
          // Exercise the actual POSIX installer against this test's temporary home.
          execFileSync(argv[0], argv.slice(1), { input: Buffer.from(input, 'base64') });
        } else if (argv?.[2]?.includes('$HOME')) {
          output = home + '\n/usr/bin:/bin';
        }
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(output).toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 1,
        };
      };
      const remote = await adapter.prepareRemoteAssets(context(client, 'remote'), hc);
      const remotePath = remote.hookFilePath!;
      for (const file of readdirSync(dirname(localPath))) {
        expect(readFileSync(join(dirname(remotePath), file), 'utf8')).toBe(
          readFileSync(join(dirname(localPath), file), 'utf8'),
        );
      }
      for (const machine of ['local', 'remote']) {
        const ctx = context(client, machine);
        const assets =
          machine === 'local'
            ? { remoteBinDir: home, hookFilePath: localPath, instructionsFilePath: userFile }
            : remote;
        for (const { argv, env } of [
          adapter.buildLaunchArgv(ctx, assets),
          adapter.buildResumeArgv(ctx, 'A', assets),
        ]) {
          if (client === 'pi') {
            expect(argv.slice(-2)).toEqual(['--extension', assets.hookFilePath!]);
          } else {
            expect(env.OPENCODE_TUI_CONFIG).toBe(assets.hookFilePath!);
            expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT).instructions).toEqual([
              assets.instructionsFilePath,
            ]);
          }
        }
        const operator = adapter.buildLaunchArgv({ ...ctx, operatorMode: true }, assets);
        expect(operator.argv).not.toContain('--extension');
        expect(operator.env.OPENCODE_TUI_CONFIG).toBeUndefined();
      }
    },
  );
}

// Run the generated modules with a private process, fake TUI and hook receiver.
function runObserver(
  client: 'pi' | 'opencode',
  scenario: string,
  options: {
    token?: string;
    hook?: string;
  } = {},
) {
  const path = prepareLocalSessionObserver(client, home);
  const modulePath =
    client === 'pi' ? path : join(dirname(path), JSON.parse(readFileSync(path, 'utf8')).plugin[0]);
  const solid = join(home, 'node_modules', 'solid-js');
  mkdirSync(solid, { recursive: true });
  writeFileSync(
    join(solid, 'index.js'),
    `
    export const createRoot = init => init(() => {});
    export const createEffect = run => { globalThis.effect = run; };
  `,
  );
  writeFileSync(
    join(home, 'muho'),
    `#!/bin/sh
    [ "$*" = "_hook session-start" ] || exit 2
    cat >> events
    echo >> events
    ${options.hook ?? ''}
  `,
    { mode: 0o700 },
  );
  writeFileSync(join(home, 'events'), '');
  const script = `
    import { existsSync, renameSync, writeFileSync } from 'node:fs';
    const observer = (await import(process.env.OBSERVER)).default;
    const launch = () => globalThis[Symbol.for('muho.sessionObserver.${client}')];
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(condition) {
      while (!condition()) await sleep(10);
      await launch().delivery;
    }
    const keepAlive = setInterval(() => {}, 1000);
    try {
      ${scenario}
      await launch()?.delivery;
    } finally {
      clearInterval(keepAlive);
    }
  `;
  execFileSync(process.execPath, ['--no-install', '-e', script], {
    cwd: home,
    env: {
      MUHO_BIN_DIR: home,
      MUHO_NODE_TOKEN: options.token ?? 'fake-token',
      OBSERVER: modulePath,
    },
    encoding: 'utf8',
    timeout: 8000,
  });
  const received = readFileSync(join(home, 'events'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  for (const event of received) {
    expect(event.muho_client).toBe(client);
    expect(event.muho_foreground).toBe(true);
  }
  return received;
}

function events(client: 'pi' | 'opencode', scenario: string) {
  return runObserver(client, scenario).map(
    ({ muho_sequence, muho_foreground, muho_client, ...payload }, i) => {
      expect(muho_sequence).toBe(i + 1);
      return payload;
    },
  );
}

test.skipIf(process.platform === 'win32')(
  'Pi only follows confirmed TUI sessions across extension reloads and deferred persistence',
  () => {
    expect(
      events(
        'pi',
        `
    const hooks = {};
    function start(id, reason, previousSessionFile, mode = 'tui', header = {}) {
      observer({ on: (name, handler) => hooks[name] = handler });
      const ctx = {
        mode, hasUI: true,
        sessionManager: {
          getSessionId: () => id,
          getSessionFile: () => id + '.jsonl',
          getHeader: () => header,
        },
      };
      hooks.session_start({ reason, previousSessionFile }, ctx);
      return ctx;
    }
    writeFileSync('A.jsonl', '');
    start('rpc', 'startup', undefined, 'rpc');
    start('A', 'startup');
    start('nested', 'startup');
    start('foreign', 'resume', 'wrong.jsonl');
    start('child', 'resume', 'A.jsonl', 'tui', { isSubagent: true });
    start('A', 'resume', 'child.jsonl');
    const ctx = start('B', 'new', 'A.jsonl');
    start('B', 'reload');
    hooks.message_end({}, ctx);
    writeFileSync('B.jsonl', '');
    await new Promise(resolve => setImmediate(resolve));
    start('C', 'fork', 'B.jsonl', 'tui', {parentSession: 'B.jsonl'});
    writeFileSync('C.jsonl', '');
    start('C', 'reload');
    start('C', 'reload');
  `,
      ),
    ).toEqual([
      { source: 'startup', session_id: 'A', transcript_path: 'A.jsonl' },
      { muho_viewing_child: true },
      { source: 'resume', session_id: 'A', transcript_path: 'A.jsonl', previous_session_id: 'A' },
      { muho_pending_new: true },
      {
        source: 'new',
        session_id: 'B',
        transcript_path: 'B.jsonl',
        previous_session_id: 'A',
        previous_session_file: 'A.jsonl',
      },
      { muho_pending_new: true },
      {
        source: 'fork',
        session_id: 'C',
        transcript_path: 'C.jsonl',
        previous_session_id: 'B',
        previous_session_file: 'B.jsonl',
      },
    ]);
  },
);

test.skipIf(process.platform === 'win32')(
  'OpenCode waits for matching route metadata, ignores background activity and reports return from child',
  () => {
    expect(
      events(
        'opencode',
        `
    process.argv.push('--session', 'A');
    const route = { current: { name: 'home' } };
    const records = { A: { id: 'A' }, B: { id: 'B' } };
    const state = { ready: true, session: { get: id => records[id] } };
    await observer.tui({ route, state, lifecycle: { onDispose() {} } });
    function view(id) {
      route.current = id ? {name: 'session', params: {sessionID: id}} : {name: 'home'};
      effect();
    }
    effect();
    view('A');
    records.background = {id: 'background'};
    effect();
    view('C');
    records.C = {id: 'wrong'};
    effect();
    records.C = {id: 'C', parentID: 'A'};
    effect();
    effect();
    view('A');
    records.old = {id: 'old', time: {archived: 1}};
    view('old');
    view('B');
    view('A');
    view();
    view();
  `,
      ),
    ).toEqual([
      { source: 'resume', session_id: 'A' },
      { muho_viewing_child: true },
      { source: 'switch', session_id: 'A', previous_session_id: 'A' },
      { source: 'switch', session_id: 'B', previous_session_id: 'A' },
      { source: 'switch', session_id: 'A', previous_session_id: 'B' },
      { muho_pending_new: true },
    ]);
  },
);

test('observer registration requires a managed launch and rejects an unrelated process', () => {
  expect(runObserver('pi', 'observer({on() { process.exit(1); }});', { token: '' })).toEqual([]);
  expect(
    events('opencode', "process.env.MUHO_HARNESS_PID = '-1'; await observer.tui({});"),
  ).toEqual([]);
});

const openCodeSession = `
  const route = { current: { name: 'session', params: { sessionID: 'A' } } };
  const state = { ready: true, session: { get: id => ({id}) } };
  const api = { route, state, lifecycle: { onDispose() {} } };
  await observer.tui(api);
  effect();
  await launch().delivery;
`;

const posixTest = test.skipIf(process.platform === 'win32');

posixTest(
  'failed spawn and nonzero exit retry the original selection with the same sequence',
  () => {
    const received = runObserver(
      'opencode',
      `
    renameSync('muho', 'offline');
    ${openCodeSession}
    renameSync('offline', 'muho');
    await until(() => existsSync('ok'));
    await observer.tui(api);
    effect();
  `,
      {
        hook: `
    if [ ! -e failed ]; then
      : > failed
      exit 1
    fi
    : > ok
  `,
      },
    );
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ session_id: 'A', muho_sequence: 1 });
    expect(received[1]).toEqual(received[0]);
  },
);

posixTest('switching during backoff cancels the obsolete retry', () => {
  const received = runObserver(
    'opencode',
    `
    ${openCodeSession}
    route.current.params.sessionID = 'B';
    effect();
    await sleep(350);
  `,
    { hook: 'if [ ! -e failed ]; then : > failed; exit 1; fi' },
  );
  expect(received.map((event) => [event.session_id, event.muho_sequence])).toEqual([
    ['A', 1],
    ['B', 2],
  ]);
});

posixTest(
  'a hung CLI gets terminated and the same observation retries',
  () => {
    const received = runObserver(
      'opencode',
      `
    ${openCodeSession}
    await until(() => existsSync('ok'));
  `,
      {
        hook: `
    if [ ! -e hung ]; then
      : > hung
      trap '' TERM
      exec /bin/sleep 8
    fi
    : > ok
  `,
      },
    );
    expect(received).toHaveLength(2);
    expect(received[1]).toEqual(received[0]);
  },
  10000,
);

posixTest(
  'only re-registration replays an exhausted selection, preserving sequence and source',
  () => {
    const received = runObserver(
      'opencode',
      `
    process.argv.push('--session', 'A');
    ${openCodeSession}
    await until(() => launch().failed);
    effect();
    await launch().delivery;
    writeFileSync('online', '');
    await observer.tui(api);
    effect();
    await launch().delivery;
    await observer.tui(api);
    effect();
  `,
      { hook: '[ -e online ]' },
    );
    expect(received).toHaveLength(5);
    expect(received[0]).toMatchObject({ session_id: 'A', muho_sequence: 1, source: 'resume' });
    for (const event of received) expect(event).toEqual(received[0]);
  },
  10000,
);

posixTest('retry timers do not keep a closing TUI alive', () => {
  const received = runObserver('opencode', openCodeSession, { hook: 'exit 1' });
  expect(received).toHaveLength(1);
});

posixTest(
  'Pi replays an unacknowledged empty fork and preserves the fork evidence on persistence',
  () => {
    const received = runObserver(
      'pi',
      `
    const hooks = {};
    const ctx = {
      mode: 'tui', hasUI: true,
      sessionManager: { getSessionId: () => 'F', getSessionFile: () => 'F.jsonl' },
    };
    function register(reason) {
      observer({ on: (name, handler) => hooks[name] = handler });
      hooks.session_start({ reason, previousSessionFile: 'A.jsonl' }, ctx);
    }
    register('fork');
    await until(() => launch().failed);
    writeFileSync('online', '');
    register('reload');
    await launch().delivery;
    register('reload');
    hooks.message_end({}, ctx);
    writeFileSync('F.jsonl', '');
    await new Promise(resolve => setImmediate(resolve));
  `,
      { hook: '[ -e online ]' },
    );
    expect(received).toHaveLength(6);
    expect(received[0]).toMatchObject({ muho_pending_new: true, muho_sequence: 1 });
    for (const event of received.slice(1, 5)) expect(event).toEqual(received[0]);
    expect(received[5]).toMatchObject({
      muho_sequence: 2,
      source: 'fork',
      session_id: 'F',
      transcript_path: 'F.jsonl',
      previous_session_file: 'A.jsonl',
    });
  },
  10000,
);
