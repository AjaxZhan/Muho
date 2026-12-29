import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  HARNESS_DESCRIPTORS,
  type GlossaryDefaults,
  type GlossaryItem,
  type GlossaryStatus,
  type HarnessClient,
} from '@muho/shared';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { MuhoDb } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import {
  mergeGatedMcodeHooks,
  renderMcodeHookShim,
  renderMcodeHookWindowsShim,
  resolveMcodeDataDir,
} from '../harnesses/harness-assets.ts';
import { wrapArgvWithShellProfile } from '../harnesses/index.ts';
import { windowsHarnessArgv } from '../system/windows.ts';
import type { MissionStore } from '../storage/mission-store.ts';
import { writeAtomicFile } from '../storage/mission-store.ts';
import type { ModelCatalogService } from '../storage/model-catalog.ts';

export interface GlossaryExplainRunnerInput {
  client: HarnessClient;
  model?: string;
  effort?: string;
  cwd: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
}

export interface GlossaryExplainRunnerResult {
  rawOutput: string;
  stderr?: string;
}

export type GlossaryExplainRunner = (
  input: GlossaryExplainRunnerInput,
) => Promise<GlossaryExplainRunnerResult>;

export interface EnqueueGlossaryInput {
  term: string;
  missionId?: string | null;
  contextSnippet?: string;
  sourceNodeId?: string | null;
  sourceClient?: string | null;
  sourceWorkspace?: string | null;
  userNote?: string;
  status?: 'queued' | 'done';
  summary?: string;
  contextMeaning?: string;
  example?: string;
  tags?: string[];
  aliases?: string[];
  userEdited?: boolean;
}

export interface UpdateGlossaryInput {
  term?: string;
  missionId?: string | null;
  contextSnippet?: string;
  userNote?: string;
  summary?: string;
  contextMeaning?: string;
  example?: string;
  tags?: string[];
  aliases?: string[];
  status?: GlossaryStatus;
  userEdited?: boolean;
}

export interface ListGlossaryFilter {
  missionId?: string | null;
  scope?: 'all' | 'mission' | 'global';
  status?: 'all' | 'basket' | GlossaryStatus;
  query?: string;
}

export interface ExplainBatchInput {
  itemIds?: string[];
  missionId?: string | null;
  client?: HarnessClient;
  model?: string;
  effort?: string;
  customInstructions?: string;
}

export interface ExplainBatchResult {
  explained: GlossaryItem[];
  failed: GlossaryItem[];
  client: HarnessClient;
  model?: string;
  effort?: string;
  durationMs: number;
}

const EXPLAIN_RESPONSE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'term', 'summary', 'context_meaning', 'example', 'tags', 'aliases'],
        properties: {
          id: { type: 'string' },
          term: { type: 'string' },
          summary: { type: 'string' },
          context_meaning: { type: 'string' },
          example: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          aliases: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

export function normalizeGlossaryTerm(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => entry.length > 0);
  } catch {
    return [];
  }
}

function dedupeStrings(values: string[] | undefined): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    const trimmed = val.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function rowToGlossaryItem(row: typeof schema.glossaryItems.$inferSelect): GlossaryItem {
  return {
    id: row.id,
    mission_id: row.missionId ?? null,
    term: row.term,
    normalized_term: row.normalizedTerm,
    status: (row.status as GlossaryStatus) ?? 'queued',
    context_snippet: row.contextSnippet ?? '',
    source_node_id: row.sourceNodeId ?? null,
    source_client: row.sourceClient ?? null,
    source_workspace: row.sourceWorkspace ?? null,
    user_note: row.userNote ?? '',
    summary: row.summary ?? '',
    context_meaning: row.contextMeaning ?? '',
    example: row.example ?? '',
    tags: safeParseStringArray(row.tagsJson),
    aliases: safeParseStringArray(row.aliasesJson),
    explained_by_client: row.explainedByClient ?? null,
    explained_by_model: row.explainedByModel ?? null,
    error_message: row.errorMessage ?? null,
    user_edited: Boolean(row.userEdited),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    explained_at: row.explainedAt ?? null,
  };
}

interface ParsedExplainedEntry {
  id?: string;
  term?: string;
  summary: string;
  context_meaning: string;
  example: string;
  tags: string[];
  aliases: string[];
}

