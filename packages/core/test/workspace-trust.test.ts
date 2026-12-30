import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HcClient, MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon } from '../src/daemon/server.ts';
import {
  AgyAdapter,
  CodexAdapter,
  localTrustAssets,
  type NodeLaunchContext,
  skipCodexTrust,
} from '../src/harnesses/index.ts';
import {
  detectWorkspaceTrustPrompt,
  WorkspaceTrustAutoConfirmer,
  startupInputBlocked,
} from '../src/harnesses/workspace-trust.ts';

describe('workspace-trust prompt detection & auto-confirmation', () => {
  test('detects real Agy 1.6.6 folder trust prompt (affirmative selected -> enter)', () => {
    const screen = [
      'Accessing workspace:',
      '/Users/dev/project/.muho-worktrees/Muho-Dev/worker-1',
      'Do you trust the contents of this project?',
      'Antigravity CLI requires permission to read, edit, and execute files here.',
      '> Yes, I trust this folder',
      '  No, exit',
      '↑/↓ Navigate · enter Confirm',
      'Gemini Neon · high',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toMatchObject({
      keys: ['enter'],
      kind: 'agy',
    });
  });

  test('detects real Claude Code 2.1.x --dangerously-skip-permissions trust prompt (No, exit focused -> down + enter)', () => {
    const screen = [
      '────────────────────────────────────────────────────────────────────────────────',
      'Trust this folder?',
      '│ /Users/dev/project/.muho-worktrees/Muho-Dev/worker-2',
      'Files here can run code without asking. Learn more',
      '❯ No, exit',
      '  Yes, I trust this folder',
      'enter to confirm · esc to cancel',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toMatchObject({
      keys: ['down', 'enter'],
      kind: 'claude',
    });
  });

  test('detects Claude Code standard trust prompt (1. Yes, proceed focused -> enter)', () => {
    const screen = [
      'Do you trust the files in this folder?',
      '/Users/dev/project/.muho-worktrees/Muho-Dev/worker-3',
      '❯ 1. Yes, proceed',
      '  2. No, exit',
    ].join('\n');

    expect(detectWorkspaceTrustPrompt(screen)).toMatchObject({
      keys: ['enter'],
      kind: 'claude',
    });
  });

  test('rejects tool permission prompts, auth prompts, busy screens, and ambiguous focus', () => {
    // Tool permission prompt
    expect(
      detectWorkspaceTrustPrompt(
        ['Do you want to run this bash command?', 'rm -rf /tmp/foo', '> Allow once', '  Deny'].join(
          '\n',
        ),
      ),
    ).toBeNull();

    // Busy agent mentioning trust in output
    expect(
      detectWorkspaceTrustPrompt(
        [
          'Do you trust the contents of this project?',
          '> Yes, I trust this folder',
          'Esc to interrupt',
        ].join('\n'),
      ),
    ).toBeNull();

    // Auth / API key screen
    expect(
      detectWorkspaceTrustPrompt(
        ['Trust this folder?', 'Please sign in with your API key first', '> Yes, proceed'].join(
          '\n',
        ),
      ),
    ).toBeNull();

    // Missing cursor focus (fail closed)
    expect(
      detectWorkspaceTrustPrompt(
        ['Trust this folder?', '  No, exit', '  Yes, I trust this folder'].join('\n'),
      ),
    ).toBeNull();
  });

  test('AgyAdapter and CodexAdapter inject session-scoped workspace trust launch flags', () => {
    const assets = { remoteBinDir: '/home/u/.muho/bin' };
    const makeCtx = (client: 'agy' | 'codex'): NodeLaunchContext => ({
      missionId: 'm-trust',
      node: {
        id: 'w1',
        description: '',
        parent: null,
        hc: { machine: 'remote-gpu', space: 's', tag: 't', address: null },
        workspace: { path: '/srv/repo/.muho-worktrees/m-trust/w1', isolation: 'git-worktree' },
        agent: { client, session_id: null, role: 'worker' },
      },
      effectiveWorkspacePath: '/srv/repo/.muho-worktrees/m-trust/w1',
      nodeToken: 'tok',
      hubSock: '/tmp/muho-sock/h.sock',
      developerInstructions: '',
    });

    const agyArgv = new AgyAdapter().buildLaunchArgv(makeCtx('agy'), assets).argv;
    const settingsIdx = agyArgv.indexOf('--settings');
    expect(settingsIdx).toBeGreaterThan(0);
    expect(JSON.parse(agyArgv[settingsIdx + 1]!)).toEqual({
      trustedWorkspaces: ['/srv/repo/.muho-worktrees/m-trust/w1'],
    });

    const home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-settings-')));
    try {
      const agy = makeCtx('agy');
      agy.node.hc.machine = 'local';
      agy.effectiveWorkspacePath = home;
      const settings = join(home, '.gemini/antigravity-cli/settings.json');
      mkdirSync(join(home, '.gemini/antigravity-cli'), { recursive: true });
      const original = JSON.stringify({ agentMode: 'plan', trustedWorkspaces: ['/existing'] });
      writeFileSync(settings, original);
      const merged = { ...assets, ...localTrustAssets(agy, home) };
      const resumed = new AgyAdapter().buildResumeArgv(agy, 'id', merged).argv;
      expect(JSON.parse(resumed[resumed.indexOf('--settings') + 1]!)).toEqual({
        trustedWorkspaces: ['/existing', home],
      });
      expect(readFileSync(settings, 'utf8')).toBe(original);
      writeFileSync(settings, '{');
      expect(
        new AgyAdapter().buildLaunchArgv(agy, { ...assets, ...localTrustAssets(agy, home) }).argv,
      ).not.toContain('--settings');

      const linked = makeCtx('codex');
      const repo = join(home, 'repo');
      const work = join(home, 'outside.work');
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(
          ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
          { cwd: home },
        );
        expect(result.exitCode).toBe(0);
      };
      git('init', '-q', repo);
      git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'test');
      git('-C', repo, 'worktree', 'add', '--detach', work, 'HEAD');
      linked.node.hc.machine = 'local';
      linked.node.workspace = { path: work, isolation: 'none' };
      linked.effectiveWorkspacePath = work;
      const refusal = '[projects.' + JSON.stringify(repo) + ']\ntrust_level="untrusted"';
      expect(skipCodexTrust(linked, refusal)).toBe(true);
      expect(skipCodexTrust(linked, '[projects."/other"]\ntrust_level="untrusted"')).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }

    const ctx = makeCtx('codex');
    const adapter = new CodexAdapter();
    for (const path of [ctx.effectiveWorkspacePath, '/srv/a=b', '/srv/a.b=c "测" \\ d']) {
      ctx.effectiveWorkspacePath = path;
      for (const { argv } of [
        adapter.buildLaunchArgv(ctx, assets),
        adapter.buildResumeArgv(ctx, 'id', assets),
      ]) {
        const entries = argv.filter((arg) => arg.startsWith('projects'));
        expect(entries).toHaveLength(1);
        expect(Bun.TOML.parse(entries[0]!)).toEqual({
          projects: { [path]: { trust_level: 'trusted' } },
        });
      }
      expect(
        skipCodexTrust(ctx, '[projects.' + JSON.stringify(path) + ']\ntrust_level="untrusted"'),
      ).toBe(true);
    }
    expect(skipCodexTrust(ctx, '[projects."/srv/repo"]\ntrust_level="untrusted"')).toBe(true);
    const unrelated = '[projects."/srv/other"]\ntrust_level="untrusted"';
    expect(skipCodexTrust(ctx, unrelated, '/srv/repo')).toBe(false);
    expect(skipCodexTrust(ctx, unrelated)).toBe(true);
    expect(skipCodexTrust(ctx, 'broken = [')).toBe(true);
    expect(
      adapter.buildLaunchArgv(ctx, { ...assets, skipCodexTrust: true }).argv.join(' '),
    ).not.toContain('projects=');
  });
});

