import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockHcClient } from '@muho/hc-client';
import { MissionFileSchema } from '@muho/shared';
import { MuhoDaemon } from '../src/daemon/server.ts';

describe('Mission node reordering API', () => {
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

  test('reorders nodes in mission.yaml, preserves omitted IDs, and returns updated order from GET /api/ui/missions/:id', async () => {
    const home = mkdtempSync(join(tmpdir(), 'muho-reorder-home-'));
    const ws = mkdtempSync(join(tmpdir(), 'muho-reorder-ws-'));
    tmpDirs.push(home, ws);

    const daemon = new MuhoDaemon({
      muhoHome: home,
      hc: new MockHcClient(),
      enableBackgroundLoops: false,
    });
    daemons.push(daemon);
    const info = await daemon.start(0);
    const headers = {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    };

    daemon.store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-ord', name: 'Order Test', background: '' },
        nodes: [
          {
            id: 'lead',
            description: 'Lead',
            parent: null,
            hc: { machine: 'local', space: 'm-ord', tag: 'lead', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'lead' },
          },
          {
            id: 'w1',
            description: 'Worker 1',
            parent: 'lead',
            hc: { machine: 'local', space: 'm-ord', tag: 'w1', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'w' },
          },
          {
            id: 'w2',
            description: 'Worker 2',
            parent: 'lead',
            hc: { machine: 'local', space: 'm-ord', tag: 'w2', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'w' },
          },
          {
            id: 'w3',
            description: 'Worker 3',
            parent: 'lead',
            hc: { machine: 'local', space: 'm-ord', tag: 'w3', address: null },
            workspace: { path: ws, isolation: 'none' },
            agent: { client: 'codex', session_id: null, role: 'w' },
          },
        ],
      }),
    );

    // Deliberately omit `w1` to verify no node can ever be dropped
    const res = await fetch(`${info.url}/api/ui/missions/m-ord/nodes/reorder`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ordered_ids: ['lead', 'w3', 'w2'] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; ordered_ids: string[] };
    expect(body.ordered_ids).toEqual(['lead', 'w3', 'w2', 'w1']);

    // Verify mission.yaml order
    expect(daemon.store.readMissionYaml('m-ord').nodes.map((n) => n.id)).toEqual([
      'lead',
      'w3',
      'w2',
      'w1',
    ]);

    // Verify GET /api/ui/missions/:id returns the reordered list
    const mRes = await fetch(`${info.url}/api/ui/missions/m-ord`, { headers });
    expect(mRes.status).toBe(200);
    const mJson = (await mRes.json()) as { nodes: Array<{ id: string }> };
    expect(mJson.nodes.map((n) => n.id)).toEqual(['lead', 'w3', 'w2', 'w1']);

    // Invalid payload returns 400
    const badRes = await fetch(`${info.url}/api/ui/missions/m-ord/nodes/reorder`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ordered_ids: 'not-an-array' }),
    });
    expect(badRes.status).toBe(400);
  });
});
