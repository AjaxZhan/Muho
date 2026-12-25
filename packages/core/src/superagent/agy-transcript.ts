import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getHarnessAdapter } from '../harnesses/index.ts';

const logNames = ['transcript_full.jsonl', 'transcript.jsonl'];

export function agyBatchId(text: string) {
  return /^\s*(?:<USER_REQUEST>\s*)?\[muho_batch id=(SAB-[a-f0-9]+)\]/.exec(text)?.[1];
}

/** Router sessions share one cwd. Only the injected user envelope identifies a fresh launch. */
export async function findAgyRouterTranscript(
  home: string,
  sessionId: string | null,
  batch?: { batchId: string | null; createdAt: number },
) {
  const brain = join(home, '.gemini', 'antigravity-cli', 'brain');
  const logs = (id: string) => logNames.map((name) => ({
    sessionId: id,
    logPath: join(brain, id, '.system_generated', 'logs', name),
  }));
  if (sessionId) {
    if (!/^[\w-]+$/.test(sessionId)) return null;
    return logs(sessionId).find(({ logPath }) => Bun.file(logPath).size > 0) ?? null;
  }
  if (!batch?.batchId) return null;

  const { batchId, createdAt } = batch;
  const marker = `[muho_batch id=${batchId}]`;
  const dirs = await readdir(brain, { withFileTypes: true }).catch(() => []);
  const candidates = dirs
    .filter((dir) => dir.isDirectory())
    .flatMap((dir) => logs(dir.name))
    .map((log) => ({ ...log, file: Bun.file(log.logPath) }))
    // Allow for coarse filesystem timestamps. Do not read older conversations.
    .filter(({ file }) => file.size > 0 && file.lastModified >= createdAt - 2000)
    .sort((a, b) => b.file.lastModified - a.file.lastModified);

  // Bound the search even on machines with years of unrelated AGY conversations.
  for (const { sessionId, logPath, file } of candidates.slice(0, 40)) {
    const tail = await file.slice(Math.max(0, file.size - 512 * 1024)).text().catch(() => '');
    if (!tail.includes(marker)) continue;
    const turns = getHarnessAdapter('agy').normalizeSessionTurns(tail, 0);
    if (turns.some((turn) => turn.role === 'user' && agyBatchId(turn.text) === batchId)) {
      return { sessionId, logPath };
    }
  }
  return null;
}
