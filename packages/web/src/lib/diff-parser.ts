import { diffLines, parsePatch } from 'diff';

export interface DiffRow {
  kind: 'context' | 'add' | 'remove' | 'hunk';
  oldNum?: number;
  newNum?: number;
  text: string;
}

export interface ParsedPatchRows {
  rows: DiffRow[];
  reconstructedAfter: string;
  fallbackMode: boolean;
}

export function buildRowsFromStrings(before: string, after: string): DiffRow[] {
  const parts = diffLines(before, after);
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;

  for (const part of parts) {
    const rawLines = part.value.split('\n');
    if (rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    for (const line of rawLines) {
      if (part.added) {
        rows.push({ kind: 'add', newNum: newLine++, text: line });
      } else if (part.removed) {
        rows.push({ kind: 'remove', oldNum: oldLine++, text: line });
      } else {
        rows.push({
          kind: 'context',
          oldNum: oldLine++,
          newNum: newLine++,
          text: line,
        });
      }
    }
  }
  return rows;
}

export function buildFallbackRowsFromPatch(patch: string): {
  rows: DiffRow[];
  reconstructedAfter: string;
} {
  if (!patch.trim()) {
    return { rows: [], reconstructedAfter: '' };
  }

  const rows: DiffRow[] = [];
  const afterLines: string[] = [];
  const fallbackLines = patch.split(/\r?\n/);
  if (
    fallbackLines.length > 0 &&
    fallbackLines[fallbackLines.length - 1] === ''
  ) {
    fallbackLines.pop();
  }

  let oldN = 1;
  let newN = 1;

  for (const line of fallbackLines) {
    if (line.startsWith('@@')) {
      const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (match) {
        oldN = Number.parseInt(match[1]!, 10);
        newN = Number.parseInt(match[2]!, 10);
      }
      rows.push({ kind: 'hunk', text: line });
    } else if (
      line.startsWith('---') ||
      line.startsWith('+++') ||
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      /^={4,}$/.test(line)
    ) {
      continue;
    } else if (line.startsWith('\\')) {
      continue;
    } else if (line.startsWith('+')) {
      const content = line.slice(1);
      rows.push({ kind: 'add', newNum: newN++, text: content });
      afterLines.push(content);
    } else if (line.startsWith('-')) {
      const content = line.slice(1);
      rows.push({ kind: 'remove', oldNum: oldN++, text: content });
    } else {
      const clean = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({
        kind: 'context',
        oldNum: oldN++,
        newNum: newN++,
        text: clean,
      });
      afterLines.push(clean);
    }
  }

  return { rows, reconstructedAfter: afterLines.join('\n') };
}

/**
 * Parses a unified diff patch with `diff.parsePatch` and safely degrades to
 * line-level `+`/`-`/`@@` rendering if hunk counts or headers are malformed.
 * Never throws an uncaught error into the React tree.
 */
export function buildRowsFromPatch(patch: string): ParsedPatchRows {
  if (!patch.trim()) {
    return { rows: [], reconstructedAfter: '', fallbackMode: false };
  }

  let parsed: ReturnType<typeof parsePatch>;
  try {
    parsed = parsePatch(patch);
  } catch {
    return {
      ...buildFallbackRowsFromPatch(patch),
      fallbackMode: true,
    };
  }

  if (parsed.length === 0 || parsed.every((p) => p.hunks.length === 0)) {
    return {
      ...buildFallbackRowsFromPatch(patch),
      fallbackMode: true,
    };
  }

  const rows: DiffRow[] = [];
  const afterLines: string[] = [];

  for (const file of parsed) {
    for (const hunk of file.hunks) {
      rows.push({
        kind: 'hunk',
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      });
      let oldN = hunk.oldStart;
      let newN = hunk.newStart;
      for (const raw of hunk.lines) {
        const prefix = raw[0];
        const content = raw.slice(1);
        if (prefix === '+') {
          rows.push({ kind: 'add', newNum: newN++, text: content });
          afterLines.push(content);
        } else if (prefix === '-') {
          rows.push({ kind: 'remove', oldNum: oldN++, text: content });
        } else if (prefix !== '\\') {
          rows.push({
            kind: 'context',
            oldNum: oldN++,
            newNum: newN++,
            text: content,
          });
          afterLines.push(content);
        }
      }
    }
  }

  return {
    rows,
    reconstructedAfter: afterLines.join('\n'),
    fallbackMode: false,
  };
}
