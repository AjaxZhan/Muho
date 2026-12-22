import { useState } from 'react';
import type { KanbanCard, Mission } from '../types/muho';

export type RequirementAction =
  | { action: 'request'; reviewer: string }
  | { action: 'authorize'; request: string }
  | { action: 'withdraw' }
  | { action: 'release'; claimId: string; verification: string };

export type UpdateRequirement = (cardId: string, input: RequirementAction & { revision: string }) => Promise<void>;

export function requirementLabel(card: KanbanCard) {
  const state = card.requirement;
  if (state?.reason) return '需核实';
  if (state?.claim) return '已认领';
  if (state?.approved) return '已核准';
  if (state?.inboxId) return '待你决定';
  switch (state?.review?.verdict) {
    case 'approved': return '待你授权';
    case 'needs_info': return '待补充';
    case 'rejected': return '已驳回';
    default: return state?.reviewer ? '审核中' : '待审核';
  }
}

export function RequirementReview({ mission, card, onUpdate }: {
  mission: Mission;
  card: KanbanCard;
  onUpdate: UpdateRequirement;
}) {
  const [selected, setSelected] = useState('');
  const [verification, setVerification] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const state = card.requirement;
  if (!state?.revision) return null;
  const {revision, review, request, claim} = state;
  const candidates = mission.nodes.filter(node =>
    node.agent && node.ownership !== 'adopted' && node.nodeRole !== 'dispatcher' &&
    node.id !== (mission.scheduler?.dispatcher_node ?? 'dispatcher') &&
    node.reconcileState === 'synced' && !node.agentLost && !node.deliveryHold &&
    (node.status === 'idle' || node.status === 'done') && !node.queuedMessages.length &&
    node.id !== card.assigneeNodeId && !state.proposers?.includes(node.id)
  );
  const reviewer = candidates.find(node => node.id === selected)?.id ??
    candidates.find(node => node.nodeRole === 'review')?.id ?? candidates[0]?.id;

  const submit = async (action: RequirementAction) => {
    setBusy(true);
    setError('');
    try {
      await onUpdate(card.id, { ...action, revision });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-2 rounded-xl border border-hairline p-3 text-[12px] text-secondary">
      <legend className="px-1 font-medium text-primary">开工前需求审核 · {requirementLabel(card)}</legend>
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <span title={revision}>版本 {revision.slice(0, 8)}</span>
        {state.reviewer && <span>审核节点 {state.reviewer}</span>}
        {claim && <span>执行节点 {claim.targetNode}</span>}
      </div>
      {state.reason && <p role="status">{state.reason}</p>}
      {review && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <dt>依据</dt><dd>{review.evidence}</dd>
          {review.scope && <><dt>范围</dt><dd>{review.scope}</dd></>}
          {review.acceptance && <><dt>验收</dt><dd>{review.acceptance}</dd></>}
          {review.question && <><dt>请示</dt><dd>{review.question}</dd></>}
        </dl>
      )}
      {state.answer && <p>用户答复 · {state.answer}</p>}
      {state.inboxId && <p>请在实时关注栏答复，原审核节点会继续审核本版。</p>}
      {error && <p role="alert" className="text-red-500">{error}</p>}
      {!claim && !state.approved && (
        reviewer ? (
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="独立审核节点" className="min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-2 py-1.5"
              value={reviewer} onChange={event => setSelected(event.target.value)}>
              {candidates.map(node => <option key={node.id} value={node.id}>{node.name || node.id} {node.nodeRole === 'review' ? '· 审核' : ''}</option>)}
            </select>
            <button type="button" className="rounded-lg border border-hairline px-3 py-1.5 hover:bg-elevated"
              onClick={() => void submit({ action: 'request', reviewer })}>
              {state.reviewer ? '重新送审' : '送审'}
            </button>
          </div>
        ) : <p>需要一个空闲、独立的受管 Agent 节点。可等待节点空闲或在拓扑图中添加。</p>
      )}
      {review?.verdict === 'approved' && review.scope && review.acceptance && request &&
        !state.approved && !state.reason && !state.inboxId && !claim && (
        <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-[var(--accent-fg)]"
          onClick={() => void submit({ action: 'authorize', request })}>确认本版范围与验收，授权自动派发</button>
      )}
      {state.approved && !claim && <p>{!mission.scheduler?.enabled ? '自动调度已关闭。' : card.status === 'todo' ? '依赖完成且有配额时可派发。' : '移入 Todo 后可参与调度。'}</p>}
      {(state.approved || claim || state.inboxId) && !state.reason && (
        <button type="button" onClick={() => void submit({ action: 'withdraw' })}>撤回未执行的派单与授权</button>
      )}
      {claim && state.reason && (
        <div className="flex flex-wrap gap-2">
          <input className="min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-2 py-1.5"
            placeholder="已核实的执行情况" value={verification} onChange={event => setVerification(event.target.value)} />
          <button type="button" disabled={!verification.trim()} onClick={() => void submit({ action: 'release', claimId: claim.id, verification })}>结束旧委派</button>
        </div>
      )}
    </fieldset>
  );
}
