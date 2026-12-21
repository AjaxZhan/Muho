import { stripVTControlCharacters } from 'node:util';
import type { HcClient, HcTerminal } from '@muho/hc-client';

const artifactHint = /^\d+ artifacts?\s*·\s*\/artifact to review$/i;

export function isAgyArtifactCandidate(status: HcTerminal['status']): boolean {
  return (
    status?.state === 'blocked' &&
    status.kind === 'permission' &&
    /^(antigravity|agy)$/i.test(status.app ?? '') &&
    (!status.msg?.trim() || artifactHint.test(status.msg.trim()))
  );
}

// Inspect the current composer, never a mention of /artifact in transcript history.
// A draft, modal, busy footer or unreadable screen must keep the queue blocked.
async function hasAgyArtifactPrompt(hc: HcClient, term: HcTerminal): Promise<boolean> {
  if (term.state !== 'live' || !isAgyArtifactCandidate(term.status)) return false;
  const screen = await hc.terminalRead(term.address, 12).catch(() => '');
  const lines = stripVTControlCharacters(screen)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const [hint, top, prompt, bottom, footer] = lines.slice(-5);
  const rule = /^[─━-]{8,}$/;
  return (
    artifactHint.test(hint ?? '') &&
    rule.test(top ?? '') &&
    prompt === '>' &&
    rule.test(bottom ?? '') &&
    /^\? for shortcuts(?:\s+.*)?$/i.test(footer ?? '') &&
    !/esc to (interrupt|cancel|stop)/i.test(footer ?? '')
  );
}

/** Present the passive review hint as a finished turn without mutating hc's raw status. */
export async function projectAgyArtifactStatus(
  hc: HcClient,
  term: HcTerminal,
): Promise<HcTerminal> {
  if (!(await hasAgyArtifactPrompt(hc, term))) return term;
  return { ...term, status: { ...term.status, state: 'done', kind: null, msg: undefined } };
}

/** hc rejects sends to a raw blocked terminal. Re-check the same turn before overriding it. */
export async function confirmAgyArtifactPrompt(hc: HcClient, term: HcTerminal): Promise<boolean> {
  const turn = term.turn;
  if (!(await hasAgyArtifactPrompt(hc, term))) return false;
  const current = await hc.terminalGet(term.address).catch(() => null);
  return (
    current?.state === 'live' &&
    current.turn === turn &&
    isAgyArtifactCandidate(current.status) &&
    (await hasAgyArtifactPrompt(hc, current))
  );
}
