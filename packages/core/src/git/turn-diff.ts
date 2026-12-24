import type { HcClient } from '@muho/hc-client';
import { machineShell } from '../system/windows.ts';

export interface TurnDiffResult {
  scope: 'last_turn' | 'full';
  baseRef: string;
  headRef: string;
  diff: string;
  files: Array<{ status: string; path: string }>;
}

const EXCLUDED_WEIGHT_GLOBS = [
  ':(exclude)*.pt',
  ':(exclude)*.pth',
  ':(exclude)*.ckpt',
  ':(exclude)*.safetensors',
  ':(exclude).muho-worktrees/**',
];

/**
 * Creates or reuses an isolated git worktree at `<repo>/.muho-worktrees/<missionId>/<nodeId>`
 * via `hc machine.exec` (positional argv, zero shell interpolation) and registers
 * `.muho-worktrees/` in `.git/info/exclude` so git status stays clean.
 */
export async function ensureNodeWorktree(options: {
  hc: HcClient;
  machine: string;
  repoPath: string;
  missionId: string;
  nodeId: string;
}): Promise<string> {
  const on = options.machine !== 'local' ? options.machine : undefined;
  const worktreeRel = `.muho-worktrees/${options.missionId}/${options.nodeId}`;
  const script = [
    'set -e',
    'REPO="$1"',
    'WT_REL="$2"',
    'cd "$REPO"',
    'GIT_DIR=$(git rev-parse --git-common-dir)',
    'mkdir -p "$GIT_DIR/info"',
    'if ! grep -qxF ".muho-worktrees/" "$GIT_DIR/info/exclude" 2>/dev/null; then printf "\\n.muho-worktrees/\\n" >> "$GIT_DIR/info/exclude"; fi',
    'WT_PATH="$REPO/$WT_REL"',
    'if [ ! -d "$WT_PATH" ]; then mkdir -p "$(dirname "$WT_PATH")" && git worktree add --detach "$WT_PATH" HEAD >/dev/null; fi',
    options.machine === 'local' && process.platform === 'win32'
      ? 'cd "$WT_PATH" && pwd -W'
      : 'cd "$WT_PATH" && pwd -P',
  ].join('\n');

  const res = await options.hc.machineExec({
    on,
    argv: [machineShell(options.machine), '-c', script, '--', options.repoPath, worktreeRel],
    timeout: 30,
  });
  if (res.code !== 0) {
    const stderr = Buffer.from(res.stderr, 'base64').toString('utf8').trim();
    throw new Error(`Failed to prepare git worktree at ${options.repoPath}: ${stderr}`);
  }
  return Buffer.from(res.stdout, 'base64').toString('utf8').trim();
}

/**
 * Captures untracked-file-preserving Turn Diff snapshots via an isolated temporary git index
 * (`GIT_INDEX_FILE`) + large-file exclusion (`*.pt`, `*.pth`, `*.ckpt`, `*.safetensors`, `>5MB`).
 * Never uses `git stash create` (which drops untracked files like newly created `rebuttal.md`).
 */
export class TurnDiffService {
  private readonly hc: HcClient;

  constructor(hc: HcClient) {
    this.hc = hc;
  }

  private refBase(missionId: string, nodeId: string): string {
    return `refs/muho/${missionId}/${nodeId}/base`;
  }

  private refTurn(missionId: string, nodeId: string, turn: number): string {
    return `refs/muho/${missionId}/${nodeId}/turn-${turn}`;
  }

  private buildSnapshotArgv(machine: string, workspacePath: string, targetRef?: string): string[] {
    const excludeArgs = EXCLUDED_WEIGHT_GLOBS.map((g) => `'${g}'`).join(' ');
    const script = [
      'set -e',
      'WS="$1"',
      'REF="$2"',
      'cd "$WS"',
      'if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then exit 0; fi',
      'IDX=$(mktemp /tmp/muho-idx-XXXXXX)',
      'rm -f "$IDX"',
      'trap \'rm -f "$IDX"\' EXIT',
      'export GIT_INDEX_FILE="$IDX"',
      'git read-tree HEAD 2>/dev/null || true',
      `git add -A -- . ${excludeArgs}`,
      'git ls-files -s | while read -r mode obj stage path; do sz=$(git cat-file -s "$obj" 2>/dev/null || echo 0); if [ "$sz" -gt 5242880 ]; then git rm --cached -q -- "$path" 2>/dev/null || true; fi; done',
      'TREE=$(git write-tree)',
      'if [ -n "$REF" ]; then git update-ref "$REF" "$TREE"; fi',
      'printf "%s" "$TREE"',
    ].join('\n');
    return [machineShell(machine), '-c', script, '--', workspacePath, targetRef ?? ''];
  }