const kimiReady =
  '╭────────────╮\n│ >          │\n╰────────────╯\nNever Ask  mock\ncontext: 0% (0/125k)';
function kimiMenu(path: string) {
  return [
    'Trust this project?',
    '↑↓ navigate · Enter select · Esc exit',
    path,
    'No project integrations or instructions to activate.',
    'Trust is remembered for this project, including future project config changes.',
    'Tool approvals follow your permission settings.',
    '❯ Trust and continue',
    'Exit',
  ].join('\n');
}

const claudeMenu = [
  'Trust this repository?',
  '/repo',
  'Opened from /work',
  'Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions',
  '❯ No, exit',
  'Yes, I trust this repository',
  'enter to confirm · esc to cancel',
].join('\n');

function piMenu(focus: number) {
  const choices = [
    'Trust',
    'Trust parent folder (/)',
    'Trust (this session only)',
    'Do not trust',
    'Do not trust (this session only)',
  ];
  return [
    'Trust project folder?',
    '/work',
    'This allows pi to load .pi settings and resources, install missing project packages, and execute project',
    'extensions.',
    ...choices.map((line, index) => (index === focus ? '→ ' + line : line)),
    '↑↓ navigate  enter select  escape/ctrl+c cancel',
  ].join('\n');
}

test('only one complete menu is accepted, including the observed focus and paths', () => {
  expect(detectWorkspaceTrustPrompt(claudeMenu)).toMatchObject({
    kind: 'claude',
    path: '/repo',
    openedFrom: '/work',
    keys: ['down', 'enter'],
  });
  expect(
    detectWorkspaceTrustPrompt(
      kimiMenu('/work').replace('❯ Trust', 'Trust').replace('\nExit', '\n❯ Exit'),
    )?.keys,
  ).toEqual(['up', 'enter']);
  expect(
    detectWorkspaceTrustPrompt(claudeMenu.replace('Opened from ', '│ Opened from\n│ '))?.openedFrom,
  ).toBe('/work');
  expect(detectWorkspaceTrustPrompt(piMenu(1).replace('folder (/)', 'folder\n(/)'))?.keys).toEqual([
    'down',
    'enter',
  ]);
  expect(detectWorkspaceTrustPrompt(piMenu(3))?.keys).toEqual(['up', 'enter']);
  for (const screen of [
    'Previously: Trust this folder?\nOverwrite existing files?\n❯ Yes, proceed\nNo, cancel',
    claudeMenu + '\n' + kimiMenu('/work'),
    claudeMenu.replace('❯ No, exit', '❯ No, exit\nOverwrite files'),
    claudeMenu.replace('Opened from', 'Anything from'),
    kimiMenu('/work') + '\nAllow once',
    kimiMenu('/work').replace('\nExit', '\n❯ Exit'),
    piMenu(1).replace('Trust parent folder (/)', 'Trust parent folder (/other)'),
  ])
    expect(detectWorkspaceTrustPrompt(screen)).toBeNull();
});

