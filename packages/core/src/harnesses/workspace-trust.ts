import { posix, win32 } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { HcClient, HcTerminal } from '@muho/hc-client';
import { resolveHarnessClientAlias } from '@muho/shared';

export interface WorkspaceTrustMatch {
  kind: 'agy' | 'claude' | 'codex' | 'kimi' | 'pi';
  path: string;
  openedFrom?: string;
  repositoryPrompt?: boolean;
  instructions?: string;
  keys: string[];
}

function screenLines(raw: string): string[] {
  return stripVTControlCharacters(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^─{4,}$/.test(s));
}

// Require all choices in order and exactly one focus indicator. A matching
// heading in scrollback must never supply context for an unrelated menu.
export function detectWorkspaceTrustPrompt(raw: string): WorkspaceTrustMatch | null {
  const lines = screenLines(raw);
  function menu(
    kind: WorkspaceTrustMatch['kind'],
    path: string,
    start: number,
    cursor: string,
    choices: string[],
    target: number,
    openedFrom?: string,
  ): WorkspaceTrustMatch | null {
    if (!posix.isAbsolute(path) && !win32.isAbsolute(path)) return null;
    let focus = -1;
    for (const [index, label] of choices.entries()) {
      const line = lines[start + index];
      if (line === label) continue;
      if (focus >= 0 || line !== cursor + ' ' + label) return null;
      focus = index;
    }
    if (focus < 0) return null;
    const keys = Array(Math.abs(target - focus)).fill(target > focus ? 'down' : 'up');
    keys.push('enter');
    return { kind, path, openedFrom, keys };
  }

  const path = lines[1]?.replace(/^│ /, '') ?? '';
  const repository = lines[0] === 'Trust this repository?';
  if (repository || lines[0] === 'Trust this folder?') {
    const opened = lines[2]?.replace(/^│ /, '');
    const wrapped = repository && opened === 'Opened from';
    const openedFrom = wrapped
      ? lines[3]?.replace(/^│ /, '')
      : repository
        ? /^Opened from (.+)$/.exec(opened ?? '')?.[1]
        : undefined;
    const first = wrapped ? 4 : openedFrom ? 3 : 2;
    if (lines.at(-1) !== 'enter to confirm · esc to cancel') return null;
    const description = lines.slice(first, -3).join(' ');
    if (
      !/^Files here can run code without asking\.(?: Learn more(?:: https:\/\/code\.claude\.com\/docs\/en\/permissions)?)?$/.test(
        description,
      )
    )
      return null;
    const match = menu(
      'claude',
      path,
      lines.length - 3,
      '❯',
      ['No, exit', repository ? 'Yes, I trust this repository' : 'Yes, I trust this folder'],
      1,
      openedFrom,
    );
    if (match && repository) match.repositoryPrompt = true;
    return match;
  }
  if (lines[0] === 'Do you trust the files in this folder?' && lines.length === 4) {
    return menu('claude', path, 2, '❯', ['1. Yes, proceed', '2. No, exit'], 0);
  }
  if (
    lines[0] === 'Accessing workspace:' &&
    lines[2] === 'Do you trust the contents of this project?' &&
    lines[3] === 'Antigravity CLI requires permission to read, edit, and execute files here.' &&
    lines[6] === '↑/↓ Navigate · enter Confirm' &&
    (lines.length === 7 || (lines.length === 8 && /^Gemini [\w .-]+ · \w+$/.test(lines[7]!)))
  ) {
    return menu('agy', path, 4, '>', ['Yes, I trust this folder', 'No, exit'], 0);
  }
  if (lines[0] === 'Trust this project?' && lines[1] === '↑↓ navigate · Enter select · Esc exit') {
    const instructions = lines[3] === 'Load project instructions';
    const check = instructions
      ? /^Check: ((?:\.muho-worktrees\/[\w.-]+\/[\w.-]+\/)?AGENTS\.md)$/.exec(lines[4] ?? '')
      : null;
    if (instructions ? !check : lines[3] !== 'No project integrations or instructions to activate.')
      return null;
    if (
      lines.slice(instructions ? 5 : 4, -2).join(' ') !==
      'Trust is remembered for this project, including future project config changes. Tool approvals follow your permission settings.'
    )
      return null;
    const match = menu('kimi', lines[2]!, lines.length - 2, '❯', ['Trust and continue', 'Exit'], 0);
    if (match && check) match.instructions = check[1];
    return match;
  }
  if (
    lines[0] === 'Trust project folder?' &&
    /^↑↓ navigate\s+enter select\s+escape\/ctrl\+c cancel$/.test(lines.at(-1)!)
  ) {
    const parent = posix.isAbsolute(path) ? posix.dirname(path) : win32.dirname(path);
    const parentLabel = 'Trust parent folder (' + parent + ')';
    const parentIndex = lines.length - 6;
    if (
      /^(?:→ )?Trust parent folder$/.test(lines[parentIndex] ?? '') &&
      lines[parentIndex + 1] === '(' + parent + ')'
    ) {
      lines.splice(parentIndex, 2, lines[parentIndex] + ' ' + lines[parentIndex + 1]);
    }
    const choices = [
      'Trust',
      'Trust (this session only)',
      'Do not trust',
      'Do not trust (this session only)',
    ];
    if (lines.at(-5)?.replace(/^→ /, '') === parentLabel) choices.splice(1, 0, parentLabel);
    const start = lines.length - choices.length - 1;
    if (
      lines.slice(2, start).join(' ') !==
      'This allows pi to load .pi settings and resources, install missing project packages, and execute project extensions.'
    )
      return null;
    return menu('pi', path, start, '→', choices, choices.indexOf('Trust (this session only)'));
  }
  if (
    lines[0] === 'Folder access' &&
    lines.slice(2, -3).join(' ') ===
      'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved.' &&
    lines.at(-1) === 'enter continue · esc back · ⌃c quit'
  ) {
    return menu(
      'codex',
      path,
      lines.length - 3,
      '›',
      ['1. Trust and continue', '2. Back to Agent Command Center'],
      0,
    );
  }
  return null;
}

