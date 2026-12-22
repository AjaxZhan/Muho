import { MockHcClient } from '@muho/hc-client';
import { authorize, liveAgent } from './requirement-fixture.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MissionFileSchema, patchMissionMetaInYaml } from '@muho/shared';
import {
  KanbanCycleError,
  MuhoDaemon,
  MissionStore,
  ModelCatalogService,
  openMuhoDatabase,
} from '../src/index.ts';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'muho-m1-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ADR-0007 M1 foundation: schemas, ModelCatalog, Mission Edit/Delete, Kanban DAG', () => {
  test('patchMissionMetaInYaml preserves comments and writes scheduler & recovery blocks separately', () => {
    const yaml = `# Mission top comment
version: 1
mission:
  id: demo-m1
  name: "Initial Name"
  background: "Initial bg"
nodes: []
`;
    const updated = patchMissionMetaInYaml(yaml, {
      name: 'Renamed Mission',
      background: 'Updated background',
      knowledge: [{ name: 'Spec', location: 'shared/spec.md' }],
      scheduler: { enabled: true, max_concurrent_nodes: 4, max_rework_rounds: 3 },
      recovery: { auto_resume: true, max_attempts: 5 },
    });
    expect(updated).toContain('# Mission top comment');
    expect(updated).toContain('Renamed Mission');
    expect(updated).toContain('scheduler:');
    expect(updated).toContain('recovery:');
    expect(updated).toContain('auto_resume: true');
  });

  test('ModelCatalogService manages global models.yaml without storing provider credentials', () => {
    const home = makeTmpDir();
    const catalog = new ModelCatalogService(home);
    const initial = catalog.ensureCatalog();
    expect(initial.models.length).toBeGreaterThanOrEqual(3);

    catalog.upsertModel({
      id: 'agy-deep',
      client: 'agy',
      model_name: 'gemini-4-neon',
      effort: 'high',
      description: '复杂架构设计与跨模块重构',
    });
    const list = catalog.listModels();
    const added = list.find((m) => m.id === 'agy-deep');
    expect(added).toBeDefined();
    expect(added?.description).toBe('复杂架构设计与跨模块重构');

    const del = catalog.deleteModel('agy-deep');
    expect(del.deleted).toBe(true);
    expect(catalog.listModels().some((m) => m.id === 'agy-deep')).toBe(false);
  });

  test('MissionStore supports updateMissionMeta and safe deleteMission (soft-trash vs purge)', () => {
    const home = makeTmpDir();
    const dbHandle = openMuhoDatabase(join(home, 'muho.db'));
    const store = new MissionStore({ muhoHome: home, db: dbHandle.db });

    const missionFile = MissionFileSchema.parse({
      version: 1,
      mission: { id: 'm-edit', name: 'Original', background: 'Bg 1' },
      nodes: [],
    });
    store.createMission(missionFile);

    const updated = store.updateMissionMeta('m-edit', {
      name: 'Edited Name',
      background: 'Bg 2',
      scheduler: { enabled: true, max_concurrent_nodes: 2 },
      recovery: { auto_resume: true, max_attempts: 4 },
    });
    expect(updated.mission.name).toBe('Edited Name');
    expect(updated.scheduler?.enabled).toBe(true);
    expect(updated.recovery?.auto_resume).toBe(true);
    expect(store.getMissionRow('m-edit')?.name).toBe('Edited Name');

    // Global skill contains Kanban Card Authoring Spec
    expect(store.readGlobalSkillMd()).toContain('Kanban Card Authoring Spec');

    // Safe delete moves control directory into .trash by default
    const del = store.deleteMission('m-edit');
    expect(del.deleted).toBe(true);
    expect(del.trashPath).not.toBeNull();
    expect(existsSync(del.trashPath as string)).toBe(true);
    expect(store.getMissionRow('m-edit')).toBeUndefined();

    // Purge delete physically removes control dir
    store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-purge', name: 'Purge Me', background: '' },
        nodes: [],
      }),
    );
    const rootBefore = store.missionRoot('m-purge');
    const delPurge = store.deleteMission('m-purge', { purgeFiles: true });
    expect(delPurge.deleted).toBe(true);
    expect(delPurge.trashPath).toBeNull();
    expect(existsSync(rootBefore)).toBe(false);

    dbHandle.close();
  });

  test('KanbanService persists extended scheduling fields, enforces DAG acyclicity, and finds reusable downstream cards', async () => {
    const home = makeTmpDir();
    const hc = new MockHcClient();
    const daemon = new MuhoDaemon({ muhoHome: home, hc, enableBackgroundLoops: false });
    const { store, kanban } = daemon;
    store.createMission(
      MissionFileSchema.parse({
        version: 1,
        mission: { id: 'm-kb', name: 'Kanban Mission', background: '' },
        nodes: [],
      }),
    );
    await liveAgent(daemon, hc, 'm-kb', 'auditor');
    const boardSchema = kanban.ensureKanbanLayout('m-kb');
    expect(boardSchema.columns).toEqual(['backlog', 'todo', 'running', 'review', 'done']);

    const c1 = await kanban.upsertCard('m-kb', {
      id: 'KB-01',
      title: 'Implement schema',
      status: 'todo',
      complexity: 'medium',
      t_machine: 'local',
      t_workspace: '/work/repo',
      acceptance_type: 'review_agent',
      acceptance_criteria: 'bun test passes',
      lifecycle: 'ephemeral',
    });
    expect(c1.complexity).toBe('medium');
    expect(c1.acceptance_type).toBe('review_agent');
    expect(c1.lifecycle).toBe('ephemeral');

    const c2 = await kanban.upsertCard('m-kb', {
      id: 'KB-02',
      title: 'Wire daemon API',
      status: 'todo',
      complexity: 'low',
      t_machine: 'local',
      t_workspace: '/work/repo',
      depends_on: ['KB-01'],
      acceptance_type: 'dispatcher_quick',
      lifecycle: 'ephemeral',
    });
    expect(c2.depends_on).toEqual(['KB-01']);

    // Cycle detection: KB-01 -> KB-02 -> KB-01 must throw KanbanCycleError
    await expect(kanban.upsertCard('m-kb', { id: 'KB-01', depends_on: ['KB-02'] })).rejects.toThrow(
      KanbanCycleError,
    );

    expect(kanban.listReadyTodoCards('m-kb')).toEqual([]);
    expect(kanban.findReusableDownstreamCards('m-kb', 'KB-01')).toEqual([]);
    authorize(daemon, 'm-kb', 'KB-01');
    authorize(daemon, 'm-kb', 'KB-02');
    // Ready todo cards: only KB-01 is ready before KB-01 is done
    expect(kanban.listReadyTodoCards('m-kb').map((c) => c.id)).toEqual(['KB-01']);

    // Reusable downstream cards when KB-01 completes
    await kanban.upsertCard('m-kb', { id: 'KB-01', status: 'done' });
    const reusable = kanban.findReusableDownstreamCards('m-kb', 'KB-01', 'local', '/work/repo');
    expect(reusable.map((c) => c.id)).toEqual(['KB-02']);

    // Incompatible workspace should NOT match for reuse
    expect(kanban.findReusableDownstreamCards('m-kb', 'KB-01', 'gpu1', '/other')).toEqual([]);

    // Verify 1-Card-1-File YAML contains new fields
    const yamlContent = readFileSync(
      join(store.missionSharedDir('m-kb'), 'kanban', 'cards', 'KB-01.yaml'),
      'utf8',
    );
    expect(yamlContent).toContain('acceptance_type: review_agent');

    await daemon.stop();
  });
});