async function trustFixture(client: string, screen: string) {
  const hc = new MockHcClient();
  const term = await hc.terminalRun({
    argv: [client],
    cwd: '/work',
    labels: { 'muho.managed': '1' },
  });
  term.status = { state: 'blocked', app: client, kind: 'permission' };
  term.foreground = { name: client, pid: 12, cwd: '/work' };
  term.created_ms = Date.now();
  hc.setScreen(term.address, screen);
  const sent: string[] = [];
  (hc as HcClient).terminalKeys = async (_, keys) => {
    sent.push(...keys);
  };
  const scope = {
    client,
    workspace: '/work',
    machine: 'local',
    launchAt: Date.now(),
    current: () => true,
  };
  const confirmer = new WorkspaceTrustAutoConfirmer();
  return { hc, term, sent, scope, confirmer };
}

test('Claude checks registered Git membership and re-reads focus before Enter', async () => {
  const { hc, term, scope, sent, confirmer } = await trustFixture('claude', claudeMenu);
  expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
  const repo = { ...scope, repository: '/repo' };
  let list = 'worktree /repo\0\0worktree /sibling\0\0';
  hc.machineExec = async () => ({
    code: 0,
    signal: null,
    stdout: Buffer.from(list).toString('base64'),
    stderr: '',
    timed_out: false,
    truncated: false,
    ms: 1,
  });
  expect(await confirmer.tryConfirm(hc, term, repo)).toBeNull();
  list += 'worktree /work\0\0';
  (hc as HcClient).terminalKeys = async (addr, keys) => {
    sent.push(...keys);
    hc.setScreen(
      addr,
      keys[0] === 'down' ? claudeMenu.replace('❯ No', 'No').replace('Yes, I', '❯ Yes, I') : '❯',
    );
  };
  expect((await confirmer.tryConfirm(hc, term, repo))?.kind).toBe('claude');
  expect(sent).toEqual(['down', 'enter']);
});

