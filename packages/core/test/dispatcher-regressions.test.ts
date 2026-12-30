import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import {
  buildManagedLabels,
  computeReconcilePlan,
  evaluatePreToolUseCommand,
  MuhoDaemon,
} from '../src/index.ts';

const cleanupDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Dispatcher trajectory regressions: reuse node_id, local hooks/session mirror, PreToolUse daemon.json guard', () => {
  it('spawns a fresh Pure Terminal even when a stale finished hc terminal carries the same muho.node label, and strips labels on delete', async () => {
    const muhoHome = makeTmp('muho-reg-spawn-');
    const workspaceDir = makeTmp('muho-reg-ws-');
    const localHome = makeTmp('muho-reg-home-');

    const hc = new MockHcClient({
      machines: [{ name: 'local', state: 'connected' }],
      terminals: [
        // Simulate legacy finished terminal `t68` left behind with stale muho.node=dev-stack
        {
          address: 't68',
          name: 'dev-stack',
          cwd: workspaceDir,
          state: 'finished',
          status: null,
          turn: 0,
          parent: null,
          labels: {
            'muho.managed': '1',
            'muho.mission': 'spaceg-dev',
            'muho.node': 'dev-stack',
            'muho.space': 'spaceg-dev',
            'muho.tag': 'dev-stack',
          },
          keep: true,
          notify: false,
          exit_code: 1,
          reason: 'killed',
        },
      ],
    });

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      localHomeDir: localHome,
    });
    const info = await daemon.start(0);

    try {
      daemon.store.createMission({
        version: 1,
        mission: {
          id: 'spaceg-dev',
          name: 'SpaceG',
          background: 'Test',
          knowledge: [],
        },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            lifecycle: 'normal',
            ownership: 'managed',
            hc: { machine: 'local', space: 'spaceg-dev', tag: 'dispatcher', address: null },
            workspace: { path: muhoHome, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'Dispatcher' },
          },
        ],
        shared: { dir: 'shared' },
      });

      const nodeToken = daemon.auth.issueNodeToken('spaceg-dev', 'dispatcher');
      const spawnRes = await fetch(`${info.url}/api/agent/spawn-terminal`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nodeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          node_id: 'dev-stack',
          machine: 'local',
          workspace: workspaceDir,
          cmd: 'pnpm dev',
        }),
      });
      expect(spawnRes.status).toBe(201);
      const spawnJson = (await spawnRes.json()) as {
        node: { id: string; hcAddress: string | null; reconcileState: string };
      };
      expect(spawnJson.node.id).toBe('dev-stack');
      expect(spawnJson.node.hcAddress).toBeTruthy();
      expect(spawnJson.node.hcAddress).not.toBe('t68');
      expect(spawnJson.node.reconcileState).toBe('synced');

      const spawnedAddr = spawnJson.node.hcAddress ?? '';
      expect(spawnedAddr.length).toBeGreaterThan(0);

      // Delete the node with kill_terminal=true and confirm muho.* labels are stripped from the killed terminal
      const delRes = await fetch(
        `${info.url}/api/ui/missions/spaceg-dev/nodes/dev-stack?kill_terminal=true`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${info.token}` },
        },
      );
      expect(delRes.status).toBe(200);
      const killedTerm = await hc.terminalGet(spawnedAddr);
      expect(killedTerm.state).toBe('finished');
      expect(killedTerm.labels['muho.node']).toBeUndefined();
      expect(killedTerm.labels['muho.mission']).toBeUndefined();
    } finally {
      await daemon.stop();
    }
  });

  it('still classifies a previously-addressed exited node as stopped (preserving safe Reconcile)', () => {
    const existingStoppedNode = {
      id: 'dev-stack',
      description: 'Terminal: pnpm dev',
      parent: 'dispatcher',
      node_role: 'normal' as const,
      lifecycle: 'normal' as const,
      ownership: 'managed' as const,
      hc: { machine: 'local', space: 'spaceg-dev', tag: 'dev-stack', address: 't68' },
      workspace: { path: '/tmp/ws', isolation: 'none' as const },
      agent: null,
      cmd: 'pnpm dev',
    };
    const plan = computeReconcilePlan(
      'spaceg-dev',
      [existingStoppedNode],
      [
        {
          address: 't68',
          name: 'dev-stack',
          cwd: '/tmp/ws',
          state: 'finished',
          status: null,
          turn: 0,
          parent: null,
          labels: buildManagedLabels('spaceg-dev', existingStoppedNode),
          keep: true,
          notify: false,
          exit_code: 1,
          reason: 'exited',
        },
      ],
      [],
    );
    expect(plan[0].state).toBe('stopped');
  });

  it('provisions local Codex hooks on launch and refreshes a confirmed session_id + resumed rollout_path into mission.yaml and sessions/', async () => {
    const muhoHome = makeTmp('muho-reg-sess-');
    const localHome = makeTmp('muho-reg-sess-home-');
    const missionCwd = join(muhoHome, 'missions', 'spaceg-dev');
    const fakeRolloutPath = join(localHome, 'rollout-new-session.jsonl');
    writeFileSync(
      fakeRolloutPath,
      `${[
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'user_message', message: 'restart dev-stack' },
        }),
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'agent_message', message: 'dev-stack is running on t7y' },
        }),
      ].join('\n')}\n`,
    );

    // Pre-seed user hook to verify non-destructive merge
    mkdirSync(join(localHome, '.codex'), { recursive: true });
    writeFileSync(
      join(localHome, '.codex', 'hooks.json'),
      JSON.stringify({
        customKey: true,
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }] },
      }),
    );

    const hc = new MockHcClient({
      machines: [{ name: 'local', state: 'connected' }],
    });
    // Return new Codex session & rollout from state_5.sqlite fallback discovery
    hc.execHandler = (params) => {
      if (params.argv?.[0] === 'python3') {
        return {
          code: 0,
          signal: null,
          stdout: Buffer.from(
            JSON.stringify({
              sessionId: '01a25b1d-6d02-7d81-bb35-bf3b4a155f62',
              logPath: fakeRolloutPath,
            }),
          ).toString('base64'),
          stderr: '',
          truncated: false,
          timed_out: false,
          ms: 2,
        };
      }
      return {
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        truncated: false,
        timed_out: false,
        ms: 1,
      };
    };
    // Back fileRead with actual local file content for the fake rollout path
    const origRead = hc.fileRead.bind(hc);
    hc.fileRead = async (params) => {
      if (params.path === fakeRolloutPath) {
        const allLines = readFileSync(fakeRolloutPath, 'utf8').split('\n').filter(Boolean);
        const offset = params.offset ?? 1;
        const limit = params.limit ?? allLines.length;
        const slice = allLines.slice(offset - 1, offset - 1 + limit);
        return {
          text: slice.join('\n'),
          first: offset,
          last: offset + slice.length - 1,
          lines: allLines.length,
        };
      }
      return origRead(params);
    };

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
      localHomeDir: localHome,
    });
    const info = await daemon.start(0);

    try {
      daemon.store.createMission({
        version: 1,
        mission: {
          id: 'spaceg-dev',
          name: 'SpaceG',
          background: 'Test',
          knowledge: [],
        },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            lifecycle: 'normal',
            ownership: 'managed',
            hc: { machine: 'local', space: 'spaceg-dev', tag: 'dispatcher', address: null },
            workspace: { path: missionCwd, isolation: 'none' },
            agent: {
              client: 'codex',
              session_id: '01a25ad6-0ed7-7d71-9f54-4b4da1415866', // stale old ID
              role: 'Dispatcher',
            },
          },
        ],
        shared: { dir: 'shared' },
      });

      // Reconcile launches local codex node -> must install token-gated hooks into localHome/.codex/hooks.json
      const recRes = await fetch(`${info.url}/api/ui/missions/spaceg-dev/reconcile?dry_run=false`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${info.token}` },
      });
      expect(recRes.status).toBe(200);
      const mergedHooks = JSON.parse(
        readFileSync(join(localHome, '.codex', 'hooks.json'), 'utf8'),
      ) as {
        customKey?: boolean;
        hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
      };
      expect(mergedHooks.customKey).toBe(true);
      expect(
        mergedHooks.hooks?.SessionStart?.some((e) =>
          e.hooks?.some((h) => h.command?.includes('_hook session-start')),
        ),
      ).toBe(true);
      expect(
        mergedHooks.hooks?.PreToolUse?.some((e) =>
          e.hooks?.some((h) => h.command?.includes('_hook pre-tool-use')),
        ),
      ).toBe(true);

      // The resumed foreground ID is authoritative. Discovery can fill its missing path.
      const row = daemon.store.getNodeRow('spaceg-dev', 'dispatcher')!;
      await daemon.bindings.observe(row, row.sessionLaunchId, {
        session_id: '01a25b1d-6d02-7d81-bb35-bf3b4a155f62', source: 'resume',
      });
      const sessRes = await fetch(
        `${info.url}/api/ui/missions/spaceg-dev/nodes/dispatcher/session?tail=10`,
        { headers: { Authorization: `Bearer ${info.token}` } },
      );
      expect(sessRes.status).toBe(200);
      const sessJson = (await sessRes.json()) as {
        sessionId: string;
        turns: Array<{ role: string; text: string }>;
      };
      expect(sessJson.sessionId).toBe('01a25b1d-6d02-7d81-bb35-bf3b4a155f62');
      expect(sessJson.turns.some((t) => t.text.includes('dev-stack is running on t7y'))).toBe(true);

      const updatedYaml = daemon.store.readMissionYaml('spaceg-dev');
      expect(updatedYaml.nodes[0].agent?.session_id).toBe('01a25b1d-6d02-7d81-bb35-bf3b4a155f62');
      expect(
        existsSync(join(missionCwd, 'sessions', '01a25b1d-6d02-7d81-bb35-bf3b4a155f62.jsonl')),
      ).toBe(true);
    } finally {
      await daemon.stop();
    }
  });

  it('blocks managed nodes from reading $MUHO_HOME/daemon.json and auth.json in PreToolUse hook', () => {
    expect(evaluatePreToolUseCommand('cat ~/.muho/daemon.json').allowed).toBe(false);
    expect(
      evaluatePreToolUseCommand(
        'node -e \'JSON.parse(require("fs").readFileSync(process.env.HOME+"/.muho/daemon.json","utf8"))\'',
      ).allowed,
    ).toBe(false);
    expect(evaluatePreToolUseCommand('jq . "$MUHO_HOME/auth.json"').allowed).toBe(false);
    const braceExpr = '$' + '{MUHO_HOME}';
    expect(evaluatePreToolUseCommand(`cat ${braceExpr}/daemon.json`).allowed).toBe(false);

    // Safe commands remain allowed
    expect(evaluatePreToolUseCommand('muho context').allowed).toBe(true);
    expect(evaluatePreToolUseCommand('hc ls --json').allowed).toBe(true);
    expect(evaluatePreToolUseCommand('git status --short').allowed).toBe(true);
  });

  it('suppresses false-positive Child Watchdog finished alerts on intentional terminal restart while still alerting on unexpected crashes', async () => {
    const muhoHome = makeTmp('muho-reg-watchdog-');
    const workspaceDir = makeTmp('muho-reg-watchdog-ws-');
    const localHome = makeTmp('muho-reg-watchdog-home-');

    const hc = new MockHcClient({
      machines: [{ name: 'local', state: 'connected' }],
    });

    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: true,
      localHomeDir: localHome,
    });
    const info = await daemon.start(0);

    try {
      daemon.store.createMission({
        version: 1,
        mission: {
          id: 'spaceg-dev',
          name: 'SpaceG',
          background: 'Test watchdog restart suppression',
          knowledge: [],
        },
        nodes: [
          {
            id: 'dispatcher',
            description: 'Dispatcher',
            parent: null,
            node_role: 'dispatcher',
            lifecycle: 'normal',
            ownership: 'managed',
            hc: { machine: 'local', space: 'spaceg-dev', tag: 'dispatcher', address: null },
            workspace: { path: muhoHome, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'Dispatcher' },
          },
        ],
        shared: { dir: 'shared' },
      });

      const nodeToken = daemon.auth.issueNodeToken('spaceg-dev', 'dispatcher');

      // 1. Spawn Pure Terminal child `dev-stack`
      const spawnRes = await fetch(`${info.url}/api/agent/spawn-terminal`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nodeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          node_id: 'dev-stack',
          machine: 'local',
          workspace: workspaceDir,
          cmd: 'pnpm dev',
        }),
      });
      expect(spawnRes.status).toBe(201);
      const spawnJson = (await spawnRes.json()) as {
        node: { id: string; hcAddress: string | null };
      };
      const oldAddr = spawnJson.node.hcAddress ?? '';
      expect(oldAddr.length).toBeGreaterThan(0);

      // 2. Intentionally restart `dev-stack` via `muho terminal restart` endpoint
      const restartRes = await fetch(`${info.url}/api/agent/terminal/restart`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nodeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'dev-stack' }),
      });
      expect(restartRes.status).toBe(200);
      const restartJson = (await restartRes.json()) as { address: string };
      const newAddr = restartJson.address;
      expect(newAddr).toBeTruthy();
      expect(newAddr).not.toBe(oldAddr);

      // Wait briefly for any async hc event handlers to settle
      await new Promise((r) => setTimeout(r, 40));

      // Verify NO false-positive Child Watchdog finished message was queued for dispatcher
      const eventsAfterRestart = daemon.store.listEvents('spaceg-dev', 100);
      const watchdogAfterRestart = eventsAfterRestart.filter(
        (e) =>
          e.actorNode === 'system:watchdog' &&
          e.kind === 'message.queued' &&
          e.payloadJson.includes('entered terminal finished'),
      );
      expect(watchdogAfterRestart.length).toBe(0);

      // Node runtime row must remain synced on the new terminal address
      const devStackAfterRestart = daemon.store.getNodeRow('spaceg-dev', 'dev-stack');
      expect(devStackAfterRestart?.hcAddress).toBe(newAddr);
      expect(devStackAfterRestart?.reconcileState).toBe('synced');

      // 3. Simulate an unexpected crash on the active new terminal (outside Muho)
      await hc.terminalKill(newAddr);
      await new Promise((r) => setTimeout(r, 40));

      const eventsAfterCrash = daemon.store.listEvents('spaceg-dev', 100);
      const watchdogAfterCrash = eventsAfterCrash.filter(
        (e) =>
          e.actorNode === 'system:watchdog' &&
          e.kind === 'message.queued' &&
          e.payloadJson.includes('entered terminal finished'),
      );
      expect(watchdogAfterCrash.length).toBe(1);
    } finally {
      await daemon.stop();
    }
  });
});