const trustText =
  /^(?:WARNING: Claude Code running in Bypass Permissions mode|Trust (?:this (?:project|repository|folder)|project folder)\?|Do you trust the (?:contents|files)|Folder access$|(?:❯ |→ )?(?:Trust and continue|Trust \(this session only\)|Yes, I accept)$)/i;

function inputReady(client: string, screen: string): boolean {
  const lines = stripVTControlCharacters(screen)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (client === 'kimi') {
    const bottom = lines.slice(-5);
    const input = bottom.findIndex((line) => /^│\s*>\s*│$/.test(line));
    return (
      input >= 1 &&
      /^╭─+╮$/.test(bottom[input - 1]!) &&
      /^╰─+╯$/.test(bottom[input + 1] ?? '') &&
      /^context:\s*\d+(?:\.\d+)?%/i.test(bottom.at(-1) ?? '')
    );
  }
  if (client === 'pi') {
    const [top, bottom, , usage] = lines.slice(-4);
    return /^─{8,}$/.test(top ?? '') && /^─{8,}$/.test(bottom ?? '') && /%\//.test(usage ?? '');
  }
  if (client === 'claude')
    return lines.slice(-6).includes('❯') && !lines.some((line) => trustText.test(line));
  if (client === 'agy')
    return lines.slice(-6).includes('>') && lines.at(-1)?.startsWith('? for shortcuts') === true;
  return false;
}

export async function startupInputBlocked(
  hc: HcClient,
  term: HcTerminal,
  client: string,
): Promise<boolean> {
  if (term.turn !== 0 || !['kimi', 'pi', 'claude', 'agy', 'codex', 'omp'].includes(client))
    return false;
  const screen = await hc.terminalRead(term.address, term.rows ?? 60).catch(() => null);
  if (screen === null) return true;
  if (client === 'kimi') return !inputReady(client, screen);
  if (client === 'omp')
    return /Setup step \d+ of \d+|Select provider to login|press ⏎ to skip/i.test(screen);
  if (client === 'pi' && /^(?:Starting|Loading)/i.test(screen.trim())) return true;
  return screenLines(screen).some((line) => trustText.test(line));
}

export interface TrustScope {
  client: string;
  workspace: string;
  repository?: string;
  machine: string;
  launchAt: number;
  current: (term: HcTerminal) => boolean;
}

async function authorized(
  hc: HcClient,
  scope: TrustScope,
  match: WorkspaceTrustMatch,
): Promise<boolean> {
  if (match.kind !== scope.client || match.kind === 'codex') return false;
  if (
    match.instructions &&
    posix.join(match.path, match.instructions) !== posix.join(scope.workspace, 'AGENTS.md')
  )
    return false;
  if (!match.repositoryPrompt && match.path === scope.workspace) return true;
  if (match.kind === 'claude' && !match.repositoryPrompt) return false;
  if (match.openedFrom && match.openedFrom !== scope.workspace) return false;
  if (match.kind !== 'claude' && match.kind !== 'kimi') return false;
  if (!scope.repository || match.path !== scope.repository) return false;
  if (
    match.kind === 'claude' &&
    !match.openedFrom &&
    !scope.workspace.startsWith(scope.repository + '/.muho-worktrees/')
  )
    return false;
  // Only the explicitly configured Git root and its registered linked worktree.
  const result = await hc.machineExec({
    on: scope.machine === 'local' ? undefined : scope.machine,
    cwd: scope.repository,
    argv: ['git', 'worktree', 'list', '--porcelain', '-z'],
    timeout: 5,
  });
  if (result.code !== 0 || result.truncated || result.timed_out || result.signal) return false;
  const roots = Buffer.from(result.stdout, 'base64')
    .toString('utf8')
    .split('\0')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice(9));
  return roots[0] === scope.repository && roots.slice(1).includes(scope.workspace);
}

