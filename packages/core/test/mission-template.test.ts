import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon } from '../src/daemon/server.ts';

const LEGACY_YAML = `# Keep user top comment verbatim
version: 1
mission:
  id: legacy-proj
  name: Legacy Project
  background: "Existing mission before KB-118"
nodes: []
shared:
  dir: shared
`;

describe('KB-118 Mission template persistence, conflict validation, incremental sync & restart', () => {
  const dirs: string[] = [];
  const daemons: MuhoDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      await daemons.pop()?.stop();
    }
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function boot(muhoHome: string) {
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({
      muhoHome,
      hc,
      port: 0,
      enableBackgroundLoops: false,
    });
    const info = await daemon.start(0);
    daemons.push(daemon);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };
    const api = (path: string, method = 'GET', body?: unknown) =>
      fetch(`${info.url}/api/ui/${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    return { daemon, info, api };
  }

  test('reads legacy mission.yaml without rewriting, validates duplicates, updates with comments, syncs incrementally, and survives restart', async () => {
    const muhoHome = mkdtempSync(join(tmpdir(), 'muho-kb118-'));
    dirs.push(muhoHome);

    let srv = await boot(muhoHome);

    // 1) Legacy YAML without `template` reads as 'general' and stays untouched on disk
    srv.daemon.store.createMission(
      MissionFileSchema.parse({ version: 1, mission: { id: 'legacy-proj', name: 'Legacy Project' } }),
      { rawYaml: LEGACY_YAML },
    );
    const legacyYamlPath = srv.daemon.store.missionYamlPath('legacy-proj');
    expect(readFileSync(legacyYamlPath, 'utf8')).toBe(LEGACY_YAML);

    const legacyDetail = (await (await srv.api('missions/legacy-proj')).json()) as {
      mission: { id: string; template: string };
    };
    expect(legacyDetail.mission.template).toBe('general');
    // Read-only detail & list requests must NOT rewrite legacy mission.yaml
    await srv.api('missions');
    await srv.api('missions?sync=');
    expect(readFileSync(legacyYamlPath, 'utf8')).toBe(LEGACY_YAML);

    // 2) Create unbound research Mission with Chinese name, background, and reference knowledge
    const createResearchRes = await srv.api('missions', 'POST', {
      mission: {
        version: 1,
        mission: {
          id: 'icse-2027',
          name: 'ICSE 2027 论文修订',
          template: 'research',
          background: '补齐消融实验并修订正文',
          knowledge: [{ name: '审稿意见', location: 'shared/reviews.md' }],
        },
        nodes: [],
        shared: { dir: 'shared' },
      },
    });
    expect(createResearchRes.status).toBe(201);
    const createdResearch = (await createResearchRes.json()) as {
      mission: { id: string; name: string; template: string; background: string; knowledge: Array<{ name: string; location: string }> };
      nodes: unknown[];
    };
    expect(createdResearch.mission).toMatchObject({
      id: 'icse-2027',
      name: 'ICSE 2027 论文修订',
      template: 'research',
      background: '补齐消融实验并修订正文',
      knowledge: [{ name: '审稿意见', location: 'shared/reviews.md' }],
    });
    expect(createdResearch.nodes).toEqual([]);

    // 3) Create default general Mission (omitting template)
    const createGeneralRes = await srv.api('missions', 'POST', {
      mission: {
        version: 1,
        mission: {
          id: 'release-plan',
          name: '下一版发布计划',
          background: '准备发版清单',
        },
        nodes: [],
        shared: { dir: 'shared' },
      },
    });
    expect(createGeneralRes.status).toBe(201);
    const createdGeneral = (await createGeneralRes.json()) as {
      mission: { id: string; name: string; template: string };
    };
    expect(createdGeneral.mission.template).toBe('general');

    // 4) Duplicate ID on POST /api/ui/missions must fail with 409 conflict
    const dupRes = await srv.api('missions', 'POST', {
      mission: {
        version: 1,
        mission: { id: 'icse-2027', name: '重复创建', template: 'general' },
        nodes: [],
        shared: { dir: 'shared' },
      },
    });
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { error: { kind: string } }).error.kind).toBe('conflict');

    // Invalid template on PATCH returns 400
    const badPatch = await srv.api('missions/icse-2027', 'PATCH', { template: 'lab-v9' });
    expect(badPatch.status).toBe(400);

    // 5) Incremental sync baseline, no-op poll, and delta after PATCH
    const sync1 = (await (await srv.api('missions?sync=')).json()) as {
      changes: Array<{ cursor: string; patch: { mission?: { id: string; template: string } } } | null>;
    };
    expect(sync1.changes).toHaveLength(3);
    const cursors1 = sync1.changes.map((c) => c?.cursor ?? '').join(',');

    const syncNoop = (await (await srv.api(`missions?sync=${cursors1}`)).json()) as {
      changes: Array<unknown>;
    };
    expect(syncNoop.changes).toEqual([null, null, null]);

    // Edit legacy-proj template to research and confirm YAML comments survive
    const patchLegacyRes = await srv.api('missions/legacy-proj', 'PATCH', {
      template: 'research',
      name: 'Legacy 科研转换',
    });
    expect(patchLegacyRes.status).toBe(200);
    const patchedLegacyYaml = readFileSync(legacyYamlPath, 'utf8');
    expect(patchedLegacyYaml).toContain('# Keep user top comment verbatim');
    expect(patchedLegacyYaml).toContain('template: research');

    // Incremental sync must emit patch for legacy-proj with updated template
    const sync2 = (await (await srv.api(`missions?sync=${cursors1}`)).json()) as {
      changes: Array<{ cursor: string; patch: { mission?: { id: string; name: string; template: string } } } | null>;
    };
    const legacyIdx = sync1.changes.findIndex((c) => c?.patch.mission?.id === 'legacy-proj');
    expect(legacyIdx).toBeGreaterThanOrEqual(0);
    expect(sync2.changes[legacyIdx]?.patch.mission).toMatchObject({
      id: 'legacy-proj',
      name: 'Legacy 科研转换',
      template: 'research',
    });

    // Switch icse-2027 to general and back to research
    const toGeneral = (await (await srv.api('missions/icse-2027', 'PATCH', { template: 'general' })).json()) as {
      mission: { template: string };
    };
    expect(toGeneral.mission.template).toBe('general');
    const backResearch = (await (await srv.api('missions/icse-2027', 'PATCH', { template: 'research' })).json()) as {
      mission: { template: string };
    };
    expect(backResearch.mission.template).toBe('research');

    // 6) Restart Daemon and verify all templates persist across DB + YAML + sync
    await srv.daemon.stop();
    daemons.pop();

    srv = await boot(muhoHome);
    const afterList = (await (await srv.api('missions')).json()) as {
      missions: Array<{ mission: { id: string; name: string; template: string } }>;
    };
    const byId = new Map(afterList.missions.map((m) => [m.mission.id, m.mission]));
    expect(byId.get('legacy-proj')).toMatchObject({ name: 'Legacy 科研转换', template: 'research' });
    expect(byId.get('icse-2027')).toMatchObject({ name: 'ICSE 2027 论文修订', template: 'research' });
    expect(byId.get('release-plan')).toMatchObject({ name: '下一版发布计划', template: 'general' });

    // Stale pre-restart sync cursor returns fresh full snapshots with templates
    const postRestartSync = (await (await srv.api(`missions?sync=${cursors1}`)).json()) as {
      changes: Array<{ cursor: string; patch: { mission?: { id: string; template: string } } } | null>;
    };
    expect(postRestartSync.changes.every((c) => c !== null && Boolean(c.patch.mission?.template))).toBe(true);
  });
});
