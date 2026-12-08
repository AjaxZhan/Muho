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
import { type KanbanCard, KanbanCardSchema } from '@muho/shared';
import { and, eq } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import * as schema from '../db/schema.ts';
import { type MissionStore, sha256Hex, writeAtomicFile } from '../storage/mission-store.ts';

export const KanbanFieldDefSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['text', 'enum']),
  values: z.array(z.string()).optional(),
  default: z.string().optional(),
});
export type KanbanFieldDef = z.infer<typeof KanbanFieldDefSchema>;

export const KanbanBoardSchemaDef = z.object({
  columns: z.array(z.string().min(1)).default(['todo', 'running', 'review', 'done']),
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

export interface KanbanUpsertInput {
  id?: string;
  title?: string;
  status?: string;
  priority?: 'P0' | 'P1' | 'P2';
  assignee_node?: string | null;
  fields?: Record<string, unknown>;
  artifacts?: string[];
  expectedVersion?: number;
  actorNode?: string;
}

export interface KanbanFilter {
  status?: string;
  assignee?: string;
  fields?: Record<string, string>;
}

/**
 * 1-Card-1-File concurrent Kanban engine (`shared/kanban/_schema.yaml` + `cards/<id>.yaml`)
 * backed by SQLite optimistic-lock index and per-(mission, card) async mutexes.
 * See docs/architecture/05-shared-and-kanban.md §2.
 */
export class KanbanService {
  private readonly store: MissionStore;
  private readonly cardLocks = new Map<string, Promise<void>>();

  constructor(store: MissionStore) {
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

  private async withCardLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.cardLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.cardLocks.set(key, tail);
    await prev;
    try {
      return await fn();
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

  listCards(missionId: string, filter?: KanbanFilter): KanbanCard[] {
    const boardSchema = this.getSchema(missionId);
    const rows = this.store.db
      .select()
      .from(schema.kanbanCards)
      .where(eq(schema.kanbanCards.missionId, missionId))
      .all();

    return rows
      .map((row) => {
        const card = this.rowToCard(row);
        // Apply schema defaults dynamically for missing custom fields without data migration
        const hydratedFields = { ...card.fields };
        for (const f of boardSchema.fields) {
          if (hydratedFields[f.name] === undefined && f.default !== undefined) {
            hydratedFields[f.name] = f.default;
          }
        }
        return { ...card, fields: hydratedFields };
      })
      .filter((card) => {
        if (filter?.status && card.status !== filter.status) return false;
        if (filter?.assignee && card.assignee_node !== filter.assignee) return false;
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
    const card = this.rowToCard(row);
    const boardSchema = this.getSchema(missionId);
    const hydratedFields = { ...card.fields };
    for (const f of boardSchema.fields) {
      if (hydratedFields[f.name] === undefined && f.default !== undefined) {
        hydratedFields[f.name] = f.default;
      }
    }
    return { ...card, fields: hydratedFields };
  }

  async upsertCard(missionId: string, input: KanbanUpsertInput): Promise<KanbanCard> {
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

      const now = Date.now();
      const mergedArtifacts = input.artifacts
        ? Array.from(new Set([...existingArtifacts, ...input.artifacts]))
        : existingArtifacts;

      const card = KanbanCardSchema.parse({
        id: cardId,
        title: input.title ?? existing?.title ?? cardId,
        status: input.status ?? existing?.status ?? 'todo',
        priority: input.priority ?? existing?.priority ?? 'P1',
        assignee_node:
          input.assignee_node !== undefined
            ? input.assignee_node
            : (existing?.assigneeNode ?? null),
        fields: input.fields ? { ...existingFields, ...input.fields } : existingFields,
        artifacts: mergedArtifacts,
        version: existing ? existing.version + 1 : 1,
        updated_at: new Date(now).toISOString(),
      });

      this.store.db
        .insert(schema.kanbanCards)
        .values({
          id: card.id,
          missionId,
          title: card.title,
          status: card.status,
          priority: card.priority,
          assigneeNode: card.assignee_node,
          fieldsJson: JSON.stringify(card.fields),
          artifactsJson: JSON.stringify(card.artifacts),
          version: card.version,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.kanbanCards.missionId, schema.kanbanCards.id],
          set: {
            title: card.title,
            status: card.status,
            priority: card.priority,
            assigneeNode: card.assignee_node,
            fieldsJson: JSON.stringify(card.fields),
            artifactsJson: JSON.stringify(card.artifacts),
            version: card.version,
            updatedAt: now,
          },
        })
        .run();

      const hash = writeAtomicFile(filePath, stringify(card));
      this.store.recordWrittenHash(filePath, hash);

      this.store.appendEvent({
        missionId,
        actorNode: input.actorNode ?? 'system',
        kind: existing ? 'kanban.card_updated' : 'kanban.card_created',
        payload: {
          cardId: card.id,
          status: card.status,
          assignee: card.assignee_node,
          version: card.version,
        },
      });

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
        const updatedAtMs = Date.parse(parsed.updated_at) || Date.now();
        this.store.db
          .insert(schema.kanbanCards)
          .values({
            id: parsed.id,
            missionId,
            title: parsed.title,
            status: parsed.status,
            priority: parsed.priority,
            assigneeNode: parsed.assignee_node,
            fieldsJson: JSON.stringify(parsed.fields),
            artifactsJson: JSON.stringify(parsed.artifacts),
            version: parsed.version,
            updatedAt: updatedAtMs,
          })
          .onConflictDoUpdate({
            target: [schema.kanbanCards.missionId, schema.kanbanCards.id],
            set: {
              title: parsed.title,
              status: parsed.status,
              priority: parsed.priority,
              assigneeNode: parsed.assignee_node,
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
    return () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    };
  }
}
