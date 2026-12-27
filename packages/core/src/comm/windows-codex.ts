import { stripVTControlCharacters } from 'node:util';
import type { HcClient, HcSendResult, HcTerminal } from '@muho/hc-client';

// Only the last composer can be submitted. Transcript echoes, partial pastes,
// opaque paste chips and extra draft text are insufficient evidence.
function matchesComposer(screen: string, text: string): boolean {
  const lines = stripVTControlCharacters(screen)
    .split(/\r?\n/)
    .map((line) => line.trim());
  let prompt = lines.length - 1;
  while (prompt >= 0 && !/^[›»](?:\s|$)/.test(lines[prompt])) prompt--;
  if (prompt < 0) return false;
  const draft = lines.slice(prompt);
  draft[0] = draft[0].slice(1).trimStart();
  const footer = draft.findIndex((line) =>
    /^(?:\? for shortcuts\b|(?:gpt-|codex\b|o[134]\b).*(?:·|context left))/i.test(line),
  );
  if (footer >= 0) {
    if (draft.slice(footer + 1).some(Boolean)) return false;
    draft.length = footer;
  }
  // hc trims padding at soft wraps. Match every visible character in order,
  // allowing whitespace to disappear only at a line boundary.
  let remaining = text.trim();
  for (const line of draft) {
    if (!remaining.startsWith(line)) return false;
    remaining = remaining.slice(line.length).trimStart();
  }
  return remaining.length === 0;
}

/** Finish a stranded paste once, without resending the prompt or assuming a keypress started it. */
export async function confirmWindowsCodexSend(
  hc: HcClient,
  terminal: HcTerminal,
  text: string,
  receipt: HcSendResult,
  stillCurrent: () => boolean,
): Promise<HcSendResult> {
  if (
    !hc.terminalKeys ||
    receipt.started !== false ||
    (receipt.status !== 'idle' && receipt.status !== 'done') ||
    terminal.status?.app !== 'codex' ||
    terminal.turn !== receipt.turn
  )
    return receipt;

  const { address, created_ms, pid } = terminal;
  const sameCodex = (current: HcTerminal) =>
    current.address === address &&
    current.state === 'live' &&
    current.created_ms === created_ms &&
    current.pid === pid &&
    current.status?.app === 'codex';
  try {
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await Bun.sleep(200);
      const screen = await hc.terminalRead(address, 80);
      if (!matchesComposer(screen, text)) return receipt;
      const current = await hc.terminalGet(address);
      if (
        !sameCodex(current) ||
        current.turn !== receipt.turn ||
        current.status?.state !== receipt.status ||
        !stillCurrent()
      )
        return receipt;
    }
    // A non-character key flushes Codex's Windows paste burst before Enter.
    await hc.terminalKeys(address, ['right', 'enter']);
    for (let attempt = 0; attempt < 10; attempt++) {
      await Bun.sleep(100);
      const current = await hc.terminalGet(address);
      if (!sameCodex(current) || !stillCurrent()) break;
      if (current.status?.state === 'working' || current.turn > receipt.turn) {
        return { ...receipt, started: true };
      }
    }
  } catch {
    // The original send reached the PTY. A failed probe must never requeue it.
  }
  return receipt;
}
