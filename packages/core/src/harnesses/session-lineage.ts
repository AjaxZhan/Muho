import type { HcClient } from '@muho/hc-client';
import type { HarnessClient } from '@muho/shared';
import { codexSessionQuery } from './codex-assets.ts';
import {
  agySessionQuery,
  mcodeSessionQuery,
  ompSessionQuery,
  openCodeSessionQuery,
  sessionQueryArgv,
} from './harness-assets.ts';
import type { NodeLaunchContext } from './index.ts';

const lineageQueries: Partial<Record<HarnessClient, string>> = {
  agy: agySessionQuery,
  codex: codexSessionQuery,
  mcode: mcodeSessionQuery,
  omp: ompSessionQuery,
  opencode: openCodeSessionQuery,
};

type LineageContext = NodeLaunchContext & { transcriptPath?: string | null };
type SessionRole = 'root' | 'child' | 'unknown';

async function probeSessionRole(ctx: LineageContext, hc: HcClient): Promise<SessionRole> {
  const agent = ctx.node.agent;
  if (!agent?.session_id?.trim()) return 'unknown';
  const script = lineageQueries[agent.client];
  if (!script) return 'unknown';
  const machine = ctx.node.hc.machine;
  const expectedSessionId = agent.session_id;
  const argv = sessionQueryArgv(
    { effectiveWorkspacePath: ctx.effectiveWorkspacePath, expectedSessionId },
    script,
    'child',
    ctx.transcriptPath ?? '',
  );
  try {
    const res = await hc.machineExec({
      on: machine === 'local' ? undefined : machine,
      argv,
      timeout: 10,
    });
    if (res.code !== 0 || res.timed_out || res.truncated || !res.stdout) return 'unknown';
    const result = JSON.parse(Buffer.from(res.stdout, 'base64').toString('utf8'));
    if (result?.childSessionId === expectedSessionId) return 'child';
    return result?.rootSessionId === expectedSessionId ? 'root' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Only affirmative root evidence can confirm an AGY session without a native root ID. */
export async function agySessionRole(ctx: LineageContext, hc: HcClient): Promise<SessionRole> {
  if (ctx.node.agent?.client !== 'agy') return 'unknown';
  return probeSessionRole(ctx, hc);
}

/** A negative result includes unavailable evidence. Only a confirmed child invalidates a legacy pin. */
export async function isKnownChildSession(ctx: LineageContext, hc: HcClient): Promise<boolean> {
  return (await probeSessionRole(ctx, hc)) === 'child';
}
