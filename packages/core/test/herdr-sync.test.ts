import { describe, expect, test } from 'bun:test';
import { MockHcClient } from '@muho/hc-client';
import { HerdrSpaceSyncService } from '../src/herdr-sync.ts';
import { reconcileMission } from '../src/reconciler.ts';

interface HerdrDocShape {
  spaces: Array<{
    id: string;
    name: string;
    folder: string;
    tabs: Array<{
      id: string;
      name: string;
      root: {
        id: string;
        type: string;
        children?: Array<{ id: string; type: string; content?: { terminal?: string } }>;
      };
    }>;
  }>;
}

describe('HerdrSpaceSyncService (hc-core herdr-app document sync)', () => {
  test('creates a named Space and Tabs in herdr-app doc, preserves existing Spaces, updates in-place on restart, and prunes on kill', async () => {
    const hc = new MockHcClient({
      machines: [{ name: 'gpu1', state: 'connected' }],
    });

    // Seed an existing unrelated Herdr Space
    await hc.docSet({
      name: 'herdr-app',
      version: 0,
      value: {
        spaces: [
          {
            id: 'sp_existing_1111',
            name: 'Muho 开发',
            folder: '/Users/dev/muho',
            tabs: [
              {
                id: 'tb_existing_1111',
                name: 'Muho Bun',
                root: {
                  id: 'tb_existing_1111',
                  type: 'row',
                  children: [{ id: 'p_existing_1111', type: 'block', content: { terminal: 't99' } }],
                },
              },
            ],
          },
        ],
      },
    });

    const sync = new HerdrSpaceSyncService(hc);

    // Spawn 2 nodes into a brand new Mission Space "spaceg-dev" via reconcileMission
    const rec = await reconcileMission({
      missionId: 'spaceg-dev',
      desiredNodes: [
        {
          id: 'dispatcher',
          description: 'Dispatcher',
          parent: null,
          hc: { machine: 'local', space: 'spaceg-dev', tag: 'dispatcher', address: null },
          workspace: { path: '/tmp/spaceg-dev', isolation: 'none' },
          agent: null,
          node_role: 'dispatcher',
          lifecycle: 'normal',
          ownership: 'managed',
        },
        {
          id: 'worker_fe',
          description: 'Frontend',
          parent: 'dispatcher',
          hc: { machine: 'local', space: 'spaceg-dev', tag: 'local-dev-frontend', address: null },
          workspace: { path: '/tmp/spaceg-dev/fe', isolation: 'none' },
          agent: null,
          node_role: 'normal',
          lifecycle: 'normal',
          ownership: 'managed',
        },
      ],
      hc,
      herdrSpaceByName: {},
      herdrSync: sync,
    });

    expect(rec.applied.length).toBe(2);
    const dispAddr = rec.updatedNodes.find((n) => n.id === 'dispatcher')!.hc.address!;
    const feAddr = rec.updatedNodes.find((n) => n.id === 'worker_fe')!.hc.address!;

    // Verify herdr-app document has BOTH the preserved existing space AND the new spaceg-dev space with 2 tabs
    const docAfterSpawn = (await hc.docGet({ name: 'herdr-app' })).value as HerdrDocShape;
    expect(docAfterSpawn.spaces.length).toBe(2);
    expect(docAfterSpawn.spaces[0].id).toBe('sp_existing_1111');
    const sgSpace = docAfterSpawn.spaces.find((s) => s.name === 'spaceg-dev')!;
    expect(sgSpace).toBeTruthy();
    expect(sgSpace.tabs.length).toBe(2);
    expect(sgSpace.tabs.map((t) => t.root.children?.[0]?.content?.terminal)).toEqual([
      dispAddr,
      feAddr,
    ]);
    expect(sgSpace.tabs.map((t) => t.name)).toEqual(['dispatcher', 'local-dev-frontend:worker_fe']);

    // Verify terminals received matching herdr.space and herdr.tab labels
    const dispTerm = await hc.terminalGet(dispAddr);
    expect(dispTerm.labels['herdr.space']).toBe(sgSpace.id);
    expect(dispTerm.labels['herdr.tab']).toBe(sgSpace.tabs[0].id);

    // Restart dispatcher (address changes dispAddr -> newDispAddr) updates tab IN PLACE without creating duplicate tab
    const newDisp = await hc.terminalRun({ cwd: '/tmp/spaceg-dev' });
    await sync.syncTerminalToHerdrSpace({
      machine: 'local',
      spaceName: 'spaceg-dev',
      existingSpaceId: sgSpace.id,
      tabName: 'dispatcher',
      cwd: '/tmp/spaceg-dev',
      address: newDisp.address,
      previousAddress: dispAddr,
    });
    const docAfterRestart = (await hc.docGet({ name: 'herdr-app' })).value as HerdrDocShape;
    const sgAfterRestart = docAfterRestart.spaces.find((s) => s.id === sgSpace.id)!;
    expect(sgAfterRestart.tabs.length).toBe(2);
    expect(sgAfterRestart.tabs[0].id).toBe(sgSpace.tabs[0].id);
    expect(sgAfterRestart.tabs[0].root.children?.[0]?.content?.terminal).toBe(newDisp.address);

    // Remote machine terminal strips "<machine>/" prefix inside that remote machine's herdr-app doc
    const remoteTerm = await hc.terminalRun({ on: 'gpu1', cwd: '/data/work' });
    await sync.syncTerminalToHerdrSpace({
      machine: 'gpu1',
      spaceName: 'spaceg-dev',
      tabName: 'gpu_worker',
      cwd: '/data/work',
      address: remoteTerm.address,
    });
    const remoteDoc = (await hc.docGet({ name: 'herdr-app', on: 'gpu1' })).value as HerdrDocShape;
    expect(remoteDoc.spaces.length).toBe(1);
    expect(remoteDoc.spaces[0].name).toBe('spaceg-dev');
    expect(remoteDoc.spaces[0].tabs[0].root.children?.[0]?.content?.terminal).toBe(
      remoteTerm.address.replace(/^gpu1\//, ''),
    );

    // Deleting both local nodes removes spaceg-dev cleanly while preserving unrelated existing Space
    await sync.removeTerminalFromHerdrSpace({ machine: 'local', address: newDisp.address });
    await sync.removeTerminalFromHerdrSpace({ machine: 'local', address: feAddr });
    const docAfterRemove = (await hc.docGet({ name: 'herdr-app' })).value as HerdrDocShape;
    expect(docAfterRemove.spaces.map((s) => s.id)).toEqual(['sp_existing_1111']);
  });
});
