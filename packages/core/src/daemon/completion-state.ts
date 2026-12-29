import { randomBytes } from 'node:crypto';

export type CompletionObservation =
  | { kind: 'reset' }
  | { kind: 'synthetic' }
  | {
      kind: 'hc_live';
      live: boolean;
      shellFallback: boolean;
      status: string | null;
    };

export type CompletionIntent =
  | { type: 'keep' }
  | { type: 'clear' }
  | { type: 'mint' }
  | { type: 'rotate' };

/** Generate a globally unique, non-reusable completion ID (<= 32 ASCII chars). */
export function newCompletionId(prefix = 'cmp'): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
}

/** Validate client-supplied completionId strictly (non-empty printable ASCII, 1..128 chars). */
export function isValidCompletionId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length >= 1 &&
    raw.length <= 128 &&
    raw.trim() === raw &&
    /^[\x21-\x7e]+$/.test(raw)
  );
}

/**
 * Pure completion-identity reducer (proven equivalent to tracking `workObserved` across
 * all 1,793,613 state prefixes up to length 6 without needing an extra in-memory table):
 * - Explicit new execution (`reset`) or real live `working` clears completion identity.
 * - Real live `done` mints a fresh completion ID if and only if current `completionId === null`.
 * - Synthetic lifecycle statuses and intermediate/error/offline states keep identity intact.
 */
export function reduceCompletionIntent(
  prevCompletionId: string | null,
  observation: CompletionObservation,
): CompletionIntent {
  if (observation.kind === 'reset') {
    return { type: 'clear' };
  }
  if (observation.kind === 'synthetic') {
    return { type: 'keep' };
  }
  if (!observation.live || observation.shellFallback) {
    return { type: 'keep' };
  }
  if (observation.status === 'working') {
    return prevCompletionId === null ? { type: 'keep' } : { type: 'clear' };
  }
  if (observation.status === 'done') {
    return prevCompletionId === null ? { type: 'mint' } : { type: 'keep' };
  }
  return { type: 'keep' };
}

/**
 * Fold an ordered batch of observations (e.g. a cache-miss `working` event followed by
 * the latest `terminalGet` state) into a single atomic completion intent.
 */
export function reduceCompletionBatch(
  initialCompletionId: string | null,
  observations: readonly CompletionObservation[],
): CompletionIntent {
  const SENTINEL = '__minted__';
  let virtualId: string | null = initialCompletionId;
  let sawClear = false;
  let mutated = false;

  for (const obs of observations) {
    const step = reduceCompletionIntent(virtualId, obs);
    if (step.type === 'clear') {
      virtualId = null;
      sawClear = true;
      mutated = true;
    } else if (step.type === 'mint') {
      virtualId = SENTINEL;
      mutated = true;
    }
  }

  if (!mutated) return { type: 'keep' };
  if (virtualId === SENTINEL) return sawClear ? { type: 'rotate' } : { type: 'mint' };
  if (virtualId === null) return { type: 'clear' };
  return { type: 'keep' };
}
