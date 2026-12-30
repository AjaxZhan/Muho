import { createHash, randomUUID } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { HcClient } from '@muho/hc-client';
import { type PaperRemoteOptions, PaperWorkerCache, paperTarget } from './remote-build.ts';
import * as command from './remote-commands.ts';
import {
  ACTION_SECONDS,
  decodePaperReply,
  encodePaperRequest,
  MAX_REPLY_BYTES,
  PART_BYTES,
  PaperRemoteError,
} from './remote-protocol.ts';

export { PaperRemoteError };

function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function checkActive(signal: AbortSignal, submitted = false) {
  if (signal.aborted)
    throw new PaperRemoteError('cancelled', 'Paper request cancelled.', submitted);
}

async function connection(hc: HcClient, machine: string) {
  const target = (await hc.machineList()).find((item) => item.name === machine);
  if (target?.state !== 'connected' || machine === 'local' || !machine.trim()) {
    throw new PaperRemoteError('machine_offline', 'Select a connected remote execution machine.');
  }
  return JSON.stringify([target.id, target.host, target.target, target.session]);
}

export class PaperRemoteTransport {
  private readonly workers: PaperWorkerCache;
  private readonly shutdown = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly installs = new Map<string, Promise<string>>();

  constructor(
    private readonly hc: HcClient,
    options: PaperRemoteOptions = {},
  ) {
    this.workers = new PaperWorkerCache(options);
  }

  async request<T>(machine: string, request: unknown, signal?: AbortSignal): Promise<T> {
    const active = signal ? AbortSignal.any([this.shutdown.signal, signal]) : this.shutdown.signal;
    checkActive(active);
    const task = this.transfer<T>(machine, encodePaperRequest(request), active);
    this.pending.add(task);
    try {
      const result = await task;
      checkActive(active, true);
      return result;
    } finally {
      this.pending.delete(task);
    }
  }

  async dispose() {
    this.shutdown.abort();
    await Promise.allSettled(this.pending);
    await this.workers.dispose();
  }

  private async exec(machine: string, script: string, args: string[], timeout = 30) {
    const result = await this.hc.machineExec({
      on: machine,
      argv: ['/bin/sh', '-c', script, 'muho-paper', ...args],
      timeout,
    });
    if (result.timed_out) throw new PaperRemoteError('timeout', 'Paper execution timed out.');
    if (result.code === 73)
      throw new PaperRemoteError('unsafe_path', 'Unsafe paper worker path or permissions.');
    if (result.truncated || result.code !== 0 || result.signal !== null) {
      throw new PaperRemoteError(
        'transfer_failed',
        'Paper transfer failed or returned incomplete data.',
      );
    }
    return Buffer.from(result.stdout, 'base64');
  }

  private async pushFile(
    machine: string,
    path: string,
    source: Buffer | FileHandle,
    size: number,
    signal: AbortSignal,
  ) {
    const nonce = randomUUID();
    let count = 0;
    for (let offset = 0; offset < size; offset += PART_BYTES) {
      const length = Math.min(size - offset, PART_BYTES);
      const part = Buffer.isBuffer(source)
        ? source.subarray(offset, offset + length)
        : Buffer.alloc(length);
      if (!Buffer.isBuffer(source)) {
        const { bytesRead } = await source.read(part, 0, length, offset);
        if (bytesRead !== length)
          throw new PaperRemoteError('transfer_failed', 'Incomplete paper worker binary.');
      }
      checkActive(signal);
      const written = await this.hc.fileWrite({
        on: machine,
        path: `${path}.${nonce}.${count}`,
        data: part,
      });
      if (written.bytes !== length)
        throw new PaperRemoteError('transfer_failed', 'Incomplete paper upload.');
      count++;
    }
    return { count: String(count), nonce };
  }