test('Pi rechecks both movements and submits session-only exactly once', async () => {
  const { hc, term, scope, sent, confirmer } = await trustFixture('pi', piMenu(0));
  (hc as HcClient).terminalKeys = async (addr, keys) => {
    sent.push(...keys);
    hc.setScreen(
      addr,
      keys[0] === 'down'
        ? piMenu(sent.length)
        : '────────────\n\n────────────\n/work\n0.0%/128k (auto)',
    );
  };
  const results = await Promise.all([
    confirmer.tryConfirm(hc, term, scope),
    confirmer.tryConfirm(hc, term, scope),
  ]);
  expect(results.every((m) => m?.kind === 'pi')).toBe(true);
  hc.setScreen(term.address, piMenu(2));
  expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
  expect(sent).toEqual(['down', 'down', 'enter']);
});

test('expired, unowned, wrong workspace, wrong process and stale screens never receive confirmation', async () => {
  const { hc, term, scope, sent, confirmer } = await trustFixture('kimi', kimiMenu('/work'));
  for (const launchAt of [NaN, Date.now() + 60000, Date.now() - 120001]) {
    expect(await confirmer.tryConfirm(hc, term, { ...scope, launchAt })).toBeNull();
  }
  const patches: Partial<typeof term>[] = [
    { turn: 1 },
    { labels: {} },
    { labels: { 'muho.managed': '1', 'muho.ownership': 'adopted' } },
    { foreground: { name: 'bash', pid: 12 } },
    { status: { state: 'working' } },
  ];
  for (const patch of patches) {
    expect(await confirmer.tryConfirm(hc, { ...term, ...patch }, scope)).toBeNull();
  }
  hc.setScreen(term.address, kimiMenu('/work/sibling'));
  expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
  let reads = 0;
  hc.terminalRead = async () => (++reads === 1 ? kimiMenu('/work') : 'Overwrite?\n❯ Yes\nNo');
  expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
  expect(reads).toBe(2);
  expect(sent).toEqual([]);
});

test('changed dialog, process or launch after navigation stops before Enter', async () => {
  for (const change of ['dialog', 'launch', 'pid', 'unchanged']) {
    const { hc, term, scope, sent, confirmer } = await trustFixture('pi', piMenu(1));
    (hc as HcClient).terminalKeys = async (addr, keys) => {
      sent.push(...keys);
      if (change === 'unchanged') return;
      hc.setScreen(addr, change === 'dialog' ? 'Overwrite?\n❯ Yes' : piMenu(2));
      if (change === 'launch') scope.current = () => false;
      if (change === 'pid') term.foreground!.pid = 23;
    };
    expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
    expect(sent).toEqual(['down']);
  }
});

