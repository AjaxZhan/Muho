import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OverleafBinding } from '@muho/shared';
import { PaperSchedule } from '../src/daemon/paper-schedule.ts';
import { PaperError } from '../src/overleaf/paper-actions.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'paper-schedule-'));
  roots.push(home);
  const binding: OverleafBinding = {
    generation: 'one',
    machine: 'local',
    nodeId: 'writer',
    directory: '/paper',
    projectUrl: 'https://www.overleaf.com/project/000000000000000000000000',
    intervalMinutes: 5,
    autoSync: true,
    state: 'ready',
  };
  let time = 0;
  let calls = 0;
  const open = () => new PaperSchedule(home, 'demo', binding, () => time);
  const preview = { revision: 'v1', files: [{ kind: 'local' as const, path: 'paper.tex' }] };
  const input = { revision: 'v1', files: ['paper.tex'] };
  const send = async () => {
    calls++;
    return { results: [{ path: 'paper.tex', ok: true }] };
  };
  return {
    binding,
    open,
    preview,
    input,
    send,
    calls: () => calls,
    advance: () => {
      time += 600000;
    },
  };
}
test('one question per completion and no reapproval after a later edit', () => {
  const f = fixture();
  const s = f.open();
  s.checkpoint(1, 'one');
  const shown = s.status.revision;
  s.dismiss(shown);
  s.checkpoint(1, 'one');
  expect(s.status.pending).toBe(false);
  s.review(f.preview);
  s.approve(f.input);
  expect(f.open().status.scheduled).toBe(true);
  s.checkpoint(1, 'two');
  expect(s.status.pending).toBe(true);
  expect(() => s.dismiss(shown)).toThrow();
  expect(f.open().status.scheduled).toBe(false);
  expect(() => s.approve(f.input)).toThrow();
});
test('coalesces wakeups and rechecks on schedule, declines a changed revision', async () => {
  const f = fixture();
  const s = f.open();
  s.review(f.preview);
  s.approve(f.input);
  f.advance();
  const task = () => s.tick(async () => f.preview, f.send);
  await Promise.all([task(), task()]);
  expect(f.calls()).toBe(1);
  s.review(f.preview);
  s.approve(f.input);
  f.advance();
  await s.tick(async () => ({ ...f.preview, revision: 'v2' }), f.send);
  expect(f.calls()).toBe(1);
  expect(s.status.pending).toBe(true);
  expect(s.status.scheduled).toBe(false);
});
test('account expiry and unknown outcomes revoke approval and require readback', async () => {
  const f = fixture();
  const s = f.open();
  s.review(f.preview);
  s.approve(f.input);
  s.failure(new PaperError('session_expired', 'expired'));
  expect(s.status).toMatchObject({ scheduled: false, connection: 'expired' });
  s.review(f.preview);
  await expect(
    s.publish(f.input, async () => {
      throw new Error('disconnected');
    }),
  ).rejects.toThrow();
  const resumed = f.open();
  expect(resumed.status.uncertain).toBe(true);
  await expect(resumed.publish(f.input, f.send)).rejects.toThrow();
  expect(f.calls()).toBe(0);
  f.binding.generation = 'two';
  expect(f.open().status.uncertain).toBe(false);
});

test('cancelling while the remote check is in flight prevents a scheduled write', async () => {
  const f = fixture();
  const s = f.open();
  s.review(f.preview);
  s.approve(f.input);
  f.advance();
  const waiting = Promise.withResolvers<typeof f.preview>();
  const tick = s.tick(() => waiting.promise, f.send);
  s.cancel();
  waiting.resolve(f.preview);
  await tick;
  expect(f.calls()).toBe(0);
  s.approve(f.input);
  f.advance();
  await s.tick(
    async () => ({
      ...f.preview,
      files: [...f.preview.files, { path: 'b.tex', kind: 'conflict' }],
    }),
    f.send,
  );
  expect(f.calls()).toBe(0);
  expect(s.status.scheduled).toBe(false);
});
