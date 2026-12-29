import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import type { HarnessClient } from '@muho/shared';
import {
  buildHarnessUpdateCommand,
  detectInstallMethod,
  extractSemverFromOutput,
  HARNESS_CLIENTS,
  type HarnessUpdateCheckResult,
  HarnessUpdateService,
  type LocalHarnessProbe,
  MuhoDaemon,
} from '../src/index.ts';

const tempDirs: string[] = [];
const daemons: MuhoDaemon[] = [];

function createTempMuhoHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'muho-harness-upd-'));
  tempDirs.push(dir);
  return dir;
}

function makeProbes(
  overrides: Partial<Record<HarnessClient, Partial<LocalHarnessProbe>>> = {},
): Record<HarnessClient, LocalHarnessProbe> {
  const base = {} as Record<HarnessClient, LocalHarnessProbe>;
  for (const client of HARNESS_CLIENTS) {
    base[client] = {
      client,
      installed: false,
      binaryPath: null,
      resolvedPath: null,
      installMethod: 'unknown',
      currentVersion: null,
      rawVersionOutput: null,
      ...(overrides[client] ?? {}),
    };
  }
  return base;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) await d.stop().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Local Harness version parsing & install-method detection', () => {
  test('extractSemverFromOutput parses CLI outputs, GitHub tags, and ANSI sequences', () => {
    expect(extractSemverFromOutput('codex-cli 0.177.4\n')).toBe('0.177.4');
    expect(extractSemverFromOutput('2.1.340 (Claude Code)')).toBe('2.1.340');
    expect(extractSemverFromOutput('1.5.30')).toBe('1.5.30');
    expect(extractSemverFromOutput('rust-v0.177.4')).toBe('0.177.4');
    expect(extractSemverFromOutput('v2.5.1-beta.2')).toBe('2.5.1-beta.2');
    expect(extractSemverFromOutput('\x1b[32m2.9.0\x1b[0m')).toBe('2.9.0');
    expect(extractSemverFromOutput('omp/19.8.15\n')).toBe('19.8.15');
    expect(extractSemverFromOutput('not a version')).toBeNull();
    expect(extractSemverFromOutput(null)).toBeNull();
  });

  test('detectInstallMethod classifies npm, homebrew, bun, pnpm, uv, and native paths', () => {
    expect(
      detectInstallMethod(
        'codex',
        '/Users/u/.nvm/versions/node/v24.21.0/bin/codex',
        '/Users/u/.nvm/versions/node/v24.21.0/lib/node_modules/@openai/codex/bin/codex.js',
      ),
    ).toBe('npm');
    expect(
      detectInstallMethod(
        'claude',
        '/Users/u/.local/bin/claude',
        '/Users/u/.local/share/claude/versions/2.1.340',
      ),
    ).toBe('native');
    expect(
      detectInstallMethod('codex', '/opt/homebrew/bin/codex', '/opt/homebrew/Cellar/codex/0.177.4/bin/codex'),
    ).toBe('homebrew');
    expect(
      detectInstallMethod('pi', '/Users/u/.bun/bin/pi', '/Users/u/.bun/install/global/node_modules/@mariozechner/pi-coding-agent/dist/cli.js'),
    ).toBe('bun');
    expect(
      detectInstallMethod('kimi', '/Users/u/.kimi-code/bin/kimi', '/Users/u/.kimi-code/bin/kimi'),
    ).toBe('native');
    expect(
      detectInstallMethod('kimi', '/Users/u/.local/bin/kimi', '/Users/u/.local/share/uv/tools/kimi-cli/bin/kimi'),
    ).toBe('uv');
    expect(
      detectInstallMethod('omp', '/Users/u/.bun/bin/omp', '/Users/u/.bun/install/global/node_modules/@oh-my-pi/pi-coding-agent/bin/omp'),
    ).toBe('bun');
    expect(
      detectInstallMethod('omp', '/Users/u/.omp/bin/omp', '/Users/u/.omp/bin/omp'),
    ).toBe('native');
    expect(
      detectInstallMethod('omp', '/opt/homebrew/bin/omp', '/opt/homebrew/Cellar/omp/17.2.0/bin/omp'),
    ).toBe('homebrew');
    expect(
      detectInstallMethod(
        'mcode',
        '/Users/u/.minimax-code/bin/mcode',
        '/Users/u/.minimax-code/bin/mcode',
      ),
    ).toBe('native');
    expect(
      detectInstallMethod(
        'mcode',
        '/Users/u/.nvm/versions/node/v24.21.0/bin/mcode',
        '/Users/u/.nvm/versions/node/v24.21.0/lib/node_modules/@minimax-ai/code/dist/cli.js',
      ),
    ).toBe('npm');
  });

  test('buildHarnessUpdateCommand maps install methods accurately across all 8 harnesses', () => {
    expect(buildHarnessUpdateCommand('codex', 'npm')).toBe('npm install -g @openai/codex@latest');
    expect(buildHarnessUpdateCommand('codex', 'homebrew')).toBe('brew upgrade codex');
    expect(buildHarnessUpdateCommand('codex', 'native')).toBe('codex update');
    expect(buildHarnessUpdateCommand('claude', 'native')).toBe('claude update');
    expect(buildHarnessUpdateCommand('claude', 'npm')).toBe(
      'npm install -g @anthropic-ai/claude-code@latest',
    );
    expect(buildHarnessUpdateCommand('agy', 'native')).toBe('agy update');
    expect(buildHarnessUpdateCommand('kimi', 'native')).toBe('kimi upgrade --yes');
    expect(buildHarnessUpdateCommand('kimi', 'uv')).toBe('uv tool upgrade kimi-cli');
    expect(buildHarnessUpdateCommand('pi', 'npm')).toBe(
      'npm install -g @mariozechner/pi-coding-agent@latest',
    );
    expect(buildHarnessUpdateCommand('opencode', 'npm', '/node_modules/@opencode/cli/bin/opencode', '2.5.0')).toBe(
      'npm install -g @opencode/cli@latest',
    );
    expect(buildHarnessUpdateCommand('opencode', 'npm', '/node_modules/opencode-ai/bin/opencode', '1.19.6')).toBe(
      'npm install -g opencode-ai@latest',
    );
    expect(buildHarnessUpdateCommand('omp', 'bun')).toBe(
      'bun install -g @oh-my-pi/pi-coding-agent@latest',
    );
    expect(buildHarnessUpdateCommand('omp', 'npm')).toBe(
      'npm install -g @oh-my-pi/pi-coding-agent@latest',
    );
    expect(buildHarnessUpdateCommand('omp', 'homebrew')).toBe(
      'brew upgrade can1357/tap/omp || brew upgrade omp',
    );
    expect(buildHarnessUpdateCommand('omp', 'native')).toBe('omp update');
    expect(buildHarnessUpdateCommand('mcode', 'native')).toBe(
      'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash',
    );
    expect(buildHarnessUpdateCommand('mcode', 'npm')).toBe('npm install -g @minimax-ai/code@latest');
    expect(buildHarnessUpdateCommand('mcode', 'pnpm')).toBe('pnpm add -g @minimax-ai/code@latest');
    expect(buildHarnessUpdateCommand('mcode', 'bun')).toBe('bun install -g @minimax-ai/code@latest');
  });
});