test('Kimi node and Router both defer during a menu, ambiguous screen and missing input', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-trust-')));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome: home,
    localHomeDir: home,
    hc,
    enableBackgroundLoops: false,
  });
  try {
    const term = await hc.terminalRun({
      cwd: home,
      argv: ['kimi'],
      labels: { 'muho.managed': '1', 'muho.node': 'k', 'muho.mission': 'lab' },
    });
    term.created_ms = Date.now() - 9000;
    term.status = null;
    term.foreground = { name: 'kimi', pid: 32 };
    daemon.store.createMission(
      MissionFileSchema.parse({
        mission: { id: 'lab', name: 'Lab' },
        nodes: [
          {
            id: 'k',
            parent: null,
            workspace: { path: home },
            hc: { machine: 'local', space: 'lab', tag: 'k', address: term.address },
            agent: { client: 'kimi', role: 'dev' },
          },
        ],
      }),
    );
    const operator = daemon.superagent.ensureOperatorRow();
    const router = await hc.terminalRun({
      cwd: operator.cwd,
      argv: ['kimi'],
      labels: {
        'muho.managed': '1',
        'muho.role': 'operator',
        'muho.operator_id': operator.id,
      },
    });
    router.created_ms = term.created_ms;
    router.status = null;
    router.foreground = { name: 'kimi', pid: 33 };
    daemon.store.updateOperatorSession(operator.id, {
      client: 'kimi',
      hcAddress: router.address,
      hcStatus: 'idle',
    });
    hc.setScreen(term.address, kimiMenu(home));
    hc.setScreen(router.address, kimiMenu(operator.cwd));
    daemon.delivery.enqueueMessage({
      missionId: 'lab',
      fromNode: 'user:web',
      toNode: 'k',
      content: 'FIRST',
    });
    await daemon.superagent.sendUserMessage({ text: 'FIRST' });
    term.status = { state: 'working' };
    daemon.delivery.enqueueMessage({
      missionId: 'lab',
      fromNode: 'user:web',
      toNode: 'k',
      content: 'URGENT',
      urgent: true,
    });
    expect((await daemon.delivery.flushTarget('lab', 'k')).status).toBe('deferred');
    expect(hc.sentMessages).toHaveLength(0);
    const get = hc.terminalGet.bind(hc);
    const read = hc.terminalRead.bind(hc);
    for (const state of ['done', 'error'] as const) {
      term.status = { state };
      hc.setScreen(term.address, kimiReady);
      let reads = 0;
      hc.terminalRead = async () => {
        reads++;
        return term.screen!;
      };
      hc.terminalGet = async (address) => {
        if (reads > 0) hc.setScreen(address, kimiMenu(home));
        return { ...await get(address) };
      };
      expect((await daemon.delivery.flushTarget('lab', 'k')).status).toBe('deferred');
      expect(reads).toBe(2);
      expect(hc.sentMessages).toHaveLength(0);
    }
    hc.terminalGet = get;
    hc.terminalRead = read;
    term.status = null;
    for (const screen of [
      kimiMenu(home),
      'Trust this project?\n❯ Unknown',
      '',
      'Loading',
      '│ > draft │',
    ]) {
      hc.setScreen(term.address, screen);
      hc.setScreen(router.address, screen);
      expect(await startupInputBlocked(hc, term, 'kimi')).toBe(true);
      expect((await daemon.delivery.flushTarget('lab', 'k')).status).toBe('deferred');
      await daemon.superagent.onRuntimeTransition('working', 'idle');
      expect(hc.sentMessages).toHaveLength(0);
    }
    hc.setScreen(term.address, 'Previous question: Trust this folder?\n' + kimiReady);
    hc.setScreen(router.address, kimiReady);
    let recalls = 0;
    Object.defineProperty(daemon.superagent, 'memory', {
      value: {
        enabled: true,
        recall: async () => {
          if (++recalls === 1) hc.setScreen(router.address, kimiMenu(operator.cwd));
          return '';
        },
      },
    });
    await daemon.superagent.onRuntimeTransition('working', 'idle');
    expect(recalls).toBe(1);
    expect(hc.sentMessages).toHaveLength(0);
    hc.setScreen(router.address, kimiReady);
    await daemon.delivery.flushTarget('lab', 'k');
    await daemon.superagent.onRuntimeTransition('working', 'idle');
    expect(hc.sentMessages.map((message) => message.terminal).sort()).toEqual(
      [term.address, router.address].sort(),
    );
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('initial and missed Operator snapshots confirm once and ignore a replaced address', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-operator-')));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome: home,
    localHomeDir: home,
    hc,
    enableBackgroundLoops: false,
  });
  const runtime = daemon as unknown as {
    applyTerminalSnapshot(term: Awaited<ReturnType<typeof hc.terminalGet>>): void;
    hcEventLocks: Map<string, Promise<void>>;
  };
  try {
    const op = daemon.superagent.ensureOperatorRow();
    const params = {
      cwd: op.cwd,
      argv: ['kimi'],
      labels: {
        'muho.managed': '1',
        'muho.role': 'operator',
        'muho.operator_id': op.id,
      },
    };
    const term = await hc.terminalRun(params);
    term.created_ms = Date.now();
    term.foreground = { name: 'kimi', pid: 99 };
    term.status = null;
    daemon.store.updateOperatorSession(op.id, { client: 'kimi', hcAddress: term.address });
    hc.setScreen(term.address, kimiMenu(op.cwd));
    const keys: string[] = [];
    (hc as HcClient).terminalKeys = async (address, sent) => {
      keys.push(...sent);
      hc.setScreen(address, kimiReady);
    };
    const registration = daemon as unknown as {
      scheduleStartupTrustProbe(
        target: { kind: 'operator'; operatorId: string },
        address: string,
      ): void;
    };
    delete term.created_ms;
    registration.scheduleStartupTrustProbe({ kind: 'operator', operatorId: op.id }, term.address);
    runtime.applyTerminalSnapshot(term);
    await runtime.hcEventLocks.get(term.address);
    term.created_ms = Date.now() - 9000;
    hc.setScreen(term.address, kimiMenu(op.cwd));
    runtime.applyTerminalSnapshot(term);
    await runtime.hcEventLocks.get(term.address);
    expect(keys).toEqual(['enter']);
    const replacement = await hc.terminalRun(params);
    daemon.store.updateOperatorSession(op.id, { hcAddress: replacement.address });
    hc.setScreen(term.address, kimiMenu(op.cwd));
    runtime.applyTerminalSnapshot(term);
    await runtime.hcEventLocks.get(term.address);
    expect(keys).toEqual(['enter']);
    expect(daemon.store.getOperatorSession(op.id)?.hcAddress).toBe(replacement.address);
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('startup probes retry a transient RPC failure and cannot rearm after stop during a read', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-retry-')));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome: home,
    localHomeDir: home,
    hc,
    enableBackgroundLoops: true,
  });
  const runtime = daemon as unknown as {
    scheduleStartupTrustProbe(
      target: { kind: 'node'; missionId: string; nodeId: string },
      address: string,
    ): void;
    startupProbes: Map<string, unknown>;
    hcEventLocks: Map<string, Promise<void>>;
  };
  const term = await hc.terminalRun({
    cwd: home,
    argv: ['kimi'],
    labels: { 'muho.managed': '1', 'muho.node': 'k', 'muho.mission': 'lab' },
  });
  term.foreground = { name: 'kimi', pid: 22 };
  daemon.store.createMission(
    MissionFileSchema.parse({
      mission: { id: 'lab', name: 'Lab' },
      nodes: [
        {
          id: 'k',
          parent: null,
          workspace: { path: home },
          hc: { machine: 'local', space: 'lab', tag: 'k', address: term.address },
          agent: { client: 'kimi', role: 'dev' },
        },
      ],
    }),
  );
  let calls = 0;
  let start!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => {
    start = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  hc.terminalGet = async () => {
    if (++calls === 1) throw new Error('offline');
    return term;
  };
  hc.terminalRead = async () => {
    start();
    await gate;
    return kimiMenu(home);
  };
  const keys: string[] = [];
  (hc as HcClient).terminalKeys = async (_, sent) => {
    keys.push(...sent);
  };
  runtime.scheduleStartupTrustProbe({ kind: 'node', missionId: 'lab', nodeId: 'k' }, term.address);
  await reading;
  const pending = runtime.hcEventLocks.get(term.address);
  await daemon.stop();
  release();
  await pending;
  expect(calls).toBe(2);
  expect(runtime.startupProbes.size).toBe(0);
  expect(keys).toEqual([]);
  rmSync(home, { recursive: true, force: true });
}, 8000);

