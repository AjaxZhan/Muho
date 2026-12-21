import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HcTerminal } from '@muho/hc-client';
import { MockHcClient } from '@muho/hc-client';
import { detectNodeRunningApp, MuhoDaemon } from '../src/daemon/server.ts';

function makeTerm(overrides: Partial<HcTerminal>): HcTerminal {
  return {
    address: 't1',
    name: 'dev',
    cwd: '/tmp',
    state: 'live',
    status: null,
    turn: 0,
    parent: null,
    labels: {},
    keep: true,
    notify: false,
    exit_code: null,
    reason: null,
    ...overrides,
  };
}

function runGit(cwd: string, args: string[]) {
  const proc = Bun.spawnSync(['git', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Muho Test',
      GIT_AUTHOR_EMAIL: 'test@muho.local',
      GIT_COMMITTER_NAME: 'Muho Test',
      GIT_COMMITTER_EMAIL: 'test@muho.local',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${proc.stderr.toString()}`);
  }
}

describe('Sidebar enhancements: running app detection & git sync status', () => {
  test('detectNodeRunningApp resolves agent clients, foreground apps, cmd fallbacks, and plain shells', () => {
    expect(detectNodeRunningApp({ agentClient: 'agy' })).toBe('agy');
    expect(detectNodeRunningApp({ agentClient: 'codex' })).toBe('codex');

    expect(
      detectNodeRunningApp({
        live: makeTerm({
          foreground: { name: 'bun', argv: ['bun', 'run', 'dev'], cwd: '/app', pid: 10 },
        }),
      }),
    ).toBe('bun');

    expect(
      detectNodeRunningApp({
        live: makeTerm({
          foreground: {
            name: 'node',
            argv: ['node', '/usr/local/bin/codex', '--full-auto'],
            cwd: '/app',
            pid: 11,
          },
        }),
      }),
    ).toBe('codex');

    expect(
      detectNodeRunningApp({
        live: makeTerm({
          foreground: {
            name: 'python3.12',
            argv: ['python3.12', 'train.py'],
            cwd: '/app',
            pid: 12,
          },
        }),
      }),
    ).toBe('python');

    // Idle shell returns null so UI renders the default Terminal icon
    expect(
      detectNodeRunningApp({
        live: makeTerm({
          foreground: { name: '-zsh', argv: ['-zsh'], cwd: '/app', pid: 13 },
        }),
      }),
    ).toBeNull();

    // Pure terminal configured cmd fallback when stopped
    expect(detectNodeRunningApp({ cmd: 'PORT=3000 bun run dev' })).toBe('bun');

    // Shell-wrapped argv fallback
    expect(
      detectNodeRunningApp({
        live: makeTerm({
          state: 'finished',
          argv: ['/bin/zsh', '-lc', 'docker compose up'],
        }),
      }),
    ).toBe('docker');
  });

  test('GET /api/ui/git/sync-status reports local branch behind-remote count and ignores non-git dirs', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'muho-git-sync-'));
    const muhoHome = join(tmpRoot, 'muho-home');
    const bareRemote = join(tmpRoot, 'remote.git');
    const localRepo = join(tmpRoot, 'local-repo');
    const peerRepo = join(tmpRoot, 'peer-repo');
    const plainDir = join(tmpRoot, 'plain-dir');
    mkdirSync(muhoHome, { recursive: true });
    mkdirSync(bareRemote, { recursive: true });
    mkdirSync(plainDir, { recursive: true });

    runGit(bareRemote, ['init', '--bare', '-b', 'main']);
    runGit(tmpRoot, ['clone', bareRemote, localRepo]);
    writeFileSync(join(localRepo, 'README.md'), 'init\n');
    runGit(localRepo, ['add', 'README.md']);
    runGit(localRepo, ['commit', '-m', 'initial']);
    runGit(localRepo, ['push', '-u', 'origin', 'main']);

    // Clone peer and push 2 commits ahead of localRepo
    runGit(tmpRoot, ['clone', bareRemote, peerRepo]);
    writeFileSync(join(peerRepo, 'a.txt'), 'commit 1\n');
    runGit(peerRepo, ['add', 'a.txt']);
    runGit(peerRepo, ['commit', '-m', 'remote commit 1']);
    writeFileSync(join(peerRepo, 'b.txt'), 'commit 2\n');
    runGit(peerRepo, ['add', 'b.txt']);
    runGit(peerRepo, ['commit', '-m', 'remote commit 2']);
    runGit(peerRepo, ['push', 'origin', 'main']);

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    try {
      const headers = {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      };

      const createRes = await fetch(`${info.url}/api/ui/missions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: {
              id: 'git-sync-test',
              name: 'Git Sync Test',
              background: 'Sidebar test',
            },
            nodes: [
              {
                id: 'dev',
                parent: null,
                hc: { machine: 'local', space: 'git-sync-test', tag: 'dev', address: null },
                workspace: { path: localRepo, isolation: 'none' },
                agent: { client: 'codex', session_id: null, role: 'Developer' },
              },
              {
                id: 'plain',
                parent: 'dev',
                hc: { machine: 'local', space: 'git-sync-test', tag: 'plain', address: null },
                workspace: { path: plainDir, isolation: 'none' },
                agent: null,
                cmd: 'bun run dev',
              },
            ],
          },
        }),
      });
      expect(createRes.status).toBe(201);

      // Verify missions snapshot includes running_app
      const missionsRes = await fetch(`${info.url}/api/ui/missions`, { headers });
      expect(missionsRes.status).toBe(200);
      const missionsJson = (await missionsRes.json()) as {
        missions: Array<{
          mission: { id: string };
          nodes: Array<{ id: string; running_app?: string | null }>;
        }>;
      };
      const snap = missionsJson.missions.find((m) => m.mission.id === 'git-sync-test');
      expect(snap?.nodes.find((n) => n.id === 'dev')?.running_app).toBe('codex');
      expect(snap?.nodes.find((n) => n.id === 'plain')?.running_app).toBe('bun');

      // Before fetch, local remote-tracking ref is still at 0 behind
      const beforeRes = await fetch(`${info.url}/api/ui/git/sync-status?mission=git-sync-test`, {
        headers,
      });
      expect(beforeRes.status).toBe(200);
      const beforeJson = (await beforeRes.json()) as {
        byNode: Record<string, { behind: number; ahead: number; branch: string; upstream: string }>;
        byMission: Record<string, { behind: number; ahead: number; nodeId: string }>;
      };
      expect(beforeJson.byNode['git-sync-test:dev']?.behind).toBe(0);
      expect(beforeJson.byNode['git-sync-test:plain']).toBeUndefined();

      // With fetch=1, daemon fetches origin and reports behind: 2
      const afterRes = await fetch(
        `${info.url}/api/ui/git/sync-status?mission=git-sync-test&fetch=1`,
        { headers },
      );
      expect(afterRes.status).toBe(200);
      const afterJson = (await afterRes.json()) as {
        byNode: Record<string, { behind: number; ahead: number; branch: string; upstream: string }>;
        byMission: Record<string, { behind: number; ahead: number; nodeId: string }>;
      };
      expect(afterJson.byNode['git-sync-test:dev']?.branch).toBe('main');
      expect(afterJson.byNode['git-sync-test:dev']?.upstream).toBe('origin/main');
      expect(afterJson.byNode['git-sync-test:dev']?.behind).toBe(2);
      expect(afterJson.byNode['git-sync-test:dev']?.ahead).toBe(0);
      expect(afterJson.byMission['git-sync-test']?.behind).toBe(2);
      expect(afterJson.byMission['git-sync-test']?.nodeId).toBe('dev');
    } finally {
      await daemon.stop();
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('remote deploy counts distinguish cached refs, successful fetches and offline machines', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-deploy-sync-'));
    const hc = new MockHcClient({ machines: [{ name: 'prod', state: 'connected' }] });
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    try {
      const info = await daemon.start(0);
      const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
      const created = await fetch(`${info.url}/api/ui/missions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mission: {
            version: 1,
            mission: { id: 'release', name: 'Release', background: '' },
            nodes: ['prod', 'local'].map((machine) => ({
              id: machine === 'prod' ? 'deploy' : 'dev',
              parent: null,
              hc: { machine, space: 'release', tag: machine, address: null },
              workspace: { path: home, isolation: 'none' },
              agent: null,
            })),
          },
        }),
      });
      expect(created.status).toBe(201);
      let fetchCode = 128;
      hc.execHandler = ({ argv }) => {
        const fetching = argv?.[2]?.includes('git fetch');
        const output = fetching
          ? ''
          : 'GIT=1\nROOT=/srv/app\nBRANCH=release\nUPSTREAM=origin/main\nAB=0\t649\n';
        return {
          code: fetching ? fetchCode : 0,
          signal: null,
          truncated: false,
          timed_out: false,
          stdout: Buffer.from(output).toString('base64'),
          stderr: '',
          ms: 1,
        };
      };
      const refresh = async () => {
        const res = await fetch(`${info.url}/api/ui/git/sync-status?mission=release&fetch=1`, {
          headers,
        });
        const data = (await res.json()) as {
          byNode: Record<
            string,
            { fetchedAt: number | null; behind: number; fetchFailed: boolean }
          >;
        };
        expect(data.byNode['release:dev']).toBeUndefined();
        return data.byNode['release:deploy'];
      };
      expect(await refresh()).toMatchObject({
        repoRoot: '/srv/app',
        behind: 649,
        fetchedAt: null,
        fetchFailed: true,
      });
      fetchCode = 0;
      const fresh = await refresh();
      expect(fresh?.fetchedAt).toBeGreaterThan(0);
      expect(fresh?.fetchFailed).toBe(false);
      fetchCode = 128;
      expect(await refresh()).toMatchObject({ fetchedAt: fresh?.fetchedAt, fetchFailed: true });
      await hc.machineRm('prod');
      expect(await refresh()).toBeUndefined();
    } finally {
      await daemon.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