export function extractExplainedEntries(rawOutput: string): ParsedExplainedEntry[] {
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];

  const candidates: string[] = [trimmed];
  const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const match of fencedMatches) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null;
      if (!list) continue;
      const entries: ParsedExplainedEntry[] = [];
      for (const rawEntry of list) {
        if (!rawEntry || typeof rawEntry !== 'object') continue;
        const obj = rawEntry as Record<string, unknown>;
        const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
        const contextMeaning =
          typeof obj.context_meaning === 'string'
            ? obj.context_meaning.trim()
            : typeof obj.contextMeaning === 'string'
              ? obj.contextMeaning.trim()
              : '';
        const example = typeof obj.example === 'string' ? obj.example.trim() : '';
        if (!summary && !contextMeaning) continue;
        entries.push({
          id: typeof obj.id === 'string' ? obj.id.trim() : undefined,
          term: typeof obj.term === 'string' ? obj.term.trim() : undefined,
          summary: summary || contextMeaning,
          context_meaning: contextMeaning,
          example,
          tags: Array.isArray(obj.tags)
            ? dedupeStrings(obj.tags.filter((v): v is string => typeof v === 'string'))
            : [],
          aliases: Array.isArray(obj.aliases)
            ? dedupeStrings(obj.aliases.filter((v): v is string => typeof v === 'string'))
            : [],
        });
      }
      if (entries.length > 0) return entries;
    } catch {
      // try next candidate
    }
  }
  return [];
}

/**
 * Invokes a local Harness CLI in strictly read-only, non-interactive single-turn mode
 * while inheriting the user's shell profile, proxy settings, and native Harness credentials.
 */