test('last identity RPC changing the menu suppresses Enter, and Loading cannot confirm success', async () => {
  for (const change of [true, false]) {
    const { hc, term, scope, sent, confirmer } = await trustFixture('kimi', kimiMenu('/work'));
    let gets = 0;
    hc.terminalGet = async () => {
      if (++gets === 2 && change) hc.setScreen(term.address, 'Overwrite?\n❯ Yes');
      return term;
    };
    hc.terminalRead = async () => term.screen ?? '';
    (hc as HcClient).terminalKeys = async (address, keys) => {
      sent.push(...keys);
      hc.setScreen(address, 'Loading…');
    };
    expect(await confirmer.tryConfirm(hc, term, scope)).toBeNull();
    expect(sent).toEqual(change ? [] : ['enter']);
  }
});

test('a takeover and a new launch both invalidate the registered node probe', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'muho-takeover-')));
  const hc = new MockHcClient();
  const daemon = new MuhoDaemon({
    muhoHome: home,
    localHomeDir: home,
    hc,
    enableBackgroundLoops: false,
  });
  const term = await hc.terminalRun({
    cwd: home,
    argv: ['kimi'],
    labels: { 'muho.managed': '1', 'muho.node': 'k', 'muho.mission': 'lab' },
  });
  term.foreground = { name: 'kimi', pid: 22 };
  const runtime = daemon as unknown as {
    scheduleStartupTrustProbe(
      target: { kind: 'node'; missionId: string; nodeId: string },
      address: string,
    ): void;
    tryAutoConfirmNodeTrust(m: string, n: string, t: typeof term): Promise<boolean>;
  };
  const sent: string[] = [];
  (hc as HcClient).terminalKeys = async (_, keys) => {
    sent.push(...keys);
  };
  try {
    daemon.store.createMission(
      MissionFileSchema.parse({
        mission: { id: 'lab', name: 'Lab' },
        nodes: [
          {
            id: 'k',
            parent: null,
            workspace: { path: home },
            hc: { machine: 'local', space: 'lab', tag: 'k', address: term.address },
            agent: { client: 'kimi', role: 'dev' },
          },
        ],
      }),
    );
    hc.setScreen(term.address, kimiMenu(home));
    runtime.scheduleStartupTrustProbe(
      { kind: 'node', missionId: 'lab', nodeId: 'k' },
      term.address,
    );
    const hold = await daemon.delivery.setDeliveryHold('lab', 'k', null);
    expect(await runtime.tryAutoConfirmNodeTrust('lab', 'k', term)).toBe(false);
    await daemon.delivery.setDeliveryHold('lab', 'k', hold);
    daemon.bindings.beginLaunch(daemon.store.getNodeRow('lab', 'k')!, crypto.randomUUID());
    expect(await runtime.tryAutoConfirmNodeTrust('lab', 'k', term)).toBe(false);
    const snapshots = daemon as unknown as {
      cancelStartupTrustProbe(address: string): void;
      applyTerminalSnapshot(t: typeof term): void;
      startupProbes: Map<string, unknown>;
    };
    snapshots.cancelStartupTrustProbe(term.address);
    term.created_ms = Date.now() - 9000;
    snapshots.applyTerminalSnapshot(term);
    expect(snapshots.startupProbes.has(term.address)).toBe(false);
    expect(sent).toEqual([]);
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