  async captureBaseSnapshot(options: {
    machine: string;
    workspacePath: string;
    missionId: string;
    nodeId: string;
  }): Promise<{ ref: string; tree: string } | null> {
    const ref = this.refBase(options.missionId, options.nodeId);
    const res = await this.hc.machineExec({
      on: options.machine !== 'local' ? options.machine : undefined,
      argv: this.buildSnapshotArgv(options.machine, options.workspacePath, ref),
      timeout: 30,
    });
    if (res.code !== 0) return null;
    const tree = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
    return tree ? { ref, tree } : null;
  }

  async captureTurnSnapshot(options: {
    machine: string;
    workspacePath: string;
    missionId: string;
    nodeId: string;
    turn: number;
  }): Promise<{ ref: string; tree: string } | null> {
    const ref = this.refTurn(options.missionId, options.nodeId, options.turn);
    const res = await this.hc.machineExec({
      on: options.machine !== 'local' ? options.machine : undefined,
      argv: this.buildSnapshotArgv(options.machine, options.workspacePath, ref),
      timeout: 30,
    });
    if (res.code !== 0) return null;
    const tree = Buffer.from(res.stdout, 'base64').toString('utf8').trim();
    return tree ? { ref, tree } : null;
  }

  async computeDiff(options: {
    machine: string;
    workspacePath: string;
    missionId: string;
    nodeId: string;
    scope: 'last_turn' | 'full';
    lastTurn?: number;
  }): Promise<TurnDiffResult> {
    const on = options.machine !== 'local' ? options.machine : undefined;
    const baseRef = this.refBase(options.missionId, options.nodeId);

    const liveRes = await this.hc.machineExec({
      on,
      argv: this.buildSnapshotArgv(options.machine, options.workspacePath),
      timeout: 30,
    });
    const liveTree = Buffer.from(liveRes.stdout, 'base64').toString('utf8').trim();
    if (!liveTree) {
      return { scope: options.scope, baseRef, headRef: 'HEAD', diff: '', files: [] };
    }

    const fromRef =
      options.scope === 'last_turn' && (options.lastTurn ?? 0) > 1
        ? this.refTurn(options.missionId, options.nodeId, (options.lastTurn ?? 1) - 1)
        : baseRef;
    const toRef =
      options.scope === 'last_turn' && (options.lastTurn ?? 0) >= 1
        ? this.refTurn(options.missionId, options.nodeId, options.lastTurn ?? 1)
        : liveTree;

    const diffScript = [
      'set -e',
      'WS="$1"',
      'FROM="$2"',
      'TO="$3"',
      'LIVE="$4"',
      'cd "$WS"',
      'if ! git rev-parse --verify "$FROM" >/dev/null 2>&1; then FROM="HEAD"; fi',
      'if ! git rev-parse --verify "$TO" >/dev/null 2>&1; then TO="$LIVE"; fi',
      'git diff --name-status "$FROM" "$TO"',
      'printf "\\n__MUHO_DIFF_SPLIT__\\n"',
      'git diff "$FROM" "$TO"',
    ].join('\n');

    const res = await this.hc.machineExec({
      on,
      argv: [machineShell(options.machine), '-c', diffScript, '--', options.workspacePath, fromRef, toRef, liveTree],
      timeout: 30,
    });
    const combined = Buffer.from(res.stdout, 'base64').toString('utf8');
    const [statusPart = '', diffPart = ''] = combined.split('\n__MUHO_DIFF_SPLIT__\n');

    const files = statusPart
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [status, ...rest] = line.split(/\s+/);
        return { status: status ?? 'M', path: rest.join(' ') };
      });

    return {
      scope: options.scope,
      baseRef: fromRef,
      headRef: toRef,
      diff: diffPart,
      files,
    };
  }
}
