import { and, desc, eq } from 'drizzle-orm';
import { messages, pendingRefs, superagentTracks, taskRounds } from '../db/schema.ts';
import type { MissionStore } from '../storage/mission-store.ts';

export type Round = typeof taskRounds.$inferSelect;

export function currentRound(store: MissionStore, missionId: string, cardId: string) {
  return store.db
    .select()
    .from(taskRounds)
    .where(and(eq(taskRounds.missionId, missionId), eq(taskRounds.cardId, cardId)))
    .orderBy(desc(taskRounds.createdAt))
    .limit(1)
    .get();
}

export function roundForMessage(store: MissionStore, messageId: string | null) {
  return messageId
    ? store.db.select().from(taskRounds).where(eq(taskRounds.messageId, messageId)).get()
    : undefined;
}

// A reference to an old delivery or result follows its card across subsequent rounds.
// References to a user input can precede the first dispatch, or match several split tasks.
export function pendingReferences(store: MissionStore) {
  return store.db
    .select({ ref: pendingRefs, card: taskRounds.cardId, mission: taskRounds.missionId })
    .from(pendingRefs)
    .leftJoin(taskRounds, eq(taskRounds.id, pendingRefs.roundId))
    .all();
}

export function pendingUpdates(store: MissionStore, round: Round, refs = pendingReferences(store)) {
  return refs
    .filter(({ ref, card, mission }) =>
      ref.roundId
        ? card === round.cardId && mission === round.missionId
        : ref.originIds.some((id) => round.originIds.includes(id)),
    )
    .map(({ ref }) => ref.entryId);
}

export function callbackTask(store: MissionStore, messageId: string | null) {
  const round = roundForMessage(store, messageId);
  if (!round) return;
  const pending = pendingUpdates(store, round);
  const node = store.getNodeRow(round.missionId, round.targetNode);
  return {
    roundId: round.id,
    cardId: round.cardId,
    acceptance: round.selection.acceptance,
    pending,
    phase: round.phase,
    held: !!node?.deliveryHold,
    current: currentRound(store, round.missionId, round.cardId)?.id === round.id,
  };
}

// A human answer is delivered through the existing inbox path. Follow the next
// execution turn only when the question has an unambiguous task owner.
export function recordTaskAnswer(
  store: MissionStore,
  missionId: string,
  nodeId: string,
  title: string,
  messageId: string,
) {
  const active = store.db
    .select({ round: taskRounds, turn: messages.targetTurn })
    .from(taskRounds)
    .innerJoin(messages, eq(messages.id, taskRounds.messageId))
    .where(
      and(
        eq(taskRounds.missionId, missionId),
        eq(taskRounds.targetNode, nodeId),
        eq(taskRounds.phase, 'sent'),
        eq(messages.status, 'delivered'),
      ),
    )
    .all();
  const matches =
    active.length === 1
      ? active
      : active.filter(({ round }) => title.split(/[^a-zA-Z0-9_-]+/).includes(round.cardId));
  if (matches.length !== 1) return;
  const { round, turn } = matches[0];
  const node = store.getNodeRow(missionId, nodeId);
  if (
    !node ||
    node.hcAddress !== round.selection.address ||
    (round.selection.sessionId && round.selection.sessionId !== node.sessionId)
  )
    return;
  store.db
    .update(taskRounds)
    .set({ selection: { ...round.selection, answerMessageId: messageId } })
    .where(eq(taskRounds.id, round.id))
    .run();
  store.db
    .update(superagentTracks)
    .set({
      baselineTurn: Math.max(turn ?? 0, node.lastTurn),
      status: 'watching',
      settledAt: null,
    })
    .where(eq(superagentTracks.id, round.selection.trackId ?? ''))
    .run();
}

export function answerCovered(store: MissionStore, round: Round, turn: number) {
  if (!round.selection.answerMessageId) return true;
  const answer = store.db
    .select()
    .from(messages)
    .where(eq(messages.id, round.selection.answerMessageId))
    .get();
  return answer?.status === 'delivered' && answer.targetTurn !== null && answer.targetTurn <= turn;
}