describe('HarnessUpdateService caching & Daemon stale-node refresh lifecycle', () => {
  test('checks npm/github upstream versions, caches to disk, and respects force refresh', async () => {
    const muhoHome = createTempMuhoHome();
    let fetchCount = 0;
    const mockFetch = (async (input: string | URL | Request) => {
      fetchCount += 1;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('@openai/codex')) {
        return new Response(JSON.stringify({ version: '0.177.4' }), { status: 200 });
      }
      if (url.includes('@anthropic-ai/claude-code')) {
        return new Response(JSON.stringify({ version: '2.1.347' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const svc = new HarnessUpdateService({
      muhoHome,
      fetchFn: mockFetch,
      probeLocalHarnessesFn: async () =>
        makeProbes({
          codex: {
            installed: true,
            binaryPath: '/usr/local/bin/codex',
            resolvedPath: '/usr/local/lib/node_modules/@openai/codex/bin/codex.js',
            installMethod: 'npm',
            currentVersion: '0.177.3',
          },
          claude: {
            installed: true,
            binaryPath: '/Users/u/.local/bin/claude',
            resolvedPath: '/Users/u/.local/share/claude/versions/2.1.347',
            installMethod: 'native',
            currentVersion: '2.1.347',
          },
          agy: {
            installed: true,
            binaryPath: '/Users/u/.local/bin/agy',
            resolvedPath: '/Users/u/.local/bin/agy',
            installMethod: 'native',
            currentVersion: '1.5.30',
          },
        }),
    });

    const first = await svc.checkForUpdates({ force: false });
    expect(first.updateAvailableCount).toBe(1);
    const codex = first.harnesses.find((h) => h.client === 'codex');
    const claude = first.harnesses.find((h) => h.client === 'claude');
    const agy = first.harnesses.find((h) => h.client === 'agy');
    expect(codex?.updateAvailable).toBe(true);
    expect(codex?.currentVersion).toBe('0.177.3');
    expect(codex?.latestVersion).toBe('0.177.4');
    expect(claude?.updateAvailable).toBe(false);
    expect(agy?.versionCheckSource).toBe('self_managed');
    expect(fetchCount).toBe(2);

    // Second call without force uses disk/memory cache (0 new fetches)
    await svc.checkForUpdates({ force: false });
    expect(fetchCount).toBe(2);

    // Force bypasses upstream cache
    await svc.checkForUpdates({ force: true });
    expect(fetchCount).toBe(4);
  });

  test('tracks running node harness versions, flags stale nodes after update, and refreshes them via API', async () => {
    const muhoHome = createTempMuhoHome();
    const hc = new MockHcClient();
    let installedCodexVersion = '0.177.3';
    const ranCommands: string[] = [];

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('@openai/codex')) {
        return new Response(JSON.stringify({ version: '0.177.4' }), { status: 200 });
      }
      return new Response(JSON.stringify({ version: '1.0.0' }), { status: 200 });
    }) as typeof fetch;

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      enableBackgroundLoops: false,
      updateFetchFn: mockFetch,
      harnessProbeFn: async () =>
        makeProbes({
          codex: {
            installed: true,
            binaryPath: '/Users/u/.nvm/bin/codex',
            resolvedPath: '/Users/u/.nvm/lib/node_modules/@openai/codex/bin/codex.js',
            installMethod: 'npm',
            currentVersion: installedCodexVersion,
          },
        }),
      harnessUpdateCmdFn: async (cmd, client) => {
        ranCommands.push(`${client}:${cmd}`);
        if (client === 'codex') {
          installedCodexVersion = '0.177.4';
        }
        return { ok: true, exitCode: 0, stdout: 'added 1 package\n', stderr: '', timedOut: false };
      },
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const authHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    // Warm local versions and create a mission + local Codex node (launched at 0.177.3)
    await daemon.harnessUpdater.probeLocalHarnesses({ force: true });

    const createRes = await fetch(`${info.url}/api/ui/missions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mission: {
          version: 1,
          mission: { id: 'upd-demo', name: 'Update Demo', background: 'Harness upgrade test' },
          nodes: [
            {
              id: 'worker-idle',
              parent: null,
              hc: { machine: 'local', space: 'upd-demo', tag: 'worker-idle', address: null },
              workspace: { path: muhoHome, isolation: 'none' },
              agent: { client: 'codex', session_id: null, role: 'idle worker' },
            },
            {
              id: 'worker-busy',
              parent: null,
              hc: { machine: 'local', space: 'upd-demo', tag: 'worker-busy', address: null },
              workspace: { path: muhoHome, isolation: 'none' },
              agent: { client: 'codex', session_id: null, role: 'busy worker' },
            },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(201);

    // Reconcile to spawn both live local nodes at 0.177.3
    const recRes = await fetch(`${info.url}/api/ui/missions/upd-demo/reconcile?dry_run=false`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(recRes.status).toBe(200);

    // Mark worker-busy as 'working' in MockHcClient so we test skipping working nodes during batch refresh
    const busyRow = daemon.store.getNodeRow('upd-demo', 'worker-busy');
    expect(busyRow?.hcAddress).toBeTruthy();
    if (busyRow?.hcAddress) {
      hc.setTerminalStatus(busyRow.hcAddress, { state: 'working', kind: null, msg: 'running' });
    }

    // Node token must be forbidden on /api/ui/system/harnesses/*
    const nodeToken = daemon.auth.issueNodeToken('upd-demo', 'worker-idle');
    const forbidden = await fetch(`${info.url}/api/ui/system/harnesses/check`, {
      headers: { Authorization: `Bearer ${nodeToken}` },
    });
    expect(forbidden.status).toBe(403);

    // 1. Before update: codex shows updateAvailable=true, 0 stale nodes
    const checkBefore = (await (
      await fetch(`${info.url}/api/ui/system/harnesses/check?force=1`, {
        headers: { Authorization: `Bearer ${info.token}` },
      })
    ).json()) as HarnessUpdateCheckResult;
    const codexBefore = checkBefore.harnesses.find((h) => h.client === 'codex');
    expect(codexBefore?.currentVersion).toBe('0.177.3');
    expect(codexBefore?.latestVersion).toBe('0.177.4');
    expect(codexBefore?.updateAvailable).toBe(true);
    expect(codexBefore?.runningNodeCount).toBe(2);
    expect(codexBefore?.staleNodes.length).toBe(0);

    // 2. Trigger local codex update -> upgrades to 0.177.4 and flags both live nodes as stale!
    const updRes = await fetch(`${info.url}/api/ui/system/harnesses/codex/update`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(updRes.status).toBe(200);
    const updBody = (await updRes.json()) as {
      ok: boolean;
      previousVersion: string | null;
      currentVersion: string | null;
      updated: boolean;
      entry: { staleNodes: Array<{ nodeId: string; runningVersion: string; installedVersion: string }> };
    };
    expect(updBody.ok).toBe(true);
    expect(updBody.previousVersion).toBe('0.177.3');
    expect(updBody.currentVersion).toBe('0.177.4');
    expect(updBody.updated).toBe(true);
    expect(updBody.entry.staleNodes.length).toBe(2);
    expect(ranCommands).toContain('codex:npm install -g @openai/codex@latest');

    // 3. Mission detail API reports harness_version_stale=true on both live local nodes
    const detailBeforeRefresh = (await (
      await fetch(`${info.url}/api/ui/missions/upd-demo`, {
        headers: { Authorization: `Bearer ${info.token}` },
      })
    ).json()) as {
      nodes: Array<{
        id: string;
        harness_version: string | null;
        installed_harness_version: string | null;
        harness_version_stale: boolean;
      }>;
    };
    const idleNodeBefore = detailBeforeRefresh.nodes.find((n) => n.id === 'worker-idle');
    expect(idleNodeBefore?.harness_version).toBe('0.177.3');
    expect(idleNodeBefore?.installed_harness_version).toBe('0.177.4');
    expect(idleNodeBefore?.harness_version_stale).toBe(true);

    // 4. Batch refresh (includeWorking=false) refreshes idle node and safely skips busy node
    const refreshRes = await fetch(`${info.url}/api/ui/system/harnesses/codex/refresh-nodes`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ includeWorking: false }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshBody = (await refreshRes.json()) as {
      ok: boolean;
      refreshed: number;
      skippedWorkingCount: number;
    };
    expect(refreshBody.ok).toBe(true);
    expect(refreshBody.refreshed).toBe(1);
    expect(refreshBody.skippedWorkingCount).toBe(1);

    // 5. After refresh: worker-idle is now on 0.177.4 (not stale), worker-busy still stale on 0.177.3
    const detailAfterRefresh = (await (
      await fetch(`${info.url}/api/ui/missions/upd-demo`, {
        headers: { Authorization: `Bearer ${info.token}` },
      })
    ).json()) as {
      nodes: Array<{
        id: string;
        harness_version: string | null;
        installed_harness_version: string | null;
        harness_version_stale: boolean;
      }>;
    };
    const idleNodeAfter = detailAfterRefresh.nodes.find((n) => n.id === 'worker-idle');
    const busyNodeAfter = detailAfterRefresh.nodes.find((n) => n.id === 'worker-busy');
    expect(idleNodeAfter?.harness_version).toBe('0.177.4');
    expect(idleNodeAfter?.harness_version_stale).toBe(false);
    expect(busyNodeAfter?.harness_version).toBe('0.177.3');
    expect(busyNodeAfter?.harness_version_stale).toBe(true);
  });
});
