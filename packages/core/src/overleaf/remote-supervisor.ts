import { existsSync } from 'node:fs';
import {
  ACTION_SECONDS,
  decodePaperReply,
  MAX_REPLY_BYTES,
  PaperRemoteError,
} from './remote-protocol.ts';

// Runs on the execution machine. Only the validated JSON reaches the staged response.
// stdin is a verified regular file, so the action needs no hc stdin support or argv payload.
export async function supervisePaperAction(): Promise<void> {
  if (!existsSync('request')) throw new Error('Cancelled paper request');
  const child = Bun.spawn([process.execPath], {
    stdin: 'inherit',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const deadline = Date.now() + ACTION_SECONDS * 1000;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    if (killTimer || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 1500);
  }
  // Removal of the private directory revokes this invocation only. Never signal a
  // PID read from disk, which might now belong to a different generation.
  const watch = setInterval(() => {
    if (Date.now() >= deadline || !existsSync('request')) stop();
  }, 100);
  process.once('SIGTERM', stop);
  try {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of child.stdout) {
      size += part.length;
      if (size > MAX_REPLY_BYTES) {
        throw new PaperRemoteError('payload_too_large', 'Paper reply exceeds 32 MiB.');
      }
      parts.push(part);
    }
    const code = await child.exited;
    if (killTimer) throw new PaperRemoteError('timeout', 'Remote paper action interrupted.');
    const reply = decodePaperReply(Buffer.concat(parts, size));
    if (code !== 0 && reply.ok) {
      throw new Error('Paper worker failed');
    }
    await Bun.write(Bun.stdout, JSON.stringify(reply));
  } catch (error) {
    stop();
    const failure =
      error instanceof PaperRemoteError
        ? error
        : new PaperRemoteError('worker_failed', 'Remote paper action failed.');
    await Bun.write(
      Bun.stdout,
      JSON.stringify({
        ok: false,
        error: { kind: failure.kind, message: failure.message },
      }),
    );
  } finally {
    await child.exited;
    clearInterval(watch);
    clearTimeout(killTimer);
    process.off('SIGTERM', stop);
  }
}
