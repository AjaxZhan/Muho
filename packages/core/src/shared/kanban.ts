import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  watch,
} from 'node:fs';
import { join } from 'node:path';
import {
  type CardAcceptanceType,
  type CardComplexity,
  type KanbanCard,
  KanbanCardSchema,
  type NodeLifecycle,
} from '@muho/shared';
import { and, eq } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import * as schema from '../db/schema.ts';
import { type MissionStore, sha256Hex, writeAtomicFile } from '../storage/mission-store.ts';
import { RequirementStore } from './requirements.ts';

export const KanbanFieldDefSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['text', 'enum']),
  values: z.array(z.string()).optional(),
  default: z.string().optional(),
});
export type KanbanFieldDef = z.infer<typeof KanbanFieldDefSchema>;

export const KanbanBoardSchemaDef = z.object({
  columns: z.array(z.string().min(1)).default(['backlog', 'todo', 'running', 'review', 'done']),
  fields: z.array(KanbanFieldDefSchema).default([]),
});
export type KanbanBoardSchema = z.infer<typeof KanbanBoardSchemaDef>;

export class KanbanConflictError extends Error {
  readonly kind = 'version_conflict' as const;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(cardId: string, expectedVersion: number, actualVersion: number) {
    super(
      `Kanban card "${cardId}" version conflict: expected ${expectedVersion}, actual ${actualVersion}`,
    );
    this.name = 'KanbanConflictError';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class KanbanCycleError extends Error {
  readonly kind = 'dependency_cycle' as const;
  readonly cardId: string;
  readonly cyclePath: string[];

  constructor(cardId: string, cyclePath: string[]) {
    super(`Kanban card "${cardId}" introduces a dependency cycle: ${cyclePath.join(' -> ')}`);
    this.name = 'KanbanCycleError';
    this.cardId = cardId;
    this.cyclePath = cyclePath;
  }
}

export interface KanbanUpsertInput {
  id?: string;
  title?: string;
  status?: string;
  priority?: 'P0' | 'P1' | 'P2';
  assignee_node?: string | null;
  complexity?: CardComplexity | null;
  t_machine?: string | null;
  t_workspace?: string | null;
  depends_on?: string[];
  acceptance_type?: CardAcceptanceType;
  acceptance_criteria?: string | string[] | null;
  lifecycle?: NodeLifecycle;
  rework_count?: number;
  fields?: Record<string, unknown>;
  artifacts?: string[];
  expectedVersion?: number;
  actorNode?: string;
}

export interface KanbanFilter {
  status?: string;
  assignee?: string;
  complexity?: CardComplexity;
  fields?: Record<string, string>;
}

/**
 * 1-Card-1-File concurrent Kanban engine (`shared/kanban/_schema.yaml` + `cards/<id>.yaml`)
 * backed by SQLite optimistic-lock index, per-(mission, card) async mutexes, and DAG cycle checks.
 * See docs/architecture/05-shared-and-kanban.md & ADR-0007.
 */
export class KanbanService {
  private readonly store: MissionStore;
  private readonly cardLocks = new Map<string, Promise<void>>();

  readonly requirements: RequirementStore;

  constructor(store: MissionStore) {
    this.requirements = new RequirementStore(store, (missionId, id) => this.getCard(missionId, id));
    this.store = store;
  }

  private kanbanDir(missionId: string): string {
    return join(this.store.missionSharedDir(missionId), 'kanban');
  }

  private cardsDir(missionId: string): string {
    return join(this.kanbanDir(missionId), 'cards');
  }

  private schemaPath(missionId: string): string {
    return join(this.kanbanDir(missionId), '_schema.yaml');
  }

  private cardPath(missionId: string, cardId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(cardId)) {
      throw new Error(`Invalid Kanban card ID: "${cardId}"`);
    }
    return join(this.cardsDir(missionId), `${cardId}.yaml`);
  }

  private async withCardLock<T>(key: string, fn: () => T): Promise<T> {
    const prev = this.cardLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.cardLocks.set(key, tail);
    await prev;
    try {
      return this.store.db.transaction(fn, { behavior: 'immediate' });
    } finally {
      release();
      if (this.cardLocks.get(key) === tail) {
        this.cardLocks.delete(key);
      }
    }
  }

  ensureKanbanLayout(missionId: string): KanbanBoardSchema {
    mkdirSync(this.cardsDir(missionId), { recursive: true });
    const sp = this.schemaPath(missionId);
    if (!existsSync(sp)) {
      const def = KanbanBoardSchemaDef.parse({});
      const hash = writeAtomicFile(sp, stringify(def));
      this.store.recordWrittenHash(sp, hash);
      return def;
    }
    return this.getSchema(missionId);
  }

  getSchema(missionId: string): KanbanBoardSchema {
    const sp = this.schemaPath(missionId);
    if (!existsSync(sp)) {
      return this.ensureKanbanLayout(missionId);
    }
    const raw = readFileSync(sp, 'utf8');
    return KanbanBoardSchemaDef.parse(parse(raw) ?? {});
  }

  addField(
    missionId: string,
    field: KanbanFieldDef,
    actorNode = 'operator:cli',
  ): KanbanBoardSchema {
    const parsedField = KanbanFieldDefSchema.parse(field);
    const current = this.getSchema(missionId);
    const filtered = current.fields.filter((f) => f.name !== parsedField.name);
    const updated: KanbanBoardSchema = {
      columns: current.columns,
      fields: [...filtered, parsedField],
    };
    const sp = this.schemaPath(missionId);
    const hash = writeAtomicFile(sp, stringify(updated));
    this.store.recordWrittenHash(sp, hash);

    this.store.appendEvent({
      missionId,
      actorNode,
      kind: 'kanban.schema_updated',
      payload: { field: parsedField },
    });
    return updated;
  }

  updateSchema(
    missionId: string,
    patch: Partial<KanbanBoardSchema>,
    actorNode = 'operator:cli',
  ): KanbanBoardSchema {
    const current = this.getSchema(missionId);
    const updated = KanbanBoardSchemaDef.parse({
      columns: patch.columns ?? current.columns,
      fields: patch.fields ?? current.fields,
    });
    const sp = this.schemaPath(missionId);
    const hash = writeAtomicFile(sp, stringify(updated));
    this.store.recordWrittenHash(sp, hash);

    this.store.appendEvent({
      missionId,
      actorNode,
      kind: 'kanban.schema_updated',
      payload: { columns: updated.columns, fieldCount: updated.fields.length },
    });
    return updated;
  }

  private rowToCard(row: typeof schema.kanbanCards.$inferSelect): KanbanCard {
    return KanbanCardSchema.parse({
      id: row.id,
      title: row.title,
      status: row.status,
      priority: row.priority,
      assignee_node: row.assigneeNode,
      complexity: row.complexity ?? null,
      t_machine: row.tMachine ?? null,
      t_workspace: row.tWorkspace ?? null,
      depends_on: JSON.parse(row.dependsOnJson || '[]'),
      acceptance_type: row.acceptanceType || 'dispatcher_quick',
      acceptance_criteria: row.acceptanceCriteria ?? null,
      lifecycle: row.lifecycle || 'ephemeral',
      rework_count: row.reworkCount ?? 0,
      fields: JSON.parse(row.fieldsJson || '{}'),
      artifacts: JSON.parse(row.artifactsJson || '[]'),
      version: row.version,
      updated_at: new Date(row.updatedAt).toISOString(),
    });
  }

  private nextCardId(missionId: string): string {
    const existing = this.store.db
      .select({ id: schema.kanbanCards.id })
      .from(schema.kanbanCards)
      .where(eq(schema.kanbanCards.missionId, missionId))
      .all();
    let maxNum = 0;
    for (const row of existing) {
      const m = /^KB-(\d+)$/.exec(row.id);
      if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
    return `KB-${String(maxNum + 1).padStart(2, '0')}`;
  }

  /**
   * Validates that setting `depends_on` on `cardId` does not introduce a cycle in the Mission DAG.
   */
  private assertNoDependencyCycle(missionId: string, cardId: string, newDeps: string[]): void {
    const uniqueDeps = Array.from(new Set(newDeps));
    if (uniqueDeps.includes(cardId)) {
      throw new KanbanCycleError(cardId, [cardId, cardId]);
    }
    if (uniqueDeps.length === 0) return;

    const allRows = this.store.db
      .select({ id: schema.kanbanCards.id, dependsOnJson: schema.kanbanCards.dependsOnJson })
      .from(schema.kanbanCards)
      .where(eq(schema.kanbanCards.missionId, missionId))
      .all();

    const graph = new Map<string, string[]>();
    for (const r of allRows) {
      graph.set(r.id, JSON.parse(r.dependsOnJson || '[]') as string[]);
    }
    graph.set(cardId, uniqueDeps);

    const visited = new Set<string>();
    const dfs = (curr: string, trail: string[]): void => {
      const deps = graph.get(curr) ?? [];
      for (const dep of deps) {
        if (dep === cardId) {
          throw new KanbanCycleError(cardId, [...trail, dep]);
        }
        if (!visited.has(dep)) {
          visited.add(dep);
          dfs(dep, [...trail, dep]);
        }
      }
    };
    dfs(cardId, [cardId]);
  }

  private withDefaults(card: KanbanCard, board: KanbanBoardSchema): KanbanCard {
    const fields = { ...card.fields };
    for (const f of board.fields) {
      if (fields[f.name] === undefined && f.default !== undefined) fields[f.name] = f.default;
    }
    return { ...card, fields };
  }

  listCards(missionId: string, filter?: KanbanFilter): KanbanCard[] {
    const boardSchema = this.getSchema(missionId);
    const rows = this.store.db
      .select()
      .from(schema.kanbanCards)
      .where(eq(schema.kanbanCards.missionId, missionId))
      .all();

    return rows
      .map((row) => this.withDefaults(this.rowToCard(row), boardSchema))
      .filter((card) => {
        if (filter?.status && card.status !== filter.status) return false;
        if (filter?.assignee && card.assignee_node !== filter.assignee) return false;
        if (filter?.complexity && card.complexity !== filter.complexity) return false;
        if (filter?.fields) {
          for (const [k, v] of Object.entries(filter.fields)) {
            if (String(card.fields[k] ?? '') !== v) return false;
          }
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  getCard(missionId: string, cardId: string): KanbanCard | null {
    const row = this.store.db
      .select()
      .from(schema.kanbanCards)
      .where(and(eq(schema.kanbanCards.missionId, missionId), eq(schema.kanbanCards.id, cardId)))
      .get();
    if (!row) return null;
    return this.withDefaults(this.rowToCard(row), this.getSchema(missionId));
  }

  /**
   * Returns `todo` cards whose `depends_on` prerequisites are all in `done` status,
   * ordered by priority (P0 -> P1 -> P2) then ID (ADR-0007 D3/D4).
   */
  listReadyTodoCards(missionId: string): KanbanCard[] {
    const all = this.listCards(missionId);
    const statusById = new Map(all.map((c) => [c.id, c.status]));
    const priorityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

    return all
      .filter((c) => {
        if (c.status !== 'todo') return false;
        return (
          c.depends_on.every((depId) => statusById.get(depId) === 'done') &&
          this.requirements.eligible(missionId, c)
        );
      })
      .sort((a, b) => {
        const pa = priorityRank[a.priority] ?? 1;
        const pb = priorityRank[b.priority] ?? 1;
        if (pa !== pb) return pa - pb;
        return a.id.localeCompare(b.id);
      });
  }

  /**
   * Finds unstarted downstream `todo` cards that depend on `completedCardId`, have all
   * dependencies satisfied, have current independent approval and have compatible
   * `t_machine` / `t_workspace` so an `ephemeral` node can be handed over instead of deleted.
   */
  findReusableDownstreamCards(
    missionId: string,
    completedCardId: string,
    nodeMachine?: string | null,
    nodeWorkspace?: string | null,
  ): KanbanCard[] {
    const all = this.listCards(missionId);
    const statusById = new Map(all.map((c) => [c.id, c.status]));
    if (statusById.get(completedCardId) !== 'done') return [];

    const completed = all.find((c) => c.id === completedCardId);
    const refMachine = nodeMachine ?? completed?.t_machine ?? null;
    const refWorkspace = nodeWorkspace ?? completed?.t_workspace ?? null;

    return all.filter((c) => {
      if (c.id === completedCardId) return false;
      if (c.status !== 'todo') return false;
      if (
        completed?.assignee_node &&
        ((c.assignee_node && c.assignee_node !== completed.assignee_node) ||
          this.requirements.get(missionId, c.id).reviewer === completed.assignee_node)
      )
        return false;
      if (!this.requirements.eligible(missionId, c)) return false;
      if (!c.depends_on.includes(completedCardId)) return false;
      if (!c.depends_on.every((depId) => statusById.get(depId) === 'done')) return false;
      if (c.t_machine && refMachine && c.t_machine !== refMachine) return false;
      if (c.t_workspace && refWorkspace && c.t_workspace !== refWorkspace) return false;
      return true;
    });
  }

  async upsertCard(
    missionId: string,
    input: KanbanUpsertInput,
    beforeUpdate?: () => void,
    afterUpdate?: (card: KanbanCard) => void,
  ): Promise<KanbanCard> {
    this.ensureKanbanLayout(missionId);
    const explicitId = input.id?.trim();
    if (explicitId) {
      // Validate cardId format BEFORE any lock or DB write
      this.cardPath(missionId, explicitId);
    }
    // Use per-mission allocation lock when auto-generating IDs to eliminate concurrent overwrite races
    const lockKey = explicitId ? `${missionId}:${explicitId}` : `${missionId}:__auto_id__`;

    return this.withCardLock(lockKey, () => {
      const cardId = explicitId || this.nextCardId(missionId);
      const filePath = this.cardPath(missionId, cardId);
      // Rework replaces the previous claim and enqueues the new message in this transaction.
      beforeUpdate?.();
      const existing = this.store.db
        .select()
        .from(schema.kanbanCards)
        .where(and(eq(schema.kanbanCards.missionId, missionId), eq(schema.kanbanCards.id, cardId)))
        .get();

      if (existing) {
        if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
          throw new KanbanConflictError(cardId, input.expectedVersion, existing.version);
        }
      } else if (input.expectedVersion !== undefined && input.expectedVersion !== 0) {
        throw new KanbanConflictError(cardId, input.expectedVersion, 0);
      }

      const existingFields = existing
        ? (JSON.parse(existing.fieldsJson || '{}') as Record<string, unknown>)
        : {};
      const existingArtifacts = existing
        ? (JSON.parse(existing.artifactsJson || '[]') as string[])
        : [];
      const existingDependsOn = existing
        ? (JSON.parse(existing.dependsOnJson || '[]') as string[])
        : [];

      const nextDependsOn =
        input.depends_on !== undefined
          ? Array.from(new Set(input.depends_on.map((d) => d.trim()).filter(Boolean)))
          : existingDependsOn;

      // Enforce DAG acyclicity on depends_on writes (ADR-0007 D4)
      this.assertNoDependencyCycle(missionId, cardId, nextDependsOn);

      const now = Date.now();
      const mergedArtifacts = input.artifacts
        ? Array.from(new Set([...existingArtifacts, ...input.artifacts]))
        : existingArtifacts;

      const card = KanbanCardSchema.parse({
        id: cardId,
        title: input.title ?? existing?.title ?? cardId,
        status:
          input.status ??
          existing?.status ??
          (input.actorNode && this.store.getNodeRow(missionId, input.actorNode)
            ? 'backlog'
            : 'todo'),
        priority: input.priority ?? existing?.priority ?? 'P1',
        assignee_node:
          input.assignee_node !== undefined
            ? input.assignee_node
            : (existing?.assigneeNode ?? null),
        complexity:
          input.complexity !== undefined ? input.complexity : (existing?.complexity ?? null),
        t_machine: input.t_machine !== undefined ? input.t_machine : (existing?.tMachine ?? null),
        t_workspace:
          input.t_workspace !== undefined ? input.t_workspace : (existing?.tWorkspace ?? null),
        depends_on: nextDependsOn,
        acceptance_type: input.acceptance_type ?? existing?.acceptanceType ?? 'dispatcher_quick',
        acceptance_criteria:
          input.acceptance_criteria !== undefined
            ? input.acceptance_criteria
            : (existing?.acceptanceCriteria ?? null),
        lifecycle: input.lifecycle ?? existing?.lifecycle ?? 'ephemeral',
        rework_count:
          input.rework_count !== undefined ? input.rework_count : (existing?.reworkCount ?? 0),
        fields: input.fields ? { ...existingFields, ...input.fields } : existingFields,
        artifacts: mergedArtifacts,
        version: existing ? existing.version + 1 : 1,
        updated_at: new Date(now).toISOString(),
      });

      const yaml = stringify(card);
      const requirementJson = this.requirements.next(
        this.withDefaults(card, this.getSchema(missionId)),
        sha256Hex(yaml),
        existing,
        input.actorNode ?? 'system',
      );
      this.store.db
        .insert(schema.kanbanCards)
        .values({
          id: card.id,
          requirementJson,
          missionId,
          title: card.title,
          status: card.status,
          priority: card.priority,
          assigneeNode: card.assignee_node,
          complexity: card.complexity,
          tMachine: card.t_machine,
          tWorkspace: card.t_workspace,
          dependsOnJson: JSON.stringify(card.depends_on),
          acceptanceType: card.acceptance_type,
          acceptanceCriteria: card.acceptance_criteria,
          lifecycle: card.lifecycle,
          reworkCount: card.rework_count,
          fieldsJson: JSON.stringify(card.fields),
          artifactsJson: JSON.stringify(card.artifacts),
          version: card.version,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.kanbanCards.missionId, schema.kanbanCards.id],
          set: {
            requirementJson,
            title: card.title,
            status: card.status,
            priority: card.priority,
            assigneeNode: card.assignee_node,
            complexity: card.complexity,
            tMachine: card.t_machine,
            tWorkspace: card.t_workspace,
            dependsOnJson: JSON.stringify(card.depends_on),
            acceptanceType: card.acceptance_type,
            acceptanceCriteria: card.acceptance_criteria,
            lifecycle: card.lifecycle,
            reworkCount: card.rework_count,
            fieldsJson: JSON.stringify(card.fields),
            artifactsJson: JSON.stringify(card.artifacts),
            version: card.version,
            updatedAt: now,
          },
        })
        .run();

      // Claim validation reads the new YAML digest inside the same transaction.
      // Restore the mirror too if the post-write claim fails and SQLite rolls back.
      const priorYaml = afterUpdate && existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
      const hash = writeAtomicFile(filePath, yaml);
      this.store.recordWrittenHash(filePath, hash);

      this.store.appendEvent({
        missionId,
        actorNode: input.actorNode ?? 'system',
        kind: existing ? 'kanban.card_updated' : 'kanban.card_created',
        payload: {
          cardId: card.id,
          status: card.status,
          assignee: card.assignee_node,
          complexity: card.complexity,
          acceptanceType: card.acceptance_type,
          lifecycle: card.lifecycle,
          dependsOn: card.depends_on,
          version: card.version,
        },
      });

      try {
        afterUpdate?.(card);
      } catch (error) {
        if (priorYaml === null) unlinkSync(filePath);
        else this.store.recordWrittenHash(filePath, writeAtomicFile(filePath, priorYaml));
        throw error;
      }
      return card;
    });
  }

  async deleteCard(
    missionId: string,
    cardId: string,
    actorNode = 'operator:cli',
  ): Promise<boolean> {
    return this.withCardLock(`${missionId}:${cardId}`, () => {
      const existing = this.getCard(missionId, cardId);
      if (!existing) return false;
      const state = this.requirements.get(missionId, cardId);
      if (state.claim) this.requirements.cancelPending(state.claim);
      this.requirements.closeQuestion(missionId, state);
      this.store.db
        .delete(schema.kanbanCards)
        .where(and(eq(schema.kanbanCards.missionId, missionId), eq(schema.kanbanCards.id, cardId)))
        .run();

      const fp = this.cardPath(missionId, cardId);
      if (existsSync(fp)) unlinkSync(fp);

      this.store.appendEvent({
        missionId,
        actorNode,
        kind: 'kanban.card_deleted',
        payload: { cardId },
      });
      return true;
    });
  }

  /**
   * Reloads externally hand-edited `shared/kanban/cards/*.yaml` files into SQLite,
   * skipping files whose SHA-256 matches `lastWrittenHash` to avoid self-write loops.
   */
  syncFromDisk(missionId: string): { synced: string[] } {
    const dir = this.cardsDir(missionId);
    if (!existsSync(dir)) return { synced: [] };

    const synced: string[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.yaml') || name.startsWith('.tmp.')) continue;
      const fullPath = join(dir, name);
      try {
        const raw = readFileSync(fullPath, 'utf8');
        if (this.store.isSelfWrite(fullPath, raw)) continue;

        const parsed = KanbanCardSchema.parse(parse(raw));
        if (name !== parsed.id + '.yaml' || !/^[a-zA-Z0-9_-]+$/.test(parsed.id)) continue;
        const existing = this.store.db
          .select()
          .from(schema.kanbanCards)
          .where(
            and(eq(schema.kanbanCards.missionId, missionId), eq(schema.kanbanCards.id, parsed.id)),
          )
          .get();
        const hash = sha256Hex(raw);
        if (
          existing?.requirementJson &&
          this.requirements.get(missionId, parsed.id).diskHash === hash
        ) {
          this.store.recordWrittenHash(fullPath, hash);
          continue;
        }
        const requirementJson = this.requirements.next(
          this.withDefaults(parsed, this.getSchema(missionId)),
          hash,
          existing,
          'external:yaml',
          true,
        );
        const updatedAtMs = Date.parse(parsed.updated_at) || Date.now();
        this.store.db
          .insert(schema.kanbanCards)
          .values({
            requirementJson,
            id: parsed.id,
            missionId,
            title: parsed.title,
            status: parsed.status,
            priority: parsed.priority,
            assigneeNode: parsed.assignee_node,
            complexity: parsed.complexity,
            tMachine: parsed.t_machine,
            tWorkspace: parsed.t_workspace,
            dependsOnJson: JSON.stringify(parsed.depends_on),
            acceptanceType: parsed.acceptance_type,
            acceptanceCriteria: parsed.acceptance_criteria,
            lifecycle: parsed.lifecycle,
            reworkCount: parsed.rework_count,
            fieldsJson: JSON.stringify(parsed.fields),
            artifactsJson: JSON.stringify(parsed.artifacts),
            version: parsed.version,
            updatedAt: updatedAtMs,
          })
          .onConflictDoUpdate({
            target: [schema.kanbanCards.missionId, schema.kanbanCards.id],
            set: {
              requirementJson,
              title: parsed.title,
              status: parsed.status,
              priority: parsed.priority,
              assigneeNode: parsed.assignee_node,
              complexity: parsed.complexity,
              tMachine: parsed.t_machine,
              tWorkspace: parsed.t_workspace,
              dependsOnJson: JSON.stringify(parsed.depends_on),
              acceptanceType: parsed.acceptance_type,
              acceptanceCriteria: parsed.acceptance_criteria,
              lifecycle: parsed.lifecycle,
              reworkCount: parsed.rework_count,
              fieldsJson: JSON.stringify(parsed.fields),
              artifactsJson: JSON.stringify(parsed.artifacts),
              version: parsed.version,
              updatedAt: updatedAtMs,
            },
          })
          .run();
        this.store.recordWrittenHash(fullPath, sha256Hex(raw));
        synced.push(parsed.id);
      } catch {
        // Safely ignore partially written or transiently malformed manual YAML edits
      }
    }
    return { synced };
  }

  /** Watches `shared/kanban/cards` with 150ms debounce for manual edits. */
  watchCards(
    missionId: string,
    onExternalSync: (syncedCardIds: string[]) => void,
    debounceMs = 150,
  ): () => void {
    this.ensureKanbanLayout(missionId);
    const dir = this.cardsDir(missionId);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const watcher: FSWatcher = watch(dir, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const { synced } = this.syncFromDisk(missionId);
        if (synced.length > 0) onExternalSync(synced);
      }, debounceMs);
    });
    watcher.on('error', () => {
      // Ignore transient FSWatcher errors when cards/ is removed or unmounted externally
    });
    return () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    };
  }
}
