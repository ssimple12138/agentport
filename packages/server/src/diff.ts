/**
 * Zero-dependency Myers/LCS Unified Diff generator emitting standard unified patches
 * compatible with git diff viewers and frontend diff renderers.
 */

type DiffOp =
  | { type: 'equal'; line: string }
  | { type: 'delete'; line: string }
  | { type: 'insert'; line: string };

function splitLines(content: string): string[] {
  if (content === '') return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  // Trim common prefix and suffix to keep DP matrix tiny on typical edits
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: 'equal', line: oldLines[i]! });
  }

  const a = oldLines.slice(prefix, oldLines.length - suffix);
  const b = newLines.slice(prefix, newLines.length - suffix);
  const m = a.length;
  const n = b.length;

  // Guard against extreme files: fall back to delete-all + insert-all if m*n > 2,000,000
  if (m === 0 && n === 0) {
    // identical middle
  } else if (m === 0) {
    for (const line of b) ops.push({ type: 'insert', line });
  } else if (n === 0) {
    for (const line of a) ops.push({ type: 'delete', line });
  } else if (m * n > 2_000_000) {
    for (const line of a) ops.push({ type: 'delete', line });
    for (const line of b) ops.push({ type: 'insert', line });
  } else {
    // Classic LCS DP table (Int32Array for memory efficiency)
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * cols + j]!;
          const right = dp[i * cols + (j + 1)]!;
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: 'equal', line: a[i]! });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        ops.push({ type: 'delete', line: a[i]! });
        i += 1;
      } else {
        ops.push({ type: 'insert', line: b[j]! });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'delete', line: a[i]! });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'insert', line: b[j]! });
      j += 1;
    }
  }

  for (let k = oldLines.length - suffix; k < oldLines.length; k += 1) {
    ops.push({ type: 'equal', line: oldLines[k]! });
  }

  return ops;
}

export function createUnifiedDiff(
  oldFileName: string,
  newFileName: string,
  oldContent: string,
  newContent: string,
  contextLines = 3,
): string {
  if (oldContent === newContent) {
    return '';
  }

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const ops = computeLineOps(oldLines, newLines);

  // Locate changed op indices
  const changeIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.type !== 'equal') {
      changeIndices.push(idx);
    }
  }
  if (changeIndices.length === 0) {
    return '';
  }

  // Group changes into hunks separated by > 2 * contextLines equal lines
  const hunkRanges: Array<{ start: number; end: number }> = [];
  let hStart = Math.max(0, changeIndices[0]! - contextLines);
  let hEnd = Math.min(ops.length - 1, changeIndices[0]! + contextLines);

  for (let k = 1; k < changeIndices.length; k += 1) {
    const idx = changeIndices[k]!;
    const nextStart = Math.max(0, idx - contextLines);
    const nextEnd = Math.min(ops.length - 1, idx + contextLines);
    if (nextStart <= hEnd + 1) {
      hEnd = nextEnd;
    } else {
      hunkRanges.push({ start: hStart, end: hEnd });
      hStart = nextStart;
      hEnd = nextEnd;
    }
  }
  hunkRanges.push({ start: hStart, end: hEnd });

  // Precompute 1-based line numbers before each op
  const oldLineBefore: number[] = new Array(ops.length);
  const newLineBefore: number[] = new Array(ops.length);
  let curOld = 1;
  let curNew = 1;
  for (let idx = 0; idx < ops.length; idx += 1) {
    oldLineBefore[idx] = curOld;
    newLineBefore[idx] = curNew;
    const t = ops[idx]!.type;
    if (t === 'equal' || t === 'delete') curOld += 1;
    if (t === 'equal' || t === 'insert') curNew += 1;
  }

  const out: string[] = [`--- ${oldFileName}`, `+++ ${newFileName}`];

  for (const range of hunkRanges) {
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];

    for (let idx = range.start; idx <= range.end; idx += 1) {
      const op = ops[idx]!;
      if (op.type === 'equal') {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.type === 'delete') {
        oldCount += 1;
        body.push(`-${op.line}`);
      } else {
        newCount += 1;
        body.push(`+${op.line}`);
      }
    }

    const oldStart = oldCount === 0 ? 0 : oldLineBefore[range.start]!;
    const newStart = newCount === 0 ? 0 : newLineBefore[range.start]!;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...body);
  }

  return `${out.join('\n')}\n`;
}