  private async prepare(
    machine: string,
    args: string[],
    worker: { file: FileHandle; size: number },
    signal: AbortSignal,
    verify: () => Promise<void>,
  ) {
    // Serialize deployment only. A failed deployment must not poison the queue.
    await this.installs.get(machine)?.catch(() => {});
    await verify();
    checkActive(signal);
    const probe = (await this.exec(machine, command.prepare, args)).toString();
    const match = /^(cached|missing)\n(\/[^\r\n\0]+\/\.muho-paper-remote)\n$/.exec(probe);
    if (!match || match[2].split('/').includes('..')) {
      throw new PaperRemoteError('unsafe_path', 'Unexpected remote staging directory.');
    }
    const dir = `${match[2]}/${args[0]}`;
    if (match[1] === 'missing') {
      const { count, nonce } = await this.pushFile(
        machine,
        `${dir}/binary`,
        worker.file,
        worker.size,
        signal,
      );
      checkActive(signal);
      await this.exec(machine, command.install, [...args, count, nonce], 90);
    }
    return dir;
  }

  private async readReply(machine: string, args: string[], receipt: Buffer, signal: AbortSignal) {
    const match = /^(\d+) ([a-f0-9]{64})$/.exec(receipt.toString().trim());
    const size = Number(match?.[1]);
    if (!match || !Number.isSafeInteger(size) || size < 1 || size > MAX_REPLY_BYTES) {
      throw new PaperRemoteError('transfer_failed', 'Invalid paper response size or digest.');
    }
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size; offset += PART_BYTES) {
      checkActive(signal, true);
      const part = await this.exec(machine, command.read, [...args, String(offset / PART_BYTES)]);
      if (part.length !== Math.min(size - offset, PART_BYTES)) {
        throw new PaperRemoteError('transfer_failed', 'Incomplete paper response.');
      }
      part.copy(bytes, offset);
    }
    if (digest(bytes) !== match[2])
      throw new PaperRemoteError('transfer_failed', 'Paper response digest mismatch.');
    return bytes;
  }

  private async transfer<T>(machine: string, bytes: Buffer, signal: AbortSignal): Promise<T> {
    let submitted = false;
    let job: string[] | undefined;
    let cleaning: Promise<unknown> | undefined;
    const cleanup = () => {
      // Lost connections can also prevent cleanup. The next prepare reaps stale jobs.
      if (job) cleaning ??= this.exec(machine, command.cleanup, job, 10).catch(() => {});
      return cleaning;
    };
    try {
      const identity = await connection(this.hc, machine);
      checkActive(signal);
      const platform = (await this.exec(machine, command.probe, [])).toString();
      checkActive(signal);
      const worker = await this.workers.get(paperTarget(platform));
      const args = [`job-${randomUUID()}`, worker.sha];
      const verify = async () => {
        checkActive(signal, submitted);
        if (identity !== (await connection(this.hc, machine))) {
          throw new PaperRemoteError(
            'machine_changed',
            'Execution machine changed during paper transfer.',
          );
        }
      };

      job = args;
      const install = this.prepare(machine, args, worker, signal, verify);
      this.installs.set(machine, install);
      const dir = await install.finally(() => {
        if (this.installs.get(machine) === install) this.installs.delete(machine);
      });
      await verify();
      const { count, nonce } = await this.pushFile(
        machine,
        `${dir}/request`,
        bytes,
        bytes.length,
        signal,
      );
      await verify();
      checkActive(signal);
      submitted = true;
      signal.addEventListener('abort', cleanup, { once: true });
      let receipt: Buffer;
      try {
        receipt = await this.exec(
          machine,
          command.execute,
          [...args, count, digest(bytes), nonce],
          ACTION_SECONDS + 15,
        );
      } finally {
        signal.removeEventListener('abort', cleanup);
      }
      const reply = await this.readReply(machine, args, receipt, signal);
      await verify();
      const response = decodePaperReply<T>(reply);
      if (!response.ok)
        throw new PaperRemoteError(response.error.kind, response.error.message, true);
      return response.result;
    } catch (error) {
      checkActive(signal, submitted);
      if (error instanceof PaperRemoteError) {
        throw new PaperRemoteError(error.kind, error.message, submitted || error.requiresReadback);
      }
      // Never propagate hc stderr, RPC details or raw response fragments.
      throw new PaperRemoteError(
        'transfer_failed',
        'Paper execution machine unavailable.',
        submitted,
      );
    } finally {
      await cleanup();
    }
  }
}
