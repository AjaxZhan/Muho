import type {
  OverleafMergeConflict,
  OverleafWriteReconcileInput,
  OverleafWriteReconcileResult,
} from './types.ts';

export interface ThreeWayMergeLikeResult {
  ok: boolean;
  merged: string;
  hadRemoteChanges: boolean;
  conflicts: OverleafMergeConflict[];
}

export type Merge3WayFn = (base: string, local: string, remote: string) => ThreeWayMergeLikeResult;

interface LineHunk {
  baseStart: number;
  baseEnd: number;
  replacement: string[];
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function joinLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return '';
  return lines.join('\n') + (trailingNewline ? '\n' : '');
}

/**
 * Pure conservative 3-way line merge fallback (used when `@aloth/olcli` cannot
 * be loaded in-process, e.g., inside a Bun --compile binary). Matches the
 * conservative semantics of `@aloth/olcli`'s `merge3Way`: non-overlapping edits
 * separated by at least one unchanged line merge cleanly; overlapping or
 * directly adjacent differing edits are reported as conflicts.
 */
export function conservativeMerge3Way(
  base: string,
  local: string,
  remote: string,
): ThreeWayMergeLikeResult {
  if (local === remote) {
    return { ok: true, merged: local, hadRemoteChanges: remote !== base, conflicts: [] };
  }
  if (remote === base) {
    return { ok: true, merged: local, hadRemoteChanges: false, conflicts: [] };
  }
  if (local === base) {
    return { ok: true, merged: remote, hadRemoteChanges: true, conflicts: [] };
  }

  const baseLines = splitLines(base);
  const localLines = splitLines(local);
  const remoteLines = splitLines(remote);
  // Bound the fallback LCS tables when the SDK cannot run.
  if ((baseLines.length + 1) * (Math.max(localLines.length, remoteLines.length) + 1) > 1_000_000) {
    return {
      ok: false,
      merged: '',
      hadRemoteChanges: true,
      conflicts: [
        {
          baseStartLine: 1,
          baseEndLine: Math.max(1, baseLines.length),
          baseText: base,
          localText: local,
          remoteText: remote,
        },
      ],
    };
  }
  const trailingNewline = local.endsWith('\n') || remote.endsWith('\n') || base.endsWith('\n');

  const localHunks = computeLineHunks(baseLines, localLines);
  const remoteHunks = computeLineHunks(baseLines, remoteLines);

  const conflicts: OverleafMergeConflict[] = [];
  for (const lh of localHunks) {
    for (const rh of remoteHunks) {
      // Conservative: overlap OR directly adjacent (<= 0 unchanged lines between them)
      const separated = lh.baseEnd < rh.baseStart || rh.baseEnd < lh.baseStart;
      if (!separated) {
        const same =
          lh.baseStart === rh.baseStart &&
          lh.baseEnd === rh.baseEnd &&
          lh.replacement.length === rh.replacement.length &&
          lh.replacement.every((line, idx) => line === rh.replacement[idx]);
        if (!same) {
          const start = Math.min(lh.baseStart, rh.baseStart);
          const end = Math.max(lh.baseEnd, rh.baseEnd);
          conflicts.push({
            baseStartLine: start + 1,
            baseEndLine: Math.max(start + 1, end),
            baseText: baseLines.slice(start, end).join('\n'),
            localText: lh.replacement.join('\n'),
            remoteText: rh.replacement.join('\n'),
          });
        }
      }
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, merged: '', hadRemoteChanges: true, conflicts };
  }

  const uniqueRemote = remoteHunks.filter(
    (remoteHunk) =>
      !localHunks.some(
        (localHunk) =>
          localHunk.baseStart === remoteHunk.baseStart && localHunk.baseEnd === remoteHunk.baseEnd,
      ),
  );
  const allHunks = [...localHunks, ...uniqueRemote].sort((a, b) => a.baseStart - b.baseStart);
  const mergedLines: string[] = [];
  let cursor = 0;
  for (const hunk of allHunks) {
    if (hunk.baseStart < cursor) continue;
    mergedLines.push(...baseLines.slice(cursor, hunk.baseStart));
    mergedLines.push(...hunk.replacement);
    cursor = hunk.baseEnd;
  }
  mergedLines.push(...baseLines.slice(cursor));
  return {
    ok: true,
    merged: joinLines(mergedLines, trailingNewline),
    hadRemoteChanges: true,
    conflicts: [],
  };
}

function computeLineHunks(base: string[], target: string[]): LineHunk[] {
  // LCS dynamic programming on line arrays
  const n = base.length;
  const m = target.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (base[i] === target[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const hunks: LineHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === target[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const baseStart = i;
    const replacement: string[] = [];
    while (i < n || j < m) {
      if (i < n && j < m && base[i] === target[j]) break;
      const down = i < n ? (dp[i + 1]?.[j] ?? 0) : -1;
      const right = j < m ? (dp[i]?.[j + 1] ?? 0) : -1;
      if (i < n && (j >= m || down >= right)) {
        i += 1;
      } else if (j < m) {
        const line = target[j];
        if (line !== undefined) replacement.push(line);
        j += 1;
      }
    }
    hunks.push({ baseStart, baseEnd: i, replacement });
  }
  return hunks;
}

/**
 * Reconciles an unknown write outcome (e.g., network drop after request dispatch
 * or server restart mid-sync). A lost response is treated as unknown, never
 * blindly replayed without readback.
 *
 * Covers all 11 branches validated in `docs/local/overleaf-check/explore/reconcile.mjs`.
 */
export function reconcileUnknownWriteOutcome(
  input: OverleafWriteReconcileInput,
  mergeFn: Merge3WayFn = conservativeMerge3Way,
): OverleafWriteReconcileResult {
  const accountMatches = input.accountMatches ?? true;
  const targetMatches = input.targetMatches ?? true;
  if (!accountMatches || !targetMatches) {
    return { decision: 'rebind-required' };
  }
  if (input.remote === undefined) {
    return { decision: 'verify-later' };
  }
  if (input.remote === input.approved) {
    return {
      decision: input.current === input.approved ? 'verified' : 'verified-new-draft',
    };
  }
  if (input.current !== input.approved) {
    return { decision: 'new-approval' };
  }
  if (input.remote === input.base) {
    return { decision: input.docVersionMoved ? 'new-approval' : 'offer-retry' };
  }
  if (input.binary) {
    return { decision: 'manual-review' };
  }
  const merged = mergeFn(input.base, input.current, input.remote);
  if (merged.ok) {
    return {
      decision: 'preview-merge',
      mergedText: merged.merged,
      hadRemoteChanges: merged.hadRemoteChanges,
    };
  }
  return {
    decision: 'conflict',
    hadRemoteChanges: merged.hadRemoteChanges,
    conflicts: merged.conflicts,
  };
}
