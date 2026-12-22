import type { MockHcClient } from '@muho/hc-client';
import { NodeConfigSchema } from '@muho/shared';
import type { MuhoDaemon } from '../src/index.ts';

export async function liveAgent(
  daemon: MuhoDaemon,
  hc: MockHcClient,
  missionId: string,
  id: string,
  role: 'review' | 'dispatcher' | 'normal' = 'review',
  status: 'working' | 'idle' = 'working',
) {
  const path = daemon.store.missionRoot(missionId);
  if (!daemon.store.getNodeRow(missionId, id)) {
    daemon.store.addNodeToMission(
      missionId,
      NodeConfigSchema.parse({
        id,
        parent: null,
        description: role,
        node_role: role,
        hc: { machine: 'local', space: missionId, tag: id },
        workspace: { path, isolation: 'none' },
        agent: { client: 'codex', role },
      }),
    );
  }
  const term = await hc.terminalRun({
    cwd: path,
    labels: { 'muho.managed': '1', 'muho.mission': missionId, 'muho.node': id },
  });
  term.status = { state: status };
  daemon.store.patchNodeRuntime(missionId, id, {
    address: term.address,
    hcStatus: status,
    reconcileState: 'synced',
  });
  return term;
}

export function authorize(daemon: MuhoDaemon, missionId: string, id: string, reviewer = 'auditor') {
  const { revision } = daemon.kanban.requirements.get(missionId, id);
  const { request } = daemon.scheduler.review.operate(missionId, id, {
    action: 'request',
    revision,
    reviewer,
  });
  if (!request) throw new Error('Review was not assigned');
  daemon.scheduler.review.submit(missionId, reviewer, {
    id,
    revision,
    request,
    verdict: 'approved',
    evidence: 'Reproduced against the input fixture',
    scope: 'Only the specified card in this workspace',
    acceptance: 'Run the regression suite',
  });
  daemon.scheduler.review.operate(missionId, id, { action: 'authorize', revision, request });
  return revision;
}