export async function defaultGlossaryExplainRunner(
  input: GlossaryExplainRunnerInput,
): Promise<GlossaryExplainRunnerResult> {
  const workDir = existsSync(input.cwd) ? input.cwd : process.cwd();
  const tempRoot = join(tmpdir(), `muho-glossary-${process.pid}-${randomBytes(4).toString('hex')}`);
  mkdirSync(tempRoot, { recursive: true });
  const schemaPath = join(tempRoot, 'schema.json');
  const outPath = join(tempRoot, 'last-message.txt');

  try {
    writeFileSync(schemaPath, JSON.stringify(input.jsonSchema, null, 2), 'utf8');

    let argv: string[];
    let stdinText: string | null = null;
    let effectiveCwd = workDir;
    const extraPathDirs: string[] = HARNESS_DESCRIPTORS[input.client].extraPathRelDirs.map((rel) =>
      join(homedir(), rel),
    );

    switch (input.client) {
      case 'codex': {
        argv = [
          'codex',
          'exec',
          '-s',
          'read-only',
          '--ephemeral',
          '--skip-git-repo-check',
          '--color',
          'never',
          '-C',
          workDir,
          '--output-schema',
          schemaPath,
          '-o',
          outPath,
        ];
        if (input.model) argv.push('-m', input.model);
        if (input.effort) argv.push('-c', `model_reasoning_effort="${input.effort}"`);
        argv.push('-');
        stdinText = input.prompt;
        break;
      }
      case 'claude': {
        argv = ['claude', '-p', '--permission-mode', 'plan', '--output-format', 'text'];
        if (input.model) argv.push('--model', input.model);
        if (input.effort) argv.push('--effort', input.effort);
        stdinText = input.prompt;
        break;
      }
      case 'agy': {
        argv = [
          'agy',
          '-p',
          '--mode',
          'plan',
          '--output-format',
          'text',
          '--disable-slash-commands',
          '--json-schema',
          schemaPath,
        ];
        if (input.model) argv.push('--model', input.model);
        if (input.effort) argv.push('--effort', input.effort);
        argv.push(input.prompt);
        break;
      }
      case 'pi': {
        argv = ['pi', '-p', '--mode', 'text', '--no-session'];
        if (input.model) argv.push('--model', input.model);
        if (input.effort) argv.push('--thinking', input.effort);
        argv.push(input.prompt);
        break;
      }
      case 'opencode': {
        argv = ['opencode', 'run'];
        if (input.model) argv.push('--model', input.model);
        argv.push(input.prompt);
        break;
      }
      case 'kimi': {
        argv = ['kimi', '--print'];
        if (input.model) argv.push('--model', input.model);
        argv.push(input.prompt);
        break;
      }
      case 'omp': {
        argv = ['omp', '-p', '--mode', 'text', '--no-session', '--no-tools'];
        if (input.model) argv.push('--model', input.model);
        if (input.effort) argv.push('--thinking', input.effort);
        argv.push(input.prompt);
        break;
      }
      case 'mcode': {
        // MiniMax Code `mcode exec` has no `--no-tools` flag (`--permission off` disables
        // permission checks and allows arbitrary tool execution). Enforce strict read-only
        // isolation: run inside an empty temp dir with `--max-steps 1 --no-ptc`, ensure the
        // user hook dispatcher is installed, and prepend a deny-all `muho-mcode-hook` shim
        // that blocks every `PreToolUse` with exit code 2.
        const mcodeDataDir = resolveMcodeDataDir(homedir(), process.env);
        const hooksPath = join(mcodeDataDir, 'hooks.json');
        if (existsSync(hooksPath) && lstatSync(hooksPath).isSymbolicLink()) {
          const existing = readFileSync(hooksPath, 'utf8');
          if (!existing.includes('muho-mcode-hook')) {
            throw new Error(
              'MiniMax Code glossary explain requires ~/.minimax/hooks.json to dispatch muho-mcode-hook for read-only tool isolation, but hooks.json is a symlink.',
            );
          }
        } else {
          const existing = existsSync(hooksPath) ? readFileSync(hooksPath, 'utf8') : null;
          const next = `${JSON.stringify(mergeGatedMcodeHooks(existing), null, 2)}\n`;
          if (existing !== next) {
            writeAtomicFile(hooksPath, next);
          }
        }
        const emptyCwd = join(tempRoot, 'cwd');
        const denyBinDir = join(tempRoot, 'bin');
        mkdirSync(emptyCwd, { recursive: true });
        mkdirSync(denyBinDir, { recursive: true, mode: 0o700 });
        const denyPosix = join(denyBinDir, 'muho-mcode-hook');
        writeFileSync(denyPosix, renderMcodeHookShim({ mode: 'deny-all' }), 'utf8');
        try {
          chmodSync(denyPosix, 0o700);
        } catch {
          // ignore on Windows
        }
        if (process.platform === 'win32') {
          writeFileSync(
            join(denyBinDir, 'muho-mcode-hook.cmd'),
            renderMcodeHookWindowsShim({ mode: 'deny-all' }),
            'utf8',
          );
        }
        extraPathDirs.unshift(denyBinDir);
        effectiveCwd = emptyCwd;

        argv = [
          'mcode',
          'exec',
          '--cwd',
          emptyCwd,
          '--output-format',
          'text',
          '--permission',
          'smart',
          '--no-ptc',
          '--max-steps',
          '1',
        ];
        if (input.model) argv.push('--model', input.model);
        if (input.effort) argv.push('--effort', input.effort);
        argv.push(input.prompt);
        break;
      }
    }

    const extraPathStr = extraPathDirs.filter(Boolean).join(delimiter);
    const mergedPath = [extraPathStr, process.env.PATH ?? ''].filter(Boolean).join(delimiter);
    const wrappedArgv =
      process.platform === 'win32'
        ? windowsHarnessArgv(argv, mergedPath)
        : wrapArgvWithShellProfile(argv);
    const spawnEnv: Record<string, string | undefined> = {
      ...process.env,
      ...(extraPathStr
        ? {
            MUHO_EXTRA_PATH: extraPathStr,
            PATH: mergedPath,
          }
        : {}),
    };
    const proc = Bun.spawn(wrappedArgv, {
      cwd: effectiveCwd,
      env: spawnEnv,
      stdin: stdinText !== null ? new Response(stdinText) : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, input.timeoutMs);

    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);

    if (timedOut) {
      throw new Error(
        `解释请求超时（>${Math.round(input.timeoutMs / 1000)}s），可在设置中换用更快的模型`,
      );
    }

    const fileOutput = existsSync(outPath) ? readFileSync(outPath, 'utf8').trim() : '';
    const rawOutput = fileOutput || stdoutText.trim();

    if (exitCode !== 0 && !rawOutput) {
      const errDetail = (stderrText || stdoutText || `exit code ${exitCode}`).trim();
      throw new Error(`${input.client} 执行失败: ${errDetail.slice(0, 320)}`);
    }

    return {
      rawOutput,
      stderr: stderrText.trim() || undefined,
    };
  } finally {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}

export class GlossaryService {
  private readonly db: MuhoDb;
  private readonly store: MissionStore;
  private readonly modelCatalog: ModelCatalogService;
  private readonly runner: GlossaryExplainRunner;
  private readonly explainTimeoutMs: number;

  constructor(options: {
    db: MuhoDb;
    store: MissionStore;
    modelCatalog: ModelCatalogService;
    runner?: GlossaryExplainRunner;
    explainTimeoutMs?: number;
  }) {
    this.db = options.db;
    this.store = options.store;
    this.modelCatalog = options.modelCatalog;
    this.runner = options.runner ?? defaultGlossaryExplainRunner;
    this.explainTimeoutMs = options.explainTimeoutMs ?? 180_000;
  }

  getDefaults(): GlossaryDefaults {
    return this.modelCatalog.getGlossaryDefaults();
  }

  enqueueItem(input: EnqueueGlossaryInput): {
    item: GlossaryItem;
    existingMatch: GlossaryItem | null;
  } {
    const cleanedTerm = input.term.trim().replace(/\s+/g, ' ');
    if (!cleanedTerm) {
      throw new Error('术语名称不能为空');
    }
    const normalized = normalizeGlossaryTerm(cleanedTerm);
    const resolvedMissionId = input.missionId !== undefined ? input.missionId : null;

    const existingMatch = this.findExistingDoneMatch(normalized, resolvedMissionId);
    const now = Date.now();
    const status: GlossaryStatus = input.status === 'done' ? 'done' : 'queued';
    const id = `gl_${randomBytes(6).toString('hex')}`;

    const row: typeof schema.glossaryItems.$inferInsert = {
      id,
      missionId: resolvedMissionId,
      term: cleanedTerm,
      normalizedTerm: normalized,
      status,
      contextSnippet: (input.contextSnippet ?? '').trim().slice(0, 4000),
      sourceNodeId: input.sourceNodeId ?? null,
      sourceClient: input.sourceClient ?? null,
      sourceWorkspace: input.sourceWorkspace ?? null,
      userNote: (input.userNote ?? '').trim(),
      summary: (input.summary ?? '').trim(),
      contextMeaning: (input.contextMeaning ?? '').trim(),
      example: (input.example ?? '').trim(),
      tagsJson: JSON.stringify(dedupeStrings(input.tags)),
      aliasesJson: JSON.stringify(dedupeStrings(input.aliases)),
      explainedByClient: status === 'done' ? 'manual' : null,
      explainedByModel: null,
      errorMessage: null,
      userEdited: input.userEdited ?? status === 'done',
      createdAt: now,
      updatedAt: now,
      explainedAt: status === 'done' ? now : null,
    };

    this.db.insert(schema.glossaryItems).values(row).run();
    const created = this.getItemById(id);
    if (!created) {
      throw new Error(`Failed to persist glossary item ${id}`);
    }
    if (status === 'done' && resolvedMissionId) {
      this.syncMissionGlossaryFile(resolvedMissionId);
    }
    return { item: created, existingMatch };
  }

  getItemById(id: string): GlossaryItem | null {
    const row = this.db
      .select()
      .from(schema.glossaryItems)
      .where(eq(schema.glossaryItems.id, id))
      .get();
    return row ? rowToGlossaryItem(row) : null;
  }

  private findExistingDoneMatch(
    normalizedTerm: string,
    missionId: string | null,
  ): GlossaryItem | null {
    const scopeClause = missionId
      ? or(eq(schema.glossaryItems.missionId, missionId), isNull(schema.glossaryItems.missionId))
      : isNull(schema.glossaryItems.missionId);

    const rows = this.db
      .select()
      .from(schema.glossaryItems)
      .where(
        and(
          eq(schema.glossaryItems.status, 'done'),
          eq(schema.glossaryItems.normalizedTerm, normalizedTerm),
          scopeClause,
        ),
      )
      .orderBy(desc(schema.glossaryItems.updatedAt))
      .all();

    if (rows.length === 0) return null;
    const missionMatch = missionId ? rows.find((r) => r.missionId === missionId) : undefined;
    return rowToGlossaryItem(missionMatch ?? rows[0]);
  }

  listItems(filter: ListGlossaryFilter = {}): GlossaryItem[] {
    const scope = filter.scope ?? 'all';
    const status = filter.status ?? 'all';
    const conditions = [];

    if (scope === 'mission') {
      if (filter.missionId) {
        conditions.push(eq(schema.glossaryItems.missionId, filter.missionId));
      } else {
        return [];
      }
    } else if (scope === 'global') {
      conditions.push(isNull(schema.glossaryItems.missionId));
    } else if (filter.missionId) {
      conditions.push(
        or(
          eq(schema.glossaryItems.missionId, filter.missionId),
          isNull(schema.glossaryItems.missionId),
        ),
      );
    }

    if (status === 'basket') {
      conditions.push(inArray(schema.glossaryItems.status, ['queued', 'explaining', 'error']));
    } else if (status !== 'all') {
      conditions.push(eq(schema.glossaryItems.status, status));
    }

    const rows =
      conditions.length > 0
        ? this.db
            .select()
            .from(schema.glossaryItems)
            .where(and(...conditions))
            .orderBy(desc(schema.glossaryItems.updatedAt))
            .all()
        : this.db
            .select()
            .from(schema.glossaryItems)
            .orderBy(desc(schema.glossaryItems.updatedAt))
            .all();

    let items = rows.map(rowToGlossaryItem);
    const q = filter.query?.trim().toLowerCase();
    if (q) {
      items = items.filter((item) => this.matchesQuery(item, q));
    }
    return items;
  }

  private matchesQuery(item: GlossaryItem, lowerQuery: string): boolean {
    if (item.normalized_term.includes(lowerQuery)) return true;
    if (item.aliases.some((alias) => alias.toLowerCase().includes(lowerQuery))) return true;
    if (item.summary.toLowerCase().includes(lowerQuery)) return true;
    if (item.context_meaning.toLowerCase().includes(lowerQuery)) return true;
    if (item.example.toLowerCase().includes(lowerQuery)) return true;
    if (item.user_note.toLowerCase().includes(lowerQuery)) return true;
    if (item.tags.some((tag) => tag.toLowerCase().includes(lowerQuery))) return true;
    return false;
  }

  /**
   * Ranked search specifically for same-Mission Agents (and `muho glossary search`).
   * Strictly scoped to the Agent's own Mission + Global glossary (`done` entries only).
   */
  searchForAgent(options: {
    missionId: string | null;
    query?: string;
    includeGlobal?: boolean;
    limit?: number;
  }): GlossaryItem[] {
    const includeGlobal = options.includeGlobal !== false;
    const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
    const scope =
      options.missionId && includeGlobal ? 'all' : options.missionId ? 'mission' : 'global';

    const pool = this.listItems({
      missionId: options.missionId,
      scope,
      status: 'done',
    });

    const q = options.query ? normalizeGlossaryTerm(options.query) : '';
    if (!q) {
      return pool
        .sort((a, b) => {
          const aLocal = a.mission_id === options.missionId ? 1 : 0;
          const bLocal = b.mission_id === options.missionId ? 1 : 0;
          if (aLocal !== bLocal) return bLocal - aLocal;
          return b.updated_at - a.updated_at;
        })
        .slice(0, limit);
    }

    const scored: Array<{ item: GlossaryItem; score: number }> = [];
    for (const item of pool) {
      let score = 0;
      const lowerAliases = item.aliases.map((a) => a.toLowerCase());
      if (item.normalized_term === q) {
        score = 100;
      } else if (lowerAliases.includes(q)) {
        score = 90;
      } else if (item.normalized_term.startsWith(q)) {
        score = 75;
      } else if (item.normalized_term.includes(q)) {
        score = 60;
      } else if (lowerAliases.some((a) => a.includes(q))) {
        score = 55;
      } else if (item.tags.some((t) => t.toLowerCase().includes(q))) {
        score = 40;
      } else if (
        item.summary.toLowerCase().includes(q) ||
        item.context_meaning.toLowerCase().includes(q) ||
        item.example.toLowerCase().includes(q) ||
        item.user_note.toLowerCase().includes(q)
      ) {
        score = 25;
      }

      if (score > 0) {
        if (options.missionId && item.mission_id === options.missionId) {
          score += 8;
        }
        if (item.user_edited) {
          score += 3;
        }
        scored.push({ item, score });
      }
    }

    return scored
      .sort((a, b) => b.score - a.score || b.item.updated_at - a.item.updated_at)
      .slice(0, limit)
      .map((entry) => entry.item);
  }

  getByTerm(options: { missionId: string | null; term: string }): GlossaryItem | null {
    const normalized = normalizeGlossaryTerm(options.term);
    if (!normalized) return null;
    const exact = this.findExistingDoneMatch(normalized, options.missionId);
    if (exact) return exact;
    const results = this.searchForAgent({
      missionId: options.missionId,
      query: options.term,
      includeGlobal: true,
      limit: 1,
    });
    return results[0] ?? null;
  }

  updateItem(id: string, patch: UpdateGlossaryInput): GlossaryItem | null {
    const existing = this.getItemById(id);
    if (!existing) return null;

    const nextTerm =
      patch.term !== undefined ? patch.term.trim().replace(/\s+/g, ' ') : existing.term;
    if (!nextTerm) {
      throw new Error('术语名称不能为空');
    }
    const nextMissionId = patch.missionId !== undefined ? patch.missionId : existing.mission_id;
    const nextStatus = patch.status ?? existing.status;
    const touchesContent =
      patch.summary !== undefined ||
      patch.contextMeaning !== undefined ||
      patch.example !== undefined ||
      patch.tags !== undefined ||
      patch.aliases !== undefined ||
      patch.term !== undefined;
    const now = Date.now();

    this.db
      .update(schema.glossaryItems)
      .set({
        term: nextTerm,
        normalizedTerm: normalizeGlossaryTerm(nextTerm),
        missionId: nextMissionId,
        contextSnippet:
          patch.contextSnippet !== undefined ? patch.contextSnippet : existing.context_snippet,
        userNote: patch.userNote !== undefined ? patch.userNote.trim() : existing.user_note,
        summary: patch.summary !== undefined ? patch.summary.trim() : existing.summary,
        contextMeaning:
          patch.contextMeaning !== undefined
            ? patch.contextMeaning.trim()
            : existing.context_meaning,
        example: patch.example !== undefined ? patch.example.trim() : existing.example,
        tagsJson: JSON.stringify(
          patch.tags !== undefined ? dedupeStrings(patch.tags) : existing.tags,
        ),
        aliasesJson: JSON.stringify(
          patch.aliases !== undefined ? dedupeStrings(patch.aliases) : existing.aliases,
        ),
        status: nextStatus,
        errorMessage:
          nextStatus === 'done' || nextStatus === 'queued' ? null : existing.error_message,
        userEdited: patch.userEdited ?? (existing.user_edited || touchesContent),
        updatedAt: now,
        explainedAt: nextStatus === 'done' ? (existing.explained_at ?? now) : existing.explained_at,
      })
      .where(eq(schema.glossaryItems.id, id))
      .run();

    const updated = this.getItemById(id);
    if (!updated) {
      throw new Error(`Glossary item disappeared during update: ${id}`);
    }
    const affectedMissions = new Set<string>();
    if (existing.mission_id) affectedMissions.add(existing.mission_id);
    if (updated.mission_id) affectedMissions.add(updated.mission_id);
    for (const mid of affectedMissions) {
      this.syncMissionGlossaryFile(mid);
    }
    return updated;
  }

  deleteItem(id: string): boolean {
    const existing = this.getItemById(id);
    if (!existing) return false;
    this.db.delete(schema.glossaryItems).where(eq(schema.glossaryItems.id, id)).run();
    if (existing.mission_id && existing.status === 'done') {
      this.syncMissionGlossaryFile(existing.mission_id);
    }
    return true;
  }

  clearBasket(missionId?: string | null): number {
    const items = this.listItems({
      missionId: missionId ?? undefined,
      scope: missionId ? 'all' : 'global',
      status: 'basket',
    }).filter((item) => item.status === 'queued' || item.status === 'error');

    if (items.length === 0) return 0;
    const ids = items.map((i) => i.id);
    this.db.delete(schema.glossaryItems).where(inArray(schema.glossaryItems.id, ids)).run();
    return ids.length;
  }

  /**
   * Mirrors a Mission's explained glossary into `.muho/missions/<id>/shared/glossary.md`
   * so same-Mission Agents can both query via `muho glossary search` AND browse Shared Space.
   */
  syncMissionGlossaryFile(missionId: string): void {
    const missionRoot = this.store.missionRoot(missionId);
    if (!existsSync(missionRoot)) return;

    const entries = this.listItems({
      missionId,
      scope: 'all',
      status: 'done',
    });

    const missionEntries = entries.filter((e) => e.mission_id === missionId);
    const globalEntries = entries.filter((e) => e.mission_id === null);

    const lines: string[] = [
      '# Mission Glossary（术语词库）',
      '',
      '> Auto-synced by Muho Glossary. Same-Mission Agents can also run `muho glossary search "<query>"` or `muho glossary get "<term>"`.',
      '',
    ];

    const renderSection = (title: string, list: GlossaryItem[]) => {
      if (list.length === 0) return;
      lines.push(`## ${title}`, '');
      for (const item of list) {
        const aliasPart = item.aliases.length > 0 ? ` (${item.aliases.join(', ')})` : '';
        const tagPart = item.tags.length > 0 ? ` \`[${item.tags.join(', ')}]\`` : '';
        lines.push(`### ${item.term}${aliasPart}${tagPart}`);
        if (item.summary) lines.push(`- **直觉定义**: ${item.summary}`);
        if (item.context_meaning) lines.push(`- **当前语境含义**: ${item.context_meaning}`);
        if (item.example) lines.push(`- **类比 / 示例**: ${item.example}`);
        if (item.user_note) lines.push(`- **用户备注**: ${item.user_note}`);
        lines.push('');
      }
    };

    if (missionEntries.length === 0 && globalEntries.length === 0) {
      lines.push('_当前暂无已收录术语。_', '');
    } else {
      renderSection('项目专属术语（Mission Scope）', missionEntries);
      renderSection('通用个人术语（Global Scope）', globalEntries);
    }

    const targetPath = join(missionRoot, 'shared', 'glossary.md');
    writeAtomicFile(targetPath, lines.join('\n'));
  }

  private buildBatchPrompt(
    items: GlossaryItem[],
    missionId: string | null,
    customInstructions?: string,
  ): string {
    let missionContextBlock = '';
    if (missionId) {
      try {
        const doc = this.store.readMissionYaml(missionId);
        const bg = doc.mission?.background?.trim();
        if (bg) {
          missionContextBlock = `\n<mission_background mission_id="${missionId}">\n${bg.slice(0, 1200)}\n</mission_background>\n`;
        }
      } catch {
        // mission may not exist locally
      }
    }

    const itemsBlock = items
      .map((item, idx) => {
        const parts = [
          `[${idx + 1}] id: "${item.id}"`,
          `term: "${item.term}"`,
          item.source_node_id ? `source_node: "${item.source_node_id}"` : '',
          item.source_workspace ? `workspace: "${item.source_workspace}"` : '',
          item.user_note ? `user_question_or_note: "${item.user_note}"` : '',
          item.context_snippet
            ? `terminal_context:\n"""\n${item.context_snippet.slice(0, 1800)}\n"""`
            : 'terminal_context: (none)',
        ].filter(Boolean);
        return parts.join('\n');
      })
      .join('\n\n---\n\n');

    const extraRule = customInstructions?.trim()
      ? `\nAdditional user style preference:\n${customInstructions.trim()}\n`
      : '';

    return [
      'You are Muho Glossary Explainer running in STRICT READ-ONLY single-turn batch mode.',
      'Do NOT modify any files, do NOT run mutating commands, and do NOT ask follow-up questions.',
      'Explain each technical term below clearly in concise Chinese (keeping canonical English terms where helpful) so a software engineer can immediately eliminate comprehension friction.',
      missionContextBlock,
      extraRule,
      'Return ONLY a valid JSON object matching this exact schema (no markdown fences, no extra prose):',
      '{',
      '  "items": [',
      '    {',
      '      "id": "<exact item id from input>",',
      '      "term": "<canonical term>",',
      '      "summary": "<1-2句白话直觉：这个词本质是什么>",',
      '      "context_meaning": "<结合上面的 terminal_context 与项目语境：它在这里具体指什么、起什么作用>",',
      '      "example": "<一个极简类比或短代码示例，帮助秒懂>",',
      '      "tags": ["<1-3个简短领域标签，如 network, rust, ai-agent>"],',
      '      "aliases": ["<常见缩写/中文译名/别称，没有则返回空数组>"]',
      '    }',
      '  ]',
      '}',
      '',
      'Terms to explain:',
      itemsBlock,
    ]
      .filter(Boolean)
      .join('\n');
  }

  async explainBatch(input: ExplainBatchInput = {}): Promise<ExplainBatchResult> {
    const defaults = this.getDefaults();
    const client: HarnessClient = input.client ?? defaults.client;
    const model = input.model !== undefined ? input.model || undefined : defaults.model;
    const effort = input.effort !== undefined ? input.effort || undefined : defaults.effort;
    const customInstructions = input.customInstructions ?? defaults.custom_instructions;

    let targets: GlossaryItem[];
    if (input.itemIds && input.itemIds.length > 0) {
      const rows = this.db
        .select()
        .from(schema.glossaryItems)
        .where(inArray(schema.glossaryItems.id, input.itemIds))
        .all();
      targets = rows.map(rowToGlossaryItem);
    } else {
      targets = this.listItems({
        missionId: input.missionId ?? undefined,
        scope: input.missionId ? 'all' : 'global',
        status: 'basket',
      }).filter((item) => item.status === 'queued' || item.status === 'error');
    }

    const startedAt = Date.now();
    if (targets.length === 0) {
      return {
        explained: [],
        failed: [],
        client,
        model,
        effort,
        durationMs: 0,
      };
    }

    const targetIds = targets.map((t) => t.id);
    const markNow = Date.now();
    this.db
      .update(schema.glossaryItems)
      .set({ status: 'explaining', errorMessage: null, updatedAt: markNow })
      .where(inArray(schema.glossaryItems.id, targetIds))
      .run();

    const missionId = input.missionId ?? targets.find((t) => t.mission_id)?.mission_id ?? null;
    const preferredWorkspace =
      targets.find((t) => t.source_workspace && existsSync(t.source_workspace))?.source_workspace ??
      (missionId && existsSync(this.store.missionRoot(missionId))
        ? this.store.missionRoot(missionId)
        : process.cwd());

    const prompt = this.buildBatchPrompt(targets, missionId, customInstructions);

    let parsedEntries: ParsedExplainedEntry[] = [];
    let batchError: string | null = null;

    try {
      const result = await this.runner({
        client,
        model,
        effort,
        cwd: preferredWorkspace,
        prompt,
        jsonSchema: EXPLAIN_RESPONSE_JSON_SCHEMA,
        timeoutMs: this.explainTimeoutMs,
      });
      parsedEntries = extractExplainedEntries(result.rawOutput);
      if (parsedEntries.length === 0) {
        if (targets.length === 1 && result.rawOutput.trim()) {
          parsedEntries = [
            {
              id: targets[0].id,
              term: targets[0].term,
              summary: result.rawOutput.trim().slice(0, 1200),
              context_meaning: '',
              example: '',
              tags: [],
              aliases: [],
            },
          ];
        } else {
          batchError = `模型返回无法解析为结构化词条 JSON：${result.rawOutput.slice(0, 180) || '(empty output)'}`;
        }
      }
    } catch (err) {
      batchError = err instanceof Error ? err.message : String(err);
    }

    const byId = new Map<string, ParsedExplainedEntry>();
    const byTerm = new Map<string, ParsedExplainedEntry>();
    for (const entry of parsedEntries) {
      if (entry.id) byId.set(entry.id, entry);
      if (entry.term) byTerm.set(normalizeGlossaryTerm(entry.term), entry);
    }

    const explained: GlossaryItem[] = [];
    const failed: GlossaryItem[] = [];
    const touchedMissions = new Set<string>();
    const doneAt = Date.now();

    for (const target of targets) {
      const matched = byId.get(target.id) ?? byTerm.get(target.normalized_term);
      if (matched && !batchError) {
        this.db
          .update(schema.glossaryItems)
          .set({
            status: 'done',
            summary: matched.summary,
            contextMeaning: matched.context_meaning,
            example: matched.example,
            tagsJson: JSON.stringify(dedupeStrings([...target.tags, ...matched.tags])),
            aliasesJson: JSON.stringify(dedupeStrings([...target.aliases, ...matched.aliases])),
            explainedByClient: client,
            explainedByModel: model ?? null,
            errorMessage: null,
            explainedAt: doneAt,
            updatedAt: doneAt,
          })
          .where(eq(schema.glossaryItems.id, target.id))
          .run();
        const updated = this.getItemById(target.id);
        if (updated) {
          explained.push(updated);
          if (updated.mission_id) touchedMissions.add(updated.mission_id);
        }
      } else {
        const message = batchError ?? `批处理响应中未包含词条 "${target.term}" 的解释，请重试`;
        this.db
          .update(schema.glossaryItems)
          .set({
            status: 'error',
            errorMessage: message.slice(0, 500),
            updatedAt: doneAt,
          })
          .where(eq(schema.glossaryItems.id, target.id))
          .run();
        const failedItem = this.getItemById(target.id);
        if (failedItem) failed.push(failedItem);
      }
    }

    for (const mid of touchedMissions) {
      this.syncMissionGlossaryFile(mid);
    }

    return {
      explained,
      failed,
      client,
      model,
      effort,
      durationMs: Date.now() - startedAt,
    };
  }
}
