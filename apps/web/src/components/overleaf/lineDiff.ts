export type DiffRowType = 'context' | 'add' | 'del' | 'ellipsis';

export interface DiffRow {
  type: DiffRowType;
  text: string;
  oldLine?: number;
  newLine?: number;
  omittedCount?: number;
}

export interface LineDiffResult {
  rows: DiffRow[];
  added: number;
  removed: number;
  identical: boolean;
  truncated?: boolean;
}

const MAX_LCS_CELLS = 400_000;
const DEFAULT_CONTEXT_LINES = 2;

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

interface RawOp {
  type: 'context' | 'add' | 'del';
  text: string;
  oldLine?: number;
  newLine?: number;
}

function collapseContext(ops: RawOp[], contextLines: number): DiffRow[] {
  if (ops.length === 0) return [];
  const keep = new Uint8Array(ops.length);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op && op.type !== 'context') {
      const start = Math.max(0, i - contextLines);
      const end = Math.min(ops.length - 1, i + contextLines);
      for (let j = start; j <= end; j++) {
        keep[j] = 1;
      }
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  while (i < ops.length) {
    if (keep[i] === 1) {
      const op = ops[i];
      if (op) rows.push(op);
      i++;
      continue;
    }
    const start = i;
    while (i < ops.length && keep[i] === 0) i++;
    const skipped = i - start;
    if (skipped <= 1) {
      const op = ops[start];
      if (op) rows.push(op);
    } else {
      rows.push({
        type: 'ellipsis',
        text: '…',
        omittedCount: skipped,
      });
    }
  }
  return rows;
}

/**
 * Pure TypeScript line diff with common prefix/suffix trimming,
 * bounded LCS for normal manuscripts, and linear fallback for huge files.
 */
export function computeLineDiff(
  before: string,
  after: string,
  contextLines = DEFAULT_CONTEXT_LINES,
): LineDiffResult {
  if (before === after) {
    return { rows: [], added: 0, removed: 0, identical: true };
  }

  const oldLines = splitLines(before);
  const newLines = splitLines(after);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midOldStart = prefix;
  const midOldEnd = oldLines.length - suffix;
  const midNewStart = prefix;
  const midNewEnd = newLines.length - suffix;
  const m = midOldEnd - midOldStart;
  const n = midNewEnd - midNewStart;

  const ops: RawOp[] = [];
  let added = 0;
  let removed = 0;
  let truncated = false;

  for (let i = 0; i < prefix; i++) {
    ops.push({
      type: 'context',
      text: oldLines[i] ?? '',
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      ops.push({
        type: 'add',
        text: newLines[midNewStart + j] ?? '',
        newLine: midNewStart + j + 1,
      });
      added++;
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      ops.push({
        type: 'del',
        text: oldLines[midOldStart + i] ?? '',
        oldLine: midOldStart + i + 1,
      });
      removed++;
    }
  } else if (m > 0 && n > 0) {
    if (m * n <= MAX_LCS_CELLS) {
      const width = n + 1;
      const dp = new Uint32Array((m + 1) * width);
      for (let i = m - 1; i >= 0; i--) {
        const a = oldLines[midOldStart + i];
        const rowOffset = i * width;
        const nextRowOffset = (i + 1) * width;
        for (let j = n - 1; j >= 0; j--) {
          if (a === newLines[midNewStart + j]) {
            dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
          } else {
            const down = dp[nextRowOffset + j] ?? 0;
            const right = dp[rowOffset + j + 1] ?? 0;
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        const oldLine = oldLines[midOldStart + i] ?? '';
        const newLine = newLines[midNewStart + j] ?? '';
        if (oldLine === newLine) {
          ops.push({
            type: 'context',
            text: oldLine,
            oldLine: midOldStart + i + 1,
            newLine: midNewStart + j + 1,
          });
          i++;
          j++;
        } else {
          const down = dp[(i + 1) * width + j] ?? 0;
          const right = dp[i * width + (j + 1)] ?? 0;
          if (down >= right) {
            ops.push({ type: 'del', text: oldLine, oldLine: midOldStart + i + 1 });
            removed++;
            i++;
          } else {
            ops.push({ type: 'add', text: newLine, newLine: midNewStart + j + 1 });
            added++;
            j++;
          }
        }
      }
      while (i < m) {
        ops.push({ type: 'del', text: oldLines[midOldStart + i] ?? '', oldLine: midOldStart + i + 1 });
        removed++;
        i++;
      }
      while (j < n) {
        ops.push({ type: 'add', text: newLines[midNewStart + j] ?? '', newLine: midNewStart + j + 1 });
        added++;
        j++;
      }
    } else {
      // Linear fallback when both middle slices are huge, keeping UI responsive.
      truncated = true;
      const cap = 200;
      const delCount = Math.min(m, cap);
      const addCount = Math.min(n, cap);
      for (let i = 0; i < delCount; i++) {
        ops.push({ type: 'del', text: oldLines[midOldStart + i] ?? '', oldLine: midOldStart + i + 1 });
      }
      removed += m;
      for (let j = 0; j < addCount; j++) {
        ops.push({ type: 'add', text: newLines[midNewStart + j] ?? '', newLine: midNewStart + j + 1 });
      }
      added += n;
    }
  }

  for (let s = 0; s < suffix; s++) {
    const oldIdx = midOldEnd + s;
    const newIdx = midNewEnd + s;
    ops.push({
      type: 'context',
      text: oldLines[oldIdx] ?? '',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
    });
  }

  const rows = collapseContext(ops, contextLines);
  return {
    rows,
    added,
    removed,
    identical: added === 0 && removed === 0,
    ...(truncated ? { truncated: true } : {}),
  };
}
