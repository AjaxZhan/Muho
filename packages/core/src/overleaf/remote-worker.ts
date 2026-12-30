import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { checkedDirectory } from './compiler-files.ts';
import { paperError, type RemotePaperJob } from './paper-actions.ts';
import { PaperExecution } from './paper-execution.ts';

async function execute() {
  const { serverId, job } = (await Bun.stdin.json()) as { serverId: string; job: RemotePaperJob };
  if (!serverId || !job) throw new Error('Missing paper worker arguments');
  const namespace = createHash('sha256').update(serverId).digest('hex');
  const home = await checkedDirectory(join(homedir(), '.muho-paper-remote', namespace), true);
  const execution = new PaperExecution(home);
  try {
    const response = await execution.run(job, AbortSignal.timeout(175000));
    return { ok: true, result: Buffer.isBuffer(response) ? response.toString('base64') : response };
  } finally {
    await execution.dispose();
  }
}

const reply = await execute().catch((error) => {
  const { kind, message } = paperError(error);
  return { ok: false, error: { kind, message } };
});
await Bun.write(Bun.stdout, JSON.stringify(reply));
