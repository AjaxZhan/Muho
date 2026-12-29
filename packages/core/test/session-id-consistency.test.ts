import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, and } from 'drizzle-orm';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import * as schema from '../src/db/schema.ts';
import { MuhoDaemon } from '../src/daemon/server.ts';

describe('session_id consistency between SQLite and mission.yaml', () => {
  const tmpDirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      await daemons.pop()?.stop();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('launches in the configured workspace after edits and repairs stale cwd records', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-workspace-'));
    const project = mkdtempSync(join(tmpdir(), 'project with spaces-'));
    tmpDirs.push(home, project);
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const missionUrl = `${info.url}/api/ui/missions/workspace`;
    const nodeUrl = `${missionUrl}/nodes/dev`;
    const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
    daemon.store.createMission(
      MissionFileSchema.parse({
        mission: { id: 'workspace', name: 'Workspace' },
        nodes: [
          {
            id: 'dev',
            parent: null,
            hc: { machine: 'local', space: 'workspace', tag: 'dev' },
            workspace: { path: home },
            agent: { client: 'codex', role: 'dev', session_id: 'original' },
          },
        ],
      }),
    );
    const current = () => daemon.store.getNodeRow('workspace', 'dev')!;
    const expectLaunch = async (path: string) => {
      const row = current();
      expect((await hc.terminalGet(row.hcAddress!)).cwd).toBe(path);
      expect(row.effectiveWorkspacePath).toBe(path);
      const argv = hc.getTerminalArgv(row.hcAddress!)!;
      expect(argv[argv.indexOf('--cd') + 1]).toBe(path);
    };
    const edit = (path: string, restart: boolean) =>
      fetch(nodeUrl, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ workspace: { path }, restart }),
      });
    const reconcile = () =>
      fetch(`${missionUrl}/reconcile?respawn_stopped=true`, {
        method: 'POST',
        headers,
      });
    expect((await reconcile()).status).toBe(200);
    const originalAddress = current().hcAddress;
    const saved = await edit(project, false);
    expect(await saved.json()).toMatchObject({ restarted: false, needsRestart: true });
    expect(current().hcAddress).toBe(originalAddress);
    expect(current().effectiveWorkspacePath).toBe(project);

    for (const fresh of [false, true]) {
      // Older Servers saved the new path but kept the previous Mission directory in SQLite.
      daemon.store.patchNodeRuntime('workspace', 'dev', { effectiveWorkspacePath: home });
      const response = await fetch(`${nodeUrl}/resume`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ fresh }),
      });
      expect(response.status).toBe(200);
      expect(current().sessionId).toBe(fresh ? null : 'original');
      await expectLaunch(project);
    }

    expect((await edit(home, true)).status).toBe(200);
    await expectLaunch(home);
    daemon.store.patchNodeRuntime('workspace', 'dev', { effectiveWorkspacePath: project });
    await hc.terminalKill(current().hcAddress!);
    expect((await reconcile()).status).toBe(200);
    await expectLaunch(home);
  });

  test('session-start hook syncs new /new session_id into both SQLite & mission.yaml, clears stale rolloutPath, and resume prefers SQLite over stale YAML pin', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-sess-sync-home-'));
    const ws = mkdtempSync(join(tmpdir(), 'muho-sess-sync-ws-'));
    tmpDirs.push(home, ws);

    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc,
      enableBackgroundLoops: false,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const uiHeaders = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-sess', name: 'Session Sync Test', background: '' },
        nodes: [
          {
            id: 'dev',
            description: 'Dev node',
            parent: null,
            hc: { machine: 'local', space: 'm-sess', tag: 'dev', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: 'sess-old-yaml', role: 'dev' },
          },
        ],
      }),
    );

    // Seed SQLite with an old rolloutPath linked to `sess-old-yaml`
    daemon.store.patchNodeRuntime('m-sess', 'dev', { rolloutPath: '/tmp/old-rollout.jsonl' });

    // 1) Simulate `/new` triggering SessionStart hook WITHOUT transcript_path
    const nodeToken = daemon.auth.issueNodeToken('m-sess', 'dev');
    const hookRes = await fetch(`${info.url}/api/agent/hook/session-start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${nodeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ session_id: 'sess-new-hook' }),
    });
    expect(hookRes.status).toBe(200);

    const rowAfterHook = daemon.store.getNodeRow('m-sess', 'dev');
    expect(rowAfterHook?.sessionId).toBe('sess-new-hook');
    expect(rowAfterHook?.rolloutPath).toBeNull();
    expect(daemon.store.readMissionYaml('m-sess').nodes[0]?.agent?.session_id).toBe('sess-new-hook');

    // 2) Simulate SQLite drifting ahead of a stale YAML pin (e.g. external YAML snapshot)
    daemon.store.db
      .update(schema.nodes)
      .set({ sessionId: 'sess-newer-sqlite' })
      .where(and(eq(schema.nodes.missionId, 'm-sess'), eq(schema.nodes.id, 'dev')))
      .run();
    expect(daemon.store.readMissionYaml('m-sess').nodes[0]?.agent?.session_id).toBe('sess-new-hook');

    const resumeRes = await fetch(`${info.url}/api/ui/missions/m-sess/nodes/dev/resume`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ fresh: false }),
    });
    expect(resumeRes.status).toBe(200);
    const resumeJson = (await resumeRes.json()) as { session_id: string | null };
    expect(resumeJson.session_id).toBe('sess-newer-sqlite');
    expect(daemon.store.readMissionYaml('m-sess').nodes[0]?.agent?.session_id).toBe(
      'sess-newer-sqlite',
    );
    expect(daemon.store.getNodeRow('m-sess', 'dev')?.sessionId).toBe('sess-newer-sqlite');

    // 3) Fresh restart clears session_id in both SQLite and mission.yaml
    const freshRes = await fetch(`${info.url}/api/ui/missions/m-sess/nodes/dev/resume`, {
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ fresh: true }),
    });
    expect(freshRes.status).toBe(200);
    expect(daemon.store.getNodeRow('m-sess', 'dev')?.sessionId).toBeNull();
    expect(daemon.store.readMissionYaml('m-sess').nodes[0]?.agent?.session_id).toBeNull();
  });
});
