import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OverleafBinding } from '@muho/shared';
import { z } from 'zod';
import { PaperError, publishSchema } from '../overleaf/paper-actions.ts';
import type {
  PaperPublishInput,
  PaperPublishResult,
  PaperSyncPreview,
} from '../overleaf/paper-sync.ts';
import { writeAtomicFile } from '../storage/mission-store.ts';

const journal = z.object({
  lastCheck: z.number().optional(),
  nextCheck: z.number(),
  pending: z.boolean(),
  changed: z.number(),
  connection: z.enum(['ready', 'offline', 'expired', 'unknown']),
  reviewed: z.string().optional(),
  approval: publishSchema.optional(),
  completions: z.array(z.string()).default([]),
  revision: z.number().default(0),
  uncertain: z.boolean().default(false),
});
type Journal = z.infer<typeof journal>;

// The Server owns approvals. Only the authorized selection and version are durable;
// conflict text stays on the execution machine and can only be sent interactively.
export class PaperSchedule {
  private readonly path: string;
  private data: Journal;
  constructor(
    home: string,
    id: string,
    private readonly binding: OverleafBinding,
    private now: () => number = Date.now,
  ) {
    const dir = join(home, 'paper-schedules');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe schedule directory');
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !/^[a-zA-Z0-9_-]+$/.test(binding.generation))
      throw new Error('Invalid schedule ID');
    this.path = join(dir, id + '.' + binding.generation + '.json');
    const file = lstatSync(this.path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Unsafe schedule path');
    this.data = file
      ? journal.parse(JSON.parse(readFileSync(this.path, 'utf8')))
      : {
          nextCheck: this.next(),
          pending: false,
          changed: 0,
          connection: 'ready',
          completions: [],
          revision: 0,
          uncertain: false,
        };
    if (!file) this.save({});
    if (this.data.uncertain && this.data.approval) this.save({ approval: undefined });
  }
  private next() {
    return this.now() + this.binding.intervalMinutes * 60_000;
  }
  private save(values: Partial<Journal>) {
    const next = { ...this.data, ...values };
    writeAtomicFile(this.path, JSON.stringify(next), { mode: 0o600 });
    this.data = next;
  }
  get status() {
    const { pending, changed, connection, lastCheck, revision, approval, uncertain } = this.data;
    return {
      pending,
      changed,
      connection,
      lastCheck,
      revision,
      uncertain,
      scheduled: !!approval,
      intervalMinutes: this.binding.intervalMinutes,
      autoSync: this.binding.autoSync,
    };
  }
  get due() {
    return (
      this.binding.intervalMinutes > 0 &&
      this.data.connection !== 'expired' &&
      this.now() >= this.data.nextCheck
    );
  }
  seen(key: string) {
    return this.data.completions.includes(key);
  }
  checkpoint(count: number, completion?: string) {
    if (completion && this.seen(completion)) return;
    const completions = completion
      ? [...this.data.completions.slice(-127), completion]
      : this.data.completions;
    if (count > 0) {
      this.save({
        completions,
        changed: count,
        approval: undefined,
        reviewed: undefined,
        pending: this.data.pending || !!completion,
        revision: this.data.revision + 1,
      });
    } else if (completion) this.save({ completions });
  }
  dismiss(revision?: number) {
    if (revision !== undefined && revision !== this.data.revision)
      throw new PaperError('stale', 'A newer revision needs review.');
    this.save({ pending: false });
  }
  cancel() {
    this.save({ approval: undefined });
  }
  reconnect() {
    this.save({ connection: 'ready', nextCheck: this.next() });
  }
  failure(error: unknown) {
    const kind = error instanceof PaperError ? error.kind : 'unknown';
    const expired = [
      'not_signed_in',
      'session_expired',
      'account_mismatch',
      'permission_denied',
    ].includes(kind);
    const offline = [
      'network_error',
      'offline',
      'machine_offline',
      'timeout',
      'server_error',
      'rate_limited',
    ].includes(kind);
    this.save({
      connection: expired ? 'expired' : offline ? 'offline' : this.data.connection,
      nextCheck: this.next(),
      approval: undefined,
      pending: this.data.pending || !!this.data.approval,
    });
  }
  review(preview: PaperSyncPreview) {
    const changed = preview.files.length;
    const stale =
      !!this.data.approval &&
      (this.data.approval.revision !== preview.revision ||
        preview.files.some((file) => file.kind === 'conflict'));
    this.save({
      reviewed: preview.revision,
      changed,
      connection: 'ready',
      lastCheck: this.now(),
      nextCheck: this.next(),
      uncertain: false,
      pending: changed > 0 && (this.data.pending || stale),
      approval: stale ? undefined : this.data.approval,
    });
  }
  approve(input: PaperPublishInput) {
    if (
      !this.binding.autoSync ||
      !this.binding.intervalMinutes ||
      this.data.uncertain ||
      this.data.connection !== 'ready' ||
      this.data.reviewed !== input.revision ||
      Object.keys(input.resolutions ?? {}).length > 0
    ) {
      throw new PaperError('stale', 'Review the current revision before scheduling.');
    }
    this.save({
      approval: { revision: input.revision, files: input.files },
      pending: false,
      nextCheck: this.next(),
    });
  }
  async publish(
    input: PaperPublishInput,
    send: (input: PaperPublishInput) => Promise<PaperPublishResult>,
  ) {
    if (this.data.uncertain || input.revision !== this.data.reviewed)
      throw new PaperError('stale', 'Review changes again.');
    this.save({ approval: undefined, reviewed: undefined, uncertain: true });
    try {
      const report = await send(input);
      const succeeded = new Set(
        report.results
          .filter((file) => file.ok && input.files.includes(file.path))
          .map((file) => file.path),
      ).size;
      const failed = succeeded !== input.files.length;
      this.save({
        uncertain: failed,
        connection: 'ready',
        lastCheck: this.now(),
        nextCheck: this.next(),
        changed: Math.max(0, this.data.changed - succeeded),
        pending: failed,
        revision: this.data.revision + 1,
      });
      return report;
    } catch (error) {
      this.save({ pending: true });
      throw error;
    }
  }
  async tick(
    check: () => Promise<PaperSyncPreview>,
    send: (input: PaperPublishInput) => Promise<PaperPublishResult>,
  ) {
    if (!this.due) return;
    // Claim the tick before yielding to the network. Wakeups coalesce into one check.
    this.save({ nextCheck: this.next() });
    const preview = await check();
    this.review(preview);
    const approved = this.data.approval;
    if (approved && this.binding.autoSync) await this.publish(approved, send);
  }
}