function processIdentity(term: HcTerminal, scope: TrustScope): string | null {
  const fg = term.foreground;
  const pid = fg?.pid ?? term.pid;
  const app = resolveHarnessClientAlias(term.status?.app);
  if (!fg || !pid || (term.status?.app && app !== scope.client)) return null;
  const name = fg.name || fg.argv?.[0];
  const runtime = /(?:^|[\\/])(?:node|bun|python[\d.]*)(?:\.exe)?$/i.test(name ?? '');
  const script = runtime ? fg.argv?.[1] : undefined;
  const client =
    resolveHarnessClientAlias(name) ??
    resolveHarnessClientAlias(script) ??
    (script?.endsWith('/pi-coding-agent/dist/bundle/cli.js') ? 'pi' : null);
  if (client !== scope.client || (fg?.cwd ?? term.cwd) !== scope.workspace) return null;
  return JSON.stringify([
    term.address,
    term.created_ms,
    term.pid,
    pid,
    fg?.name,
    fg?.argv,
    term.argv,
  ]);
}

export class WorkspaceTrustAutoConfirmer {
  private readonly attempts = new Map<
    string,
    { last: number; count: number; submitted: boolean }
  >();
  private readonly inflight = new Map<string, Promise<WorkspaceTrustMatch | null>>();

  async tryConfirm(
    hc: HcClient,
    term: HcTerminal,
    scope: TrustScope,
  ): Promise<WorkspaceTrustMatch | null> {
    const key = term.address + ':' + scope.launchAt;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const task = this.run(hc, term, scope)
      .catch(() => null)
      .finally(() => {
        if (this.inflight.get(key) === task) this.inflight.delete(key);
      });
    this.inflight.set(key, task);
    return task;
  }

  private async run(
    hc: HcClient,
    term: HcTerminal,
    scope: TrustScope,
  ): Promise<WorkspaceTrustMatch | null> {
    const { address } = term;
    const identity = processIdentity(term, scope);
    const valid = (live: HcTerminal) => {
      const age = Date.now() - scope.launchAt;
      return (
        age >= 0 &&
        age <= 120_000 &&
        (live.created_ms === undefined ||
          (live.created_ms <= Date.now() && Date.now() - live.created_ms <= 120_000)) &&
        live.state === 'live' &&
        live.turn === 0 &&
        live.labels['muho.managed'] === '1' &&
        live.labels['muho.ownership'] !== 'adopted' &&
        (!live.status || live.status.state === 'idle' || live.status.state === 'blocked') &&
        (!live.status?.kind || live.status.kind === 'permission') &&
        processIdentity(live, scope) === identity &&
        scope.current(live)
      );
    };
    if (!identity || !valid(term) || !hc.terminalKeys || scope.client === 'codex') return null;
    const key = address + ':' + scope.launchAt;
    const previous = this.attempts.get(key);
    if (
      previous &&
      (previous.submitted || previous.count >= 2 || Date.now() - previous.last < 1500)
    )
      return null;
    const read = () => hc.terminalRead(address, term.rows ?? 60);
    const initial = await read();
    const match = detectWorkspaceTrustPrompt(initial);
    if (!match || !valid(term) || !(await authorized(hc, scope, match)) || !valid(term))
      return null;
    const attempt = { last: Date.now(), count: (previous?.count ?? 0) + 1, submitted: false };
    this.attempts.set(key, attempt);
    if (this.attempts.size > 512) this.attempts.delete(this.attempts.keys().next().value!);

    for (const [step, keyName] of match.keys.entries()) {
      const live = await hc.terminalGet(address);
      if (!valid(live)) return null;
      const screen = await read();
      const focused = detectWorkspaceTrustPrompt(screen);
      if (step === 0 && initial !== screen) return null;
      if (
        !valid(live) ||
        !focused ||
        focused.kind !== match.kind ||
        focused.path !== match.path ||
        focused.openedFrom !== match.openedFrom ||
        focused.repositoryPrompt !== match.repositoryPrompt ||
        focused.instructions !== match.instructions ||
        focused.keys.join() !== match.keys.slice(step).join()
      )
        return null;
      if (keyName === 'enter') {
        const latest = await hc.terminalGet(address);
        if (!valid(latest)) return null;
        // Keep the final read adjacent to the key write. No RPC between them.
        if ((await read()) !== screen || !valid(latest)) return null;
        attempt.submitted = true;
      }
      await hc.terminalKeys(address, [keyName]);
      if (!valid(term)) return null;
      await Bun.sleep(100);
      if (!valid(term)) return null;
    }
    for (const delay of [0, 250, 500]) {
      if (delay) await Bun.sleep(delay);
      if (!valid(term)) return null;
      const after = await hc.terminalGet(address);
      if (!valid(after)) return null;
      const screen = await read();
      if (!valid(after)) return null;
      if (inputReady(scope.client, screen)) return match;
    }
    return null;
  }
}
